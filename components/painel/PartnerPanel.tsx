'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Award,
  CalendarDays,
  CheckCircle2,
  Copy,
  Link2,
  RefreshCw,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { money } from '@/lib/domain';

type PartnerOverview = {
  partner: {
    id: string;
    name: string;
    email: string;
    code: string;
    commissionPct?: number;
    validFrom: string;
    validUntil: string;
    linkValidNow: boolean;
    linkClicks: number;
  };
  summary: {
    totalSignups: number;
    activeTrials: number;
    payingCustomers: number;
    churnedCustomers: number;
    returnedCustomers: number;
    conversionPct: number;
    paidConversionPct: number;
    totalRevenueGeneratedCents: number;
    pendingCents: number;
    paidCents: number;
    nextPayoutDate: string;
  };
  referrals: Array<{
    shopId: string;
    shopName: string;
    city: string;
    state: string;
    attributedAt: string;
    status: string;
    seatLimit: number;
    estimatedPlanCents: number;
    paymentsCredited: number;
    paymentsRemaining: number;
    hadPaid: boolean;
    wasChurned: boolean;
    returnedAfterChurn: boolean;
    commissionEarnedCents: number;
  }>;
  commissions: Array<{
    id: string;
    shopName: string;
    paymentNumber: number;
    grossAmountCents: number;
    commissionPct?: number;
    commissionCents: number;
    seatCount: number;
    status: 'pending' | 'paid' | 'voided';
    earnedAt: string;
    payoutDueDate: string;
    paidAt: string | null;
    payoutNote: string | null;
  }>;
};

type Props = {
  call: (action: string, payload?: Record<string, unknown>) => Promise<any>;
  onCopy: (text: string) => Promise<void>;
};

function fmtDate(iso?: string | null): string {
  if (!iso) return '—';
  const clean = iso.slice(0, 10);
  const [y, m, d] = clean.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

function referralStatusLabel(status: string, returned: boolean): { label: string; cls: string } {
  if (status === 'active') return { label: returned ? 'Pagante (retornou)' : 'Pagante ativa', cls: 'emerald' };
  if (status === 'trialing') return { label: 'Em teste 30 dias', cls: 'neutral' };
  if (status === 'past_due' || status === 'unpaid') return { label: 'Atraso no pagamento', cls: 'warn' };
  return { label: 'Cancelada / Parou', cls: 'danger' };
}

export function PartnerPanel({ call, onCopy }: Props) {
  const [data, setData] = useState<PartnerOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadPartner = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await call('partner:overview');
      setData(res as PartnerOverview);
    } catch (e) {
      setError((e as Error).message || 'Não foi possível carregar os dados de parceria.');
    } finally {
      setLoading(false);
    }
  }, [call]);

  useEffect(() => {
    void loadPartner();
  }, [loadPartner]);

  if (loading && !data) {
    return (
      <section className="card">
        <h2>Carregando painel do parceiro…</h2>
      </section>
    );
  }

  if (error) {
    return (
      <section className="card">
        <h2>Programa de Parceiros Kronner</h2>
        <p role="alert" className="notice danger">{error}</p>
      </section>
    );
  }

  if (!data) return null;

  const { partner, summary, referrals, commissions } = data;
  const pct = partner.commissionPct ?? 15;
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://www.kronnertec.com.br';
  const referralUrl = `${origin}/?ref=${encodeURIComponent(partner.code)}`;

  return (
    <section className="kr-module">
      <div className="kr-module-head">
        <div>
          <h2>Painel do Parceiro · {partner.name}</h2>
          <p className="kr-sub">
            Você ganha <strong>{pct}%</strong> sobre cada pagamento confirmado na Stripe das barbearias indicadas por até{' '}
            <strong>12 pagamentos</strong> por cliente (inclusive cadeiras extras adicionadas ao plano).
          </p>
        </div>
        <button type="button" className="btn small" disabled={loading} onClick={() => void loadPartner()}>
          <RefreshCw size={14} /> Atualizar
        </button>
      </div>

      {/* Trackable Link Card */}
      <section className="card kr-list-card" style={{ marginBottom: 16 }}>
        <div className="split" style={{ marginBottom: 8 }}>
          <div>
            <h3><Link2 size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} /> Seu link exclusivo de divulgação</h3>
            <p className="kr-sub" style={{ margin: '4px 0 0' }}>
              Vigência do link para novas indicações: <strong>{fmtDate(partner.validFrom)}</strong> até <strong>{fmtDate(partner.validUntil)}</strong> ·{' '}
              <span className={`kr-tag ${partner.linkValidNow ? 'emerald' : 'warn'}`}>
                {partner.linkValidNow ? 'Link ativo' : 'Link encerrado (clientes já indicados continuam até 12x)'}
              </span>
            </p>
          </div>
          <span className="kr-tag emerald">
            <Award size={13} style={{ marginRight: 4 }} /> Conta Vitalícia Kronner
          </span>
        </div>
        <div className="link-box" style={{ margin: '10px 0' }}>{referralUrl}</div>
        <div className="actions">
          <button type="button" className="btn primary" onClick={() => void onCopy(referralUrl)}>
            <Copy size={14} /> Copiar link de parceiro
          </button>
        </div>
        <small style={{ display: 'block', marginTop: 8 }}>
          Dica: você pode ocultar esta aba temporariamente em <strong>Configurações → Minha barbearia</strong> quando quiser gravar conteúdos mostrando apenas a barbearia.
        </small>
      </section>

      {/* KPIs */}
      <div className="kr-bento">
        <section className="kr-bento-card">
          <div className="kr-bento-head">
            <div>
              <h2>Alcance do link</h2>
              <small>Cliques e conversão em cadastro</small>
            </div>
            <Users size={18} />
          </div>
          <strong style={{ fontSize: '1.9rem' }}>{partner.linkClicks}</strong>
          <div className="kr-sub" style={{ marginTop: 4 }}>
            acessos · <strong>{summary.totalSignups}</strong> barbearias cadastradas ({summary.conversionPct}%)
          </div>
        </section>

        <section className="kr-bento-card">
          <div className="kr-bento-head">
            <div>
              <h2>Clientes indicados</h2>
              <small>Ativos, em teste e retornos</small>
            </div>
            <TrendingUp size={18} />
          </div>
          <strong style={{ fontSize: '1.9rem' }}>{summary.payingCustomers}</strong>
          <div className="kr-sub" style={{ marginTop: 4 }}>
            pagantes ativos ({summary.paidConversionPct}% dos cadastros)
          </div>
          <div className="kr-tags" style={{ marginTop: 8 }}>
            <span className="kr-tag neutral">{summary.activeTrials} em teste 30d</span>
            <span className="kr-tag danger">{summary.churnedCustomers} cancelaram</span>
            {summary.returnedCustomers > 0 && (
              <span className="kr-tag emerald">{summary.returnedCustomers} retornaram</span>
            )}
          </div>
        </section>

        <section className="kr-bento-card">
          <div className="kr-bento-head">
            <div>
              <h2>A receber ({pct}%)</h2>
              <small>Próximo repasse (pagamento externo): {fmtDate(summary.nextPayoutDate)}</small>
            </div>
            <Wallet size={18} />
          </div>
          <strong style={{ fontSize: '1.9rem', color: 'var(--accent, #0d6e52)' }}>
            {money(summary.pendingCents)}
          </strong>
          <div className="kr-sub" style={{ marginTop: 4 }}>
            Já pago: <strong>{money(summary.paidCents)}</strong> · Volume gerado: <strong>{money(summary.totalRevenueGeneratedCents)}</strong>
          </div>
        </section>
      </div>

      {/* Semi-annual payout explanation */}
      <div className="notice" style={{ margin: '16px 0' }}>
        <CalendarDays size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
        <strong>Regra de repasses semestrais:</strong> comissões confirmadas entre <strong>1º de janeiro e 31 de maio</strong> são pagas até o <strong>5º dia útil de junho</strong>; comissões entre <strong>1º de junho e 31 de dezembro</strong> são pagas até o <strong>5º dia útil de janeiro</strong>. Se um cliente atrasar ou cancelar, a comissão pausa e volta automaticamente caso ele retorne, até completar 12 pagamentos.
      </div>

      {/* Referred Shops Table */}
      <section className="card kr-list-card" style={{ marginBottom: 16 }}>
        <h3>Barbearias que entraram pelo seu link ({referrals.length})</h3>
        {referrals.length === 0 ? (
          <p className="empty-state">Nenhuma barbearia cadastrada pelo seu link ainda. Divulgue seu link acima!</p>
        ) : (
          <div className="kr-table-wrap">
            <table className="kr-table">
              <thead>
                <tr>
                  <th>Barbearia</th>
                  <th>Situação</th>
                  <th>Plano atual</th>
                  <th className="num">Pagamentos (de 12)</th>
                  <th className="num">Comissão gerada</th>
                </tr>
              </thead>
              <tbody>
                {referrals.map(ref => {
                  const st = referralStatusLabel(ref.status, ref.returnedAfterChurn);
                  return (
                    <tr key={ref.shopId}>
                      <td>
                        <strong>{ref.shopName}</strong>
                        <div className="kr-cell-sub">
                          {ref.city || 'Sem cidade'}{ref.state ? `/${ref.state}` : ''} · Entrou em {fmtDate(ref.attributedAt)}
                        </div>
                      </td>
                      <td>
                        <span className={`kr-tag ${st.cls}`}>{st.label}</span>
                      </td>
                      <td>
                        {ref.status === 'active' && ref.estimatedPlanCents > 0 ? (
                          <>
                            <strong>{money(ref.estimatedPlanCents)}/mês</strong>
                            <div className="kr-cell-sub">{ref.seatLimit} cadeira(s)</div>
                          </>
                        ) : (
                          <>
                            <strong>Inexistente</strong>
                            <div className="kr-cell-sub">
                              {ref.status === 'trialing' ? 'Em teste grátis (30 dias)' : 'Sem assinatura ativa'}
                            </div>
                          </>
                        )}
                      </td>
                      <td className="num">
                        <strong>{ref.paymentsCredited} / 12</strong>
                        <div className="kr-cell-sub">Restam {ref.paymentsRemaining}</div>
                      </td>
                      <td className="num mono">
                        <strong>{money(ref.commissionEarnedCents)}</strong>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Commission Ledger */}
      <section className="card kr-list-card">
        <h3>Extrato de comissões confirmadas na Stripe ({commissions.length})</h3>
        {commissions.length === 0 ? (
          <p className="empty-state">As comissões aparecem aqui automaticamente assim que cada cliente indicado concluir um pagamento na Stripe.</p>
        ) : (
          <div className="kr-table-wrap">
            <table className="kr-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Barbearia</th>
                  <th>Parcela</th>
                  <th className="num">Valor pago</th>
                  <th className="num">Sua comissão</th>
                  <th>Repasse</th>
                </tr>
              </thead>
              <tbody>
                {commissions.map(cm => (
                  <tr key={cm.id}>
                    <td>{fmtDate(cm.earnedAt)}</td>
                    <td><strong>{cm.shopName}</strong></td>
                    <td>#{cm.paymentNumber} de 12 ({cm.seatCount} cad.)</td>
                    <td className="num mono">{money(cm.grossAmountCents)}</td>
                    <td className="num mono">
                      <strong>{money(cm.commissionCents)}</strong>
                      <div className="kr-cell-sub">{cm.commissionPct ?? pct}%</div>
                    </td>
                    <td>
                      {cm.status === 'paid' ? (
                        <span className="kr-tag emerald">
                          <CheckCircle2 size={12} style={{ marginRight: 4 }} /> Pago em {fmtDate(cm.paidAt)}
                        </span>
                      ) : cm.status === 'voided' ? (
                        <span className="kr-tag danger">Estornado</span>
                      ) : (
                        <span className="kr-tag neutral">Previsto {fmtDate(cm.payoutDueDate)}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
