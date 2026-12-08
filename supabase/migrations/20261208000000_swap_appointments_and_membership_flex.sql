-- Swap Appointments (Drag & Drop) + Flexible Mensalista (Walk-in or Registered Client + After 4/2 Cuts Billing)
-- Idempotent: safe to run repeatedly in Supabase SQL Editor.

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

  -- 1. Allow swap_appointments in partner & employee action allowlists
  if position('swap_appointments' in fn_body) = 0 then
    fn_body := replace(
      fn_body,
      '''manual_book'',''move'',''cancel'',''finish'',''pay'',',
      '''manual_book'',''move'',''swap_appointments'',''cancel'',''finish'',''pay'','
    );
    fn_body := replace(
      fn_body,
      '''workspace'',''manual_book'',''move'',''cancel'',''finish'',''pay'',',
      '''workspace'',''manual_book'',''move'',''swap_appointments'',''cancel'',''finish'',''pay'','
    );

    -- Add swap_appointments handler right before elsif action = 'cancel' then
    fn_body := replace(
      fn_body,
      'elsif action = ''cancel'' then',
      'elsif action = ''swap_appointments'' then' || chr(10) ||
      '    declare' || chr(10) ||
      '      apt1 kroner_private.appointments;' || chr(10) ||
      '      apt2 kroner_private.appointments;' || chr(10) ||
      '      dur1 interval;' || chr(10) ||
      '      dur2 interval;' || chr(10) ||
      '    begin' || chr(10) ||
      '      select * into apt1 from kroner_private.appointments where id = (payload->>''id1'')::uuid and shop = sid for update;' || chr(10) ||
      '      select * into apt2 from kroner_private.appointments where id = (payload->>''id2'')::uuid and shop = sid for update;' || chr(10) ||
      '      if apt1.id is null or apt2.id is null or apt1.id = apt2.id or apt1.status <> ''booked'' or apt2.status <> ''booked'' then' || chr(10) ||
      '        raise exception ''Selecione dois agendamentos em aberto para trocar de horário.'';' || chr(10) ||
      '      end if;' || chr(10) ||
      '      if actor_seat.id is not null and actor_seat.role = ''employee'' and (apt1.professional <> actor_seat.id or apt2.professional <> actor_seat.id) then' || chr(10) ||
      '        raise exception ''Você só pode trocar horários da sua própria cadeira.'';' || chr(10) ||
      '      end if;' || chr(10) ||
      '      dur1 := apt1.ends - apt1.starts;' || chr(10) ||
      '      dur2 := apt2.ends - apt2.starts;' || chr(10) ||
      '      update kroner_private.appointments set status = ''cancelled'' where id in (apt1.id, apt2.id);' || chr(10) ||
      '      update kroner_private.appointments set professional = apt2.professional, starts = apt2.starts, ends = apt2.starts + dur1, status = ''booked'' where id = apt1.id;' || chr(10) ||
      '      update kroner_private.appointments set professional = apt1.professional, starts = apt1.starts, ends = apt1.starts + dur2, status = ''booked'' where id = apt2.id;' || chr(10) ||
      '      aid := apt1.id;' || chr(10) ||
      '      result := ''{"ok":true}'';' || chr(10) ||
      '    end;' || chr(10) ||
      '  elsif action = ''cancel'' then'
    );
  end if;

  -- 2. Allow unregistered client creation inside action = 'membership'
  fn_body := regexp_replace(
    fn_body,
    'elsif action = ''membership'' then[\s\S]*?if nullif\(payload->>''client'', ''''\) is null or not exists\(select 1 from kroner_private\.clients where shop = sid and id = \(payload->>''client''\)::uuid\)',
    'elsif action = ''membership'' then' || chr(10) ||
    '    if nullif(payload->>''client'', '''') is null then' || chr(10) ||
    '      declare' || chr(10) ||
    '        m_name text := left(trim(coalesce(payload->>''name'', '''')), 100);' || chr(10) ||
    '        m_phone text := trim(coalesce(payload->>''phone'', ''''));' || chr(10) ||
    '      begin' || chr(10) ||
    '        if length(m_name) < 2 then raise exception ''Informe o nome do cliente mensalista.''; end if;' || chr(10) ||
    '        if m_phone <> '''' and m_phone !~ ''^\+55[1-9][0-9][0-9]{8,9}$'' then raise exception ''Telefone inválido. Informe com DDD ou deixe em branco.''; end if;' || chr(10) ||
    '        if m_phone <> '''' then' || chr(10) ||
    '          select id into cid from kroner_private.clients where shop = sid and user_id is null and phone = m_phone order by created_at desc limit 1;' || chr(10) ||
    '        end if;' || chr(10) ||
    '        if cid is null then' || chr(10) ||
    '          insert into kroner_private.clients(shop, name, phone) values(sid, m_name, m_phone) returning id into cid;' || chr(10) ||
    '        end if;' || chr(10) ||
    '      end;' || chr(10) ||
    '    else' || chr(10) ||
    '      cid := (payload->>''client'')::uuid;' || chr(10) ||
    '      if not exists(select 1 from kroner_private.clients where shop = sid and id = cid) then raise exception ''Cliente inválido.''; end if;' || chr(10) ||
    '    end if;' || chr(10) ||
    '    select array_agg(value::uuid) into sv from jsonb_array_elements_text(payload->''services'');' || chr(10) ||
    '    if false'
  );

  fn_body := replace(
    fn_body,
    'values(sid, chair, (payload->>''client'')::uuid, sv, (payload->>''weekday'')::int, (payload->>''time'')::time,',
    'values(sid, chair, cid, sv, (payload->>''weekday'')::int, (payload->>''time'')::time,'
  );

  if position('swap_appointments' in fn_body) = 0 then
    raise exception 'kroner_private.api swap_appointments patch failed';
  end if;

  execute 'create or replace function kroner_private.api(action text, payload jsonb) returns jsonb language plpgsql security definer set search_path = '''' as $fn$' || fn_body || '$fn$';
end
$patch$;
revoke all on function kroner_private.api(text, jsonb) from public, anon, authenticated;
