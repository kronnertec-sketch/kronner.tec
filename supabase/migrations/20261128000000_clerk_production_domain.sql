-- Kronner — Enable Clerk Production Instance (kronnertec.com.br)
-- Updates kroner_private.current_user_id() to accept the Production Clerk issuer
-- (https://clerk.kronnertec.com.br) and production origins (kronnertec.com.br & www.kronnertec.com.br),
-- while keeping development origins allowed for local/preview testing.
-- Idempotent: safe to run repeatedly in Supabase SQL Editor.

create or replace function kroner_private.current_user_id()
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  claims jsonb := auth.jwt();
  subject text := claims->>'sub';
  email text;
  azp text := coalesce(claims->>'azp', '');
  result uuid;
begin
  if subject is null or subject = '' then return null; end if;

  if claims->>'iss' in (
    'https://clerk.kronnertec.com.br',
    'https://electric-ibex-2341.clerk.accounts.dev'
  ) then
    if claims->>'role' is distinct from 'authenticated'
      or subject not like 'user_%'
      or claims->>'email_verified' is distinct from 'true'
      or (azp <> '' and azp not in (
        'https://kronnertec.com.br',
        'https://www.kronnertec.com.br',
        'https://kronner.vercel.app',
        'http://localhost:3000',
        'http://127.0.0.1:3000'
      )) then
      raise exception 'Sessão inválida. Confirme seu e-mail e entre novamente.';
    end if;

    email := lower(trim(claims->>'email'));
    if email is null or email = '' then
      raise exception 'E-mail confirmado ausente na sessão.';
    end if;

    perform pg_advisory_xact_lock(hashtextextended('kroner:clerk:' || subject, 0));
    select id into result from kroner_private.app_users where clerk_subject = subject;
    if result is not null then return result; end if;

    insert into kroner_private.app_users(clerk_subject) values(subject) returning id into result;
    return result;
  end if;

  raise exception 'Provedor de acesso não autorizado.';
end;
$$;

revoke all on function kroner_private.current_user_id() from public, anon, authenticated;
