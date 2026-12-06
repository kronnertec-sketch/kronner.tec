-- Manual Booking Optional Phone + Walk-in Client Complete Removal After Payment
-- Idempotent: safe to run repeatedly in Supabase SQL Editor.

-- 1. Allow unlinking walk-in clients after full payment while preserving financial records & appointment name snapshot
alter table kroner_private.appointments
  alter column client drop not null;

alter table kroner_private.appointments
  add column if not exists client_name text;

-- 2. Patch kroner_private.api:
--    a) manual_book: phone is optional when booking an unregistered walk-in client; never merges into registered clients
--    b) pay: when a charge for an unregistered walk-in client (user_id is null) is 100% paid and they have no other open items,
--            unlink appointments/charges (preserving name in client_name) and DELETE the walk-in client row from DB.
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

  -- A) manual_book optional phone
  fn_body := regexp_replace(
    fn_body,
    'elsif action = ''manual_book'' and nullif\(payload->>''client'', ''''\) is null then[\s\S]*?else\s+cid := \(payload->>''client''\)::uuid;',
    'elsif action = ''manual_book'' and nullif(payload->>''client'', '''') is null then' || chr(10) ||
    '      declare' || chr(10) ||
    '        walkin_name text := left(trim(coalesce(payload->>''name'', '''')), 100);' || chr(10) ||
    '        walkin_phone text := trim(coalesce(payload->>''phone'', ''''));' || chr(10) ||
    '      begin' || chr(10) ||
    '        if length(walkin_name) < 2 then' || chr(10) ||
    '          raise exception ''Informe o nome do cliente (mínimo 2 caracteres).'';' || chr(10) ||
    '        end if;' || chr(10) ||
    '        if walkin_phone <> '''' and walkin_phone !~ ''^\+55[1-9][0-9][0-9]{8,9}$'' then' || chr(10) ||
    '          raise exception ''Telefone inválido. Informe com DDD ou deixe em branco.'';' || chr(10) ||
    '        end if;' || chr(10) ||
    '        if walkin_phone <> '''' then' || chr(10) ||
    '          select id into cid from kroner_private.clients where shop = sid and user_id is null and phone = walkin_phone order by created_at desc limit 1;' || chr(10) ||
    '        end if;' || chr(10) ||
    '        if cid is null then' || chr(10) ||
    '          insert into kroner_private.clients(shop, name, phone) values(sid, walkin_name, walkin_phone) returning id into cid;' || chr(10) ||
    '        else' || chr(10) ||
    '          update kroner_private.clients set name = walkin_name where id = cid and user_id is null;' || chr(10) ||
    '        end if;' || chr(10) ||
    '      end;' || chr(10) ||
    '    else' || chr(10) ||
    '      cid := (payload->>''client'')::uuid;'
  );

  -- B) pay: delete unregistered walk-in client row once fully paid and no other open items remain
  if position('walkin_cleanup' in fn_body) = 0 then
    fn_body := regexp_replace(
      fn_body,
      'insert into kroner_private\.payments\(shop, charge, amount, fee, method, paid_on, settles_on, request_id\) values\(sid, c\.id, amount, fee, method, \(payload->>''paid_on''\)::date, \(payload->>''settles_on''\)::date, coalesce\(op, gen_random_uuid\(\)\)\);\s+result := ''\{"ok":true\}'';',
      'insert into kroner_private.payments(shop, charge, amount, fee, method, paid_on, settles_on, request_id) values(sid, c.id, amount, fee, method, (payload->>''paid_on'')::date, (payload->>''settles_on'')::date, coalesce(op, gen_random_uuid()));' || chr(10) ||
      '    -- walkin_cleanup: remove unregistered walk-in client from DB once fully paid and no open items remain' || chr(10) ||
      '    if c.client is not null and (paid + amount) >= c.amount then' || chr(10) ||
      '      declare' || chr(10) ||
      '        w_name text;' || chr(10) ||
      '        has_other_open boolean;' || chr(10) ||
      '      begin' || chr(10) ||
      '        select cl.name into w_name from kroner_private.clients cl where cl.id = c.client and cl.shop = sid and cl.user_id is null;' || chr(10) ||
      '        if w_name is not null then' || chr(10) ||
      '          select (' || chr(10) ||
      '            exists(select 1 from kroner_private.appointments a where a.shop = sid and a.client = c.client and a.status = ''booked'' and a.id is distinct from c.appointment)' || chr(10) ||
      '            or exists(select 1 from kroner_private.memberships m where m.shop = sid and m.client = c.client and m.active)' || chr(10) ||
      '            or exists(select 1 from kroner_private.charges ch2 where ch2.shop = sid and ch2.client = c.client and ch2.id <> c.id and ch2.direction = ''in'' and coalesce((select sum(p2.amount) from kroner_private.payments p2 where p2.charge = ch2.id), 0) < ch2.amount)' || chr(10) ||
      '          ) into has_other_open;' || chr(10) ||
      '          if not has_other_open then' || chr(10) ||
      '            update kroner_private.appointments set client_name = coalesce(client_name, w_name), client = null where shop = sid and client = c.client;' || chr(10) ||
      '            update kroner_private.charges set client = null where shop = sid and client = c.client;' || chr(10) ||
      '            delete from kroner_private.clients where id = c.client and shop = sid and user_id is null;' || chr(10) ||
      '          end if;' || chr(10) ||
      '        end if;' || chr(10) ||
      '      end;' || chr(10) ||
      '    end if;' || chr(10) ||
      '    result := ''{"ok":true}'';'
    );
  end if;

  if position('walkin_cleanup' in fn_body) = 0 or position('walkin_phone' in fn_body) = 0 then
    raise exception 'kroner_private.api walkin optional phone / cleanup patch failed';
  end if;

  execute 'create or replace function kroner_private.api(action text, payload jsonb) returns jsonb language plpgsql security definer set search_path = '''' as $fn$' || fn_body || '$fn$';
end
$patch$;
revoke all on function kroner_private.api(text, jsonb) from public, anon, authenticated;
