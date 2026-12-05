-- Kronner Affiliates / Partners Program + Lifetime Partner Entitlement +
-- Non-blocking Vacation & Holiday Conflict Confirmation
-- Idempotent: safe to run repeatedly in Supabase SQL Editor.

-- 1. Partner Program Tables (RLS enabled + strict REVOKE ALL)
create table if not exists kroner_private.partners (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  phone text not null default '',
  code text not null unique,
  valid_from date not null default current_date,
  valid_until timestamptz not null,
  active boolean not null default true,
  link_clicks integer not null default 0 check (link_clicks >= 0),
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists partners_email_lower_idx
  on kroner_private.partners (lower(trim(email)));
alter table kroner_private.partners enable row level security;
revoke all on kroner_private.partners from public, anon, authenticated;

create table if not exists kroner_private.partner_referrals (
  shop uuid primary key references kroner_private.shops(id) on delete cascade,
  partner uuid not null references kroner_private.partners(id) on delete cascade,
  attributed_at timestamptz not null default now(),
  payments_credited integer not null default 0 check (payments_credited between 0 and 12),
  had_paid boolean not null default false,
  was_churned boolean not null default false,
  returned_after_churn boolean not null default false
);
alter table kroner_private.partner_referrals enable row level security;
revoke all on kroner_private.partner_referrals from public, anon, authenticated;

create table if not exists kroner_private.partner_commissions (
  id uuid primary key default gen_random_uuid(),
  partner uuid not null references kroner_private.partners(id) on delete cascade,
  shop uuid not null references kroner_private.shops(id) on delete cascade,
  stripe_invoice_id text not null unique,
  payment_number integer not null check (payment_number between 1 and 12),
  gross_amount_cents integer not null check (gross_amount_cents >= 0),
  commission_bps integer not null default 1500,
  commission_cents integer not null check (commission_cents >= 0),
  seat_count integer not null default 1,
  status text not null default 'pending' check (status in ('pending', 'paid', 'voided')),
  earned_at timestamptz not null default now(),
  payout_due_date date not null,
  paid_at timestamptz,
  payout_note text
);
alter table kroner_private.partner_commissions enable row level security;
revoke all on kroner_private.partner_commissions from public, anon, authenticated;

alter table kroner_private.shops
  add column if not exists owner_partner uuid references kroner_private.partners(id) on delete set null;

-- 2. Payout calendar helpers (5th business day of June for Jan-May, 5th business day of Jan next year for Jun-Dec)
create or replace function kroner_private.fifth_business_day(p_year int, p_month int)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  d date := make_date(p_year, p_month, 1);
  biz int := 0;
begin
  while biz < 5 loop
    if extract(dow from d) between 1 and 5 then
      biz := biz + 1;
      if biz = 5 then
        return d;
      end if;
    end if;
    d := d + 1;
  end loop;
  return d;
end;
$$;
revoke all on function kroner_private.fifth_business_day(int, int) from public, anon, authenticated;

create or replace function kroner_private.partner_payout_due_date(p_earned_at timestamptz)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  local_d date := (p_earned_at at time zone 'America/Sao_Paulo')::date;
  y int := extract(year from local_d)::int;
  m int := extract(month from local_d)::int;
begin
  if m between 1 and 5 then
    return kroner_private.fifth_business_day(y, 6);
  else
    return kroner_private.fifth_business_day(y + 1, 1);
  end if;
end;
$$;
revoke all on function kroner_private.partner_payout_due_date(timestamptz) from public, anon, authenticated;

-- 3. Active Partner Verification Helper (Clerk verified email matching active partner)
create or replace function kroner_private.is_active_partner()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from kroner_private.partners p
  where kroner_private.current_user_id() is not null
    and lower(trim(coalesce(auth.jwt()->>'email_verified', ''))) = 'true'
    and lower(trim(p.email)) = lower(trim(coalesce(auth.jwt()->>'email', '')))
    and p.active = true
  limit 1;
$$;
revoke all on function kroner_private.is_active_partner() from public, anon, authenticated;

-- 4. Update shop_entitled() to grant lifetime entitlement to active Partner-owned barbershops
create or replace function kroner_private.shop_entitled(sid uuid)
returns boolean language sql stable set search_path = '' as $$
  select
    exists (
      select 1
      from kroner_private.shops sh
      join kroner_private.partners pt on pt.id = sh.owner_partner
      where sh.id = sid and pt.active = true
    )
    or exists (
      select 1
      from kroner_private.shop_subscriptions sub
      where sub.shop = sid
        and sub.current_period_end is not null
        and (
          (
            sub.status = 'trialing'
            and sub.current_period_end > now()
            and not exists (
              select 1
              from kroner_private.trial_claims tc
              join kroner_private.shops sh on sh.id = sid
              where tc.phone = sh.cfg->>'phone'
                and tc.first_shop <> sid
            )
          )
          or (sub.status = 'active' and sub.current_period_end > now() - interval '3 days')
        )
        and (
          select count(*)
          from kroner_private.professionals p
          where p.shop = sid and p.status = 'active'
        ) <= sub.seat_limit
    );
$$;
revoke all on function kroner_private.shop_entitled(uuid) from public, anon, authenticated;

-- 5. Update kroner_billing_context() so partners are also marked exempt from billing
create or replace function public.kroner_billing_context()
returns jsonb language sql volatile security definer set search_path = '' as $$
  select jsonb_build_object(
    'shop', s.id,
    'stripeCustomerId', sub.stripe_customer_id,
    'status', sub.status,
    'localSubStatus', sub.status,
    'localTrialEnd', sub.current_period_end,
    'seatLimit', sub.seat_limit,
    'isPartner', (
      (s.owner_partner is not null and exists(select 1 from kroner_private.partners pt where pt.id = s.owner_partner and pt.active))
      or kroner_private.is_active_partner() is not null
    ),
    'phoneRecorded', coalesce(s.cfg->>'phone', '') ~ '^\+55[1-9][0-9][0-9]{8,9}$',
    'phoneTrialClaimed', exists (
      select 1 from kroner_private.trial_claims tc where tc.phone = s.cfg->>'phone' and tc.first_shop <> s.id
    ),
    'extraChairs', greatest(0, (
      select count(*)::int - 1 from kroner_private.professionals p
      where p.shop = s.id and (p.status = 'active' or (p.status = 'invited' and p.expires > now()))
    ))
  )
  from kroner_private.shops s
  left join kroner_private.shop_subscriptions sub on sub.shop = s.id
  where s.owner = kroner_private.current_user_id()
    and not kroner_private.is_platform_admin()
  limit 1;
$$;
revoke all on function public.kroner_billing_context() from public, anon;
grant execute on function public.kroner_billing_context() to authenticated;

-- 6. Track churn automatically on partner_referrals when subscription enters canceled/unpaid/refunded/disputed
create or replace function kroner_private.sync_partner_referral_churn()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status in ('canceled', 'refunded', 'disputed', 'unpaid') then
    update kroner_private.partner_referrals
    set was_churned = true
    where shop = new.shop and had_paid = true;
  end if;
  return new;
end;
$$;
revoke all on function kroner_private.sync_partner_referral_churn() from public, anon, authenticated;

drop trigger if exists trg_sync_partner_referral_churn on kroner_private.shop_subscriptions;
create trigger trg_sync_partner_referral_churn
  after insert or update on kroner_private.shop_subscriptions
  for each row execute function kroner_private.sync_partner_referral_churn();

-- 7. Public Referral Click Tracking RPC (callable by anon & authenticated visitors)
create or replace function public.kroner_track_referral_click(p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean_code text := lower(trim(coalesce(p_code, '')));
  pid uuid;
begin
  if clean_code = '' or length(clean_code) > 40 then
    return '{"valid":false}'::jsonb;
  end if;

  update kroner_private.partners
  set link_clicks = link_clicks + 1,
      updated_at = now()
  where lower(code) = clean_code
    and active = true
    and now() >= (valid_from::timestamp at time zone 'America/Sao_Paulo')
    and now() <= valid_until
  returning id into pid;

  return jsonb_build_object('valid', pid is not null);
exception when others then
  return '{"valid":false}'::jsonb;
end;
$$;
revoke all on function public.kroner_track_referral_click(text) from public;
grant execute on function public.kroner_track_referral_click(text) to anon, authenticated;

-- 8. Service-role Commission Recording RPC (called exclusively by verified Stripe webhook on invoice.paid)
create or replace function public.kroner_record_partner_commission(
  p_stripe_customer_id text,
  p_stripe_invoice_id text,
  p_amount_paid_cents integer,
  p_seat_limit integer default 1,
  p_paid_at timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop uuid;
  v_ref kroner_private.partner_referrals;
  v_next_num int;
  v_comm int;
  v_due date;
  v_inserted uuid;
begin
  if nullif(trim(coalesce(p_stripe_customer_id, '')), '') is null
     or nullif(trim(coalesce(p_stripe_invoice_id, '')), '') is null
     or coalesce(p_amount_paid_cents, 0) <= 0 then
    return '{"recorded":false}'::jsonb;
  end if;

  select sub.shop into v_shop
  from kroner_private.shop_subscriptions sub
  where sub.stripe_customer_id = p_stripe_customer_id
  limit 1;

  if v_shop is null then
    return '{"recorded":false}'::jsonb;
  end if;

  select * into v_ref
  from kroner_private.partner_referrals
  where shop = v_shop
  for update;

  if v_ref.shop is null or v_ref.payments_credited >= 12 then
    return '{"recorded":false}'::jsonb;
  end if;

  if exists(select 1 from kroner_private.partner_commissions where stripe_invoice_id = p_stripe_invoice_id) then
    return '{"recorded":false,"duplicate":true}'::jsonb;
  end if;

  v_next_num := v_ref.payments_credited + 1;
  v_comm := round(p_amount_paid_cents * 0.15)::int;
  v_due := kroner_private.partner_payout_due_date(coalesce(p_paid_at, now()));

  insert into kroner_private.partner_commissions (
    partner, shop, stripe_invoice_id, payment_number,
    gross_amount_cents, commission_bps, commission_cents, seat_count,
    status, earned_at, payout_due_date
  )
  values (
    v_ref.partner, v_shop, p_stripe_invoice_id, v_next_num,
    p_amount_paid_cents, 1500, v_comm, greatest(1, coalesce(p_seat_limit, 1)),
    'pending', coalesce(p_paid_at, now()), v_due
  )
  on conflict (stripe_invoice_id) do nothing
  returning id into v_inserted;

  if v_inserted is null then
    return '{"recorded":false,"duplicate":true}'::jsonb;
  end if;

  update kroner_private.partner_referrals
  set payments_credited = v_next_num,
      had_paid = true,
      returned_after_churn = returned_after_churn or was_churned
  where shop = v_shop;

  return jsonb_build_object('recorded', true, 'paymentNumber', v_next_num, 'commissionCents', v_comm);
end;
$$;
revoke all on function public.kroner_record_partner_commission(text, text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.kroner_record_partner_commission(text, text, integer, integer, timestamptz) to service_role;

-- 9. Partner Self-Service Dashboard RPC
create or replace function public.kroner_partner_dashboard(action text default 'overview', payload jsonb default '{}')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  pid uuid := kroner_private.is_active_partner();
  pt kroner_private.partners;
  total_signups int;
  active_trials int;
  paying_customers int;
  churned_customers int;
  returned_customers int;
  total_rev_cents bigint;
  pending_cents bigint;
  paid_cents bigint;
  referrals_json jsonb;
  commissions_json jsonb;
begin
  if pid is null then
    raise exception 'Acesso restrito a parceiros cadastrados e ativos.';
  end if;
  if action <> 'overview' then
    raise exception 'Operação inválida.';
  end if;

  select * into pt from kroner_private.partners where id = pid;

  select
    count(*)::int,
    count(*) filter (where sub.status = 'trialing' and sub.current_period_end > now())::int,
    count(*) filter (where sub.status = 'active' and sub.current_period_end > now() - interval '3 days')::int,
    count(*) filter (where pr.was_churned and sub.status in ('canceled', 'refunded', 'disputed', 'unpaid'))::int,
    count(*) filter (where pr.returned_after_churn)::int
  into total_signups, active_trials, paying_customers, churned_customers, returned_customers
  from kroner_private.partner_referrals pr
  left join kroner_private.shop_subscriptions sub on sub.shop = pr.shop
  where pr.partner = pid;

  select
    coalesce(sum(gross_amount_cents) filter (where status <> 'voided'), 0)::bigint,
    coalesce(sum(commission_cents) filter (where status = 'pending'), 0)::bigint,
    coalesce(sum(commission_cents) filter (where status = 'paid'), 0)::bigint
  into total_rev_cents, pending_cents, paid_cents
  from kroner_private.partner_commissions
  where partner = pid;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'shopId', sh.id,
      'shopName', sh.name,
      'city', coalesce(sh.cfg->>'city', ''),
      'state', coalesce(sh.cfg->>'state', ''),
      'attributedAt', pr.attributed_at,
      'status', coalesce(sub.status, 'trialing'),
      'seatLimit', coalesce(sub.seat_limit, 1),
      'estimatedPlanCents', 9990 + greatest(0, coalesce(sub.seat_limit, 1) - 1) * 3590,
      'paymentsCredited', pr.payments_credited,
      'paymentsRemaining', 12 - pr.payments_credited,
      'hadPaid', pr.had_paid,
      'wasChurned', pr.was_churned,
      'returnedAfterChurn', pr.returned_after_churn,
      'commissionEarnedCents', coalesce((
        select sum(pc.commission_cents) from kroner_private.partner_commissions pc
        where pc.partner = pid and pc.shop = sh.id and pc.status <> 'voided'
      ), 0)
    ) order by pr.attributed_at desc
  ), '[]'::jsonb)
  into referrals_json
  from kroner_private.partner_referrals pr
  join kroner_private.shops sh on sh.id = pr.shop
  left join kroner_private.shop_subscriptions sub on sub.shop = sh.id
  where pr.partner = pid;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', pc.id,
      'shopName', sh.name,
      'paymentNumber', pc.payment_number,
      'grossAmountCents', pc.gross_amount_cents,
      'commissionCents', pc.commission_cents,
      'seatCount', pc.seat_count,
      'status', pc.status,
      'earnedAt', pc.earned_at,
      'payoutDueDate', pc.payout_due_date,
      'paidAt', pc.paid_at,
      'payoutNote', pc.payout_note
    ) order by pc.earned_at desc
  ), '[]'::jsonb)
  into commissions_json
  from kroner_private.partner_commissions pc
  join kroner_private.shops sh on sh.id = pc.shop
  where pc.partner = pid;

  return jsonb_build_object(
    'partner', jsonb_build_object(
      'id', pt.id,
      'name', pt.name,
      'email', pt.email,
      'code', pt.code,
      'validFrom', pt.valid_from,
      'validUntil', pt.valid_until,
      'linkValidNow', (pt.active and now() >= (pt.valid_from::timestamp at time zone 'America/Sao_Paulo') and now() <= pt.valid_until),
      'linkClicks', pt.link_clicks
    ),
    'summary', jsonb_build_object(
      'totalSignups', total_signups,
      'activeTrials', active_trials,
      'payingCustomers', paying_customers,
      'churnedCustomers', churned_customers,
      'returnedCustomers', returned_customers,
      'conversionPct', case when pt.link_clicks > 0 then round((total_signups::numeric / pt.link_clicks::numeric) * 100, 1) else 0 end,
      'paidConversionPct', case when total_signups > 0 then round((paying_customers::numeric / total_signups::numeric) * 100, 1) else 0 end,
      'totalRevenueGeneratedCents', total_rev_cents,
      'pendingCents', pending_cents,
      'paidCents', paid_cents,
      'nextPayoutDate', kroner_private.partner_payout_due_date(now())
    ),
    'referrals', referrals_json,
    'commissions', commissions_json
  );
exception
  when raise_exception then raise;
  when others then raise exception 'Não foi possível carregar o painel de parceiro.';
end;
$$;
revoke all on function public.kroner_partner_dashboard(text, jsonb) from public, anon;
grant execute on function public.kroner_partner_dashboard(text, jsonb) to authenticated;

-- 10. Patch kroner_private.api (create_shop referral attribution + partner lifetime flag + workspace isPartner)
do $patch$
declare
  fn_body text;
begin
  select p.prosrc into fn_body
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'kroner_private' and p.proname = 'api';

  if fn_body is null then
    raise exception 'kroner_private.api not found';
  end if;

  fn_body := replace(fn_body, E'\r\n', E'\n');

  if position('partner_referrals' in fn_body) = 0 then
    fn_body := replace(fn_body,
      $t$insert into kroner_private.shop_subscriptions(shop, status, seat_limit, current_period_end, trial_started_at)
        values(s.id, 'trialing', 5, now() + interval '30 days', now())
        on conflict(shop) do nothing;$t$,
      $r$insert into kroner_private.shop_subscriptions(shop, status, seat_limit, current_period_end, trial_started_at)
        values(s.id, 'trialing', 5, now() + interval '30 days', now())
        on conflict(shop) do nothing;
      if kroner_private.is_active_partner() is not null then
        update kroner_private.shops set owner_partner = kroner_private.is_active_partner() where id = s.id and owner_partner is null;
      end if;
      if nullif(trim(coalesce(payload->>'ref', '')), '') is not null then
        insert into kroner_private.partner_referrals(shop, partner)
        select s.id, pt.id
        from kroner_private.partners pt
        where lower(pt.code) = lower(trim(payload->>'ref'))
          and pt.active = true
          and now() >= (pt.valid_from::timestamp at time zone 'America/Sao_Paulo')
          and now() <= pt.valid_until
          and lower(trim(pt.email)) <> lower(trim(coalesce(auth.jwt()->>'email', '')))
        on conflict (shop) do nothing;
      end if;$r$
    );
  end if;

  if position('''isPartner''' in fn_body) = 0 then
    fn_body := replace(fn_body,
      $t$    if s.id is null then return '{"onboarding":true}'; end if;$t$,
      $r$    if s.id is null then return jsonb_build_object('onboarding', true, 'isPartner', kroner_private.is_active_partner() is not null); end if;
    if s.owner = uid and s.owner_partner is null and kroner_private.is_active_partner() is not null then
      update kroner_private.shops set owner_partner = kroner_private.is_active_partner() where id = s.id;
      select * into s from kroner_private.shops where id = s.id;
    end if;$r$
    );

    fn_body := replace(fn_body,
      $t$'myHolidayDecisions', case when actor_seat.role = 'partner' then coalesce(actor_seat.preferences->'holidayDecisions', '{}'::jsonb) else coalesce(s.cfg->'holidayDecisions', '{}'::jsonb) || coalesce(actor_seat.preferences->'holidayDecisions', '{}'::jsonb) end$t$,
      $r$'isPartner', (actor_seat.role = 'owner' and ((s.owner_partner is not null and exists(select 1 from kroner_private.partners pt where pt.id = s.owner_partner and pt.active)) or kroner_private.is_active_partner() is not null)),
      'myHolidayDecisions', case when actor_seat.role = 'partner' then coalesce(actor_seat.preferences->'holidayDecisions', '{}'::jsonb) else coalesce(s.cfg->'holidayDecisions', '{}'::jsonb) || coalesce(actor_seat.preferences->'holidayDecisions', '{}'::jsonb) end$r$
    );
  end if;

  if position('partner_referrals' in fn_body) = 0 or position('''isPartner''' in fn_body) = 0 then
    raise exception 'kroner_private.api partner patch failed';
  end if;

  execute 'create or replace function kroner_private.api(action text, payload jsonb) returns jsonb language plpgsql security definer set search_path to '''' as $fn$' || fn_body || '$fn$';
end
$patch$;
revoke all on function kroner_private.api(text, jsonb) from public, anon, authenticated;

-- 11. Patch public.kroner_team (non-blocking vacation & holiday conflict confirmation)
do $patch$
declare
  fn_body text;
begin
  select p.prosrc into fn_body
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'kroner_team';

  if fn_body is null then
    raise exception 'public.kroner_team not found';
  end if;

  fn_body := replace(fn_body, E'\r\n', E'\n');

  fn_body := replace(fn_body,
    $t$    if payload->>'decision' = 'closed' and exists(select 1 from kroner_private.appointments where shop = me.shop and professional = me.id and status = 'booked' and (starts at time zone coalesce(shoprow.cfg->>'timezone', 'America/Sao_Paulo'))::date = d) then
      raise exception 'Transfira ou cancele primeiro as reservas deste dia.';
    end if;$t$,
    $r$    if payload->>'decision' = 'closed' then
      select count(*) into conflicts
      from kroner_private.appointments
      where shop = me.shop and professional = me.id and status = 'booked'
        and (starts at time zone coalesce(shoprow.cfg->>'timezone', 'America/Sao_Paulo'))::date = d;
      if conflicts > 0 and not coalesce((payload->>'confirm_conflicts')::boolean, false) then
        return jsonb_build_object('ok', false, 'needsConfirmation', true, 'conflicts', conflicts);
      end if;
    end if;$r$
  );

  fn_body := replace(fn_body,
    $t$    if conflicts > 0 then
      raise exception 'Existem % agendamento(s) confirmado(s) nesse período. Transfira ou cancele antes de confirmar a folga/férias.', conflicts;
    end if;$t$,
    $r$    if conflicts > 0 and not coalesce((payload->>'confirm_conflicts')::boolean, false) then
      return jsonb_build_object('ok', false, 'needsConfirmation', true, 'conflicts', conflicts);
    end if;$r$
  );

  fn_body := replace(fn_body,
    $t$return jsonb_build_object('ok', true, 'id', vac_id);$t$,
    $r$return jsonb_build_object('ok', true, 'id', vac_id, 'conflicts', coalesce(conflicts, 0));$r$
  );

  if position('needsConfirmation' in fn_body) = 0 then
    raise exception 'kroner_team vacation/holiday confirmation patch failed';
  end if;

  execute 'create or replace function public.kroner_team(action text, payload jsonb default ''{}'') returns jsonb language plpgsql security definer set search_path = '''' as $fn$' || fn_body || '$fn$';
end
$patch$;
revoke all on function public.kroner_team(text, jsonb) from public, anon;
grant execute on function public.kroner_team(text, jsonb) to authenticated;

-- 12. Extend public.kroner_platform_admin with Partner Program Management & Analytics
do $patch$
declare
  fn_body text;
begin
  select p.prosrc into fn_body
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'kroner_platform_admin';

  if fn_body is null then
    raise exception 'public.kroner_platform_admin not found';
  end if;

  fn_body := replace(fn_body, E'\r\n', E'\n');

  if position('partners_overview' in fn_body) = 0 then
    fn_body := replace(fn_body,
      $t$  if action <> 'overview' then
    raise exception 'Operação administrativa inválida.';
  end if;$t$,
      $r$  if action = 'partner_create' then
    declare
      p_name text := left(trim(coalesce(payload->>'name', '')), 100);
      p_email text := lower(trim(coalesce(payload->>'email', '')));
      p_phone text := left(trim(coalesce(payload->>'phone', '')), 30);
      p_code text := lower(regexp_replace(trim(coalesce(payload->>'code', '')), '[^a-z0-9_-]', '', 'g'));
      p_from date := coalesce(nullif(payload->>'valid_from', '')::date, (now() at time zone 'America/Sao_Paulo')::date);
      p_until timestamptz := (p_from::timestamp at time zone 'America/Sao_Paulo') + interval '12 months';
      p_notes text := left(trim(coalesce(payload->>'notes', '')), 300);
      new_id uuid;
    begin
      if length(p_name) < 2 or p_email !~ '^[^ @]+@[^ @]+\.[^ @]+$' then
        raise exception 'Informe nome e e-mail válido do parceiro.';
      end if;
      if p_code = '' then
        p_code := lower(regexp_replace(split_part(p_name, ' ', 1), '[^a-z0-9]', '', 'g')) || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4);
      end if;
      insert into kroner_private.partners(name, email, phone, code, valid_from, valid_until, notes)
      values (p_name, p_email, p_phone, p_code, p_from, p_until, p_notes)
      returning id into new_id;
      insert into kroner_private.audit(actor, action, record_id) values(uid, 'partner_create', new_id);
      return jsonb_build_object('ok', true, 'id', new_id, 'code', p_code);
    end;
  elsif action = 'partner_toggle' then
    declare
      p_id uuid := (payload->>'id')::uuid;
      next_active boolean := coalesce((payload->>'active')::boolean, true);
    begin
      update kroner_private.partners set active = next_active, updated_at = now() where id = p_id;
      insert into kroner_private.audit(actor, action, record_id) values(uid, 'partner_toggle', p_id);
      return jsonb_build_object('ok', true);
    end;
  elsif action = 'partner_renew' then
    declare
      p_id uuid := (payload->>'id')::uuid;
      p_pass text := trim(coalesce(payload->>'password', ''));
      new_until timestamptz;
    begin
      if p_pass <> '87654321' then
        raise exception 'Senha executável incorreta para renovar parceria.';
      end if;
      update kroner_private.partners
      set valid_until = greatest(valid_until, now()) + interval '12 months',
          active = true,
          updated_at = now()
      where id = p_id
      returning valid_until into new_until;
      if new_until is null then raise exception 'Parceiro não encontrado.'; end if;
      insert into kroner_private.audit(actor, action, record_id) values(uid, 'partner_renew_12m', p_id);
      return jsonb_build_object('ok', true, 'validUntil', new_until);
    end;
  elsif action = 'partner_mark_paid' then
    declare
      p_id uuid := (payload->>'id')::uuid;
      p_note text := left(trim(coalesce(payload->>'note', 'Repasse semestral efetuado')), 200);
      updated_rows int;
    begin
      update kroner_private.partner_commissions
      set status = 'paid', paid_at = now(), payout_note = p_note
      where partner = p_id and status = 'pending';
      get diagnostics updated_rows = row_count;
      insert into kroner_private.audit(actor, action, record_id) values(uid, 'partner_mark_paid', p_id);
      return jsonb_build_object('ok', true, 'paidCount', updated_rows);
    end;
  elsif action = 'partners_overview' then
    return (
      select jsonb_build_object(
        'totals', jsonb_build_object(
          'totalPartners', (select count(*)::int from kroner_private.partners),
          'activeLinks', (select count(*)::int from kroner_private.partners where active and now() between (valid_from::timestamp at time zone 'America/Sao_Paulo') and valid_until),
          'totalClicks', coalesce((select sum(link_clicks)::int from kroner_private.partners), 0),
          'totalReferrals', (select count(*)::int from kroner_private.partner_referrals),
          'payingReferrals', (select count(*)::int from kroner_private.partner_referrals pr join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where sub.status = 'active' and sub.current_period_end > now() - interval '3 days'),
          'trialingReferrals', (select count(*)::int from kroner_private.partner_referrals pr join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where sub.status = 'trialing' and sub.current_period_end > now()),
          'churnedReferrals', (select count(*)::int from kroner_private.partner_referrals pr join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where pr.was_churned and sub.status in ('canceled', 'refunded', 'disputed', 'unpaid')),
          'returnedReferrals', (select count(*)::int from kroner_private.partner_referrals where returned_after_churn),
          'totalRevenueCents', coalesce((select sum(gross_amount_cents)::bigint from kroner_private.partner_commissions where status <> 'voided'), 0),
          'totalPendingCents', coalesce((select sum(commission_cents)::bigint from kroner_private.partner_commissions where status = 'pending'), 0),
          'totalPaidCents', coalesce((select sum(commission_cents)::bigint from kroner_private.partner_commissions where status = 'paid'), 0),
          'nextPayoutDate', kroner_private.partner_payout_due_date(now())
        ),
        'partners', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', pt.id,
              'name', pt.name,
              'email', pt.email,
              'phone', pt.phone,
              'code', pt.code,
              'validFrom', pt.valid_from,
              'validUntil', pt.valid_until,
              'active', pt.active,
              'linkValidNow', (pt.active and now() >= (pt.valid_from::timestamp at time zone 'America/Sao_Paulo') and now() <= pt.valid_until),
              'linkClicks', pt.link_clicks,
              'notes', pt.notes,
              'signups', (select count(*)::int from kroner_private.partner_referrals pr where pr.partner = pt.id),
              'trials', (select count(*)::int from kroner_private.partner_referrals pr join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where pr.partner = pt.id and sub.status = 'trialing' and sub.current_period_end > now()),
              'paying', (select count(*)::int from kroner_private.partner_referrals pr join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where pr.partner = pt.id and sub.status = 'active' and sub.current_period_end > now() - interval '3 days'),
              'churned', (select count(*)::int from kroner_private.partner_referrals pr join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where pr.partner = pt.id and pr.was_churned and sub.status in ('canceled', 'refunded', 'disputed', 'unpaid')),
              'returned', (select count(*)::int from kroner_private.partner_referrals pr where pr.partner = pt.id and pr.returned_after_churn),
              'revenueGeneratedCents', coalesce((select sum(pc.gross_amount_cents)::bigint from kroner_private.partner_commissions pc where pc.partner = pt.id and pc.status <> 'voided'), 0),
              'pendingCents', coalesce((select sum(pc.commission_cents)::bigint from kroner_private.partner_commissions pc where pc.partner = pt.id and pc.status = 'pending'), 0),
              'paidCents', coalesce((select sum(pc.commission_cents)::bigint from kroner_private.partner_commissions pc where pc.partner = pt.id and pc.status = 'paid'), 0)
            ) order by pt.created_at desc
          )
          from kroner_private.partners pt
        ), '[]'::jsonb)
      )
    );
  elsif action <> 'overview' then
    raise exception 'Operação administrativa inválida.';
  end if;$r$
    );
  end if;

  if position('partners_overview' in fn_body) = 0 then
    raise exception 'kroner_platform_admin partners patch failed';
  end if;

  execute 'create or replace function public.kroner_platform_admin(action text default ''overview'', payload jsonb default ''{}'') returns jsonb language plpgsql security definer set search_path = '''' as $fn$' || fn_body || '$fn$';
end
$patch$;
revoke all on function public.kroner_platform_admin(text, jsonb) from public, anon;
grant execute on function public.kroner_platform_admin(text, jsonb) to authenticated;
