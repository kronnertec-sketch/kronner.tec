-- Kronner Launch Update:
--   1. Change free trial from 15 days to 30 days (and extend active non-Stripe trials created < 30d ago)
--   2. Include `is_registered` boolean on workspace client projections so manual-only clients stay hidden
--      from general client lists and only surface in Pending/Overdue receivables and reports
--   3. Track public booking link activity & barber share actions (`kroner_private.link_metrics`)
--   4. Track subscription lifecycle dates (`trial_started_at`, `paid_started_at`, `ended_at`) via trigger
--   5. Exclusive Founder Platform Console RPC (`public.kroner_platform_admin`) strictly gated to
--      Clerk-verified `kronner.tec@gmail.com` (`kroner_private.is_platform_admin()`), blocking shop creation
--      and billing for the founder account.
-- Idempotent: safe to run repeatedly in Supabase SQL Editor.

-- 1. Platform Admin Identity Helper (production Clerk issuer + verified kronner.tec@gmail.com)
create or replace function kroner_private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    kroner_private.current_user_id() is not null
    and lower(trim(coalesce(auth.jwt()->>'email', ''))) = 'kronner.tec@gmail.com'
    and lower(trim(coalesce(auth.jwt()->>'email_verified', ''))) = 'true';
$$;
revoke all on function kroner_private.is_platform_admin() from public, anon, authenticated;

-- 2. Subscription lifecycle timestamps + automatic maintenance trigger
alter table kroner_private.shop_subscriptions
  add column if not exists trial_started_at timestamptz,
  add column if not exists paid_started_at timestamptz,
  add column if not exists ended_at timestamptz;

update kroner_private.shop_subscriptions sub
set trial_started_at = coalesce(sub.trial_started_at, sh.created_at, now())
from kroner_private.shops sh
where sh.id = sub.shop
  and sub.trial_started_at is null;

update kroner_private.shop_subscriptions sub
set paid_started_at = coalesce(sub.paid_started_at, sub.updated_at, sh.created_at, now())
from kroner_private.shops sh
where sh.id = sub.shop
  and sub.status = 'active'
  and sub.paid_started_at is null;

update kroner_private.shop_subscriptions sub
set ended_at = coalesce(sub.ended_at, sub.updated_at, now())
where sub.status in ('canceled', 'refunded', 'disputed', 'unpaid')
  and sub.ended_at is null;

-- Extend existing cardless trialing shops created within the last 30 days to full 30-day trial
update kroner_private.shop_subscriptions sub
set current_period_end = greatest(sub.current_period_end, sh.created_at + interval '30 days'),
    updated_at = now()
from kroner_private.shops sh
where sub.shop = sh.id
  and sub.status = 'trialing'
  and sub.stripe_subscription_id is null
  and sh.created_at + interval '30 days' > now();

create or replace function kroner_private.sync_subscription_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.trial_started_at is null then
    new.trial_started_at := coalesce(new.updated_at, now());
  end if;

  if new.status = 'active' and new.paid_started_at is null then
    new.paid_started_at := now();
  end if;

  if new.status in ('active', 'trialing') then
    new.ended_at := null;
  elsif new.status in ('canceled', 'refunded', 'disputed', 'unpaid') then
    if tg_op = 'INSERT' or old.status is distinct from new.status or new.ended_at is null then
      new.ended_at := coalesce(new.ended_at, now());
    end if;
  end if;

  return new;
end;
$$;
revoke all on function kroner_private.sync_subscription_lifecycle() from public, anon, authenticated;

drop trigger if exists trg_sync_subscription_lifecycle on kroner_private.shop_subscriptions;
create trigger trg_sync_subscription_lifecycle
  before insert or update on kroner_private.shop_subscriptions
  for each row
  execute function kroner_private.sync_subscription_lifecycle();

-- 3. Public booking link & barber sharing telemetry table
create table if not exists kroner_private.link_metrics (
  shop uuid not null references kroner_private.shops(id) on delete cascade,
  day date not null default current_date,
  public_views integer not null default 0 check (public_views >= 0),
  slot_checks integer not null default 0 check (slot_checks >= 0),
  share_copies integer not null default 0 check (share_copies >= 0),
  last_view_at timestamptz,
  last_share_at timestamptz,
  primary key (shop, day)
);
alter table kroner_private.link_metrics enable row level security;
revoke all on kroner_private.link_metrics from public, anon, authenticated;

-- 4. Update public.kroner_billing_context() so founder admin is never billed or sent to Stripe
create or replace function public.kroner_billing_context()
returns jsonb language sql volatile security definer set search_path = '' as $$
  select jsonb_build_object(
    'shop', s.id,
    'stripeCustomerId', sub.stripe_customer_id,
    'status', sub.status,
    'localSubStatus', sub.status,
    'localTrialEnd', sub.current_period_end,
    'seatLimit', sub.seat_limit,
    'phoneRecorded', coalesce(s.cfg->>'phone', '') ~ '^\+55[1-9][0-9][0-9]{8,9}$',
    'phoneTrialClaimed', exists (
      select 1
      from kroner_private.trial_claims tc
      where tc.phone = s.cfg->>'phone'
        and tc.first_shop <> s.id
    ),
    'extraChairs', greatest(0, (
      select count(*)::int - 1
      from kroner_private.professionals p
      where p.shop = s.id
        and (p.status = 'active' or (p.status = 'invited' and p.expires > now()))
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

-- 5. Update kroner_private.api: 30-day trial, founder admin workspace guard, is_registered flag, and link metrics
create or replace function kroner_private.api(action text, payload jsonb)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
<<ctx>>
declare
  actor_seat kroner_private.professionals;
  chair uuid;
  chair_role text;
  uid uuid := kroner_private.current_user_id();
  s kroner_private.shops;
  sid uuid; cid uuid; rid uuid; aid uuid; ch uuid;
  pr kroner_private.products;
  apt kroner_private.appointments;
  c kroner_private.charges;
  m kroner_private.memberships;
  r record;
  cfg jsonb; sv uuid[]; slots jsonb; slot jsonb;
  day date; dd date; period text; dur int; amount int; paid int; qty int; bps int; fee int;
  method text; result jsonb; w jsonb; op uuid; exists_result jsonb; month date; until_day date;
  upcoming_count int; recent_books int; active_profs int; shop_day date;
begin
  if octet_length(payload::text) > 65536 then raise exception 'Solicitação muito grande.'; end if;

  if action in ('public', 'slots') then
    select * into s from kroner_private.shops where slug = payload->>'slug' and active;
    if s.id is null then raise exception 'Barbearia indisponível ou link inválido.'; end if;

    select count(*) into active_profs from kroner_private.professionals where shop = s.id and status = 'active';

    select id, role into chair, chair_role
    from kroner_private.professionals
    where shop = s.id and status = 'active'
      and (case when coalesce(nullif(payload->>'professional', ''), 'auto') = 'auto' or active_profs <= 1 then role = 'owner' else id = (payload->>'professional')::uuid end);
    if chair is null and active_profs = 1 then
      select id, role into chair, chair_role from kroner_private.professionals where shop = s.id and status = 'active' limit 1;
    end if;
    if chair is null then raise exception 'Este profissional está indisponível. Acesse o link geral da barbearia.'; end if;

    shop_day := (now() at time zone coalesce(nullif(s.cfg->>'timezone', ''), 'America/Sao_Paulo'))::date;
    insert into kroner_private.link_metrics(shop, day, public_views, slot_checks, last_view_at)
    values (
      s.id,
      shop_day,
      case when action = 'public' then 1 else 0 end,
      case when action = 'slots' then 1 else 0 end,
      case when action = 'public' then now() else null end
    )
    on conflict on constraint link_metrics_pkey do update set
      public_views = kroner_private.link_metrics.public_views + excluded.public_views,
      slot_checks = kroner_private.link_metrics.slot_checks + excluded.slot_checks,
      last_view_at = coalesce(excluded.last_view_at, kroner_private.link_metrics.last_view_at);

    if action = 'public' then
      return jsonb_build_object(
        'id', s.id,
        'slug', s.slug,
        'name', s.name,
        'professionals', coalesce((
          select jsonb_agg(
            jsonb_build_object(
              'id', p.id,
              'name', case when p.role = 'owner' then coalesce(nullif(s.cfg->>'professional', ''), p.name) else p.name end,
              'owner', p.role = 'owner'
            ) order by (p.role = 'owner') desc, p.name
          )
          from kroner_private.professionals p
          where p.shop = s.id and p.status = 'active'
        ), '[]'),
        'professional', chair,
        'cfg', jsonb_build_object(
          'address', s.cfg->'address',
          'timezone', s.cfg->'timezone',
          'week', coalesce((select coalesce(p.preferences->'week', s.cfg->'week') from kroner_private.professionals p where p.id = chair), s.cfg->'week'),
          'maxDays', s.cfg->'maxDays',
          'grid', s.cfg->'grid',
          'notice', s.cfg->'notice',
          'cancelMinutes', s.cfg->'cancelMinutes',
          'city', s.cfg->'city',
          'state', s.cfg->'state',
          'professional', s.cfg->'professional',
          'holidayDecisions', s.cfg->'holidayDecisions'
        ),
        'services', coalesce((
          select jsonb_agg(
            to_jsonb(v) || jsonb_build_object('duration', coalesce((p.preferences->'durations'->>v.id::text)::int, v.duration))
          )
          from kroner_private.services v
          join kroner_private.professionals p on p.id = chair
          where v.shop = s.id and v.active
            and (coalesce(payload->>'professional', 'auto') = 'auto' or not (coalesce(p.preferences->'disabledServices', '[]') ? v.id::text))
        ), '[]')
      );
    end if;

    select array_agg(value::uuid) into sv from jsonb_array_elements_text(payload->'services');
    if coalesce(payload->>'professional', 'auto') = 'auto' then
      return coalesce((
        select jsonb_agg(item order by item->>'start')
        from (
          select distinct on (v->>'start')
            v || jsonb_build_object(
              'professional', p.id,
              'professionalName', case when p.role = 'owner' then coalesce(nullif(s.cfg->>'professional', ''), p.name) else p.name end
            ) as item
          from kroner_private.professionals p
          cross join lateral jsonb_array_elements(kroner_private.chair_slots(s.id, p.id, sv, (payload->>'day')::date, payload->>'period', false)) v
          where p.shop = s.id and p.status = 'active'
          order by v->>'start', (p.role = 'owner') desc, p.id
        ) options
      ), '[]');
    end if;
    return kroner_private.chair_slots(s.id, chair, sv, (payload->>'day')::date, payload->>'period', false);
  end if;

  if uid is null then raise exception 'Entre na sua conta para continuar.'; end if;

  if action = 'workspace' and kroner_private.is_platform_admin() then
    return jsonb_build_object('admin', true, 'email', 'kronner.tec@gmail.com');
  end if;

  if action = 'create_shop' and kroner_private.is_platform_admin() then
    raise exception 'Esta conta é exclusiva para administração da plataforma.';
  end if;

  if action = 'my_appointments' then
    return coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'starts', a.starts, 'ends', a.ends, 'services', a.services, 'price', a.price, 'status', a.status, 'shop_name', x.name, 'slug', x.slug, 'timezone', x.cfg->>'timezone'))
      from kroner_private.appointments a
      join kroner_private.clients cl on cl.id = a.client
      join kroner_private.shops x on x.id = a.shop
      where cl.user_id = uid and a.starts > now() - interval '1 year'
    ), '[]');
  end if;

  if action = 'book' then
    select * into s from kroner_private.shops where slug = payload->>'slug' and active for update;
    if s.id is null then raise exception 'Barbearia indisponível.'; end if;
  else
    select * into actor_seat from kroner_private.professionals where user_id = uid and status = 'active' for share;
    if actor_seat.id is not null then
      select * into s from kroner_private.shops where id = actor_seat.shop for update;
    else
      select * into s from kroner_private.shops where owner = uid for update;
    end if;

    -- Partner has full operational parity with Owner (except billing/subscription handled in /api/assinatura)
    if actor_seat.role = 'partner' and action not in (
      'workspace','settings','service','block','unblock','manual_book','move','cancel','finish','pay',
      'client','charge','product','stock','membership','monthly_generate','monthly_stop',
      'generate_expenses','recurring','cancel_own','share_ping'
    ) then
      raise exception 'Esta operação exige a conta principal.';
    end if;

    -- Employee granular operational permissions
    if actor_seat.role = 'employee' then
      if action not in ('workspace','manual_book','move','cancel','finish','pay','client','cancel_own','membership','monthly_generate','monthly_stop','share_ping') then
        raise exception 'Operação restrita para colaborador.';
      end if;
      if action in ('membership','monthly_generate','monthly_stop') then
        if not coalesce(actor_seat.can_manage_memberships, false) then
          raise exception 'Acesso a mensalistas não autorizado.';
        end if;
        if action in ('monthly_generate','monthly_stop') and not exists(
          select 1 from kroner_private.memberships mm
          where mm.id = (payload->>'id')::uuid and mm.shop = s.id and mm.professional = actor_seat.id
        ) then
          raise exception 'Você só pode gerenciar seus próprios mensalistas.';
        end if;
      end if;
      if action in ('move','cancel','finish') and not exists(
        select 1 from kroner_private.appointments
        where id = (payload->>'id')::uuid and shop = s.id and professional = actor_seat.id
      ) then
        raise exception 'Você só pode alterar os próprios atendimentos.';
      end if;
      if action = 'finish' and payload->>'payment' in ('full', 'partial') and not coalesce(actor_seat.can_register_payment, true) then
        raise exception 'Registro de pagamentos não autorizado para este perfil.';
      end if;
      if action = 'pay' then
        if not coalesce(actor_seat.can_register_payment, true) then
          raise exception 'Registro de pagamentos não autorizado para este perfil.';
        end if;
        if not exists(
          select 1 from kroner_private.charges chg
          left join kroner_private.appointments a on a.id = chg.appointment and a.shop = s.id
          left join kroner_private.memberships mm on mm.id = chg.membership and mm.shop = s.id
          where chg.id = (payload->>'charge')::uuid
            and chg.shop = s.id
            and (
              a.professional = actor_seat.id
              or (coalesce(actor_seat.can_manage_memberships, false) and mm.professional = actor_seat.id)
            )
        ) then
          raise exception 'Recebimento de outro profissional.';
        end if;
      end if;
    end if;
  end if;

  if action = 'create_shop' then
    if exists(select 1 from kroner_private.professionals where user_id = uid and status in ('active', 'inactive') and role <> 'owner') then
      raise exception 'Acesse sua equipe pelo convite.';
    end if;
    insert into kroner_private.shops(owner) values(uid) on conflict(owner) do nothing;
    select * into s from kroner_private.shops where owner = uid;
    if s.id is not null then
      insert into kroner_private.professionals(shop, user_id, name, role, status, finance)
        values(s.id, uid, coalesce(nullif(s.cfg->>'professional', ''), s.name), 'owner', 'active', true)
        on conflict do nothing;
      insert into kroner_private.shop_subscriptions(shop, status, seat_limit, current_period_end, trial_started_at)
        values(s.id, 'trialing', 5, now() + interval '30 days', now())
        on conflict(shop) do nothing;
    end if;
    return '{"ok":true}';
  end if;

  -- Unified adaptive workspace: returns strictly permission-scoped data for employee
  if action = 'workspace' then
    if s.id is null then return '{"onboarding":true}'; end if;
    if actor_seat.id is not null and actor_seat.role = 'employee' then
      return jsonb_build_object(
        'shop', (to_jsonb(s) - 'owner') || case when coalesce(actor_seat.finance, false) then '{}'::jsonb else jsonb_build_object('cfg', s.cfg - 'creditFee' - 'debitFee') end,
        'professionals', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', case when role = 'owner' then coalesce(nullif(s.cfg->>'professional', ''), name) else name end, 'role', role, 'status', status) order by (role = 'owner') desc, name) from kroner_private.professionals where shop = s.id and status = 'active'), '[]'),
        'services', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.services x where shop = s.id and x.active), '[]'),
        'clients', coalesce((select jsonb_agg((to_jsonb(x) - 'user_id') || jsonb_build_object('is_registered', x.user_id is not null)) from kroner_private.clients x where shop = s.id), '[]'),
        'appointments', coalesce((
          select jsonb_agg(
            case
              when coalesce(actor_seat.finance, false) and x.professional = actor_seat.id then to_jsonb(x)
              else (to_jsonb(x) || jsonb_build_object(
                'price', 0,
                'services', coalesce((
                  select jsonb_agg(sv_item - 'price')
                  from jsonb_array_elements(coalesce(x.services, '[]'::jsonb)) sv_item
                ), '[]'::jsonb)
              ))
            end
            order by x.starts
          )
          from kroner_private.appointments x
          where x.shop = s.id
        ), '[]'),
        'charges', case when coalesce(actor_seat.finance, false) then coalesce((
          select jsonb_agg(to_jsonb(chg)) from kroner_private.charges chg
          left join kroner_private.appointments a on a.id = chg.appointment and a.shop = s.id
          left join kroner_private.memberships mm on mm.id = chg.membership and mm.shop = s.id
          where chg.shop = s.id and (a.professional = actor_seat.id or mm.professional = actor_seat.id)
        ), '[]') else '[]'::jsonb end,
        'payments', case when coalesce(actor_seat.finance, false) then coalesce((
          select jsonb_agg(to_jsonb(p)) from kroner_private.payments p
          join kroner_private.charges chg on chg.id = p.charge and chg.shop = s.id
          left join kroner_private.appointments a on a.id = chg.appointment and a.shop = s.id
          left join kroner_private.memberships mm on mm.id = chg.membership and mm.shop = s.id
          where p.shop = s.id and (a.professional = actor_seat.id or mm.professional = actor_seat.id)
        ), '[]') else '[]'::jsonb end,
        'products', '[]'::jsonb,
        'memberships', case when coalesce(actor_seat.can_manage_memberships, false) then coalesce((
          select jsonb_agg(to_jsonb(x)) from kroner_private.memberships x where shop = s.id and professional = actor_seat.id
        ), '[]') else '[]'::jsonb end,
        'blocks', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.blocks x where shop = s.id), '[]'),
        'recurring', '[]'::jsonb,
        'movements', '[]'::jsonb,
        'calendar', coalesce((select jsonb_agg(jsonb_build_object('day', ce.day, 'name', ce.name, 'scope', ce.scope)) from kroner_private.calendar_events ce where ce.shop = s.id and ce.day >= current_date - 1), '[]'),
        'myHolidayDecisions', coalesce(actor_seat.preferences->'holidayDecisions', '{}'::jsonb)
      );
    end if;

    return jsonb_build_object(
      'shop', to_jsonb(s),
      'professionals', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', case when role = 'owner' then coalesce(nullif(s.cfg->>'professional', ''), name) else name end, 'role', role, 'status', status, 'finance', finance, 'commission_enabled', commission_enabled, 'commission_bps', commission_bps, 'can_manage_memberships', can_manage_memberships, 'can_register_payment', can_register_payment, 'can_share_link', can_share_link) order by (role = 'owner') desc, name) from kroner_private.professionals where shop = s.id and status = 'active'), '[]'),
      'services', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.services x where shop = s.id), '[]'),
      'clients', coalesce((select jsonb_agg(to_jsonb(x) || jsonb_build_object('is_registered', x.user_id is not null)) from kroner_private.clients x where shop = s.id), '[]'),
      'appointments', coalesce((select jsonb_agg(to_jsonb(x) order by starts) from kroner_private.appointments x where shop = s.id), '[]'),
      'charges', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.charges x where shop = s.id), '[]'),
      'payments', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.payments x where shop = s.id), '[]'),
      'products', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.products x where shop = s.id), '[]'),
      'memberships', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.memberships x where shop = s.id), '[]'),
      'blocks', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.blocks x where shop = s.id), '[]'),
      'recurring', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.recurring x where shop = s.id), '[]'),
      'movements', coalesce((select jsonb_agg(to_jsonb(x)) from kroner_private.movements x where shop = s.id), '[]'),
      'calendar', coalesce((select jsonb_agg(jsonb_build_object('day', ce.day, 'name', ce.name, 'scope', ce.scope)) from kroner_private.calendar_events ce where ce.shop = s.id and ce.day >= current_date - 1), '[]'),
      'myHolidayDecisions', case when actor_seat.role = 'partner' then coalesce(actor_seat.preferences->'holidayDecisions', '{}'::jsonb) else coalesce(s.cfg->'holidayDecisions', '{}'::jsonb) || coalesce(actor_seat.preferences->'holidayDecisions', '{}'::jsonb) end
    );
  end if;

  if action = 'cancel_own' then
    select a.* into apt from kroner_private.appointments a join kroner_private.clients cl on cl.id = a.client where a.id = (payload->>'id')::uuid and cl.user_id = uid for update of a;
    if apt.id is null then raise exception 'Reserva não encontrada.'; end if;
    select * into s from kroner_private.shops where id = apt.shop;
    if apt.status <> 'booked' or apt.starts < now() + make_interval(mins => coalesce((s.cfg->>'cancelMinutes')::int, 120)) then
      raise exception 'Prazo de cancelamento encerrado. Fale com a barbearia.';
    end if;
    update kroner_private.appointments set status = 'cancelled' where id = apt.id;
    insert into kroner_private.audit(shop, actor, action, record_id) values(apt.shop, uid, 'cancel_own', apt.id);
    return '{"ok":true}';
  end if;

  if s.id is null then raise exception 'Configure sua barbearia primeiro.'; end if;
  sid := s.id;

  if action = 'share_ping' then
    shop_day := (now() at time zone coalesce(nullif(s.cfg->>'timezone', ''), 'America/Sao_Paulo'))::date;
    insert into kroner_private.link_metrics(shop, day, share_copies, last_share_at)
    values (sid, shop_day, 1, now())
    on conflict on constraint link_metrics_pkey do update set
      share_copies = kroner_private.link_metrics.share_copies + 1,
      last_share_at = now();
    return '{"ok":true}';
  end if;

  if action = 'settings' then
    if s.active and not kroner_private.shop_entitled(sid) then
      raise exception 'Assinatura inativa. Regularize para continuar.';
    end if;
    cfg := payload->'cfg';
    if cfg is null or jsonb_typeof(cfg) <> 'object' then raise exception 'Configuração inválida.'; end if;
    if coalesce(length(payload->>'name'), 0) < 2 then raise exception 'Informe o nome da barbearia.'; end if;
    if coalesce(cfg->>'phone', '') !~ '^\+55[1-9][0-9][0-9]{8,9}$' then raise exception 'Informe telefone com DDD.'; end if;
    if not cfg ?& array['phone','timezone','maxDays','grid','grace','notice','cancelMinutes','creditFee','debitFee','week','city','professional','state'] then raise exception 'Configurações essenciais ausentes.'; end if;
    if cfg->>'timezone' not in ('America/Sao_Paulo','America/Manaus','America/Rio_Branco','America/Noronha') then raise exception 'Fuso inválido.'; end if;
    if nullif(cfg->>'maxDays', '') is null or (cfg->>'maxDays')::int not between 1 and 90
       or nullif(cfg->>'grid', '') is null or (cfg->>'grid')::int not between 5 and 60
       or nullif(cfg->>'grace', '') is null or (cfg->>'grace')::int not between 0 and 90
       or nullif(cfg->>'notice', '') is null or (cfg->>'notice')::int < 0
       or nullif(cfg->>'cancelMinutes', '') is null or (cfg->>'cancelMinutes')::int < 0 then raise exception 'Prazos inválidos.'; end if;
    if nullif(cfg->>'creditFee', '') is null or (cfg->>'creditFee')::int not between 0 and 10000
       or nullif(cfg->>'debitFee', '') is null or (cfg->>'debitFee')::int not between 0 and 10000 then raise exception 'Taxa inválida.'; end if;
    if jsonb_typeof(cfg->'week') <> 'array' or jsonb_array_length(cfg->'week') <> 7 then raise exception 'Configure os sete dias.'; end if;
    for w in select value from jsonb_array_elements(cfg->'week') loop
      if coalesce((w->>'enabled')::boolean, false) then
        if nullif(w->>'open', '') is null or nullif(w->>'close', '') is null or (w->>'open')::time >= (w->>'close')::time then raise exception 'Abertura deve ser anterior ao encerramento.'; end if;
        if (nullif(w->>'lunchStart', '') is null) <> (nullif(w->>'lunchEnd', '') is null) then raise exception 'Informe o início e o fim da pausa ou deixe ambos vazios.'; end if;
        if nullif(w->>'lunchStart', '') is not null and ((w->>'lunchStart')::time >= (w->>'lunchEnd')::time or (w->>'lunchStart')::time < (w->>'open')::time or (w->>'lunchEnd')::time > (w->>'close')::time) then raise exception 'Pausa fora do expediente.'; end if;
      end if;
    end loop;
    -- [AUDIT 10] Record first shop to claim this barbershop phone; shop_entitled() denies trialing
    -- to any later shop reusing a claimed phone (race-safe via unique PK + on conflict).
    if coalesce(cfg->>'phone', '') ~ '^\+55[1-9][0-9][0-9]{8,9}$' then
      insert into kroner_private.trial_claims(phone, first_shop)
      values (cfg->>'phone', sid)
      on conflict (phone) do nothing;
    end if;
    if coalesce((payload->>'activate')::boolean, false) then
      if exists (
        select 1 from kroner_private.trial_claims tc
        where tc.phone = cfg->>'phone' and tc.first_shop <> sid
      ) and exists (
        select 1 from kroner_private.shop_subscriptions sub
        where sub.shop = sid and sub.status = 'trialing'
      ) then
        raise exception 'Este telefone já utilizou o período gratuito em outra barbearia. Ative sua assinatura paga para publicar.';
      end if;
      if not kroner_private.shop_entitled(sid) then raise exception 'Ative sua assinatura antes de publicar a barbearia.'; end if;
      if not exists(select 1 from kroner_private.services where shop = sid and active) or not exists(select 1 from jsonb_array_elements(cfg->'week') a where coalesce((a->>'enabled')::boolean, false)) or coalesce(length(trim(cfg->>'city')), 0) < 2 or coalesce(length(trim(cfg->>'professional')), 0) < 2 then
        raise exception 'Preencha serviços, profissional, cidade e expediente.';
      end if;
    end if;
    update kroner_private.shops set name = left(payload->>'name', 100), cfg = ctx.cfg, active = active or coalesce((payload->>'activate')::boolean, false) where id = sid;
    update kroner_private.professionals set name = coalesce(nullif(ctx.cfg->>'professional', ''), left(payload->>'name', 100)) where shop = sid and role = 'owner';
    return '{"ok":true}';
  end if;

  if action = 'service' then
    if s.active and not kroner_private.shop_entitled(sid) then
      raise exception 'Assinatura inativa. Regularize para continuar.';
    end if;
    if nullif(payload->>'id', '') is null then
      insert into kroner_private.services(shop, name, price, duration) values(sid, left(payload->>'name', 100), (payload->>'price')::int, (payload->>'duration')::int);
    else
      update kroner_private.services set name = left(payload->>'name', 100), price = (payload->>'price')::int, duration = (payload->>'duration')::int, active = coalesce((payload->>'active')::boolean, true) where id = (payload->>'id')::uuid and shop = sid;
    end if;
    return '{"ok":true}';
  end if;

  if not s.active then raise exception 'Conclua as configurações obrigatórias.'; end if;
  if not kroner_private.shop_entitled(sid) then raise exception 'Assinatura inativa. Regularize para continuar.'; end if;

  op := nullif(payload->>'request_id', '')::uuid;
  if op is not null and action not in ('book', 'manual_book') then
    select x.result into exists_result from kroner_private.requests x where x.id = op and actor = uid and x.action = api.action;
    if exists_result is not null then return exists_result; end if;
    insert into kroner_private.requests(id, actor, action) values(op, uid, action);
  end if;

  if action = 'client' then
    if coalesce(length(trim(payload->>'name')), 0) < 2 or coalesce(payload->>'phone', '') !~ '^\+55[1-9][0-9][0-9]{8,9}$' then raise exception 'Nome ou telefone inválido.'; end if;
    insert into kroner_private.clients(shop, name, phone) values(sid, left(trim(payload->>'name'), 100), payload->>'phone') returning id into cid;
    result := jsonb_build_object('id', cid);
  elsif action in ('book', 'manual_book', 'move') then
    if action = 'book' then
      if coalesce(length(trim(payload->>'name')), 0) < 2 or coalesce(payload->>'phone', '') !~ '^\+55[1-9][0-9][0-9]{8,9}$' then raise exception 'Nome e telefone com DDD são obrigatórios.'; end if;
      -- Always scope strictly to the caller's own (shop, user_id) client row to prevent phone-based account takeover
      insert into kroner_private.clients(shop, user_id, name, phone)
      values(sid, uid, left(trim(payload->>'name'), 100), payload->>'phone')
      on conflict(shop, user_id) do update
        set name = excluded.name,
            phone = excluded.phone
      returning id into cid;
    elsif action = 'manual_book' and nullif(payload->>'client', '') is null then
      if length(coalesce(payload->>'name', '')) < 2 or coalesce(payload->>'phone', '') !~ '^\+55[1-9][0-9][0-9]{8,9}$' then raise exception 'Informe o nome e o telefone com DDD do cliente.'; end if;
      select id into cid from kroner_private.clients where shop = sid and phone = payload->>'phone' order by (user_id is not null) desc, created_at desc limit 1;
      if cid is null then
        insert into kroner_private.clients(shop, name, phone) values(sid, left(trim(payload->>'name'), 100), payload->>'phone') returning id into cid;
      else
        update kroner_private.clients set name = left(trim(payload->>'name'), 100) where id = cid and user_id is null;
      end if;
    else
      cid := (payload->>'client')::uuid;
      if not exists(select 1 from kroner_private.clients where id = cid and shop = sid) then raise exception 'Cliente inválido.'; end if;
    end if;

    if op is null then raise exception 'Identificador da solicitação obrigatório.'; end if;
    select id into aid from kroner_private.appointments where request_id = op and shop = sid and client = cid;
    if aid is not null then return jsonb_build_object('id', aid); end if;

    if action = 'book' then
      perform pg_advisory_xact_lock(hashtextextended('kroner:book:' || uid::text, 0));
      select count(*) into upcoming_count
      from kroner_private.appointments
      where shop = sid and client = cid and status = 'booked' and starts > now() and membership is null;
      if upcoming_count >= 3 then
        raise exception 'Você já atingiu o limite de 3 agendamentos futuros ativos nesta barbearia.';
      end if;

      select count(*) into recent_books
      from kroner_private.audit au
      where au.actor = uid and au.action = 'book' and au.created_at > now() - interval '24 hours';
      if recent_books >= 10 then
        raise exception 'Limite diário de agendamentos atingido. Tente novamente amanhã.';
      end if;
    end if;

    select array_agg(value::uuid) into sv from jsonb_array_elements_text(payload->'services');
    day := (payload->>'day')::date;
    period := payload->>'period';

    if action = 'move' then
      select * into apt from kroner_private.appointments where id = (payload->>'id')::uuid and shop = sid for update;
      if apt.id is null or apt.status <> 'booked' then raise exception 'Somente reservas abertas podem ser remarcadas.'; end if;
      if cid <> apt.client or (select array_agg(x order by x) from unnest(sv) x) is distinct from (select array_agg((value->>'id')::uuid order by (value->>'id')::uuid) from jsonb_array_elements(apt.services)) then raise exception 'Remarque mantendo o cliente e os serviços originais.'; end if;
      update kroner_private.appointments set status = 'cancelled' where id = apt.id;
    end if;

    -- Employee: manual_book is locked to own chair; move (already validated apt.professional = actor_seat.id) CAN transfer to another active barber!
    if action = 'manual_book' and actor_seat.id is not null and actor_seat.role = 'employee' then
      chair := actor_seat.id;
      slots := kroner_private.chair_slots(sid, chair, sv, day, period, true);
    elsif payload ? 'professional' and coalesce(nullif(payload->>'professional', ''), 'auto') <> 'auto' then
      select id into chair from kroner_private.professionals where id = (payload->>'professional')::uuid and shop = sid and status = 'active';
      if chair is null then raise exception 'Profissional indisponível.'; end if;
      slots := kroner_private.chair_slots(sid, chair, sv, day, period, action <> 'book');
    else
      chair := null;
      slots := kroner_private.available(sid, sv, day, period, action <> 'book');
    end if;

    select value into slot from jsonb_array_elements(slots) where (value->>'start')::timestamptz = (payload->>'start')::timestamptz;
    if slot is null then raise exception 'Horário indisponível. Atualize a agenda e escolha outro.'; end if;

    chair := coalesce(chair, nullif(slot->>'professional', '')::uuid, (select id from kroner_private.professionals where shop = sid and role = 'owner'));
    select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'duration', duration, 'price', price)) into result from kroner_private.services where shop = sid and id = any(sv) and active;

    if action = 'move' then
      update kroner_private.appointments set professional = chair, starts = (slot->>'start')::timestamptz, ends = (slot->>'end')::timestamptz, status = 'booked' where id = apt.id;
      aid := apt.id;
    else
      insert into kroner_private.appointments(shop, professional, client, starts, ends, services, price, request_id) values(sid, chair, cid, (slot->>'start')::timestamptz, (slot->>'end')::timestamptz, result, (slot->>'price')::int, op) returning id into aid;
    end if;
    result := jsonb_build_object('id', aid);
  elsif action = 'cancel' then
    update kroner_private.appointments set status = case when payload->>'status' = 'absent' then 'absent' else 'cancelled' end where id = (payload->>'id')::uuid and shop = sid and status = 'booked';
    result := '{"ok":true}';
  elsif action = 'finish' then
    select * into apt from kroner_private.appointments where id = (payload->>'id')::uuid and shop = sid for update;
    if apt.id is null or apt.status <> 'booked' then raise exception 'Atendimento não está aberto.'; end if;
    if payload->>'payment' = 'monthly' then
      if apt.membership is null then raise exception 'Este atendimento não está vinculado a uma mensalidade.'; end if;
    else
      insert into kroner_private.charges(shop, client, appointment, description, amount, due) values(sid, apt.client, apt.id, 'Atendimento', apt.price, (apt.starts at time zone coalesce(s.cfg->>'timezone', 'America/Sao_Paulo'))::date) returning id into ch;
      if payload->>'payment' in ('full', 'partial') then
        amount := case when payload->>'payment' = 'full' then apt.price else (payload->>'amount')::int end;
        perform kroner_private.api('pay', jsonb_build_object('charge', ch, 'amount', amount, 'method', payload->>'method', 'paid_on', payload->>'paid_on', 'settles_on', payload->>'settles_on', 'request_id', gen_random_uuid()));
      end if;
    end if;
    update kroner_private.appointments set status = 'done' where id = apt.id;
    result := '{"ok":true}';
  elsif action = 'charge' then
    if (payload->>'category' = 'injection' and payload->>'direction' is distinct from 'in')
       or (payload->>'category' in ('withdrawal', 'expense') and payload->>'direction' is distinct from 'out') then
      raise exception 'Aporte é entrada; despesa e retirada são saídas.';
    end if;
    amount := (payload->>'amount')::int;
    if amount is null or amount <= 0 then raise exception 'Valor deve ser positivo.'; end if;
    insert into kroner_private.charges(shop, client, description, amount, direction, category, due)
      values(sid, nullif(payload->>'client', '')::uuid, left(payload->>'description', 200), amount, case when payload->>'direction' = 'out' then 'out' else 'in' end, case when payload->>'category' in ('expense', 'injection', 'withdrawal', 'sale') then payload->>'category' else 'other' end, (payload->>'due')::date) returning id into ch;
    if coalesce((payload->>'paid')::boolean, false) then
      perform kroner_private.api('pay', jsonb_build_object('charge', ch, 'amount', amount, 'method', payload->>'method', 'paid_on', payload->>'due', 'settles_on', payload->>'due', 'request_id', gen_random_uuid()));
    end if;
    result := jsonb_build_object('id', ch);
  elsif action = 'pay' then
    select * into c from kroner_private.charges where id = (payload->>'charge')::uuid and shop = sid for update;
    if c.id is null then raise exception 'Lançamento não encontrado.'; end if;
    select coalesce(sum(p.amount), 0) into paid from kroner_private.payments p where p.charge = c.id;
    amount := (payload->>'amount')::int;
    if amount is null or amount <= 0 or amount > c.amount - paid then raise exception 'Recebimento maior que o saldo ou valor inválido.'; end if;
    method := payload->>'method';
    bps := case when c.direction = 'out' then 0 when method = 'credit' then coalesce((s.cfg->>'creditFee')::int, 0) when method = 'debit' then coalesce((s.cfg->>'debitFee')::int, 0) else 0 end;
    fee := round(amount * bps / 10000.0);
    if (payload->>'settles_on')::date < (payload->>'paid_on')::date then raise exception 'Liquidação anterior ao pagamento.'; end if;
    insert into kroner_private.payments(shop, charge, amount, fee, method, paid_on, settles_on, request_id) values(sid, c.id, amount, fee, method, (payload->>'paid_on')::date, (payload->>'settles_on')::date, coalesce(op, gen_random_uuid()));
    result := '{"ok":true}';
  elsif action = 'product' then
    insert into kroner_private.products(shop, name, cost, price, minimum, expires) values(sid, left(payload->>'name', 100), (payload->>'cost')::int, (payload->>'price')::int, (payload->>'minimum')::int, nullif(payload->>'expires', '')::date) returning id into rid;
    result := jsonb_build_object('id', rid);
  elsif action = 'stock' then
    select * into pr from kroner_private.products where id = (payload->>'id')::uuid and shop = sid for update; if pr.id is null then raise exception 'Produto não encontrado.'; end if;
    qty := (payload->>'quantity')::int; if qty is null or qty <= 0 then raise exception 'Quantidade deve ser positiva.'; end if;
    if payload->>'kind' not in ('purchase', 'sale', 'loss', 'internal') then raise exception 'Movimento inválido.'; end if;
    if payload->>'kind' <> 'purchase' and qty > pr.quantity then raise exception 'Estoque insuficiente.'; end if;
    if payload->>'kind' in ('purchase', 'sale') then
      amount := qty * case when payload->>'kind' = 'purchase' then pr.cost else pr.price end;
      insert into kroner_private.charges(shop, description, amount, direction, category, due) values(sid, qty || ' × ' || pr.name, amount, case when payload->>'kind' = 'purchase' then 'out' else 'in' end, case when payload->>'kind' = 'purchase' then 'stock_purchase' else 'sale' end, (payload->>'due')::date) returning id into ch;
      if coalesce((payload->>'paid')::boolean, false) and amount > 0 then perform kroner_private.api('pay', jsonb_build_object('charge', ch, 'amount', amount, 'method', payload->>'method', 'paid_on', payload->>'due', 'settles_on', coalesce(payload->>'settles_on', payload->>'due'), 'request_id', gen_random_uuid())); end if;
    end if;
    update kroner_private.products set quantity = quantity + case when payload->>'kind' = 'purchase' then qty else -qty end, updated_at = now() where id = pr.id;
    insert into kroner_private.movements(shop, product, quantity, kind, unit_cost, charge, note) values(sid, pr.id, qty, payload->>'kind', pr.cost, ch, left(payload->>'note', 200));
    result := '{"ok":true}';
  elsif action = 'block' then
    if (payload->>'end')::timestamptz <= (payload->>'start')::timestamptz then raise exception 'Intervalo inválido.'; end if;
    if exists(select 1 from kroner_private.appointments where shop = sid and status = 'booked' and starts < (payload->>'end')::timestamptz and ends > (payload->>'start')::timestamptz) then raise exception 'Há reservas nesse intervalo. Remarque ou cancele antes de bloquear.'; end if;
    insert into kroner_private.blocks(shop, starts, ends, reason) values(sid, (payload->>'start')::timestamptz, (payload->>'end')::timestamptz, coalesce(nullif(left(trim(payload->>'reason'), 200), ''), 'Bloqueio'));
    result := '{"ok":true}';
  elsif action = 'unblock' then
    delete from kroner_private.blocks where id = (payload->>'id')::uuid and shop = sid;
    result := '{"ok":true}';
  elsif action = 'recurring' then
    insert into kroner_private.recurring(shop, name, amount, day, variable) values(sid, left(payload->>'name', 100), (payload->>'amount')::int, (payload->>'day')::int, (payload->>'variable')::boolean);
    result := '{"ok":true}';
  elsif action = 'generate_expenses' then
    month := date_trunc('month', (payload->>'month')::date)::date;
    for r in select * from kroner_private.recurring where shop = sid and active loop
      if not exists(select 1 from kroner_private.recurring_runs where recurring = r.id and recurring_runs.month = ctx.month) and not r.variable then
        insert into kroner_private.charges(shop, description, amount, direction, category, due) values(sid, r.name, r.amount, 'out', 'expense', month + r.day - 1) returning id into ch;
        insert into kroner_private.recurring_runs values(r.id, month, ch);
      end if;
    end loop;
    result := '{"ok":true}';
  elsif action = 'membership' then
    select array_agg(value::uuid) into sv from jsonb_array_elements_text(payload->'services');
    if nullif(payload->>'client', '') is null or not exists(select 1 from kroner_private.clients where shop = sid and id = (payload->>'client')::uuid) or coalesce(cardinality(sv), 0) = 0 or (select count(*) from kroner_private.services where shop = sid and id = any(sv) and active) <> coalesce(cardinality(sv), 0) then
      raise exception 'Cliente ou serviços inválidos.';
    end if;
    if actor_seat.id is not null and actor_seat.role = 'employee' then
      chair := actor_seat.id;
    else
      select id into chair from kroner_private.professionals where shop = sid and status = 'active' and id = coalesce(nullif(payload->>'professional', '')::uuid, actor_seat.id);
    end if;
    if chair is null then raise exception 'Cadeira indisponível.'; end if;
    insert into kroner_private.memberships(shop, professional, client, service_ids, weekday, at_time, price, due_day)
      values(sid, chair, (payload->>'client')::uuid, sv, (payload->>'weekday')::int, (payload->>'time')::time, (payload->>'price')::int, (payload->>'due_day')::int);
    result := '{"ok":true}';
  elsif action = 'monthly_generate' then
    select * into m from kroner_private.memberships where id = (payload->>'id')::uuid and shop = sid and active;
    if m.id is null then raise exception 'Plano inválido.'; end if;
    month := date_trunc('month', (payload->>'month')::date)::date;
    until_day := (month + interval '1 month - 1 day')::date;
    dd := month;
    select jsonb_agg(jsonb_build_object('id', z.id, 'name', z.name, 'price', z.price, 'duration', coalesce((p.preferences->'durations'->>z.id::text)::int, z.duration)))
      into result
      from kroner_private.services z
      join kroner_private.professionals p on p.id = m.professional and p.shop = sid
      where z.shop = sid and z.id = any(m.service_ids) and z.active;
    day := null;
    while dd <= until_day loop
      if extract(dow from dd)::int = m.weekday then
        day := dd;
        if dd between (now() at time zone coalesce(s.cfg->>'timezone', 'America/Sao_Paulo'))::date and (now() at time zone coalesce(s.cfg->>'timezone', 'America/Sao_Paulo'))::date + coalesce((s.cfg->>'maxDays')::int, 21) then
          select v into slot
          from (values ('morning'), ('afternoon'), ('night')) k(period_name)
          cross join lateral jsonb_array_elements(kroner_private.chair_slots(sid, m.professional, m.service_ids, dd, k.period_name, true)) v
          where v->>'label' = to_char(m.at_time, 'HH24:MI')
          limit 1;
          if slot is not null then
            insert into kroner_private.appointments(shop, professional, client, starts, ends, services, price, membership, request_id)
              values(sid, m.professional, m.client, (slot->>'start')::timestamptz, (slot->>'end')::timestamptz, result, 0, m.id, gen_random_uuid());
          end if;
        end if;
      end if;
      dd := dd + 1;
    end loop;
    if not exists(select 1 from kroner_private.appointments where membership = m.id and starts >= (month::timestamp at time zone coalesce(s.cfg->>'timezone', 'America/Sao_Paulo')) and starts < ((month + interval '1 month') at time zone coalesce(s.cfg->>'timezone', 'America/Sao_Paulo'))) then
      raise exception 'Nenhum horário disponível na janela de agendamento deste mês.';
    end if;
    if not exists(select 1 from kroner_private.charges where membership = m.id and charges.month = ctx.month) then
      insert into kroner_private.charges(shop, client, membership, month, description, amount, due, category)
        values(sid, m.client, m.id, month, 'Mensalidade ' || to_char(month, 'MM/YYYY'), m.price, case when m.due_day = 0 then day else month + m.due_day - 1 end, 'monthly');
    end if;
    result := '{"ok":true}';
  elsif action = 'monthly_stop' then
    update kroner_private.memberships set active = false where id = (payload->>'id')::uuid and shop = sid;
    update kroner_private.appointments set status = 'cancelled' where membership = (payload->>'id')::uuid and shop = sid and status = 'booked' and starts > now();
    result := '{"ok":true}';
  else
    raise exception 'Operação desconhecida.';
  end if;

  insert into kroner_private.audit(shop, actor, action, record_id) values(sid, uid, action, coalesce(aid, ch, rid));
  if op is not null and action not in ('book', 'manual_book') then
    update kroner_private.requests set result = ctx.result where id = op and actor = uid;
  end if;
  return result;
exception
  when exclusion_violation then
    raise exception 'Já existe um atendimento nesse horário. Escolha outro.';
  when raise_exception then
    raise;
  when invalid_text_representation or datetime_field_overflow then
    raise exception 'Dados informados em formato inválido.';
  when check_violation or not_null_violation or unique_violation then
    raise exception 'Confira os valores informados e tente novamente.';
  when others then
    raise exception 'Não foi possível concluir a operação. Revise os dados e tente novamente.';
end $function$;
revoke all on function kroner_private.api(text, jsonb) from public, anon, authenticated;

-- 6. Founder Exclusive Platform Console RPC (zero cross-tenant leakage; strictly verified kronner.tec@gmail.com)
create or replace function public.kroner_platform_admin(action text default 'overview', payload jsonb default '{}')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := kroner_private.current_user_id();
  window_days int;
  total_shops int;
  active_entitled int;
  trialing_shops int;
  paid_active_shops int;
  expired_or_inactive int;
  setup_incomplete int;
  sending_links_shops int;
  receiving_visits_shops int;
  total_views_window int;
  total_slots_window int;
  total_shares_window int;
  total_online_books int;
  total_manual_books int;
  total_registered_clients int;
  total_active_chairs int;
  estimated_mrr_cents bigint;
  converted_ever int;
  churned_ever int;
  billing_eligible_base int;
  non_payers_count int;
  avg_paid_days numeric;
  cohorts_json jsonb;
  shops_json jsonb;
  logs_json jsonb;
  health_json jsonb;
begin
  if uid is null or not kroner_private.is_platform_admin() then
    raise exception 'Acesso restrito ao administrador da plataforma.';
  end if;

  if action <> 'overview' then
    raise exception 'Operação administrativa inválida.';
  end if;

  window_days := least(365, greatest(7, coalesce(nullif(payload->>'days', '')::int, 30)));

  -- KPIs excluding founder internal account if any
  select
    count(*)::int,
    count(*) filter (where sh.active and kroner_private.shop_entitled(sh.id))::int,
    count(*) filter (where sub.status = 'trialing' and sub.current_period_end is not null and sub.current_period_end > now())::int,
    count(*) filter (where sub.status = 'active' and sub.current_period_end is not null and sub.current_period_end > now() - interval '3 days')::int,
    count(*) filter (
      where not kroner_private.shop_entitled(sh.id)
         or sub.status in ('canceled', 'refunded', 'disputed', 'unpaid', 'past_due')
    )::int,
    count(*) filter (where not sh.active)::int,
    coalesce(sum(
      case
        when sub.status = 'active' and sub.current_period_end is not null and sub.current_period_end > now() - interval '3 days'
        then 9990 + greatest(0, coalesce(sub.seat_limit, 1) - 1) * 3590
        else 0
      end
    ), 0)::bigint,
    count(*) filter (
      where sub.paid_started_at is not null
         or sub.status in ('active', 'past_due', 'unpaid', 'canceled', 'refunded', 'disputed')
    )::int,
    count(*) filter (
      where (sub.paid_started_at is not null or sub.status in ('canceled', 'refunded', 'disputed', 'unpaid'))
        and sub.status in ('canceled', 'refunded', 'disputed', 'unpaid')
    )::int,
    count(*) filter (
      where sub.status in ('active', 'past_due', 'unpaid', 'canceled', 'refunded', 'disputed')
         or (sub.status = 'trialing' and (sub.current_period_end is null or sub.current_period_end <= now()))
    )::int,
    count(*) filter (
      where sub.status in ('past_due', 'unpaid', 'canceled', 'refunded', 'disputed')
         or (sub.status = 'trialing' and (sub.current_period_end is null or sub.current_period_end <= now()))
    )::int,
    round(
      avg(
        case
          when sub.paid_started_at is not null then
            greatest(1.0, extract(epoch from (coalesce(sub.ended_at, now()) - sub.paid_started_at)) / 86400.0)
          else null
        end
      ),
      1
    )
  into
    total_shops,
    active_entitled,
    trialing_shops,
    paid_active_shops,
    expired_or_inactive,
    setup_incomplete,
    estimated_mrr_cents,
    converted_ever,
    churned_ever,
    billing_eligible_base,
    non_payers_count,
    avg_paid_days
  from kroner_private.shops sh
  left join kroner_private.shop_subscriptions sub on sub.shop = sh.id
  where sh.owner <> uid;

  select
    coalesce(sum(lm.public_views), 0)::int,
    coalesce(sum(lm.slot_checks), 0)::int,
    coalesce(sum(lm.share_copies), 0)::int
  into total_views_window, total_slots_window, total_shares_window
  from kroner_private.link_metrics lm
  join kroner_private.shops sh on sh.id = lm.shop
  where sh.owner <> uid
    and lm.day >= current_date - window_days;

  select
    count(*) filter (where au.action = 'book')::int,
    count(*) filter (where au.action = 'manual_book')::int
  into total_online_books, total_manual_books
  from kroner_private.audit au
  join kroner_private.shops sh on sh.id = au.shop
  where sh.owner <> uid
    and au.action in ('book', 'manual_book')
    and au.created_at >= now() - make_interval(days => window_days);

  select count(*)::int into total_registered_clients
  from kroner_private.clients c
  join kroner_private.shops sh on sh.id = c.shop
  where sh.owner <> uid and c.user_id is not null;

  select count(*)::int into total_active_chairs
  from kroner_private.professionals p
  join kroner_private.shops sh on sh.id = p.shop
  where sh.owner <> uid and p.status = 'active';

  -- Per-shop operational & link engagement table
  with shop_stats as (
    select
      sh.id,
      sh.name,
      sh.slug,
      sh.active,
      sh.created_at,
      coalesce(nullif(sh.cfg->>'professional', ''), owner_p.name, 'Titular') as owner_name,
      coalesce(sh.cfg->>'phone', '') as phone,
      coalesce(sh.cfg->>'city', '') as city,
      coalesce(sh.cfg->>'state', '') as state,
      coalesce(sub.status, 'trialing') as sub_status,
      sub.current_period_end as period_end,
      sub.paid_started_at,
      sub.ended_at,
      coalesce(sub.seat_limit, 1) as seat_limit,
      kroner_private.shop_entitled(sh.id) as entitled,
      greatest(0, floor(extract(epoch from (now() - sh.created_at)) / 86400.0)::int) as days_using,
      (select count(*)::int from kroner_private.professionals pr where pr.shop = sh.id and pr.status = 'active') as active_chairs,
      (select count(*)::int from kroner_private.clients cl where cl.shop = sh.id and cl.user_id is not null) as registered_clients,
      (select count(*)::int from kroner_private.appointments ap where ap.shop = sh.id and ap.status <> 'cancelled') as total_appointments,
      coalesce((select sum(lm.public_views)::int from kroner_private.link_metrics lm where lm.shop = sh.id and lm.day >= current_date - window_days), 0) as link_views,
      coalesce((select sum(lm.slot_checks)::int from kroner_private.link_metrics lm where lm.shop = sh.id and lm.day >= current_date - window_days), 0) as slot_checks,
      coalesce((select sum(lm.share_copies)::int from kroner_private.link_metrics lm where lm.shop = sh.id and lm.day >= current_date - window_days), 0) as share_copies,
      (select max(lm.last_view_at) from kroner_private.link_metrics lm where lm.shop = sh.id) as last_link_visit,
      (select count(*)::int from kroner_private.audit au where au.shop = sh.id and au.action = 'book' and au.created_at >= now() - make_interval(days => window_days)) as online_bookings,
      (select count(*)::int from kroner_private.audit au where au.shop = sh.id and au.action = 'manual_book' and au.created_at >= now() - make_interval(days => window_days)) as manual_bookings,
      greatest(
        sh.created_at,
        coalesce((select max(au.created_at) from kroner_private.audit au where au.shop = sh.id), sh.created_at),
        coalesce((select max(lm.last_view_at) from kroner_private.link_metrics lm where lm.shop = sh.id), sh.created_at)
      ) as last_activity
    from kroner_private.shops sh
    left join kroner_private.professionals owner_p on owner_p.shop = sh.id and owner_p.role = 'owner'
    left join kroner_private.shop_subscriptions sub on sub.shop = sh.id
    where sh.owner <> uid
  )
  select
    count(*) filter (where share_copies > 0 or link_views > 0 or online_bookings > 0)::int,
    count(*) filter (where link_views > 0 or online_bookings > 0)::int,
    coalesce(jsonb_agg(
      jsonb_build_object(
        'id', id,
        'name', name,
        'slug', slug,
        'active', active,
        'entitled', entitled,
        'ownerName', owner_name,
        'phone', phone,
        'city', city,
        'state', state,
        'createdAt', created_at,
        'daysUsing', days_using,
        'subStatus', sub_status,
        'periodEnd', period_end,
        'paidStartedAt', paid_started_at,
        'endedAt', ended_at,
        'seatLimit', seat_limit,
        'activeChairs', active_chairs,
        'registeredClients', registered_clients,
        'totalAppointments', total_appointments,
        'linkViews', link_views,
        'slotChecks', slot_checks,
        'shareCopies', share_copies,
        'lastLinkVisit', last_link_visit,
        'onlineBookings', online_bookings,
        'manualBookings', manual_bookings,
        'lastActivity', last_activity,
        'sendingLink', (share_copies > 0 or link_views > 0 or online_bookings > 0),
        'receivingTraffic', (link_views > 0 or online_bookings > 0)
      ) order by created_at desc
    ), '[]'::jsonb)
  into sending_links_shops, receiving_visits_shops, shops_json
  from shop_stats;

  -- Monthly signup / activation / conversion cohorts (last 12 months)
  with months as (
    select generate_series(
      date_trunc('month', (now() at time zone 'America/Sao_Paulo')) - interval '11 months',
      date_trunc('month', (now() at time zone 'America/Sao_Paulo')),
      interval '1 month'
    )::date as m
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'month', to_char(mo.m, 'YYYY-MM'),
      'signups', (
        select count(*)::int
        from kroner_private.shops sh
        where sh.owner <> uid
          and date_trunc('month', sh.created_at at time zone 'America/Sao_Paulo')::date = mo.m
      ),
      'activated', (
        select count(*)::int
        from kroner_private.shops sh
        where sh.owner <> uid
          and sh.active
          and date_trunc('month', sh.created_at at time zone 'America/Sao_Paulo')::date = mo.m
      ),
      'paid', (
        select count(*)::int
        from kroner_private.shop_subscriptions sub
        join kroner_private.shops sh on sh.id = sub.shop
        where sh.owner <> uid
          and sub.paid_started_at is not null
          and date_trunc('month', sub.paid_started_at at time zone 'America/Sao_Paulo')::date = mo.m
      ),
      'churned', (
        select count(*)::int
        from kroner_private.shop_subscriptions sub
        join kroner_private.shops sh on sh.id = sub.shop
        where sh.owner <> uid
          and sub.ended_at is not null
          and date_trunc('month', sub.ended_at at time zone 'America/Sao_Paulo')::date = mo.m
      ),
      'onlineBookings', (
        select count(*)::int
        from kroner_private.audit au
        join kroner_private.shops sh on sh.id = au.shop
        where sh.owner <> uid
          and au.action = 'book'
          and date_trunc('month', au.created_at at time zone 'America/Sao_Paulo')::date = mo.m
      )
    ) order by mo.m desc
  ), '[]'::jsonb)
  into cohorts_json
  from months mo;

  -- Plain-Portuguese Supabase log feed (audit events + errors/alerts context)
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', t.id,
      'createdAt', t.created_at,
      'shopId', t.shop,
      'shopName', coalesce(t.shop_name, 'Plataforma'),
      'action', t.action,
      'summary', case
        when t.action = 'book' then 'Cliente final agendou pelo link público'
        when t.action = 'manual_book' then 'Barbearia criou agendamento manual'
        when t.action = 'cancel_own' then 'Cliente final cancelou agendamento pelo link'
        when t.action = 'cancel' then 'Atendimento marcado como cancelado/falta'
        when t.action = 'finish' then 'Atendimento concluído na barbearia'
        when t.action = 'pay' then 'Recebimento registrado no financeiro'
        when t.action = 'move' then 'Horário remarcado ou transferido'
        when t.action = 'release_buffer' then 'Intervalo de segurança liberado na agenda'
        when t.action = 'client' then 'Cliente cadastrado manualmente'
        when t.action = 'membership' then 'Plano de mensalista criado'
        when t.action = 'monthly_generate' then 'Mensalidade mensal gerada'
        when t.action = 'team_invite' then 'Novo integrante convidado para a equipe'
        when t.action = 'team_accept' then 'Integrante aceitou convite da equipe'
        when t.action = 'team_decline' then 'Convite de equipe recusado'
        when t.action = 'team_deactivate' then 'Integrante removido da equipe'
        when t.action = 'test_push' then 'Notificação push de teste disparada'
        when t.action = 'sale' then 'Venda registrada no balcão (PDV)'
        when t.action = 'commission_payout' then 'Repasse de comissão registrado'
        when t.action like 'calendar_event_%' then 'Feriado ou evento local configurado'
        else 'Evento operacional: ' || t.action
      end,
      'category', case
        when t.action in ('book', 'cancel_own') then 'cliente_link'
        when t.action in ('manual_book', 'finish', 'move', 'cancel', 'release_buffer') then 'agenda'
        when t.action in ('pay', 'charge', 'sale', 'commission_payout', 'membership', 'monthly_generate') then 'financeiro'
        when t.action like 'team_%' then 'equipe'
        else 'sistema'
      end
    )
  ), '[]'::jsonb)
  into logs_json
  from (
    select au.id, au.created_at, au.shop, au.action, sh.name as shop_name
    from kroner_private.audit au
    left join kroner_private.shops sh on sh.id = au.shop
    where sh.owner is null or sh.owner <> uid
    order by au.created_at desc
    limit 80
  ) t;

  -- Recent operational diagnostics from Postgres
  select jsonb_build_object(
    'auditEvents24h', (select count(*)::int from kroner_private.audit where created_at > now() - interval '24 hours'),
    'pushSubscriptionsActive', (select count(*)::int from kroner_private.push_subscriptions),
    'notificationsQueued', (select count(*)::int from kroner_private.notifications where push_sent_at is null),
    'notificationsRead', (select count(*)::int from kroner_private.notifications where read_at is not null),
    'unpaidOverdueChargesAllShops', (
      select count(*)::int
      from kroner_private.charges ch
      join kroner_private.shops sh on sh.id = ch.shop
      where sh.owner <> uid
        and ch.direction = 'in'
        and ch.due < current_date
        and ch.amount > coalesce((select sum(py.amount) from kroner_private.payments py where py.charge = ch.id), 0)
    )
  ) into health_json;

  return jsonb_build_object(
    'generatedAt', now(),
    'windowDays', window_days,
    'kpis', jsonb_build_object(
      'totalShops', total_shops,
      'activeEntitled', active_entitled,
      'trialingShops', trialing_shops,
      'paidActiveShops', paid_active_shops,
      'expiredOrInactive', expired_or_inactive,
      'setupIncomplete', setup_incomplete,
      'sendingLinksShops', sending_links_shops,
      'receivingVisitsShops', receiving_visits_shops,
      'totalViewsWindow', total_views_window,
      'totalSlotsWindow', total_slots_window,
      'totalSharesWindow', total_shares_window,
      'totalOnlineBooks', total_online_books,
      'totalManualBooks', total_manual_books,
      'totalRegisteredClients', total_registered_clients,
      'totalActiveChairs', total_active_chairs,
      'estimatedMrrCents', estimated_mrr_cents
    ),
    'rates', jsonb_build_object(
      'nonPayersCount', non_payers_count,
      'billingEligibleBase', billing_eligible_base,
      'nonPaymentRatePct', case when billing_eligible_base > 0 then round((non_payers_count::numeric / billing_eligible_base::numeric) * 100, 1) else 0 end,
      'churnedEver', churned_ever,
      'convertedEver', converted_ever,
      'churnRatePct', case when converted_ever > 0 then round((churned_ever::numeric / converted_ever::numeric) * 100, 1) else 0 end,
      'trialToPaidConversionPct', case when billing_eligible_base > 0 then round((converted_ever::numeric / billing_eligible_base::numeric) * 100, 1) else 0 end,
      'avgPaidDays', coalesce(avg_paid_days, 0)
    ),
    'cohorts', cohorts_json,
    'shops', shops_json,
    'logs', logs_json,
    'health', health_json
  );
exception
  when raise_exception then raise;
  when others then
    raise exception 'Não foi possível carregar o painel da plataforma.';
end;
$$;
revoke all on function public.kroner_platform_admin(text, jsonb) from public, anon;
grant execute on function public.kroner_platform_admin(text, jsonb) to authenticated;
