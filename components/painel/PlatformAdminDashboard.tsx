'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Building2,
  CalendarDays,
  CheckCircle2,
  Clock,
  ExternalLink,
  Link2,
  LogOut,
  MessageCircle,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  TrendingUp,
  Users,
} from 'lucide-react';
import { BrandLogo } from '@/components/BrandLogo';
import { money } from '@/lib/domain';
import { toWhatsAppDigits } from '@/components/painel/ClientsPanel';

type AdminKpis = {
  totalShops: number;
  activeEntitled: number;
  trialingShops: number;
  paidActiveShops: number;
  expiredOrInactive: number;
  setupIncomplete: number;
  sendingLinksShops: number;
  receivingVisitsShops: number;
  totalViewsWindow: number;
  totalSlotsWindow: number;
  totalSharesWindow: number;
  totalOnlineBooks: number;
  totalManualBooks: number;
  totalRegisteredClients: number;
  totalActiveChairs: number;
  estimatedMrrCents: number;
};

type AdminRates = {
  nonPayersCount: number;
  billingEligibleBase: number;
  nonPaymentRatePct: number;
  churnedEver: number;
  convertedEver: number;
  churnRatePct: number;
  trialToPaidConversionPct: number;
  avgPaidDays: number;
};

type AdminCohort = {
  month: string;
  signups: number;
  activated: number;
  paid: number;
  churned: number;
  onlineBookings: number;
};

type AdminShop = {
  id: string;
  name: string;
  slug: string;
  active: boolean;
  entitled: boolean;
  ownerName: string;
  phone: string;
  city: string;
  state: string;
  createdAt: string;
  daysUsing: number;
  subStatus: string;
  periodEnd: string | null;
  paidStartedAt: string | null;
  endedAt: string | null;
  seatLimit: number;
  activeChairs: number;
  registeredClients: number;
  totalAppointments: number;
  linkViews: number;
  slotChecks: number;
  shareCopies: number;
  lastLinkVisit: string | null;
  onlineBookings: number;
  manualBookings: number;
  lastActivity: string;
  sendingLink: boolean;
  receivingTraffic: boolean;
};

type AdminLog = {
  id: number;
  createdAt: string;
  shopId: string | null;
  shopName: string;
  action: string;
  summary: string;
  category: string;
};

type AdminHealth = {
  auditEvents24h: number;
  pushSubscriptionsActive: number;
  notificationsQueued: number;
  notificationsRead: number;
  unpaidOverdueChargesAllShops: number;
};

type AdminOverview = {
  generatedAt: string;
  windowDays: number;
  kpis: AdminKpis;
  rates: AdminRates;
  cohorts: AdminCohort[];
  shops: AdminShop[];
  logs: AdminLog[];
  health: AdminHealth;
};

type Props = {
  email: string;
  call: (action: string, payload?: Record<string, unknown>) => Promise<any>;
  onSignOut: () => void;
};

type AdminTab = 'overview' | 'shops' | 'partners' | 'cohorts' | 'logs';
type ShopFilter = 'all' | 'paid' | 'trialing' | 'inactive' | 'linking' | 'idle';

type PartnersOverview = {
  totals: {
    totalPartners: number;
    activeLinks: number;
    totalClicks: number;
    totalReferrals: number;
    payingReferrals: number;
    trialingReferrals: number;
    churnedReferrals: number;
    returnedReferrals: number;
    totalRevenueCents: number;
    totalPendingCents: number;
    totalPaidCents: number;
    nextPayoutDate: string;
  };
  partners: Array<{
    id: string;
    name: string;
    email: string;
    phone: string;
    code: string;
    validFrom: string;
    validUntil: string;
    active: boolean;
    linkValidNow: boolean;
    linkClicks: number;
    notes: string;
    signups: number;
    trials: number;
    paying: number;
    churned: number;
    returned: number;
    revenueGeneratedCents: number;
    pendingCents: number;
    paidCents: number;
  }>;
};

function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(d);
}

function fmtDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
  }).format(d);
}

function fmtMonthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  const d = new Date(Date.UTC(y, m - 1, 15));
  return new Intl.DateTimeFormat('pt-BR', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(d);
}

function shopStatusBadge(shop: AdminShop): { label: string; cls: string } {
  if (!shop.active && shop.subStatus === 'trialing') {
    return { label: 'Cadastro em andamento', cls: 'neutral' };
  }
  if (shop.subStatus === 'active' && shop.entitled) {
    return { label: 'Pagante ativa', cls: 'emerald' };
  }
  if (shop.subStatus === 'trialing' && shop.entitled) {
    return { label: 'Em teste (30 dias)', cls: 'emerald' };
  }
  if (shop.subStatus === 'trialing' && !shop.entitled) {
    return { label: 'Teste encerrado (não assinou)', cls: 'warn' };
  }
  if (shop.subStatus === 'past_due' || shop.subStatus === 'unpaid') {
    return { label: 'Pagamento em atraso', cls: 'danger' };
  }
  if (shop.subStatus === 'disputed' || shop.subStatus === 'refunded') {
    return { label: 'Suspensa / Reembolsada', cls: 'danger' };
  }
  return { label: 'Cancelada / Inativa', cls: 'danger' };
}

export function PlatformAdminDashboard({ email, call, onSignOut }: Props) {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [windowDays, setWindowDays] = useState<number>(30);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [shopFilter, setShopFilter] = useState<ShopFilter>('all');
  const [logCategory, setLogCategory] = useState<string>('all');
  const [partnersData, setPartnersData] = useState<PartnersOverview | null>(null);
  const [partnerBusy, setPartnerBusy] = useState(false);
  const [partnerMsg, setPartnerMsg] = useState('');
  const [newPartner, setNewPartner] = useState({
    name: '',
    email: '',
    phone: '',
    code: '',
    valid_from: new Date().toISOString().slice(0, 10),
    notes: '',
  });
  const [renewTarget, setRenewTarget] = useState<{ id: string; name: string } | null>(null);
  const [renewPass, setRenewPass] = useState('');

  const fetchOverview = useCallback(
    async (days = windowDays) => {
      setLoading(true);
      setError('');
      try {
        const [res, pRes] = await Promise.all([
          call('admin:overview', { days }),
          call('admin:partners_overview').catch(() => null),
        ]);
        setOverview(res as AdminOverview);
        if (pRes) setPartnersData(pRes as PartnersOverview);
      } catch (e) {
        setError((e as Error).message || 'Não foi possível carregar os dados da plataforma.');
      } finally {
        setLoading(false);
      }
    },
    [call, windowDays]
  );

  async function handleCreatePartner(e: React.FormEvent) {
    e.preventDefault();
    setPartnerBusy(true);
    setError('');
    setPartnerMsg('');
    try {
      const res = await call('admin:partner_create', newPartner);
      setNewPartner({
        name: '',
        email: '',
        phone: '',
        code: '',
        valid_from: new Date().toISOString().slice(0, 10),
        notes: '',
      });
      setPartnerMsg(`Parceiro cadastrado com código "${res.code}". Envie o link e peça para ele acessar com o e-mail cadastrado.`);
      await fetchOverview(windowDays);
    } catch (err) {
      setError((err as Error).message || 'Não foi possível cadastrar o parceiro.');
    } finally {
      setPartnerBusy(false);
    }
  }

  async function handleRenewPartner(e: React.FormEvent) {
    e.preventDefault();
    if (!renewTarget) return;
    setPartnerBusy(true);
    setError('');
    setPartnerMsg('');
    try {
      await call('admin:partner_renew', { id: renewTarget.id, password: renewPass });
      setPartnerMsg(`Link de ${renewTarget.name} estendido por mais 12 meses.`);
      setRenewTarget(null);
      setRenewPass('');
      await fetchOverview(windowDays);
    } catch (err) {
      setError((err as Error).message || 'Senha incorreta ou falha ao renovar.');
    } finally {
      setPartnerBusy(false);
    }
  }

  async function handleMarkPartnerPaid(id: string, name: string) {
    if (!confirm(`Confirmar pagamento de todas as comissões pendentes de ${name}?`)) return;
    setPartnerBusy(true);
    setError('');
    try {
      const res = await call('admin:partner_mark_paid', { id });
      setPartnerMsg(`Repasse registrado para ${name} (${res.paidCount} lançamento(s) marcado(s) como pago).`);
      await fetchOverview(windowDays);
    } catch (err) {
      setError((err as Error).message || 'Erro ao registrar repasse.');
    } finally {
      setPartnerBusy(false);
    }
  }

  async function handleTogglePartner(id: string, nextActive: boolean) {
    setPartnerBusy(true);
    setError('');
    try {
      await call('admin:partner_toggle', { id, active: nextActive });
      await fetchOverview(windowDays);
    } catch (err) {
      setError((err as Error).message || 'Erro ao alterar status.');
    } finally {
      setPartnerBusy(false);
    }
  }

  useEffect(() => {
    void fetchOverview(windowDays);
  }, [fetchOverview, windowDays]);

  const filteredShops = useMemo(() => {
    if (!overview) return [];
    const q = search.trim().toLowerCase();
    return overview.shops.filter(s => {
      if (q) {
        const match =
          s.name.toLowerCase().includes(q) ||
          s.ownerName.toLowerCase().includes(q) ||
          s.city.toLowerCase().includes(q) ||
          s.slug.toLowerCase().includes(q) ||
          s.phone.includes(q);
        if (!match) return false;
      }
      if (shopFilter === 'paid') return s.subStatus === 'active' && s.entitled;
      if (shopFilter === 'trialing') return s.subStatus === 'trialing' && s.entitled;
      if (shopFilter === 'inactive') return !s.entitled;
      if (shopFilter === 'linking') return s.sendingLink;
      if (shopFilter === 'idle') return !s.sendingLink && s.totalAppointments === 0;
      return true;
    });
  }, [overview, search, shopFilter]);

  const filteredLogs = useMemo(() => {
    if (!overview) return [];
    const q = search.trim().toLowerCase();
    return overview.logs.filter(l => {
      if (logCategory !== 'all' && l.category !== logCategory) return false;
      if (q) {
        return (
          l.shopName.toLowerCase().includes(q) ||
          l.summary.toLowerCase().includes(q) ||
          l.action.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [overview, logCategory, search]);

  const printReport = () => {
    window.print();
  };

  if (loading && !overview) {
    return (
      <div className="kr-shell" style={{ padding: '48px 20px', maxWidth: 1120, margin: '0 auto' }}>
        <div className="card">
          <h2>Carregando Console Executivo Kronner…</h2>
          <p className="kr-sub">Consultando métricas e logs em tempo real no Supabase.</p>
        </div>
      </div>
    );
  }

  const k = overview?.kpis;
  const r = overview?.rates;
  const h = overview?.health;

  return (
    <div className="kr-shell kr-admin-shell">
      {/* Top Bar */}
      <div className="kr-topnav-sticky no-print">
        <header className="kr-topnav kr-admin-topnav">
          <div className="kr-topnav-left">
            <Link className="kr-topnav-brand" href="/">
              <BrandLogo variant="dark" height={28} />
            </Link>
            <span className="kr-tag emerald kr-admin-badge">
              <ShieldCheck size={13} style={{ marginRight: 4 }} /> Fundador
            </span>
          </div>

          <nav className="kr-topnav-pills" aria-label="Navegação administrativa">
            <button
              type="button"
              className={`kr-topnav-pill ${tab === 'overview' ? 'active' : ''}`}
              onClick={() => setTab('overview')}
            >
              Visão geral
            </button>
            <button
              type="button"
              className={`kr-topnav-pill ${tab === 'shops' ? 'active' : ''}`}
              onClick={() => setTab('shops')}
            >
              Barbearias & Links
            </button>
            <button
              type="button"
              className={`kr-topnav-pill ${tab === 'partners' ? 'active' : ''}`}
              onClick={() => setTab('partners')}
            >
              Parceiros
            </button>
            <button
              type="button"
              className={`kr-topnav-pill ${tab === 'cohorts' ? 'active' : ''}`}
              onClick={() => setTab('cohorts')}
            >
              Coortes mensais
            </button>
            <button
              type="button"
              className={`kr-topnav-pill ${tab === 'logs' ? 'active' : ''}`}
              onClick={() => setTab('logs')}
            >
              Logs Supabase
            </button>
          </nav>

          <div className="kr-topnav-right kr-admin-actions">
            <select
              aria-label="Período de análise"
              value={windowDays}
              onChange={e => setWindowDays(Number(e.target.value))}
              className="kr-admin-period"
            >
              <option value={7}>7 dias</option>
              <option value={30}>30 dias</option>
              <option value={90}>90 dias</option>
              <option value={365}>12 meses</option>
            </select>
            <button
              type="button"
              className="btn small"
              disabled={loading}
              onClick={() => void fetchOverview(windowDays)}
              title="Atualizar dados do banco"
              aria-label="Atualizar dados"
            >
              <RefreshCw size={14} /> <span className="kr-admin-btn-label">Atualizar</span>
            </button>
            <button
              type="button"
              className="btn primary small"
              onClick={printReport}
              aria-label="Imprimir relatório"
            >
              <Printer size={14} /> <span className="kr-admin-btn-label">Imprimir</span>
            </button>
            <button type="button" className="btn small" onClick={onSignOut} aria-label="Sair">
              <LogOut size={14} /> <span className="kr-admin-btn-label">Sair</span>
            </button>
          </div>
        </header>

        {/* Mobile quick tab switcher (visible <= 960px) */}
        <nav className="kr-admin-mobile-tabs" aria-label="Abas do console no celular">
          {(
            [
              ['overview', 'Visão geral'],
              ['shops', 'Barbearias'],
              ['partners', 'Parceiros'],
              ['cohorts', 'Coortes'],
              ['logs', 'Logs'],
            ] as Array<[AdminTab, string]>
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              className={`kr-pill-tab ${tab === id ? 'active' : ''}`}
              onClick={() => setTab(id)}
            >
              {lbl}
            </button>
          ))}
        </nav>
      </div>

      <main className="kr-canvas kr-admin-canvas">
        <header className="kr-page-head">
          <div>
            <span className="eyebrow">PAINEL EXECUTIVO DA PLATAFORMA · ACESSO RESTRITO</span>
            <h1>Inteligência do Negócio Kronner</h1>
            <p className="kr-sub">
              Conta autenticada: <strong>{email}</strong> (isenta de assinatura/cobrança) · Dados reais do Supabase referentes aos últimos{' '}
              <strong>{overview?.windowDays ?? windowDays} dias</strong> · Atualizado em{' '}
              <strong>{fmtDateTime(overview?.generatedAt)}</strong>
            </p>
          </div>
        </header>

        {error && (
          <div role="alert" className="notice danger" style={{ marginBottom: 16 }}>
            {error}
          </div>
        )}

        {/* Executive Overview (always visible on Overview tab AND when printing) */}
        {(tab === 'overview' || typeof window !== 'undefined') && overview && k && r && h && (
          <div className={tab === 'overview' ? '' : 'print-only-block'}>
            <div className="kr-bento">
              <section className="kr-bento-card">
                <div className="kr-bento-head">
                  <div>
                    <h2>Barbearias na plataforma</h2>
                    <small>Base total cadastrada e situação atual</small>
                  </div>
                  <Building2 size={18} />
                </div>
                <strong style={{ fontSize: '2rem', lineHeight: 1.1 }}>{k.activeEntitled}</strong>
                <div className="kr-sub" style={{ marginTop: 6 }}>
                  ativas de <strong>{k.totalShops}</strong> cadastradas ·{' '}
                  <strong>{k.paidActiveShops}</strong> pagantes · <strong>{k.trialingShops}</strong> em teste 30d
                </div>
                <div className="kr-tags" style={{ marginTop: 10 }}>
                  <span className="kr-tag warn">{k.expiredOrInactive} expirada(s)/inativa(s)</span>
                  <span className="kr-tag neutral">{k.setupIncomplete} sem concluir setup</span>
                </div>
              </section>

              <section className="kr-bento-card">
                <div className="kr-bento-head">
                  <div>
                    <h2>Uso e alcance dos links</h2>
                    <small>Nos últimos {overview.windowDays} dias</small>
                  </div>
                  <Link2 size={18} />
                </div>
                <strong style={{ fontSize: '2rem', lineHeight: 1.1 }}>{k.sendingLinksShops}</strong>
                <div className="kr-sub" style={{ marginTop: 6 }}>
                  barbearia(s) divulgando · <strong>{k.receivingVisitsShops}</strong> recebendo visitas de clientes
                </div>
                <div className="kr-tags" style={{ marginTop: 10 }}>
                  <span className="kr-tag emerald">{k.totalViewsWindow} acessos no link</span>
                  <span className="kr-tag neutral">{k.totalSharesWindow} cópias pelo barbeiro</span>
                  <span className="kr-tag neutral">{k.totalSlotsWindow} buscas de horário</span>
                </div>
              </section>

              <section className="kr-bento-card">
                <div className="kr-bento-head">
                  <div>
                    <h2>Agendamentos & Clientes</h2>
                    <small>Adoção real do sistema ({overview.windowDays}d)</small>
                  </div>
                  <CalendarDays size={18} />
                </div>
                <strong style={{ fontSize: '2rem', lineHeight: 1.1 }}>
                  {k.totalOnlineBooks + k.totalManualBooks}
                </strong>
                <div className="kr-sub" style={{ marginTop: 6 }}>
                  <strong>{k.totalOnlineBooks}</strong> pelo link do cliente vs{' '}
                  <strong>{k.totalManualBooks}</strong> manuais pelo barbeiro
                </div>
                <div className="kr-tags" style={{ marginTop: 10 }}>
                  <span className="kr-tag emerald">{k.totalRegisteredClients} clientes finais com conta</span>
                  <span className="kr-tag neutral">{k.totalActiveChairs} cadeiras ativas</span>
                </div>
              </section>

              <section className="kr-bento-card">
                <div className="kr-bento-head">
                  <div>
                    <h2>MRR Estimado & Conversão</h2>
                    <small>Assinaturas ativas (R$ 99,90 + cadeiras)</small>
                  </div>
                  <TrendingUp size={18} />
                </div>
                <strong style={{ fontSize: '2rem', lineHeight: 1.1 }}>{money(k.estimatedMrrCents)}</strong>
                <div className="kr-sub" style={{ marginTop: 6 }}>
                  receita recorrente mensal ativa · <strong>{r.convertedEver}</strong> loja(s) já assinaram
                </div>
                <div className="kr-tags" style={{ marginTop: 10 }}>
                  <span className="kr-tag emerald">Conversão: {r.trialToPaidConversionPct}%</span>
                  <span className="kr-tag neutral">Tempo médio pago: {r.avgPaidDays} dias</span>
                </div>
              </section>
            </div>

            {/* Financial & Churn Rates */}
            <div className="kr-bento-wide" style={{ marginTop: 16 }}>
              <section className="card kr-list-card">
                <div className="kr-card-head">
                  <h3><BarChart3 size={17} /> Saúde financeira e retenção (SaaS Kronner)</h3>
                </div>
                <div className="kr-table-wrap">
                  <table className="kr-table">
                    <thead>
                      <tr>
                        <th>Indicador</th>
                        <th className="num">Resultado</th>
                        <th>Como ler este número</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><strong>Taxa de não pagamento</strong></td>
                        <td className="num"><span className="kr-tag warn">{r.nonPaymentRatePct}%</span></td>
                        <td>
                          {r.nonPayersCount} de {r.billingEligibleBase} barbearia(s) cujo teste acabou ou que entraram em cobrança não pagaram (teste vencido sem cartão, atraso ou cancelada).
                        </td>
                      </tr>
                      <tr>
                        <td><strong>Taxa de cancelamento (Churn)</strong></td>
                        <td className="num"><span className="kr-tag danger">{r.churnRatePct}%</span></td>
                        <td>
                          {r.churnedEver} de {r.convertedEver} barbearia(s) que chegaram a assinar deixaram de pagar ou cancelaram.
                        </td>
                      </tr>
                      <tr>
                        <td><strong>Tempo médio pagando</strong></td>
                        <td className="num"><span className="kr-tag emerald">{r.avgPaidDays} dias</span></td>
                        <td>
                          Média de permanência entre o primeiro pagamento ativo e hoje (ou a data de encerramento).
                        </td>
                      </tr>
                      <tr>
                        <td><strong>Conversão pós-teste 30 dias</strong></td>
                        <td className="num"><span className="kr-tag emerald">{r.trialToPaidConversionPct}%</span></td>
                        <td>
                          Percentual de barbearias elegíveis a faturamento que ativaram pagamento recorrente na Stripe.
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="card kr-list-card">
                <div className="kr-card-head">
                  <h3><Activity size={17} /> Diagnóstico interpretado do Supabase</h3>
                </div>
                <div className="kr-service-list">
                  <div className="kr-service-row">
                    <div>
                      <strong>Eventos gravados nas últimas 24h</strong>
                      <div className="kr-cell-sub">Movimento operacional auditado em todas as lojas</div>
                    </div>
                    <span className="kr-tag neutral">{h.auditEvents24h} ações</span>
                  </div>
                  <div className="kr-service-row">
                    <div>
                      <strong>Dispositivos com notificações Push ativas</strong>
                      <div className="kr-cell-sub">Barbeiros recebendo alerta instantâneo de agendamento</div>
                    </div>
                    <span className="kr-tag emerald">{h.pushSubscriptionsActive} aparelho(s)</span>
                  </div>
                  <div className="kr-service-row">
                    <div>
                      <strong>Notificações lidas vs pendentes</strong>
                      <div className="kr-cell-sub">Leitura dos avisos no painel dos barbeiros</div>
                    </div>
                    <span className="kr-tag neutral">{h.notificationsRead} lida(s) · {h.notificationsQueued} na fila</span>
                  </div>
                  <div className="kr-service-row">
                    <div>
                      <strong>Leitura rápida do momento</strong>
                      <div className="kr-cell-sub">
                        {k.totalShops === 0
                          ? 'Nenhuma barbearia cadastrada além da conta administradora.'
                          : k.sendingLinksShops < k.activeEntitled
                            ? `${k.activeEntitled - k.sendingLinksShops} barbearia(s) ativa(s) ainda não geraram movimentação no link — vale abordagem ativa no WhatsApp para ajudar a enviar o link.`
                            : 'Todas as barbearias ativas estão gerando atividade com o link de agendamento.'}
                      </div>
                    </div>
                    {k.sendingLinksShops < k.activeEntitled ? (
                      <AlertTriangle size={18} />
                    ) : (
                      <CheckCircle2 size={18} />
                    )}
                  </div>
                </div>
              </section>
            </div>
          </div>
        )}

        {/* Barbershops & Links Detail */}
        {(tab === 'shops' || typeof window !== 'undefined') && overview && (
          <section
            className={`card kr-list-card ${tab === 'shops' ? '' : 'print-only-block'}`}
            style={{ marginTop: 20 }}
          >
            <div className="kr-module-head" style={{ marginBottom: 14 }}>
              <div>
                <h2>Barbearias cadastradas e atividade do link ({filteredShops.length})</h2>
                <p className="kr-sub">
                  Acompanhe dias de uso, quem está enviando o link e quem está recebendo agendamentos reais.
                </p>
              </div>
              <div className="kr-view-tabs no-print" style={{ margin: 0 }}>
                {(
                  [
                    ['all', 'Todas'],
                    ['paid', 'Pagantes'],
                    ['trialing', 'Em teste 30d'],
                    ['inactive', 'Inativas / Expiradas'],
                    ['linking', 'Com link ativo'],
                    ['idle', 'Sem uso ainda'],
                  ] as Array<[ShopFilter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`kr-pill-tab ${shopFilter === key ? 'active' : ''}`}
                    onClick={() => setShopFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="kr-search-bar no-print" style={{ marginBottom: 14 }}>
              <Search size={16} />
              <input
                type="search"
                placeholder="Buscar barbearia, dono, cidade, telefone ou link..."
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>

            {filteredShops.length === 0 ? (
              <p className="empty-state">Nenhuma barbearia corresponde aos filtros atuais.</p>
            ) : (
              <div className="kr-table-wrap">
                <table className="kr-table">
                  <thead>
                    <tr>
                      <th>Barbearia / Responsável</th>
                      <th>Situação & Prazo</th>
                      <th className="num">Tempo de uso</th>
                      <th>Envio e visitas no link ({overview.windowDays}d)</th>
                      <th className="num">Agendamentos ({overview.windowDays}d)</th>
                      <th className="num no-print">Contato</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredShops.map(shop => {
                      const badge = shopStatusBadge(shop);
                      const waDigits = toWhatsAppDigits(shop.phone);
                      const firstName = (shop.ownerName || 'parceiro').trim().split(/\s+/)[0];
                      const waHref = waDigits
                        ? `https://wa.me/${waDigits}?text=${encodeURIComponent(
                            `Oi, ${firstName}! Aqui é o Jorge da Kronner. Vi que a ${shop.name} está com a gente há ${shop.daysUsing} dia(s). Posso te ajudar a configurar algo ou aumentar os agendamentos pelo link?`
                          )}`
                        : '';
                      return (
                        <tr key={shop.id}>
                          <td>
                            <strong>{shop.name}</strong>
                            <div className="kr-cell-sub">
                              {shop.ownerName} · {shop.city || 'Sem cidade'}{shop.state ? `/${shop.state}` : ''} ·{' '}
                              {shop.phone || 'Sem telefone'}
                            </div>
                            <div className="kr-cell-sub mono">/b/{shop.slug}</div>
                          </td>
                          <td>
                            <span className={`kr-tag ${badge.cls}`}>{badge.label}</span>
                            <div className="kr-cell-sub">
                              Até: {fmtDate(shop.periodEnd)} · {shop.activeChairs}/{shop.seatLimit} cadeira(s)
                            </div>
                          </td>
                          <td className="num">
                            <strong>{shop.daysUsing} dia(s)</strong>
                            <div className="kr-cell-sub">Última ativ.: {fmtDate(shop.lastActivity)}</div>
                          </td>
                          <td>
                            {shop.receivingTraffic ? (
                              <span className="kr-tag emerald">Recebendo visitas</span>
                            ) : shop.sendingLink ? (
                              <span className="kr-tag neutral">Link copiado</span>
                            ) : (
                              <span className="kr-tag warn">Ainda sem tráfego</span>
                            )}
                            <div className="kr-cell-sub">
                              {shop.linkViews} acessos · {shop.slotChecks} horários · {shop.shareCopies} cópias
                            </div>
                          </td>
                          <td className="num">
                            <strong>
                              {shop.onlineBookings} link / {shop.manualBookings} manual
                            </strong>
                            <div className="kr-cell-sub">
                              <Users size={11} style={{ verticalAlign: 'middle' }} /> {shop.registeredClients} cliente(s) c/ conta
                            </div>
                          </td>
                          <td className="num no-print">
                            <div className="kr-actions-row" style={{ justifyContent: 'flex-end' }}>
                              <a
                                className="btn small"
                                href={`/b/${encodeURIComponent(shop.slug)}`}
                                target="_blank"
                                rel="noreferrer"
                                title="Abrir página pública da barbearia"
                              >
                                <ExternalLink size={13} />
                              </a>
                              {waHref && (
                                <a
                                  className="btn primary small"
                                  href={waHref}
                                  target="_blank"
                                  rel="noreferrer"
                                >
                                  <MessageCircle size={13} /> WhatsApp
                                </a>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* Monthly Cohorts */}
        {(tab === 'cohorts' || typeof window !== 'undefined') && overview && (
          <section
            className={`card kr-list-card ${tab === 'cohorts' ? '' : 'print-only-block'}`}
            style={{ marginTop: 20 }}
          >
            <div className="kr-card-head">
              <h3><Clock size={17} /> Relatório mensal (últimos 12 meses)</h3>
            </div>
            <p className="kr-sub" style={{ marginBottom: 14 }}>
              Quantas barbearias entraram por mês, ativaram a agenda, viraram assinantes pagantes ou cancelaram.
            </p>
            <div className="kr-table-wrap">
              <table className="kr-table">
                <thead>
                  <tr>
                    <th>Mês</th>
                    <th className="num">Entraram no mês</th>
                    <th className="num">Ativaram a loja</th>
                    <th className="num">Assinaram (pagantes)</th>
                    <th className="num">Cancelaram / Pararam</th>
                    <th className="num">Agendamentos via link</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.cohorts.map(c => (
                    <tr key={c.month}>
                      <td><strong>{fmtMonthLabel(c.month)}</strong></td>
                      <td className="num">{c.signups}</td>
                      <td className="num">{c.activated}</td>
                      <td className="num"><span className="kr-tag emerald">{c.paid}</span></td>
                      <td className="num"><span className="kr-tag danger">{c.churned}</span></td>
                      <td className="num">{c.onlineBookings}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Partners / Affiliates Program */}
        {tab === 'partners' && (
          <div style={{ marginTop: 16 }}>
            {partnerMsg && (
              <div role="status" className="notice success-notice" style={{ marginBottom: 14 }}>
                {partnerMsg}
              </div>
            )}

            {partnersData && (
              <div className="kr-bento" style={{ marginBottom: 16 }}>
                <section className="kr-bento-card">
                  <div className="kr-bento-head">
                    <div>
                      <h2>Parceiros cadastrados</h2>
                      <small>Links ativos dentro da validade de 12 meses</small>
                    </div>
                  </div>
                  <strong style={{ fontSize: '1.9rem' }}>{partnersData.totals.totalPartners}</strong>
                  <div className="kr-sub" style={{ marginTop: 4 }}>
                    <strong>{partnersData.totals.activeLinks}</strong> link(s) válido(s) agora ·{' '}
                    <strong>{partnersData.totals.totalClicks}</strong> cliques totais
                  </div>
                </section>

                <section className="kr-bento-card">
                  <div className="kr-bento-head">
                    <div>
                      <h2>Clientes gerados p/ Kronner</h2>
                      <small>Conversão e retenção do canal de afiliados</small>
                    </div>
                  </div>
                  <strong style={{ fontSize: '1.9rem' }}>{partnersData.totals.totalReferrals}</strong>
                  <div className="kr-sub" style={{ marginTop: 4 }}>
                    <strong>{partnersData.totals.payingReferrals}</strong> pagantes ·{' '}
                    <strong>{partnersData.totals.trialingReferrals}</strong> em teste 30d
                  </div>
                  <div className="kr-tags" style={{ marginTop: 8 }}>
                    <span className="kr-tag danger">{partnersData.totals.churnedReferrals} cancelaram</span>
                    {partnersData.totals.returnedReferrals > 0 && (
                      <span className="kr-tag emerald">{partnersData.totals.returnedReferrals} retornaram</span>
                    )}
                  </div>
                </section>

                <section className="kr-bento-card">
                  <div className="kr-bento-head">
                    <div>
                      <h2>Comissões (15% até 12x)</h2>
                      <small>Próximo repasse: {fmtDate(partnersData.totals.nextPayoutDate)}</small>
                    </div>
                  </div>
                  <strong style={{ fontSize: '1.9rem' }}>{money(partnersData.totals.totalPendingCents)}</strong>
                  <div className="kr-sub" style={{ marginTop: 4 }}>
                    a pagar · Já pago: <strong>{money(partnersData.totals.totalPaidCents)}</strong> · Receita Kronner:{' '}
                    <strong>{money(partnersData.totals.totalRevenueCents)}</strong>
                  </div>
                </section>
              </div>
            )}

            <section className="card kr-form-card" style={{ marginBottom: 16 }}>
              <h3>Cadastrar novo parceiro (acesso vitalício + link 12 meses)</h3>
              <p className="kr-sub" style={{ marginBottom: 12 }}>
                O e-mail cadastrado entra na Kronner com acesso vitalício gratuito, recebe a aba Parceiro e gera comissões de 15% por até 12 pagamentos de cada barbearia indicada.
              </p>
              <form onSubmit={handleCreatePartner}>
                <div className="form-grid">
                  <label>Nome do parceiro *
                    <input
                      required
                      minLength={2}
                      placeholder="Ex.: Barbearia Modelo / João"
                      value={newPartner.name}
                      onChange={e => setNewPartner({ ...newPartner, name: e.target.value })}
                    />
                  </label>
                  <label>E-mail (Gmail de acesso) *
                    <input
                      required
                      type="email"
                      placeholder="parceiro@gmail.com"
                      value={newPartner.email}
                      onChange={e => setNewPartner({ ...newPartner, email: e.target.value })}
                    />
                  </label>
                  <label>WhatsApp / Telefone
                    <input
                      type="tel"
                      placeholder="(34) 99999-0000"
                      value={newPartner.phone}
                      onChange={e => setNewPartner({ ...newPartner, phone: e.target.value })}
                    />
                  </label>
                  <label>Código do link (opcional)
                    <input
                      placeholder="Ex.: joao15 (automático se vazio)"
                      value={newPartner.code}
                      onChange={e => setNewPartner({ ...newPartner, code: e.target.value })}
                    />
                  </label>
                  <label>Link válido a partir de *
                    <input
                      required
                      type="date"
                      value={newPartner.valid_from}
                      onChange={e => setNewPartner({ ...newPartner, valid_from: e.target.value })}
                    />
                  </label>
                  <label>Observação (opcional)
                    <input
                      placeholder="Ex.: Contrato 1 ano Instagram"
                      value={newPartner.notes}
                      onChange={e => setNewPartner({ ...newPartner, notes: e.target.value })}
                    />
                  </label>
                </div>
                <div className="actions" style={{ marginTop: 12 }}>
                  <button type="submit" className="btn primary" disabled={partnerBusy}>
                    {partnerBusy ? 'Salvando…' : 'Cadastrar parceiro e gerar link'}
                  </button>
                </div>
              </form>
            </section>

            <section className="card kr-list-card">
              <h3>Desempenho por parceiro ({partnersData?.partners.length ?? 0})</h3>
              {!partnersData?.partners.length ? (
                <p className="empty-state">Nenhum parceiro cadastrado ainda.</p>
              ) : (
                <div className="kr-table-wrap">
                  <table className="kr-table">
                    <thead>
                      <tr>
                        <th>Parceiro / Link</th>
                        <th>Vigência (12 meses)</th>
                        <th>Cliques → Clientes</th>
                        <th className="num">Receita Kronner</th>
                        <th className="num">A pagar / Pago</th>
                        <th className="num">Ações</th>
                      </tr>
                    </thead>
                    <tbody>
                      {partnersData.partners.map(pt => {
                        const origin = typeof window !== 'undefined' ? window.location.origin : 'https://www.kronnertec.com.br';
                        const refLink = `${origin}/?ref=${encodeURIComponent(pt.code)}`;
                        return (
                          <tr key={pt.id}>
                            <td>
                              <strong>{pt.name}</strong>
                              <div className="kr-cell-sub">{pt.email} {pt.phone ? `· ${pt.phone}` : ''}</div>
                              <div className="kr-cell-sub mono">{refLink}</div>
                              <button
                                type="button"
                                className="btn small"
                                style={{ marginTop: 4 }}
                                onClick={() => {
                                  void navigator.clipboard.writeText(refLink);
                                  setPartnerMsg(`Link de ${pt.name} copiado!`);
                                }}
                              >
                                Copiar link
                              </button>
                            </td>
                            <td>
                              <span className={`kr-tag ${pt.linkValidNow ? 'emerald' : pt.active ? 'warn' : 'danger'}`}>
                                {pt.linkValidNow ? 'Link ativo' : pt.active ? 'Fora da vigência' : 'Pausado'}
                              </span>
                              <div className="kr-cell-sub">
                                De {fmtDate(pt.validFrom)} até {fmtDate(pt.validUntil)}
                              </div>
                            </td>
                            <td>
                              <strong>{pt.linkClicks}</strong> cliques · <strong>{pt.signups}</strong> lojas
                              <div className="kr-cell-sub">
                                {pt.paying} pagantes · {pt.trials} teste · {pt.churned} cancel. · {pt.returned} retorn.
                              </div>
                            </td>
                            <td className="num mono">
                              <strong>{money(pt.revenueGeneratedCents)}</strong>
                            </td>
                            <td className="num mono">
                              <strong style={{ color: pt.pendingCents > 0 ? 'var(--accent, #0d6e52)' : undefined }}>
                                {money(pt.pendingCents)}
                              </strong>
                              <div className="kr-cell-sub">Pago: {money(pt.paidCents)}</div>
                            </td>
                            <td className="num">
                              <div className="kr-actions-row" style={{ justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="btn small"
                                  disabled={partnerBusy}
                                  onClick={() => {
                                    setRenewTarget({ id: pt.id, name: pt.name });
                                    setRenewPass('');
                                  }}
                                >
                                  Renovar +12m
                                </button>
                                {pt.pendingCents > 0 && (
                                  <button
                                    type="button"
                                    className="btn primary small"
                                    disabled={partnerBusy}
                                    onClick={() => void handleMarkPartnerPaid(pt.id, pt.name)}
                                  >
                                    Marcar pago
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn small"
                                  disabled={partnerBusy}
                                  onClick={() => void handleTogglePartner(pt.id, !pt.active)}
                                >
                                  {pt.active ? 'Pausar' : 'Reativar'}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {renewTarget && (
              <div className="overlay" onClick={() => setRenewTarget(null)}>
                <section className="modal" role="dialog" aria-modal="true" aria-label="Renovar parceria" onClick={e => e.stopPropagation()}>
                  <div className="split">
                    <h2>Estender link por +12 meses</h2>
                    <button type="button" className="close" aria-label="Fechar" onClick={() => setRenewTarget(null)}>×</button>
                  </div>
                  <p>
                    Confirme a extensão de validade do link de <strong>{renewTarget.name}</strong> por mais 12 meses digitando a senha executável de confirmação:
                  </p>
                  <form onSubmit={handleRenewPartner}>
                    <label>Senha executável
                      <input
                        type="password"
                        required
                        autoFocus
                        placeholder="Digite a senha de confirmação"
                        value={renewPass}
                        onChange={e => setRenewPass(e.target.value)}
                      />
                    </label>
                    <div className="actions">
                      <button type="button" className="btn" onClick={() => setRenewTarget(null)}>Cancelar</button>
                      <button type="submit" className="btn primary" disabled={partnerBusy}>
                        {partnerBusy ? 'Confirmando…' : 'Confirmar +12 meses'}
                      </button>
                    </div>
                  </form>
                </section>
              </div>
            )}
          </div>
        )}

        {/* Supabase Logs Interpreter */}
        {tab === 'logs' && overview && (
          <section className="card kr-list-card" style={{ marginTop: 20 }}>
            <div className="kr-module-head" style={{ marginBottom: 14 }}>
              <div>
                <h2>Leitura dos logs do Supabase em linguagem simples</h2>
                <p className="kr-sub">
                  Eventos recentes da tabela de auditoria traduzidos para você acompanhar o uso em tempo real.
                </p>
              </div>
              <div className="kr-view-tabs" style={{ margin: 0 }}>
                {[
                  ['all', 'Todos'],
                  ['cliente_link', 'Cliente pelo link'],
                  ['agenda', 'Agenda'],
                  ['financeiro', 'Financeiro'],
                  ['equipe', 'Equipe'],
                ].map(([cat, lbl]) => (
                  <button
                    key={cat}
                    type="button"
                    className={`kr-pill-tab ${logCategory === cat ? 'active' : ''}`}
                    onClick={() => setLogCategory(cat)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="kr-search-bar" style={{ marginBottom: 14 }}>
              <Search size={16} />
              <input
                type="search"
                placeholder="Filtrar eventos por barbearia ou tipo de ação..."
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>

            {filteredLogs.length === 0 ? (
              <p className="empty-state">Nenhum evento registrado para este filtro.</p>
            ) : (
              <div className="kr-table-wrap">
                <table className="kr-table">
                  <thead>
                    <tr>
                      <th>Data / Hora</th>
                      <th>Barbearia</th>
                      <th>O que aconteceu</th>
                      <th>Código técnico (Supabase)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLogs.map(log => (
                      <tr key={log.id}>
                        <td className="mono">{fmtDateTime(log.createdAt)}</td>
                        <td><strong>{log.shopName}</strong></td>
                        <td>
                          <ArrowUpRight size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                          {log.summary}
                        </td>
                        <td className="mono">{log.action}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
