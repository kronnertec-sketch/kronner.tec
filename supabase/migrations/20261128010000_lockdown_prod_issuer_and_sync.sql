-- Kronner — Post-Cutover Production Security Lockdown
-- 1. [HIGH] Removes retired `https://kronner.vercel.app` (dangling subdomain after removal from Vercel)
--    and removes Clerk Development issuer (`https://electric-ibex-2341.clerk.accounts.dev`) from
--    Production `kroner_private.current_user_id()`, accepting ONLY `https://clerk.kronnertec.com.br`.
-- 2. [MEDIUM] Hardens `public.kroner_sync_subscription` so an un-timestamped status poll (`p_event_created = 0`)
--    can never overwrite a `disputed` or `refunded` revocation written by a signed Stripe webhook.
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

  if claims->>'iss' = 'https://clerk.kronnertec.com.br' then
    if claims->>'role' is distinct from 'authenticated'
      or subject not like 'user_%'
      or claims->>'email_verified' is distinct from 'true'
      or (azp <> '' and azp not in (
        'https://kronnertec.com.br',
        'https://www.kronnertec.com.br'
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

create or replace function public.kroner_sync_subscription(
  p_shop uuid,
  p_stripe_customer_id text,
  p_stripe_subscription_id text,
  p_status text,
  p_seat_limit integer,
  p_current_period_end timestamptz,
  p_event_created bigint default 0
) returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into kroner_private.shop_subscriptions (
    shop, stripe_customer_id, stripe_subscription_id, status, seat_limit,
    current_period_end, last_stripe_event_created, updated_at
  )
  values (
    p_shop, p_stripe_customer_id, p_stripe_subscription_id, p_status,
    greatest(1, least(101, coalesce(p_seat_limit, 1))),
    p_current_period_end, greatest(0, coalesce(p_event_created, 0)), now()
  )
  on conflict (shop) do update set
    stripe_customer_id = coalesce(excluded.stripe_customer_id, kroner_private.shop_subscriptions.stripe_customer_id),
    stripe_subscription_id = coalesce(excluded.stripe_subscription_id, kroner_private.shop_subscriptions.stripe_subscription_id),
    status = excluded.status,
    seat_limit = excluded.seat_limit,
    current_period_end = excluded.current_period_end,
    last_stripe_event_created = greatest(kroner_private.shop_subscriptions.last_stripe_event_created, excluded.last_stripe_event_created),
    updated_at = now()
  where (
    excluded.last_stripe_event_created = 0
    and kroner_private.shop_subscriptions.status not in ('disputed', 'refunded')
  )
  or (
    excluded.last_stripe_event_created > 0
    and excluded.last_stripe_event_created >= kroner_private.shop_subscriptions.last_stripe_event_created
  );
end;
$$;

revoke all on function public.kroner_sync_subscription(uuid, text, text, text, integer, timestamptz, bigint) from public, anon, authenticated;
grant execute on function public.kroner_sync_subscription(uuid, text, text, text, integer, timestamptz, bigint) to service_role;
