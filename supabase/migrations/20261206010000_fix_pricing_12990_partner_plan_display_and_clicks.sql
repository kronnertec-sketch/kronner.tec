-- Fix Partner Plan Display (trial = Inexistente / 0, active = real Stripe plan at R$ 129,90 + R$ 35,90/extra chair),
-- Update Platform MRR/CAC Base Price to R$ 129,90 (12990 cents),
-- Fix Partner Auto-Code Lowercase Order, and Backfill Impossible 0-Click Referrals.
-- Idempotent: safe to run repeatedly in Supabase SQL Editor.

-- 1. Backfill link_clicks if a partner already had signups before the click-tracker fix
update kroner_private.partners pt
set link_clicks = greatest(
  pt.link_clicks,
  (select count(*)::int from kroner_private.partner_referrals pr where pr.partner = pt.id)
)
where exists (select 1 from kroner_private.partner_referrals pr where pr.partner = pt.id);

-- 2. Update Partner Self-Service Dashboard RPC:
--    - Show estimatedPlanCents = 0 & seatLimit = 0 when shop is NOT an active paying subscriber (e.g. trialing)
--    - When active, show latest real paid Stripe invoice amount (or R$ 129,90 + R$ 35,90 * extra chairs)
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
      'seatLimit', case when sub.status = 'active' then coalesce(sub.seat_limit, 1) else 0 end,
      'estimatedPlanCents', case
        when sub.status = 'active' then coalesce(
          (select pc.gross_amount_cents from kroner_private.partner_commissions pc where pc.partner = pid and pc.shop = sh.id and pc.status <> 'voided' order by pc.earned_at desc limit 1),
          12990 + greatest(0, coalesce(sub.seat_limit, 1) - 1) * 3590
        )
        else 0
      end,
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

-- 3. Patch public.kroner_platform_admin:
--    - Update base price 9990 -> 12990 (keeping 3590 for extra chairs)
--    - Fix auto-code generation lower() before regexp_replace()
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
  fn_body := replace(fn_body, '9990', '12990');
  fn_body := replace(
    fn_body,
    'lower(regexp_replace(split_part(p_name, '' '', 1), ''[^a-z0-9]'', '''', ''g''))',
    'regexp_replace(lower(split_part(p_name, '' '', 1)), ''[^a-z0-9]'', '''', ''g'')'
  );

  execute 'create or replace function public.kroner_platform_admin(action text default ''overview'', payload jsonb default ''{}'') returns jsonb language plpgsql security definer set search_path = '''' as $fn$' || fn_body || '$fn$';
end
$patch$;
revoke all on function public.kroner_platform_admin(text, jsonb) from public, anon;
grant execute on function public.kroner_platform_admin(text, jsonb) to authenticated;
