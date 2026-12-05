-- Kronner Partner Custom Commission %, CAC Evolution Analytics, Lifetime Partner Access,
-- and Stripe Churn / Refund / Card-Error Reason Tracking
-- Idempotent: safe to run repeatedly in Supabase SQL Editor.

-- 1. Configurable commission percentage per partner (default 15.00%)
alter table kroner_private.partners
  add column if not exists commission_pct numeric(5,2) not null default 15.00
    check (commission_pct >= 0 and commission_pct <= 100);

alter table kroner_private.partner_commissions
  add column if not exists commission_pct numeric(5,2) not null default 15.00;

-- 2. Stripe Billing & Churn Events Table (strictly private, RLS enabled, service_role RPC write only)
create table if not exists kroner_private.billing_events (
  id bigserial primary key,
  shop uuid references kroner_private.shops(id) on delete set null,
  stripe_customer_id text,
  stripe_event_id text not null unique,
  event_kind text not null check (event_kind in ('invoice_paid', 'payment_failed', 'subscription_canceled', 'refund', 'dispute')),
  reason_code text not null default '',
  reason_label text not null default '',
  amount_cents integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists billing_events_kind_created_idx
  on kroner_private.billing_events (event_kind, created_at desc);
alter table kroner_private.billing_events enable row level security;
revoke all on kroner_private.billing_events from public, anon, authenticated;

-- 3. Service-role RPC to record Stripe billing / churn / refund / card-error events
create or replace function public.kroner_record_billing_event(
  p_stripe_event_id text,
  p_event_kind text,
  p_stripe_customer_id text default null,
  p_shop_id uuid default null,
  p_reason_code text default '',
  p_reason_label text default '',
  p_amount_cents integer default 0,
  p_occurred_at timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop uuid := p_shop_id;
  v_inserted bigint;
begin
  if nullif(trim(coalesce(p_stripe_event_id, '')), '') is null
     or p_event_kind not in ('invoice_paid', 'payment_failed', 'subscription_canceled', 'refund', 'dispute') then
    return '{"recorded":false}'::jsonb;
  end if;

  if v_shop is null and nullif(trim(coalesce(p_stripe_customer_id, '')), '') is not null then
    select sub.shop into v_shop
    from kroner_private.shop_subscriptions sub
    where sub.stripe_customer_id = p_stripe_customer_id
    limit 1;
  end if;

  insert into kroner_private.billing_events (
    shop, stripe_customer_id, stripe_event_id, event_kind,
    reason_code, reason_label, amount_cents, created_at
  )
  values (
    v_shop,
    nullif(trim(coalesce(p_stripe_customer_id, '')), ''),
    trim(p_stripe_event_id),
    p_event_kind,
    left(trim(coalesce(p_reason_code, '')), 80),
    left(trim(coalesce(p_reason_label, '')), 240),
    greatest(0, coalesce(p_amount_cents, 0)),
    coalesce(p_occurred_at, now())
  )
  on conflict (stripe_event_id) do nothing
  returning id into v_inserted;

  return jsonb_build_object('recorded', v_inserted is not null);
end;
$$;
revoke all on function public.kroner_record_billing_event(text, text, text, uuid, text, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.kroner_record_billing_event(text, text, text, uuid, text, text, integer, timestamptz) to service_role;

-- 4. Update commission recording to use the partner's configured commission_pct
-- Note: Existing referrals continue generating commissions up to 12 paid invoices even if the partner's link valid_until expired.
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
  v_pct numeric(5,2);
  v_bps int;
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

  select coalesce(pt.commission_pct, 15.00) into v_pct
  from kroner_private.partners pt
  where pt.id = v_ref.partner;

  v_pct := coalesce(v_pct, 15.00);
  v_bps := round(v_pct * 100)::int;
  v_next_num := v_ref.payments_credited + 1;
  v_comm := round(p_amount_paid_cents * (v_pct / 100.0))::int;
  v_due := kroner_private.partner_payout_due_date(coalesce(p_paid_at, now()));

  insert into kroner_private.partner_commissions (
    partner, shop, stripe_invoice_id, payment_number,
    gross_amount_cents, commission_bps, commission_pct, commission_cents, seat_count,
    status, earned_at, payout_due_date
  )
  values (
    v_ref.partner, v_shop, p_stripe_invoice_id, v_next_num,
    p_amount_paid_cents, v_bps, v_pct, v_comm, greatest(1, coalesce(p_seat_limit, 1)),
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

  return jsonb_build_object('recorded', true, 'paymentNumber', v_next_num, 'commissionPct', v_pct, 'commissionCents', v_comm);
end;
$$;
revoke all on function public.kroner_record_partner_commission(text, text, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.kroner_record_partner_commission(text, text, integer, integer, timestamptz) to service_role;

-- 5. Update Partner Self-Service Dashboard to include commissionPct & lifetime access clarity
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
      'commissionPct', pc.commission_pct,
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
      'commissionPct', pt.commission_pct,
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

-- 6. Extend public.kroner_platform_admin with:
--    - commission_pct in partner_create + partner_update_commission
--    - CAC evolution & post-12m retention metrics in partners_overview
--    - churnAndBilling breakdown (cancellation reasons, card errors, refund rate, disputes) in overview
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

  -- A) Upgrade partner_create to accept commission_pct
  fn_body := regexp_replace(
    fn_body,
    'p_notes text := left\(trim\(coalesce\(payload->>''notes'', ''''\)\), 300\);',
    'p_notes text := left(trim(coalesce(payload->>''notes'', '''')), 300);' || chr(10) ||
    '      p_pct numeric(5,2) := coalesce(nullif(payload->>''commission_pct'', '''')::numeric, 15.00);'
  );

  fn_body := regexp_replace(
    fn_body,
    'if length\(p_name\) < 2 or p_email !~ ''\^\[\^ @\]\+@\[\^ @\]\+\\\.\[\^ @\]\+\$'' then\s+raise exception ''Informe nome e e-mail válido do parceiro\.'';\s+end if;',
    'if length(p_name) < 2 or p_email !~ ''^[^ @]+@[^ @]+\.[^ @]+$'' then' || chr(10) ||
    '        raise exception ''Informe nome e e-mail válido do parceiro.'';' || chr(10) ||
    '      end if;' || chr(10) ||
    '      if p_pct < 0 or p_pct > 100 then' || chr(10) ||
    '        raise exception ''Informe uma comissão válida entre 0% e 100%.'';' || chr(10) ||
    '      end if;'
  );

  fn_body := regexp_replace(
    fn_body,
    'insert into kroner_private\.partners\(name, email, phone, code, valid_from, valid_until, notes\)\s+values \(p_name, p_email, p_phone, p_code, p_from, p_until, p_notes\)',
    'insert into kroner_private.partners(name, email, phone, code, commission_pct, valid_from, valid_until, notes)' || chr(10) ||
    '      values (p_name, p_email, p_phone, p_code, p_pct, p_from, p_until, p_notes)'
  );

  -- B) Add partner_update_commission action right before partner_renew
  if position('partner_update_commission' in fn_body) = 0 then
    fn_body := replace(
      fn_body,
      'elsif action = ''partner_renew'' then',
      'elsif action = ''partner_update_commission'' then' || chr(10) ||
      '    declare' || chr(10) ||
      '      p_id uuid := (payload->>''id'')::uuid;' || chr(10) ||
      '      p_pct numeric(5,2) := (payload->>''commission_pct'')::numeric;' || chr(10) ||
      '    begin' || chr(10) ||
      '      if p_pct is null or p_pct < 0 or p_pct > 100 then' || chr(10) ||
      '        raise exception ''Informe uma comissão válida entre 0% e 100%.'';' || chr(10) ||
      '      end if;' || chr(10) ||
      '      update kroner_private.partners set commission_pct = p_pct, updated_at = now() where id = p_id;' || chr(10) ||
      '      if not found then raise exception ''Parceiro não encontrado.''; end if;' || chr(10) ||
      '      insert into kroner_private.audit(actor, action, record_id) values(uid, ''partner_update_commission'', p_id);' || chr(10) ||
      '      return jsonb_build_object(''ok'', true, ''commissionPct'', p_pct);' || chr(10) ||
      '    end;' || chr(10) ||
      '  elsif action = ''partner_renew'' then'
    );
  end if;

  -- C) Upgrade partners_overview totals & per-partner payload with CAC & commissionPct
  fn_body := regexp_replace(
    fn_body,
    '''nextPayoutDate'', kroner_private\.partner_payout_due_date\(now\(\)\)\s+\)',
    '''nextPayoutDate'', kroner_private.partner_payout_due_date(now()),' || chr(10) ||
    '          ''platformMrrCents'', coalesce((select sum(9990 + greatest(0, sub.seat_limit - 1) * 3590)::bigint from kroner_private.shop_subscriptions sub join kroner_private.shops sh on sh.id = sub.shop where sh.owner <> uid and sh.owner_partner is null and sub.status = ''active'' and sub.current_period_end > now() - interval ''3 days''), 0),' || chr(10) ||
    '          ''totalPlatformPayingShops'', (select count(*)::int from kroner_private.shop_subscriptions sub join kroner_private.shops sh on sh.id = sub.shop where sh.owner <> uid and sh.owner_partner is null and sub.status = ''active'' and sub.current_period_end > now() - interval ''3 days''),' || chr(10) ||
    '          ''activePartnerCommissionMonthlyCents'', coalesce((select sum(round((9990 + greatest(0, sub.seat_limit - 1) * 3590) * (pt.commission_pct / 100.0)))::bigint from kroner_private.partner_referrals pr join kroner_private.partners pt on pt.id = pr.partner join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where sub.status = ''active'' and sub.current_period_end > now() - interval ''3 days'' and pr.payments_credited < 12), 0),' || chr(10) ||
    '          ''within12mPayingShops'', (select count(*)::int from kroner_private.partner_referrals pr join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where sub.status = ''active'' and sub.current_period_end > now() - interval ''3 days'' and pr.payments_credited < 12),' || chr(10) ||
    '          ''post12mRetainedShops'', (select count(*)::int from kroner_private.partner_referrals pr join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where sub.status = ''active'' and sub.current_period_end > now() - interval ''3 days'' and pr.payments_credited >= 12)' || chr(10) ||
    '        )'
  );

  fn_body := regexp_replace(
    fn_body,
    '''code'', pt\.code,\s+''validFrom'', pt\.valid_from,',
    '''code'', pt.code,' || chr(10) ||
    '              ''commissionPct'', pt.commission_pct,' || chr(10) ||
    '              ''validFrom'', pt.valid_from,'
  );

  fn_body := regexp_replace(
    fn_body,
    '''paidCents'', coalesce\(\(select sum\(pc\.commission_cents\)::bigint from kroner_private\.partner_commissions pc where pc\.partner = pt\.id and pc\.status = ''paid''\), 0\)\s+\)',
    '''paidCents'', coalesce((select sum(pc.commission_cents)::bigint from kroner_private.partner_commissions pc where pc.partner = pt.id and pc.status = ''paid''), 0),' || chr(10) ||
    '              ''post12m'', (select count(*)::int from kroner_private.partner_referrals pr join kroner_private.shop_subscriptions sub on sub.shop = pr.shop where pr.partner = pt.id and sub.status = ''active'' and sub.current_period_end > now() - interval ''3 days'' and pr.payments_credited >= 12)' || chr(10) ||
    '            )'
  );

  -- D) Add churnAndBilling to overview return payload
  if position('churnAndBilling' in fn_body) = 0 then
    fn_body := regexp_replace(
      fn_body,
      '''health'', jsonb_build_object\(',
      '''churnAndBilling'', jsonb_build_object(' || chr(10) ||
      '      ''totalPaidInvoices'', (select count(*)::int from kroner_private.billing_events where event_kind = ''invoice_paid''),' || chr(10) ||
      '      ''totalPaidCents'', coalesce((select sum(amount_cents)::bigint from kroner_private.billing_events where event_kind = ''invoice_paid''), 0),' || chr(10) ||
      '      ''totalFailedPayments'', (select count(*)::int from kroner_private.billing_events where event_kind = ''payment_failed''),' || chr(10) ||
      '      ''totalRefunds'', (select count(*)::int from kroner_private.billing_events where event_kind = ''refund''),' || chr(10) ||
      '      ''totalRefundedCents'', coalesce((select sum(amount_cents)::bigint from kroner_private.billing_events where event_kind = ''refund''), 0),' || chr(10) ||
      '      ''totalDisputes'', (select count(*)::int from kroner_private.billing_events where event_kind = ''dispute''),' || chr(10) ||
      '      ''totalCancellations'', (select count(*)::int from kroner_private.billing_events where event_kind = ''subscription_canceled''),' || chr(10) ||
      '      ''refundRatePct'', case when (select count(*) from kroner_private.billing_events where event_kind = ''invoice_paid'') > 0 then round(((select count(*) from kroner_private.billing_events where event_kind = ''refund'')::numeric / (select count(*) from kroner_private.billing_events where event_kind = ''invoice_paid'')::numeric) * 100, 1) else 0 end,' || chr(10) ||
      '      ''churnReasons'', coalesce((select jsonb_agg(jsonb_build_object(''code'', r.code, ''label'', r.label, ''count'', r.cnt) order by r.cnt desc) from (select coalesce(nullif(reason_code, ''''), event_kind) as code, max(coalesce(nullif(reason_label, ''''), event_kind)) as label, count(*)::int as cnt from kroner_private.billing_events where event_kind <> ''invoice_paid'' group by 1) r), ''[]''::jsonb),' || chr(10) ||
      '      ''recentEvents'', coalesce((select jsonb_agg(jsonb_build_object(''id'', e.id, ''shopName'', coalesce(sh.name, ''Barbearia removida''), ''eventKind'', e.event_kind, ''reasonCode'', e.reason_code, ''reasonLabel'', e.reason_label, ''amountCents'', e.amount_cents, ''createdAt'', e.created_at) order by e.created_at desc) from (select * from kroner_private.billing_events order by created_at desc limit 25) e left join kroner_private.shops sh on sh.id = e.shop), ''[]''::jsonb)' || chr(10) ||
      '    ),' || chr(10) ||
      '    ''health'', jsonb_build_object('
    );
  end if;

  if position('partner_update_commission' in fn_body) = 0 or position('churnAndBilling' in fn_body) = 0 then
    raise exception 'kroner_platform_admin CAC & churn patch failed';
  end if;

  execute 'create or replace function public.kroner_platform_admin(action text default ''overview'', payload jsonb default ''{}'') returns jsonb language plpgsql security definer set search_path = '''' as $fn$' || fn_body || '$fn$';
end
$patch$;
revoke all on function public.kroner_platform_admin(text, jsonb) from public, anon;
grant execute on function public.kroner_platform_admin(text, jsonb) to authenticated;
