-- Kronner Membership Billing Timing (before vs after cuts), Frequency (weekly/biweekly),
-- and resilient case-insensitive slug lookup on public booking.
-- Idempotent: safe to run repeatedly in Supabase SQL Editor.

alter table kroner_private.memberships
  add column if not exists billing_timing text not null default 'after'
    check (billing_timing in ('before', 'after')),
  add column if not exists frequency text not null default 'weekly'
    check (frequency in ('weekly', 'biweekly'));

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

  -- 1. Case-insensitive & trimmed slug lookup on public/slots and book + non-blocking link_metrics telemetry
  fn_body := replace(fn_body,
    $t$select * into s from kroner_private.shops where slug = payload->>'slug' and active;$t$,
    $r$select * into s from kroner_private.shops where lower(slug) = lower(trim(coalesce(payload->>'slug', ''))) and active;$r$
  );
  fn_body := replace(fn_body,
    $t$select * into s from kroner_private.shops where slug = payload->>'slug' and active for update;$t$,
    $r$select * into s from kroner_private.shops where lower(slug) = lower(trim(coalesce(payload->>'slug', ''))) and active for update;$r$
  );
  fn_body := replace(fn_body,
    $t$    shop_day := (now() at time zone coalesce(nullif(s.cfg->>'timezone', ''), 'America/Sao_Paulo'))::date;
    insert into kroner_private.link_metrics(shop, day, public_views, slot_checks, last_view_at)
    values (s.id, shop_day, case when action = 'public' then 1 else 0 end, case when action = 'slots' then 1 else 0 end, case when action = 'public' then now() else null end)
    on conflict (shop, day) do update set
      public_views = kroner_private.link_metrics.public_views + excluded.public_views,
      slot_checks = kroner_private.link_metrics.slot_checks + excluded.slot_checks,
      last_view_at = coalesce(excluded.last_view_at, kroner_private.link_metrics.last_view_at);$t$,
    $r$    begin
      shop_day := (now() at time zone coalesce(nullif(s.cfg->>'timezone', ''), 'America/Sao_Paulo'))::date;
      insert into kroner_private.link_metrics(shop, day, public_views, slot_checks, last_view_at)
      values (s.id, shop_day, case when action = 'public' then 1 else 0 end, case when action = 'slots' then 1 else 0 end, case when action = 'public' then now() else null end)
      on conflict (shop, day) do update set
        public_views = kroner_private.link_metrics.public_views + excluded.public_views,
        slot_checks = kroner_private.link_metrics.slot_checks + excluded.slot_checks,
        last_view_at = coalesce(excluded.last_view_at, kroner_private.link_metrics.last_view_at);
    exception when others then
      null;
    end;$r$
  );

  -- 2. Membership creation with billing_timing & frequency
  if position('billing_timing' in fn_body) = 0 then
    fn_body := replace(fn_body,
      $t$insert into kroner_private.memberships(shop, professional, client, service_ids, weekday, at_time, price, due_day)
      values(sid, chair, (payload->>'client')::uuid, sv, (payload->>'weekday')::int, (payload->>'time')::time, (payload->>'price')::int, (payload->>'due_day')::int);
    result := '{"ok":true}';$t$,
      $r$insert into kroner_private.memberships(shop, professional, client, service_ids, weekday, at_time, price, due_day, billing_timing, frequency)
      values(
        sid, chair, (payload->>'client')::uuid, sv, (payload->>'weekday')::int, (payload->>'time')::time,
        (payload->>'price')::int, (payload->>'due_day')::int,
        case when payload->>'billing_timing' = 'before' then 'before' else 'after' end,
        case when payload->>'frequency' = 'biweekly' then 'biweekly' else 'weekly' end
      ) returning id into rid;
    result := jsonb_build_object('ok', true, 'id', rid);$r$
    );

    -- 3. monthly_generate: support biweekly frequency and before/after billing_timing due date
    fn_body := replace(fn_body,
      $t$    day := null;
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
    result := '{"ok":true}';$t$,
      $r$    day := null;
    qty := 0;
    while dd <= until_day loop
      if extract(dow from dd)::int = m.weekday then
        qty := qty + 1;
        if coalesce(m.frequency, 'weekly') = 'weekly' or (qty % 2 = 1) then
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
      end if;
      dd := dd + 1;
    end loop;
    if not exists(select 1 from kroner_private.appointments where membership = m.id and starts >= (month::timestamp at time zone coalesce(s.cfg->>'timezone', 'America/Sao_Paulo')) and starts < ((month + interval '1 month') at time zone coalesce(s.cfg->>'timezone', 'America/Sao_Paulo'))) then
      raise exception 'Nenhum horário disponível na janela de agendamento deste mês.';
    end if;
    if not exists(select 1 from kroner_private.charges where membership = m.id and charges.month = ctx.month) then
      insert into kroner_private.charges(shop, client, membership, month, description, amount, due, category)
        values(
          sid, m.client, m.id, month, 'Mensalidade ' || to_char(month, 'MM/YYYY'), m.price,
          case
            when coalesce(m.billing_timing, 'after') = 'before' then
              case when m.due_day = 0 then greatest(month, (now() at time zone coalesce(s.cfg->>'timezone', 'America/Sao_Paulo'))::date) else least(until_day, month + m.due_day - 1) end
            else
              case when m.due_day = 0 then coalesce(day, until_day) else least(until_day, month + m.due_day - 1) end
          end,
          'monthly'
        )
        returning id into ch;
    else
      select id into ch from kroner_private.charges where membership = m.id and charges.month = ctx.month limit 1;
    end if;
    result := jsonb_build_object('ok', true, 'chargeId', ch);$r$
    );
  end if;

  if position('billing_timing' in fn_body) = 0 then
    raise exception 'kroner_private.api membership billing_timing patch failed';
  end if;

  execute 'create or replace function kroner_private.api(action text, payload jsonb) returns jsonb language plpgsql security definer set search_path to '''' as $fn$' || fn_body || '$fn$';
end
$patch$;
revoke all on function kroner_private.api(text, jsonb) from public, anon, authenticated;
