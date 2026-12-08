import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isAllowedPushEndpoint } from '../lib/server-push';
import { formatRpcError } from '../lib/supabase';
import { toWhatsAppDigits } from '../components/painel/ClientsPanel';
import { today } from '../lib/domain';

test('isAllowedPushEndpoint allows only official browser Web Push services and blocks SSRF', () => {
  // Valid official push endpoints
  assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc123'), true);
  assert.equal(isAllowedPushEndpoint('https://web.push.apple.com/QABCD12345'), true);
  assert.equal(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/xyz'), true);
  assert.equal(isAllowedPushEndpoint('https://wns2-bl2p.notify.windows.com/w/?token=abc'), true);
  assert.equal(isAllowedPushEndpoint('https://use1.push.samsungosp.com/v1/push/abc'), true);

  // Blocked SSRF / invalid endpoints
  assert.equal(isAllowedPushEndpoint('http://fcm.googleapis.com/fcm/send/abc'), false);
  assert.equal(isAllowedPushEndpoint('https://localhost/internal'), false);
  assert.equal(isAllowedPushEndpoint('https://127.0.0.1/admin'), false);
  assert.equal(isAllowedPushEndpoint('https://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedPushEndpoint('https://evil.example/fcm/send/abc'), false);
  assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.example/send/abc'), false);
  assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/fcm/send/abc'), false);
  assert.equal(isAllowedPushEndpoint('https://user:pass@fcm.googleapis.com/fcm/send/abc'), false);
  assert.equal(isAllowedPushEndpoint('https://fcm.googleapis.com/'), false);
  assert.equal(isAllowedPushEndpoint(''), false);
});

test('today(tz) returns valid YYYY-MM-DD for supported Brazilian timezones', () => {
  for (const tz of ['America/Sao_Paulo', 'America/Manaus', 'America/Rio_Branco', 'America/Noronha']) {
    assert.match(today(tz), /^\d{4}-\d{2}-\d{2}$/);
  }
});

test('Round 4 SQL migration enforces PL/pgSQL ambiguity, IDOR, and search_path invariants', () => {
  const migrationPath = path.join(
    process.cwd(),
    'supabase/migrations/20261125040000_audit_round4_hardening.sql'
  );
  const sql = fs.readFileSync(migrationPath, 'utf8');

  // Guard against known PL/pgSQL ambiguous column regressions
  assert.equal(sql.includes('to_jsonb(ch)'), false, 'Found ambiguous to_jsonb(ch) in SQL');
  assert.equal(
    /where[^\n]*\band action\s*=/i.test(sql),
    false,
    'Found unqualified "and action =" in WHERE clause'
  );

  // Guard against unverified phone auto-linking IDOR in public booking
  assert.equal(
    sql.includes("where shop = sid and user_id is null and phone = payload->>'phone'"),
    false,
    'Unverified phone auto-linking must stay removed from public booking'
  );

  // Guard against untyped record crash in kroner_client_profile
  const profileMatch = sql.match(
    /create or replace function public\.kroner_client_profile[\s\S]*?grant execute on function public\.kroner_client_profile/
  );
  assert.ok(profileMatch, 'kroner_client_profile must exist in Round 4 migration');
  assert.equal(
    profileMatch[0].includes('rec record;'),
    false,
    'kroner_client_profile must use typed variables, not untyped record'
  );

  // Verify every SECURITY DEFINER function pins search_path = ''
  const fnDecls = sql.match(/create or replace function[\s\S]*?as \$/gi) || [];
  assert.ok(fnDecls.length >= 10, 'Expected hardened functions in Round 4 migration');
  for (const decl of fnDecls) {
    if (/security definer/i.test(decl)) {
      assert.match(decl, /set search_path\s*(=|to)\s*''/i, `Missing search_path='' in: ${decl.slice(0, 80)}`);
    }
  }
});

test('Service worker blocks protocol-relative URLs and enforces same-origin navigation', () => {
  const sw = fs.readFileSync(path.join(process.cwd(), 'public/sw.js'), 'utf8');
  assert.ok(sw.includes("startsWith('//')"), 'sw.js must reject protocol-relative URLs');
  assert.ok(sw.includes('resolved.origin === origin'), 'sw.js must verify same-origin before navigating');
});

test('Buffer release SQL migration enforces search_path, lock order, and access grants', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261125050000_buffer_release.sql'),
    'utf8'
  );
  assert.ok(sql.includes('buffer_released'), 'Must add and check buffer_released');
  assert.ok(
    sql.includes('security definer set search_path = \'\''),
    'kroner_release_buffer must pin search_path'
  );
  assert.ok(
    sql.includes('revoke all on function public.kroner_release_buffer(uuid) from public, anon'),
    'kroner_release_buffer must revoke public and anon access'
  );
  assert.ok(
    sql.indexOf('from kroner_private.shops where id = v_shop for update') <
      sql.indexOf('from kroner_private.appointments\n  where id = p_appointment'),
    'Must lock shops before appointments'
  );
});

test('Overtime slots SQL migration respects overtimeMinutes and preserves buffer_released', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261125060000_overtime_slots.sql'),
    'utf8'
  );
  assert.ok(sql.includes('overtimeMinutes'), 'chair_slots must read cfg.overtimeMinutes');
  assert.ok(sql.includes('overtime_minutes'), 'chair_slots must apply overtime_minutes');
  assert.ok(sql.includes('buffer_released'), 'chair_slots must preserve buffer_released support');
  assert.ok(sql.includes("set search_path = ''"), 'chair_slots must pin search_path');
  assert.ok(
    sql.includes('while cursor_t < period_hi'),
    'chair_slots must prevent bookings starting at or after closing/period_hi'
  );
});

test('formatRpcError allows safe P0001 business messages and masks raw Postgres errors', () => {
  assert.equal(
    formatRpcError({ code: 'P0001', message: 'Já existe um atendimento nesse horário. Escolha outro.' }).message,
    'Já existe um atendimento nesse horário. Escolha outro.'
  );
  assert.equal(
    formatRpcError({ code: '22P02', message: 'invalid input syntax for type uuid: "abc"' }).message,
    'Não foi possível concluir a operação. Revise os dados e tente novamente.'
  );
  assert.equal(
    formatRpcError({
      code: '23514',
      message: 'new row for relation "services" violates check constraint "services_duration_check"',
    }).message,
    'Não foi possível concluir a operação. Revise os dados e tente novamente.'
  );
  assert.equal(
    formatRpcError({ code: '42883', message: 'operator does not exist: uuid = text' }).message,
    'Não foi possível concluir a operação. Revise os dados e tente novamente.'
  );
  assert.equal(
    formatRpcError({ code: 'P0001', message: 'error in kroner_private.shops relation "shops"' }).message,
    'Não foi possível concluir a operação. Revise os dados e tente novamente.'
  );
});

test('13-Point Security Audit SQL & API routes enforce all critical hardening invariants', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261125070000_security_audit_13points.sql'),
    'utf8'
  );

  // Point 8A (HIGH): active chairs <= seat_limit + fail-closed NULL + no grace on trialing
  assert.ok(sql.includes('sub.current_period_end is not null'), 'shop_entitled must fail closed on NULL');
  assert.match(sql, /sub\.status = 'trialing'\s+and sub\.current_period_end > now\(\)/, 'trialing must not have 3d grace');
  assert.ok(sql.includes('<= sub.seat_limit'), 'shop_entitled must enforce active chairs <= seat_limit');

  // Point 9A: no DECLARE-section payload casts in kroner_management / kroner_pos
  assert.equal(sql.includes("op uuid := nullif(payload->>'request_id'"), false, 'DECLARE cast escapes EXCEPTION block');
  assert.equal(sql.includes("discount int := coalesce(nullif(payload->>'discount'"), false, 'DECLARE cast escapes EXCEPTION block');

  // Point 10 (MEDIUM): trial_claims phone ledger + RLS + REVOKE
  assert.ok(sql.includes('create table if not exists kroner_private.trial_claims'), 'trial_claims table missing');
  assert.ok(sql.includes('alter table kroner_private.trial_claims enable row level security'), 'trial_claims RLS missing');
  assert.ok(sql.includes('revoke all on kroner_private.shop_subscriptions from public, anon, authenticated'), 'shop_subscriptions REVOKE missing');

  // Point 4.1 (MEDIUM): employee workspace strips owner, fees, client user_id, and other prices
  assert.ok(sql.includes("(to_jsonb(s) - 'owner')"), 'employee workspace must omit shop owner');
  assert.ok(sql.includes("to_jsonb(x) - 'user_id'"), 'employee workspace must omit client user_id');
  assert.ok(sql.includes("sv_item - 'price'"), 'employee workspace must strip non-finance appointment service prices');

  // Point 4.2 + 9A: kroner_release_buffer uses uid uuid & authorizes before shop lock
  const rb = sql.slice(sql.indexOf('create or replace function public.kroner_release_buffer'));
  assert.ok(rb.includes('uid uuid := kroner_private.current_user_id();'), 'kroner_release_buffer must declare uid uuid');
  assert.ok(
    rb.indexOf('from kroner_private.professionals') < rb.indexOf('from kroner_private.shops where id = me.shop for update'),
    'kroner_release_buffer must authorize caller before locking shops'
  );

  // Point 4.3: partner cannot assign partner role
  assert.ok(sql.includes("if selected_role = 'partner' and me.role <> 'owner'"), 'partner promotion guard missing');

  // Point 6.1 & 6.2: soft-deleted/inactive data & push cleanup
  assert.ok(sql.includes("set status = 'inactive', invite_hash = null, email = null"), 'decline must clear email PII');
  assert.ok(sql.includes('delete from kroner_private.push_subscriptions'), 'deactivate must purge push_subscriptions');
  assert.ok(sql.includes("and pr.status = 'active'"), 'kroner_claim_appointment_pushes must verify active professional');

  // No ambiguous SQL regressions & every SECURITY DEFINER pins search_path
  assert.equal(sql.includes('to_jsonb(ch)'), false, 'ambiguous to_jsonb(ch) regression');
  assert.equal(/where[^\n]*\band action\s*=/i.test(sql), false, 'unqualified action = regression');
  const fnDecls = sql.match(/create or replace function[\s\S]*?as \$/gi) || [];
  assert.ok(fnDecls.length >= 8, 'expected hardened functions in 13-point migration');
  for (const decl of fnDecls) {
    if (/security definer/i.test(decl)) {
      assert.match(decl, /set search_path\s*(=|to)\s*''/i, `Missing search_path in: ${decl.slice(0, 80)}`);
    }
  }

  // Point 8A + 10 + 11B in API routes
  const billingRoute = fs.readFileSync(path.join(process.cwd(), 'app/api/assinatura/route.ts'), 'utf8');
  assert.ok(billingRoute.includes('if (count < extraChairsInShop)'), 'cadeiras must reject count < extraChairsInShop');
  assert.equal(billingRoute.includes('trial_period_days: 15'), false, 'must not grant unconditional fresh 15d Stripe trial');
  assert.ok(billingRoute.includes('trial_end: remainingTrialEndUnix'), 'must cap Stripe trial to remaining local trial');

  const webhookRoute = fs.readFileSync(path.join(process.cwd(), 'app/api/stripe/webhook/route.ts'), 'utf8');
  assert.ok(webhookRoute.includes("case 'charge.refunded':"), 'webhook must handle charge.refunded');
  assert.ok(webhookRoute.includes("case 'charge.dispute.created':"), 'webhook must handle charge.dispute.created');
});

test('Post-cutover lockdown enforces production-only Clerk issuer, removes dangling vercel.app origin, and protects disputed status', () => {
  const lockdownSql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261128010000_lockdown_prod_issuer_and_sync.sql'),
    'utf8'
  );
  // Only check executable SQL statements (strip SQL line comments)
  const sqlCode = lockdownSql.replace(/--.*$/gm, '');
  assert.ok(sqlCode.includes("claims->>'iss' = 'https://clerk.kronnertec.com.br'"), 'Must require production Clerk issuer');
  assert.equal(sqlCode.includes('electric-ibex-2341.clerk.accounts.dev'), false, 'Must not allow dev Clerk issuer in prod SQL');
  assert.equal(sqlCode.includes('kronner.vercel.app'), false, 'Must not allow retired kronner.vercel.app in prod SQL');
  assert.ok(
    sqlCode.includes("status not in ('disputed', 'refunded')"),
    'Untimestamped sync must not overwrite disputed/refunded status'
  );

  const nextCfg = fs.readFileSync(path.join(process.cwd(), 'next.config.ts'), 'utf8');
  assert.equal(nextCfg.includes('electric-ibex-2341.clerk.accounts.dev'), false, 'CSP fallback must point to production Clerk');
  assert.ok(nextCfg.includes('clerkAccountsHost'), 'CSP must allow accounts.kronnertec.com.br');
});

test('toWhatsAppDigits normalizes Brazilian numbers to 55 prefix for wa.me links', () => {
  assert.equal(toWhatsAppDigits('+5534999998888'), '5534999998888');
  assert.equal(toWhatsAppDigits('(34) 99999-8888'), '5534999998888');
  assert.equal(toWhatsAppDigits('3432101234'), '553432101234');
  assert.equal(toWhatsAppDigits(''), '');
});

test('30-day trial, registered-only client list, and founder platform admin isolation invariants', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261201000000_trial30_manual_clients_and_founder_admin.sql'),
    'utf8'
  );
  const sqlCode = sql.replace(/--.*$/gm, '');

  // 30-day trial enforced in SQL; no 15-day trial fallback in code
  assert.ok(sqlCode.includes("now() + interval '30 days'"), 'create_shop must grant 30-day trial');
  assert.equal(sqlCode.includes("interval '15 days'"), false, 'SQL must not keep 15-day trial');

  // Strict platform admin authorization (verified kronner.tec@gmail.com + current_user_id prod Clerk check)
  assert.ok(sqlCode.includes("= 'kronner.tec@gmail.com'"), 'Founder admin must lock exact email');
  assert.ok(sqlCode.includes("auth.jwt()->>'email_verified'"), 'Founder admin must verify email_verified');
  assert.ok(sqlCode.includes('not kroner_private.is_platform_admin()'), 'kroner_billing_context must exempt founder');
  assert.ok(
    sqlCode.includes('revoke all on function public.kroner_platform_admin(text, jsonb) from public, anon'),
    'kroner_platform_admin must revoke public/anon'
  );
  assert.ok(
    sqlCode.includes('alter table kroner_private.link_metrics enable row level security'),
    'link_metrics must enable RLS'
  );
  assert.ok(
    sqlCode.includes('revoke all on kroner_private.link_metrics from public, anon, authenticated'),
    'link_metrics must revoke direct client access'
  );

  // Employee workspace preserves user_id stripping while exposing is_registered boolean
  assert.ok(
    sqlCode.includes("(to_jsonb(x) - 'user_id') || jsonb_build_object('is_registered', x.user_id is not null)"),
    'Employee workspace must omit client user_id UUID while exposing is_registered boolean'
  );

  // Security definer search_path checks on every function in the new migration
  const fnDecls = sql.match(/create or replace function[\s\S]*?as \$/gi) || [];
  assert.ok(fnDecls.length >= 5, 'Expected functions in 30d/admin migration');
  for (const decl of fnDecls) {
    if (/security definer/i.test(decl)) {
      assert.match(decl, /set search_path\s*(=|to)\s*''/i, `Missing search_path='' in: ${decl.slice(0, 80)}`);
    }
  }
  assert.equal(/where[^\n]*\band action\s*=/i.test(sqlCode), false, 'Unqualified action = regression');

  // Client visibility split in ClientsPanel (all + inactive30 = registered only; pending/overdue = all)
  const clientsPanel = fs.readFileSync(path.join(process.cwd(), 'components/painel/ClientsPanel.tsx'), 'utf8');
  assert.match(clientsPanel, /registeredClients\s*\.filter\(matchClient\)/, 'All tab must filter registered clients only');
  assert.ok(clientsPanel.includes('for (const client of registeredClients)'), 'Inactive30 tab must exclude manual clients');

  // Manual booking autocomplete & payload.client preservation in app/painel/page.tsx
  const painel = fs.readFileSync(path.join(process.cwd(), 'app/painel/page.tsx'), 'utf8');
  assert.equal(painel.includes("payload.client=''"), false, 'manual_book must preserve imported registered client id');
  assert.ok(painel.includes('<PlatformAdminDashboard'), 'painel must render founder admin dashboard');

  // Copy updated from 15 dias -> 30 dias across Subscription and landings
  const subComp = fs.readFileSync(path.join(process.cwd(), 'components/Subscription.tsx'), 'utf8');
  assert.ok(subComp.includes('30 dias'), 'Subscription must advertise 30-day trial');
  assert.equal(subComp.includes('15 dias'), false, 'Subscription must not mention 15-day trial');

  // Membership billing timing, ShareGuide client preview, WhatsApp autopilot step, & mobile admin nav
  const mSql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261202000000_membership_billing_timing_and_fixes.sql'),
    'utf8'
  );
  assert.ok(mSql.includes('billing_timing'), 'Membership migration must add billing_timing');
  assert.ok(mSql.includes('frequency'), 'Membership migration must add frequency');
  assert.ok(mSql.includes('lower(slug) = lower(trim('), 'Public lookup must normalize slug');
  assert.ok(mSql.includes('on conflict on constraint link_metrics_pkey'), 'Must avoid ambiguous day variable in ON CONFLICT');

  const shareGuide = fs.readFileSync(path.join(process.cwd(), 'components/share-guide.tsx'), 'utf8');
  assert.ok(shareGuide.includes('Testar meu link como cliente'), 'ShareGuide must provide client preview link');

  const adminDash = fs.readFileSync(path.join(process.cwd(), 'components/painel/PlatformAdminDashboard.tsx'), 'utf8');
  assert.ok(adminDash.includes('kr-admin-mobile-tabs'), 'Founder console must include mobile tab navigation');
  assert.ok(adminDash.includes('partner_renew'), 'Founder console must support 12m partner renewal');
});

test('Affiliates/Partners program & non-blocking vacation/holiday conflict security invariants', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261205000000_affiliates_partners_and_vacation_conflicts.sql'),
    'utf8'
  );
  const sqlCode = sql.replace(/--.*$/gm, '');

  // Partner tables have RLS & REVOKE ALL
  for (const tbl of ['kroner_private.partners', 'kroner_private.partner_referrals', 'kroner_private.partner_commissions']) {
    assert.ok(sqlCode.includes(`alter table ${tbl} enable row level security`), `Missing RLS on ${tbl}`);
    assert.ok(sqlCode.includes(`revoke all on ${tbl} from public, anon, authenticated`), `Missing REVOKE ALL on ${tbl}`);
  }

  // Commission recording is service_role-only, idempotent by stripe_invoice_id, capped at 12 payments, 15% (0.15)
  assert.ok(sqlCode.includes('v_ref.payments_credited >= 12'), 'Must cap partner commissions at 12 payments');
  assert.ok(sqlCode.includes('on conflict (stripe_invoice_id) do nothing'), 'Must deduplicate commissions by stripe_invoice_id');
  assert.ok(sqlCode.includes('grant execute on function public.kroner_record_partner_commission(text, text, integer, integer, timestamptz) to service_role'), 'Only service_role may record partner commissions');
  assert.ok(sqlCode.includes("if p_pass <> '87654321'"), 'Partner 12m renewal password check must run server-side');

  // Every SECURITY DEFINER function pins search_path = ''
  const fnDecls = sql.match(/create or replace function[\s\S]*?as \$/gi) || [];
  assert.ok(fnDecls.length >= 7, 'Expected hardened functions in partner migration');
  for (const decl of fnDecls) {
    if (/security definer/i.test(decl)) {
      assert.match(decl, /set search_path\s*(=|to)\s*''/i, `Missing search_path='' in: ${decl.slice(0, 80)}`);
    }
  }

  // Stripe webhook credits partner commission only on invoice.paid / invoice.payment_succeeded
  const webhook = fs.readFileSync(path.join(process.cwd(), 'app/api/stripe/webhook/route.ts'), 'utf8');
  assert.ok(webhook.includes("case 'invoice.paid':"), 'Webhook must handle invoice.paid');
  assert.ok(webhook.includes("kroner_record_partner_commission"), 'Webhook must call kroner_record_partner_commission');
});

test('Partner configurable commission %, CAC evolution & Stripe churn/billing reason invariants', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261205010000_partner_commission_pct_cac_and_churn_reasons.sql'),
    'utf8'
  );
  const sqlCode = sql.replace(/--.*$/gm, '');

  assert.ok(sqlCode.includes('alter table kroner_private.billing_events enable row level security'), 'Missing RLS on billing_events');
  assert.ok(sqlCode.includes('revoke all on kroner_private.billing_events from public, anon, authenticated'), 'Missing REVOKE ALL on billing_events');
  assert.ok(sqlCode.includes('grant execute on function public.kroner_record_billing_event(text, text, text, uuid, text, text, integer, timestamptz) to service_role'), 'Only service_role may record billing events');
  assert.ok(sqlCode.includes('add column if not exists commission_pct numeric(5,2)'), 'Partner commission_pct column must be configurable');
  assert.ok(sqlCode.includes('partner_update_commission'), 'Admin RPC must support partner_update_commission');
  assert.ok(sqlCode.includes('churnAndBilling'), 'Admin overview must expose churnAndBilling analytics');
  assert.ok(sqlCode.includes('post12mRetainedShops'), 'Partner overview must expose post-12m retained shops for CAC');

  const fnDecls = sql.match(/create or replace function[\s\S]*?as \$/gi) || [];
  assert.ok(fnDecls.length >= 3, 'Expected hardened functions in CAC/churn migration');
  for (const decl of fnDecls) {
    if (/security definer/i.test(decl)) {
      assert.match(decl, /set search_path\s*(=|to)\s*''/i, `Missing search_path='' in: ${decl.slice(0, 80)}`);
    }
  }

  const webhook = fs.readFileSync(path.join(process.cwd(), 'app/api/stripe/webhook/route.ts'), 'utf8');
  assert.ok(webhook.includes('kroner_record_billing_event'), 'Webhook must record billing/churn events');
  assert.ok(webhook.includes("eventKind: 'payment_failed'"), 'Webhook must record card/payment failures');
  assert.ok(webhook.includes("eventKind: 'subscription_canceled'"), 'Webhook must record cancellation reasons');
  assert.ok(webhook.includes("eventKind: 'refund'"), 'Webhook must record refunds');
});

test('Manual booking optional phone & walk-in client DB cleanup invariants', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261206000000_manual_booking_optional_phone_and_walkin_cleanup.sql'),
    'utf8'
  );
  assert.ok(sql.includes('alter column client drop not null'), 'appointments.client must be nullable for walk-in unlink');
  assert.ok(sql.includes("walkin_phone <> ''"), 'manual_book must allow empty optional phone');
  assert.ok(sql.includes('delete from kroner_private.clients where id = c.client and shop = sid and user_id is null'), 'pay must delete walk-in client row once fully paid');
});

test('Referral click API, R$ 129,90 pricing & trialing plan display invariants', () => {
  const refRoute = fs.readFileSync(path.join(process.cwd(), 'app/api/ref/route.ts'), 'utf8');
  const tracker = fs.readFileSync(path.join(process.cwd(), 'components/ReferralTracker.tsx'), 'utf8');
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261206010000_fix_pricing_12990_partner_plan_display_and_clicks.sql'),
    'utf8'
  );
  const webhook = fs.readFileSync(path.join(process.cwd(), 'app/api/stripe/webhook/route.ts'), 'utf8');

  assert.ok(refRoute.includes('kroner_track_referral_click'), 'Ref API must call kroner_track_referral_click');
  assert.ok(tracker.includes("fetch('/api/ref'") && tracker.includes('keepalive: true'), 'ReferralTracker must POST /api/ref with keepalive');
  assert.ok(sql.includes("when sub.status = 'active'") && sql.includes('12990'), 'Partner dashboard must show 0 for trialing and 12990 for active base plan');
  assert.ok(webhook.includes('`invoice:${invoice.id}`') && webhook.includes('if (commErr)'), 'Webhook must deduplicate invoice_paid by invoice id and propagate commission RPC errors');
});

test('Agenda swap_appointments & flexible membership invariants', () => {
  const sql = fs.readFileSync(
    path.join(process.cwd(), 'supabase/migrations/20261208000000_swap_appointments_and_membership_flex.sql'),
    'utf8'
  );
  assert.ok(sql.includes("action = ''swap_appointments''"), 'API must support swap_appointments');
  assert.ok(sql.includes("apt1.status <> ''booked'' or apt2.status <> ''booked''"), 'swap_appointments must require both appointments to be booked');
  assert.ok(sql.includes("m_phone <> ''"), 'membership must allow optional phone for unregistered walk-in clients');
});
