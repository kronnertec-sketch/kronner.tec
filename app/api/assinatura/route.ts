import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseEnv, resolvePublicOrigin } from '@/lib/server-origin';
import { syncShopSubscription } from '@/lib/server-billing-sync';

export const dynamic = 'force-dynamic';

type CachedPrices = { basePrice: string; seatPrice: string; expiresAt: number };
let cachedPrices: CachedPrices | null = null;

/**
 * Preços do Stripe: usa as variáveis de ambiente se existirem; senão busca pelos
 * lookup_keys criados na conta (kroner_base_monthly / kroner_chair_monthly) com cache de 5 min.
 */
async function resolvePrices(stripe: Stripe) {
  const envBase = process.env.STRIPE_BASE_PRICE_ID?.trim();
  const envSeat = process.env.STRIPE_CHAIR_PRICE_ID?.trim();
  if (envBase && envSeat) return { basePrice: envBase, seatPrice: envSeat };

  if (cachedPrices && cachedPrices.expiresAt > Date.now()) {
    return { basePrice: cachedPrices.basePrice, seatPrice: cachedPrices.seatPrice };
  }

  const found = await stripe.prices.list({
    lookup_keys: ['kroner_base_monthly', 'kroner_chair_monthly'],
    active: true,
    limit: 2,
  });
  const base = envBase || found.data.find(p => p.lookup_key === 'kroner_base_monthly')?.id;
  const seat = envSeat || found.data.find(p => p.lookup_key === 'kroner_chair_monthly')?.id;
  if (!base || !seat) throw new Error('Preços da Kronner não encontrados no Stripe.');
  cachedPrices = { basePrice: base, seatPrice: seat, expiresAt: Date.now() + 5 * 60 * 1000 };
  return { basePrice: base, seatPrice: seat };
}

// [MÉDIA-03] Bounded FIFO per-shop rate limiter (max 30 req/min per shop, max 1,000 keys)
const BILLING_RATE_WINDOW_MS = 60 * 1000;
const BILLING_RATE_MAX = 30;
const BILLING_MAP_CAP = 1000;
const billingRequests = new Map<string, number[]>();

function isBillingRateLimited(shopId: string): boolean {
  const now = Date.now();
  const timestamps = (billingRequests.get(shopId) ?? []).filter(t => now - t < BILLING_RATE_WINDOW_MS);
  if (timestamps.length >= BILLING_RATE_MAX) {
    billingRequests.set(shopId, timestamps);
    return true;
  }
  timestamps.push(now);
  billingRequests.set(shopId, timestamps);
  while (billingRequests.size > BILLING_MAP_CAP) {
    const oldestKey = billingRequests.keys().next().value;
    if (oldestKey === undefined) break;
    billingRequests.delete(oldestKey);
  }
  return false;
}

const reply = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

function isAllowlistedTestShop(shopId: string): boolean {
  const raw = process.env.KRONER_TEST_SHOP_IDS?.trim();
  if (!raw) return false;
  return raw
    .split(',')
    .map(v => v.trim().toLowerCase())
    .filter(Boolean)
    .includes(shopId.toLowerCase());
}

export function GET() {
  return reply({ available: true });
}

export async function POST(request: Request) {
  const token = request.headers.get('authorization');
  if (!token?.startsWith('Bearer ')) return reply({ error: 'Entre com sua conta.' }, 401);

  const origin = resolvePublicOrigin(request);
  if (!origin) {
    return reply({ error: 'Origem pública da aplicação não configurada.' }, 503);
  }

  const supabaseEnv = getSupabaseEnv();
  if (!supabaseEnv) {
    return reply({ error: 'Serviço de dados não configurado.' }, 503);
  }

  const body = await request.json().catch(() => null);
  if (!body || !['status', 'iniciar', 'cadeiras', 'portal'].includes(body.action)) {
    return reply({ error: 'Operação inválida.' }, 400);
  }

  // Autentica e valida o titular da barbearia criptograficamente via Supabase + Clerk JWKS
  const api = createClient(supabaseEnv.url, supabaseEnv.publishableKey, {
    accessToken: async () => token.slice(7).trim(),
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let shop: string | null = null;
  let persistedCustomerId: string | null = null;
  let extraChairsInShop = 0;
  let localTrialEnd: string | null = null;
  let localSubStatus: string | null = null;
  let phoneRecorded = false;
  let phoneTrialClaimed = false;
  let isPartner = false;

  const ctxRes = await api.rpc('kroner_billing_context');
  if (!ctxRes.error && ctxRes.data && typeof ctxRes.data === 'object') {
    const ctx = ctxRes.data as {
      shop?: unknown;
      stripeCustomerId?: unknown;
      extraChairs?: unknown;
      localTrialEnd?: unknown;
      localSubStatus?: unknown;
      phoneRecorded?: unknown;
      phoneTrialClaimed?: unknown;
      isPartner?: unknown;
    };
    if (typeof ctx.shop === 'string') shop = ctx.shop;
    if (typeof ctx.stripeCustomerId === 'string' && ctx.stripeCustomerId.startsWith('cus_')) {
      persistedCustomerId = ctx.stripeCustomerId;
    }
    if (typeof ctx.extraChairs === 'number' && Number.isFinite(ctx.extraChairs)) {
      extraChairsInShop = Math.max(0, Math.min(100, Math.trunc(ctx.extraChairs)));
    }
    if (typeof ctx.localTrialEnd === 'string' && !Number.isNaN(Date.parse(ctx.localTrialEnd))) {
      localTrialEnd = ctx.localTrialEnd;
    }
    if (typeof ctx.localSubStatus === 'string') {
      localSubStatus = ctx.localSubStatus;
    }
    if (ctx.phoneRecorded === true) {
      phoneRecorded = true;
    }
    if (ctx.phoneTrialClaimed === true) {
      phoneTrialClaimed = true;
    }
    if (ctx.isPartner === true) {
      isPartner = true;
    }
  } else {
    const ownerRes = await api.rpc('kroner_billing_owner');
    if (ownerRes.error) return reply({ error: 'Não foi possível validar o titular da barbearia.' }, 503);
    if (typeof ownerRes.data === 'string') shop = ownerRes.data;
  }

  if (typeof shop !== 'string' || !/^[a-f0-9-]{36}$/i.test(shop)) {
    return reply({ error: 'Somente a conta principal pode gerenciar a assinatura.' }, 403);
  }

  if (isBillingRateLimited(shop)) {
    return reply({ error: 'Muitas consultas de assinatura. Aguarde um minuto.' }, 429);
  }

  // Opcional: bypass de testes ou conta de Parceiro Oficial (vitalício sem cobrança)
  if (isPartner || isAllowlistedTestShop(shop)) {
    if (body.action === 'status') {
      return reply({
        status: 'active',
        extras: 99,
        trialEnd: null,
        isTestAccount: true,
        isPartnerAccount: isPartner,
      });
    }
    if (body.action === 'cadeiras') {
      return reply({ ok: true, isTestAccount: true, isPartnerAccount: isPartner });
    }
    return reply({ url: origin + '/painel', isTestAccount: true, isPartnerAccount: isPartner });
  }

  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) return reply({ error: 'A cobrança ainda aguarda configuração na Vercel.' }, 503);

  const stripe = new Stripe(key);

  try {
    const { basePrice, seatPrice } = await resolvePrices(stripe);

    // [MÉDIA-03] Prefer persisted stripe_customer_id to avoid hitting Stripe's 20 req/s Search quota
    let customer: Stripe.Customer | undefined;
    if (persistedCustomerId) {
      const retrieved = await stripe.customers.retrieve(persistedCustomerId).catch(() => null);
      if (retrieved && !('deleted' in retrieved && retrieved.deleted) && retrieved.metadata?.kroner_shop === shop) {
        customer = retrieved;
      }
    }

    if (!customer) {
      const matches = await stripe.customers.search({
        query: "metadata['kroner_shop']:'" + shop + "'",
        limit: 2,
      });
      if (matches.data.length > 1) {
        return reply({ error: 'Cadastro de cobrança duplicado. Contate o suporte.' }, 409);
      }
      customer = matches.data[0];
    }

    if (!customer && body.action === 'iniciar') {
      customer = await stripe.customers.create(
        { metadata: { kroner_shop: shop } },
        { idempotencyKey: 'kroner-customer-' + shop }
      );
    }
    if (!customer) {
      return body.action === 'status'
        ? reply({ status: 'sem_assinatura', extras: extraChairsInShop })
        : reply({ error: 'Inicie a assinatura antes de acessar a cobrança.' }, 409);
    }

    const history = await stripe.subscriptions.list({ customer: customer.id, status: 'all', limit: 100 });
    const subscription = history.data.find(
      s => s.items.data.some(i => i.price.id === basePrice) && !['canceled', 'incomplete_expired'].includes(s.status)
    );
    const seat = subscription?.items.data.find(i => i.price.id === seatPrice);

    const rawPeriodEndUnix = subscription
      ? subscription.items.data.reduce<number | null>((acc, item) => {
          const end = item.current_period_end;
          if (typeof end !== 'number') return acc;
          return acc === null ? end : Math.max(acc, end);
        }, null)
      : null;
    const periodEndUnix =
      rawPeriodEndUnix ??
      (subscription && typeof subscription.trial_end === 'number' ? subscription.trial_end : null);

    const latestBaseHistory = history.data.find(s =>
      s.items.data.some(i => i.price.id === basePrice)
    );
    if (subscription) {
      await syncShopSubscription({
        shop,
        stripeCustomerId: customer.id,
        stripeSubscriptionId: subscription.id,
        status: subscription.status,
        seatLimit: 1 + (seat?.quantity || 0),
        currentPeriodEnd: periodEndUnix ? new Date(periodEndUnix * 1000).toISOString() : null,
      });
    } else if (latestBaseHistory) {
      await syncShopSubscription({
        shop,
        stripeCustomerId: customer.id,
        stripeSubscriptionId: latestBaseHistory.id,
        status: latestBaseHistory.status,
        seatLimit: 1,
        currentPeriodEnd: null,
      });
    }

    if (body.action === 'status') {
      return reply({
        status: subscription?.status || 'sem_assinatura',
        extras: subscription ? seat?.quantity || 0 : extraChairsInShop,
        minExtras: extraChairsInShop,
        trialEnd: subscription?.trial_end,
      });
    }

    if (body.action === 'portal') {
      const result = await stripe.billingPortal.sessions.create({
        customer: customer.id,
        return_url: origin + '/painel',
      });
      return reply({ url: result.url });
    }

    if (body.action === 'cadeiras') {
      if (!subscription || !['trialing', 'active'].includes(subscription.status)) {
        return reply({ error: 'Ative sua assinatura para ajustar as cadeiras.' }, 409);
      }
      const count = body.quantity;
      if (!Number.isSafeInteger(count) || count < 0 || count > 100) {
        return reply({ error: 'Informe de 0 a 100 cadeiras adicionais.' }, 400);
      }
      // [AUDIT 8A] Never allow downgrading paid seats below currently active professionals + pending invites
      if (count < extraChairsInShop) {
        return reply(
          {
            error: `Você possui ${extraChairsInShop} cadeira(s) adicional(is) ativa(s) ou com convite pendente. Desative os excedentes na aba Funcionários antes de reduzir a assinatura.`,
          },
          409
        );
      }
      // [MÉDIA-04] Cap cardless trial subscriptions at 4 extra chairs (5 total) until payment method/active
      if (subscription.status === 'trialing' && !subscription.default_payment_method && count > 4) {
        return reply(
          { error: 'Durante o período gratuito sem cartão, o limite é de até 4 cadeiras adicionais (5 no total).' },
          409
        );
      }
      if ((seat?.quantity || 0) === count) return reply({ ok: true });

      const invoice = subscription.latest_invoice;
      if (invoice && subscription.status === 'active') {
        const latest = await stripe.invoices.retrieve(typeof invoice === 'string' ? invoice : invoice.id);
        if (latest.amount_remaining > 0) {
          return reply({ error: 'Regularize a fatura em aberto antes de ajustar cadeiras.' }, 409);
        }
      }

      const item = seat
        ? count
          ? { id: seat.id, quantity: count }
          : { id: seat.id, deleted: true }
        : { price: seatPrice, quantity: count };

      const isPaidIncrease = subscription.status === 'active' && count > (seat?.quantity || 0);
      const updated = await stripe.subscriptions.update(subscription.id, {
        items: [item],
        proration_behavior: isPaidIncrease ? 'always_invoice' : 'create_prorations',
        payment_behavior: 'error_if_incomplete',
      });

      const updatedRawPeriodEnd = updated.items.data.reduce<number | null>((acc, i) => {
        const end = i.current_period_end;
        if (typeof end !== 'number') return acc;
        return acc === null ? end : Math.max(acc, end);
      }, null);
      const updatedPeriodEnd =
        updatedRawPeriodEnd ?? (typeof updated.trial_end === 'number' ? updated.trial_end : null);

      const synced = await syncShopSubscription({
        shop,
        stripeCustomerId: customer.id,
        stripeSubscriptionId: updated.id,
        status: updated.status,
        seatLimit: 1 + count,
        currentPeriodEnd: updatedPeriodEnd ? new Date(updatedPeriodEnd * 1000).toISOString() : null,
      });
      if (!synced) {
        console.error('[assinatura/cadeiras] Stripe updated seats but Postgres sync failed for shop:', shop);
      }

      return reply({ ok: true, synced });
    }

    if (subscription) return reply({ error: 'Já existe assinatura para esta barbearia.' }, 409);

    const open = await stripe.checkout.sessions.list({ customer: customer.id, status: 'open', limit: 100 });
    const expectedExtraChairs = String(extraChairsInShop);
    const previous = open.data.find(
      s =>
        s.mode === 'subscription' &&
        s.client_reference_id === shop &&
        s.metadata?.extra_chairs === expectedExtraChairs
    );
    if (previous?.url) return reply({ url: previous.url });

    // Expire any stale open subscription sessions with an outdated extra_chairs count
    for (const stale of open.data) {
      if (stale.mode === 'subscription' && stale.client_reference_id === shop) {
        await stripe.checkout.sessions.expire(stale.id).catch(() => null);
      }
    }

    // Include any extra chairs added during the 30-day trial automatically in the Stripe Checkout
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{ price: basePrice, quantity: 1 }];
    if (extraChairsInShop > 0) {
      lineItems.push({ price: seatPrice, quantity: extraChairsInShop });
    }

    // [AUDIT 10] Prevent double-trial stacking (local DB trial + fresh Stripe trial) and phone reuse
    const stripeHasHistory = history.data.some(s => s.items.data.some(i => i.price.id === basePrice));
    const localTrialEndUnix =
      localSubStatus === 'trialing' && localTrialEnd
        ? Math.floor(Date.parse(localTrialEnd) / 1000)
        : null;
    const nowUnix = Math.floor(Date.now() / 1000);
    // Stripe requires trial_end to be at least 48h in the future; honor only remaining local trial window
    // and only when the shop has already recorded a valid phone not previously claimed by another shop.
    const remainingTrialEndUnix =
      !stripeHasHistory &&
      phoneRecorded &&
      !phoneTrialClaimed &&
      localTrialEndUnix !== null &&
      localTrialEndUnix - nowUnix >= 48 * 3600
        ? localTrialEndUnix
        : null;

    const session = await stripe.checkout.sessions.create(
      {
        customer: customer.id,
        client_reference_id: shop,
        metadata: { kroner_shop: shop, extra_chairs: expectedExtraChairs },
        mode: 'subscription',
        line_items: lineItems,
        allowed_payment_method_types: ['card'],
        payment_method_collection: remainingTrialEndUnix ? 'if_required' : 'always',
        subscription_data: {
          metadata: { kroner_shop: shop },
          ...(remainingTrialEndUnix
            ? {
                trial_end: remainingTrialEndUnix,
                trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
              }
            : {}),
        },
        success_url: origin + '/painel',
        cancel_url: origin + '/painel',
      },
      {
        idempotencyKey:
          'checkout-' +
          shop +
          '-' +
          extraChairsInShop +
          '-' +
          (remainingTrialEndUnix ? 't' : 'p') +
          '-' +
          Math.floor(Date.now() / 300000),
      }
    );
    return reply({ url: session.url });
  } catch {
    return reply(
      { error: 'O Stripe não conseguiu concluir a solicitação. Atualize a situação da assinatura antes de tentar novamente.' },
      502
    );
  }
}
