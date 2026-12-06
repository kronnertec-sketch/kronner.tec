'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  CalendarClock,
  CalendarOff,
  CheckCircle2,
  CreditCard,
  Crown,
  ExternalLink,
  MessageSquareQuote,
  Plus,
  Save,
  Scissors,
  Trash2,
  UserCog,
  Users,
} from 'lucide-react';
import Subscription from '@/components/Subscription';
import ProfessionalSettings from '@/components/ProfessionalSettings';
import { money } from '@/lib/domain';
import {
  WEEKDAY_NAMES,
  type ApiCallFn,
  type AppointmentRow,
  type IdentityInfo,
  type ProfessionalRow,
  type ServiceRow,
  type ShopConfig,
  type ShopRow,
} from './types';

type CategoryId =
  | 'barbershop'
  | 'booking'
  | 'services'
  | 'payments'
  | 'vacations'
  | 'team'
  | 'account'
  | 'subscription';

type SettingsHubProps = {
  shop: ShopRow;
  cfg: ShopConfig;
  setCfg: (next: ShopConfig) => void;
  shopName: string;
  setShopName: (v: string) => void;
  services: ServiceRow[];
  professionals: ProfessionalRow[];
  appointments?: AppointmentRow[];
  identity: IdentityInfo;
  isPartner?: boolean;
  dirty: boolean;
  saving: boolean;
  onSaveSettings: () => Promise<boolean>;
  onLookupCep: (cep: string) => Promise<void>;
  onOpenNewService: () => void;
  onOpenEditService: (svc: ServiceRow) => void;
  onToggleService: (svc: ServiceRow) => Promise<void>;
  onGoToEmployees: () => void;
  onReloadWorkspace?: () => Promise<void>;
  onGoToAgendaDay?: (day: string) => void;
  showWhatsappShortcutAlert?: boolean;
  onOpenWhatsappTutorial?: () => void;
  onMarkWhatsappShortcutDone?: () => void;
  call: ApiCallFn;
};

export function SettingsHub({
  shop,
  cfg,
  setCfg,
  shopName,
  setShopName,
  services,
  professionals,
  appointments = [],
  identity,
  isPartner = false,
  dirty,
  saving,
  onSaveSettings,
  onLookupCep,
  onOpenNewService,
  onOpenEditService,
  onToggleService,
  onGoToEmployees,
  onReloadWorkspace,
  onGoToAgendaDay,
  showWhatsappShortcutAlert,
  onOpenWhatsappTutorial,
  onMarkWhatsappShortcutDone,
  call,
}: SettingsHubProps) {
  const isOwner = identity.role === 'owner';
  const isManager = identity.role === 'owner' || identity.role === 'partner';

  const categories = useMemo(
    () =>
      (
        [
          {
            id: 'barbershop' as const,
            label: 'Minha barbearia',
            desc: 'Nome, localização, WhatsApp e identidade pública',
            icon: Building2,
            visible: isManager,
          },
          {
            id: 'booking' as const,
            label: 'Agendamentos',
            desc: 'Expediente geral, antecedência, grade e cancelamento',
            icon: CalendarClock,
            visible: isManager,
          },
          {
            id: 'services' as const,
            label: 'Serviços',
            desc: 'Catálogo, duração, valores e disponibilidade',
            icon: Scissors,
            visible: isManager,
          },
          {
            id: 'payments' as const,
            label: 'Pagamentos',
            desc: 'Pix, dinheiro, crédito, débito e taxas da maquininha',
            icon: CreditCard,
            visible: isManager,
          },
          {
            id: 'vacations' as const,
            label: 'Férias e Folgas',
            desc: professionals.length > 1
              ? 'Organize suas folgas e férias da equipe'
              : 'Organize seus dias de folga e férias',
            icon: CalendarOff,
            visible: true,
          },
          {
            id: 'team' as const,
            label: 'Equipe e permissões',
            desc: 'Papéis, comissões e regras operacionais da equipe',
            icon: Users,
            visible: isManager,
          },
          {
            id: 'account' as const,
            label: 'Minha conta',
            desc: 'Expediente individual, pausas, feriados e preferências',
            icon: UserCog,
            visible: true,
          },
          {
            id: 'subscription' as const,
            label: 'Assinatura',
            desc: 'Plano Kronner, cadeiras adicionais e faturas',
            icon: Crown,
            visible: isOwner,
          },
        ] as const
      ).filter(c => c.visible),
    [isManager, isOwner, professionals.length]
  );

  const [activeCat, setActiveCat] = useState<CategoryId>(
    isManager ? 'barbershop' : 'account'
  );
  const [savedToast, setSavedToast] = useState(false);
  const [vacSavedDay, setVacSavedDay] = useState('');
  const [bufferEnabled, setBufferEnabled] = useState((cfg.buffer ?? 10) > 0);
  const [overtimeEnabled, setOvertimeEnabled] = useState((cfg.overtimeMinutes ?? 0) > 0);
  const [teamList, setTeamList] = useState<ProfessionalRow[]>([]);
  const [vacProf, setVacProf] = useState<string>(identity.id || professionals[0]?.id || '');
  const [vacStart, setVacStart] = useState('');
  const [vacEnd, setVacEnd] = useState('');
  const [vacReason, setVacReason] = useState('Folga / Férias');
  const [vacBusy, setVacBusy] = useState(false);
  const [vacMsg, setVacMsg] = useState('');
  const [vacErr, setVacErr] = useState('');
  const [vacConfirm, setVacConfirm] = useState<{
    professional: string;
    start: string;
    end: string;
    reason: string;
    conflicts: number;
  } | null>(null);

  useEffect(() => {
    if (activeCat !== 'vacations') return;
    call('team:list')
      .then(res => {
        if (Array.isArray(res)) {
          setTeamList((res as ProfessionalRow[]).filter(m => m.status === 'active'));
        }
      })
      .catch(() => {});
  }, [activeCat, call]);

  async function submitVacation(confirmConflicts = false) {
    const targetProf = professionals.length <= 1 ? (identity.id || professionals[0]?.id || '') : (vacProf || identity.id);
    const start = vacConfirm?.start || vacStart;
    const end = vacConfirm?.end || vacEnd || start;
    const reason = vacConfirm?.reason || vacReason;
    if (!targetProf || !start) return;
    setVacBusy(true);
    setVacErr('');
    setVacMsg('');
    try {
      const res = (await call('team:add_vacation', {
        professional: targetProf,
        start,
        end,
        reason,
        confirm_conflicts: confirmConflicts,
      })) as { ok?: boolean; needsConfirmation?: boolean; conflicts?: number };

      if (res?.needsConfirmation) {
        setVacConfirm({
          professional: targetProf,
          start,
          end,
          reason,
          conflicts: Number(res.conflicts || 1),
        });
        return;
      }

      const savedConflictDay = Number(res?.conflicts || 0) > 0 ? start : '';
      setVacConfirm(null);
      setVacSavedDay(savedConflictDay);
      setVacStart('');
      setVacEnd('');
      setVacMsg(
        Number(res?.conflicts || 0) > 0
          ? `Folga/férias marcada! Lembre-se de reorganizar os ${res.conflicts} atendimento(s) que já estavam agendados nesses dias.`
          : 'Folga/férias marcada e dias bloqueados na agenda dos clientes.'
      );
      const refreshed = await call('team:list');
      if (Array.isArray(refreshed)) {
        setTeamList((refreshed as ProfessionalRow[]).filter(m => m.status === 'active'));
      }
      if (onReloadWorkspace) await onReloadWorkspace();
    } catch (err) {
      setVacErr(err instanceof Error ? err.message : 'Erro ao salvar folga/férias.');
    } finally {
      setVacBusy(false);
    }
  }

  async function deleteVacation(profId: string, vacId: string) {
    setVacBusy(true);
    setVacErr('');
    try {
      await call('team:remove_vacation', { professional: profId, id: vacId });
      const refreshed = await call('team:list');
      if (Array.isArray(refreshed)) {
        setTeamList((refreshed as ProfessionalRow[]).filter(m => m.status === 'active'));
      }
      if (onReloadWorkspace) await onReloadWorkspace();
    } catch (err) {
      setVacErr(err instanceof Error ? err.message : 'Erro ao remover folga/férias.');
    } finally {
      setVacBusy(false);
    }
  }

  const overtimePreviewLimit = useMemo(() => {
    const mins = Math.max(0, Math.min(180, Number(cfg.overtimeMinutes || 0)));
    const total = 19 * 60 + mins;
    const h = String(Math.floor(total / 60)).padStart(2, '0');
    const m = String(total % 60).padStart(2, '0');
    return `${h}:${m}`;
  }, [cfg.overtimeMinutes]);

  async function saveWithFeedback() {
    const ok = await onSaveSettings();
    if (ok) {
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 3000);
    }
  }

  // Live preview: sample booking slots from Monday (or first enabled day)
  const sampleSlots = useMemo(() => {
    const day = cfg.week.find(w => w.enabled);
    if (!day) return [];
    const [oh, om] = (day.open || '09:00').split(':').map(Number);
    const step = Math.max(5, cfg.grid || 15);
    const out: string[] = [];
    for (let i = 0; i < 6; i++) {
      const total = oh * 60 + om + i * step;
      const h = String(Math.floor(total / 60)).padStart(2, '0');
      const m = String(total % 60).padStart(2, '0');
      out.push(`${h}:${m}`);
    }
    return out;
  }, [cfg.week, cfg.grid]);

  // Live preview: R$ 100 fee simulation
  const creditNetPreview = 10000 - Math.round((10000 * (cfg.creditFee || 0)) / 10000);
  const debitNetPreview = 10000 - Math.round((10000 * (cfg.debitFee || 0)) / 10000);

  return (
    <section className="kr-module">
      <div className="kr-module-head">
        <div>
          <h2>Configurações</h2>
          <p className="kr-sub">
            Organize sua barbearia por categoria com pré-visualização imediata.
          </p>
        </div>

        {isManager && ['barbershop', 'booking', 'payments'].includes(activeCat) && (
          <div className="kr-actions-row">
            {dirty && <span className="kr-dirty-pill">Alterações não salvas</span>}
            {savedToast && (
              <span className="kr-saved-pill">
                <CheckCircle2 size={14} /> Salvo
              </span>
            )}
            <button
              type="button"
              className="btn primary"
              disabled={saving}
              onClick={saveWithFeedback}
            >
              <Save size={15} /> {saving ? 'Salvando...' : 'Salvar alterações'}
            </button>
          </div>
        )}
      </div>

      {showWhatsappShortcutAlert && onOpenWhatsappTutorial && onMarkWhatsappShortcutDone && (
        <div className="card kr-shortcut-banner" role="region" aria-label="Dica de atalho rápido no WhatsApp">
          <div className="kr-shortcut-banner-main">
            <span className="kr-shortcut-banner-icon" aria-hidden="true">
              <MessageSquareQuote size={19} />
            </span>
            <div>
              <strong>
                Atalho rápido no WhatsApp (<span className="mono">/agendamento</span> ou{' '}
                <span className="mono">@@agendar</span>)
              </strong>
              <p>
                Configure uma frase pronta no teclado ou no WhatsApp Business para enviar seu link
                de agendamento aos clientes em 2 segundos. Depois de concluir, clique em OK para
                ocultar este aviso.
              </p>
            </div>
          </div>
          <div className="kr-shortcut-banner-actions">
            <button type="button" className="btn primary small" onClick={onOpenWhatsappTutorial}>
              Abrir tutorial
            </button>
            <button type="button" className="btn small" onClick={onMarkWhatsappShortcutDone}>
              <CheckCircle2 size={14} /> OK, já configurei
            </button>
          </div>
        </div>
      )}

      <div className="kr-settings-layout">
        <nav className="kr-settings-nav" aria-label="Categorias de configurações">
          {categories.map(cat => {
            const Icon = cat.icon;
            return (
              <button
                key={cat.id}
                type="button"
                className={`kr-settings-cat ${activeCat === cat.id ? 'active' : ''}`}
                onClick={() => setActiveCat(cat.id)}
              >
                <span className="kr-settings-cat-icon">
                  <Icon size={18} />
                </span>
                <span>
                  <strong>{cat.label}</strong>
                  <small>{cat.desc}</small>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="kr-settings-body">
          {activeCat === 'barbershop' && isManager && (
            <div className="kr-settings-stack">
              <div className="card kr-form-card">
                <h3>Identidade e dados públicos</h3>
                <div className="kr-form-grid">
                  <label>
                    Nome da barbearia
                    <input
                      type="text"
                      value={shopName}
                      onChange={e => setShopName(e.target.value)}
                    />
                  </label>
                  <label>
                    Nome do titular na página pública
                    <input
                      type="text"
                      value={cfg.professional || ''}
                      onChange={e => setCfg({ ...cfg, professional: e.target.value })}
                    />
                  </label>
                  <label>
                    WhatsApp da barbearia (com DDD)
                    <input
                      type="tel"
                      value={cfg.phone || ''}
                      onChange={e => setCfg({ ...cfg, phone: e.target.value })}
                      placeholder="+5511999999999"
                    />
                  </label>
                  <label>
                    CEP (busca automática)
                    <input
                      type="text"
                      value={cfg.cep || ''}
                      onChange={e => {
                        const val = e.target.value;
                        setCfg({ ...cfg, cep: val });
                        if (val.replace(/\D/g, '').length === 8) onLookupCep(val);
                      }}
                      placeholder="00000-000"
                    />
                  </label>
                  <label>
                    Endereço público
                    <input
                      type="text"
                      value={cfg.address || ''}
                      onChange={e => setCfg({ ...cfg, address: e.target.value })}
                    />
                  </label>
                  <label>
                    Cidade
                    <input
                      type="text"
                      value={cfg.city || ''}
                      onChange={e => setCfg({ ...cfg, city: e.target.value })}
                    />
                  </label>
                  <label>
                    Estado (UF)
                    <input
                      type="text"
                      maxLength={2}
                      value={cfg.state || ''}
                      onChange={e => setCfg({ ...cfg, state: e.target.value.toUpperCase() })}
                    />
                  </label>
                  <label>
                    Fuso horário
                    <select
                      value={cfg.timezone}
                      onChange={e => setCfg({ ...cfg, timezone: e.target.value })}
                    >
                      <option value="America/Sao_Paulo">Brasília (GMT-3)</option>
                      <option value="America/Manaus">Manaus (GMT-4)</option>
                      <option value="America/Rio_Branco">Acre (GMT-5)</option>
                      <option value="America/Noronha">Fernando de Noronha (GMT-2)</option>
                    </select>
                  </label>
                </div>

                {isPartner && isOwner && (
                  <label className="checkbox" style={{ marginTop: 14 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(cfg.hidePartnerTab)}
                      onChange={e => setCfg({ ...cfg, hidePartnerTab: e.target.checked })}
                    />
                    <span>
                      <strong>Ocultar aba Parceiro</strong> (ative quando quiser gravar vídeos/conteúdos mostrando apenas o sistema da barbearia; salve as alterações para aplicar).
                    </span>
                  </label>
                )}
              </div>

              <div className="card kr-preview-card">
                <div className="kr-preview-head">
                  <span>Prévia da página pública de agendamento</span>
                  <a href={`/b/${shop.slug}`} target="_blank" rel="noreferrer" className="btn small">
                    <ExternalLink size={13} /> Abrir página
                  </a>
                </div>
                <div className="kr-public-preview">
                  <strong>{shopName || 'Sua Barbearia'}</strong>
                  <p>
                    {[cfg.address, cfg.city, cfg.state].filter(Boolean).join(' · ') ||
                      'Endereço e cidade aparecerão aqui'}
                  </p>
                  <small className="mono">/b/{shop.slug}</small>
                </div>
              </div>
            </div>
          )}

          {activeCat === 'booking' && isManager && (
            <div className="kr-settings-stack">
              <div className="card kr-form-card">
                <h3>Regras da página pública de agendamento</h3>
                <div className="kr-form-grid">
                  <label>
                    Janela de agenda (dias à frente)
                    <input
                      type="number"
                      min={1}
                      max={90}
                      value={cfg.maxDays}
                      onChange={e => setCfg({ ...cfg, maxDays: Number(e.target.value) || 21 })}
                    />
                  </label>
                  <label>
                    Grade de horários (minutos)
                    <input
                      type="number"
                      min={5}
                      max={60}
                      step={5}
                      value={cfg.grid}
                      onChange={e => setCfg({ ...cfg, grid: Number(e.target.value) || 15 })}
                    />
                  </label>
                  <label>
                    Antecedência mínima (minutos)
                    <input
                      type="number"
                      min={0}
                      value={cfg.notice}
                      onChange={e => setCfg({ ...cfg, notice: Number(e.target.value) || 0 })}
                    />
                  </label>
                  <label>
                    Prazo para cancelamento (minutos)
                    <input
                      type="number"
                      min={0}
                      value={cfg.cancelMinutes}
                      onChange={e => setCfg({ ...cfg, cancelMinutes: Number(e.target.value) || 0 })}
                    />
                  </label>
                </div>

                <div className="kr-buffer-box">
                  <label className="kr-check-inline">
                    <input
                      type="checkbox"
                      checked={bufferEnabled}
                      onChange={e => {
                        const checked = e.target.checked;
                        setBufferEnabled(checked);
                        setCfg({
                          ...cfg,
                          buffer: checked ? (cfg.buffer && cfg.buffer > 0 ? cfg.buffer : 10) : 0,
                        });
                      }}
                    />
                    <strong>Intervalo de segurança entre atendimentos</strong>
                  </label>
                  <p className="kr-buffer-help">
                    Reserva automaticamente minutos extras após cada atendimento na agenda caso o
                    corte passe do tempo. Se terminar antes, você pode excluir esse intervalo direto
                    na agenda para liberar o horário.
                  </p>
                  {bufferEnabled && (
                    <label className="kr-buffer-input-label">
                      Duração do intervalo de segurança (minutos)
                      <input
                        type="number"
                        min={1}
                        max={180}
                        step={5}
                        value={cfg.buffer || ''}
                        onChange={e =>
                          setCfg({
                            ...cfg,
                            buffer: Math.max(0, Math.min(180, Number(e.target.value) || 0)),
                          })
                        }
                      />
                    </label>
                  )}
                </div>

                <div className="kr-buffer-box">
                  <label className="kr-check-inline">
                    <input
                      type="checkbox"
                      checked={overtimeEnabled}
                      onChange={e => {
                        const checked = e.target.checked;
                        setOvertimeEnabled(checked);
                        setCfg({
                          ...cfg,
                          overtimeMinutes: checked
                            ? cfg.overtimeMinutes && cfg.overtimeMinutes > 0
                              ? cfg.overtimeMinutes
                              : 30
                            : 0,
                        });
                      }}
                    />
                    <strong>Permitir último atendimento ultrapassar o encerramento</strong>
                  </label>
                  <p className="kr-buffer-help">
                    Por padrão, o sistema respeita 100% o horário de fechamento (se você encerra às
                    19:00, um corte de 50 min não aparece às 18:20 porque terminaria às 19:10).
                    Ative esta opção se quiser liberar aquele último cliente próximo do fechamento,
                    mesmo que o término passe um pouco do expediente.
                  </p>
                  {overtimeEnabled && (
                    <>
                      <label className="kr-buffer-input-label">
                        Tolerância máxima após o encerramento (minutos)
                        <input
                          type="number"
                          min={5}
                          max={180}
                          step={5}
                          value={cfg.overtimeMinutes || ''}
                          onChange={e =>
                            setCfg({
                              ...cfg,
                              overtimeMinutes: Math.max(
                                0,
                                Math.min(180, Number(e.target.value) || 0)
                              ),
                            })
                          }
                        />
                      </label>
                      <small className="kr-buffer-example">
                        Exemplo: fechando às 19:00 com {cfg.overtimeMinutes || 0} min de tolerância,
                        o cliente ainda pode iniciar antes das 19:00 desde que o serviço termine até{' '}
                        <strong>{overtimePreviewLimit}</strong>.
                      </small>
                    </>
                  )}
                </div>
              </div>

              <div className="card kr-form-card">
                <h3>Expediente geral da barbearia</h3>
                <div className="kr-week-grid">
                  {cfg.week.map((day, idx) => (
                    <div key={idx} className={`kr-week-row ${day.enabled ? '' : 'off'}`}>
                      <label className="kr-check-inline">
                        <input
                          type="checkbox"
                          checked={day.enabled}
                          onChange={e => {
                            const next = cfg.week.map((w, i) =>
                              i === idx ? { ...w, enabled: e.target.checked } : w
                            );
                            setCfg({ ...cfg, week: next });
                          }}
                        />
                        <strong>{WEEKDAY_NAMES[idx]}</strong>
                      </label>
                      {day.enabled && (
                        <div className="kr-week-times">
                          <input
                            type="time"
                            value={day.open}
                            aria-label={`Abertura ${WEEKDAY_NAMES[idx]}`}
                            onChange={e => {
                              const next = cfg.week.map((w, i) =>
                                i === idx ? { ...w, open: e.target.value } : w
                              );
                              setCfg({ ...cfg, week: next });
                            }}
                          />
                          <span>às</span>
                          <input
                            type="time"
                            value={day.close}
                            aria-label={`Fechamento ${WEEKDAY_NAMES[idx]}`}
                            onChange={e => {
                              const next = cfg.week.map((w, i) =>
                                i === idx ? { ...w, close: e.target.value } : w
                              );
                              setCfg({ ...cfg, week: next });
                            }}
                          />
                          <span className="kr-pause-label">Pausa:</span>
                          <input
                            type="time"
                            value={day.lunchStart || ''}
                            aria-label={`Início pausa ${WEEKDAY_NAMES[idx]}`}
                            onChange={e => {
                              const next = cfg.week.map((w, i) =>
                                i === idx ? { ...w, lunchStart: e.target.value } : w
                              );
                              setCfg({ ...cfg, week: next });
                            }}
                          />
                          <input
                            type="time"
                            value={day.lunchEnd || ''}
                            aria-label={`Fim pausa ${WEEKDAY_NAMES[idx]}`}
                            onChange={e => {
                              const next = cfg.week.map((w, i) =>
                                i === idx ? { ...w, lunchEnd: e.target.value } : w
                              );
                              setCfg({ ...cfg, week: next });
                            }}
                          />
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="card kr-preview-card">
                <div className="kr-preview-head">
                  <span>Prévia dos horários gerados (grade de {cfg.grid} min)</span>
                </div>
                <div className="kr-slot-preview">
                  {sampleSlots.map(s => (
                    <span key={s} className="kr-slot-chip mono">{s}</span>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activeCat === 'services' && isManager && (
            <div className="card kr-list-card">
              <div className="kr-card-head">
                <h3>Catálogo de serviços</h3>
                <button type="button" className="btn primary small" onClick={onOpenNewService}>
                  <Plus size={14} /> Novo serviço
                </button>
              </div>
              {services.length === 0 ? (
                <p className="empty-state">Cadastre seu primeiro serviço para liberar agendamentos.</p>
              ) : (
                <div className="kr-service-list">
                  {services.map(svc => (
                    <article key={svc.id} className="kr-service-row">
                      <div>
                        <strong>{svc.name}</strong>
                        <div className="kr-cell-sub mono">
                          {money(svc.price)} · {svc.duration} min ·{' '}
                          {svc.active ? 'Visível na agenda' : 'Oculto'}
                        </div>
                      </div>
                      <div className="kr-actions-row">
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => onOpenEditService(svc)}
                        >
                          Editar
                        </button>
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => onToggleService(svc)}
                        >
                          {svc.active ? 'Desativar' : 'Ativar'}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeCat === 'payments' && isManager && (
            <div className="kr-settings-stack">
              <div className="card kr-form-card">
                <h3>Formas de pagamento e taxas da maquininha</h3>
                <p className="kr-sub">
                  Pix e dinheiro têm taxa zero. Informe as taxas médias de crédito e débito para
                  calcular automaticamente seu valor líquido.
                </p>
                <div className="kr-form-grid">
                  <label>
                    Taxa de Crédito (%)
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      value={(cfg.creditFee / 100).toString()}
                      onChange={e =>
                        setCfg({
                          ...cfg,
                          creditFee: Math.round((Number(e.target.value) || 0) * 100),
                        })
                      }
                    />
                  </label>
                  <label>
                    Taxa de Débito (%)
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="0.01"
                      value={(cfg.debitFee / 100).toString()}
                      onChange={e =>
                        setCfg({
                          ...cfg,
                          debitFee: Math.round((Number(e.target.value) || 0) * 100),
                        })
                      }
                    />
                  </label>
                  <label>
                    Carência antes de marcar atraso (dias)
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={cfg.grace}
                      onChange={e => setCfg({ ...cfg, grace: Number(e.target.value) || 0 })}
                    />
                  </label>
                </div>
              </div>

              <div className="card kr-preview-card">
                <div className="kr-preview-head">
                  <span>Simulação em um atendimento de R$ 100,00</span>
                </div>
                <div className="kr-method-grid">
                  <div className="kr-method-item">
                    <span>Pix / Dinheiro</span>
                    <strong className="mono emerald-text">R$ 100,00</strong>
                    <small>Taxa 0%</small>
                  </div>
                  <div className="kr-method-item">
                    <span>Crédito</span>
                    <strong className="mono">{money(creditNetPreview)}</strong>
                    <small>Taxa {(cfg.creditFee / 100).toFixed(2)}%</small>
                  </div>
                  <div className="kr-method-item">
                    <span>Débito</span>
                    <strong className="mono">{money(debitNetPreview)}</strong>
                    <small>Taxa {(cfg.debitFee / 100).toFixed(2)}%</small>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeCat === 'vacations' && (
            <div className="kr-settings-stack">
              <div className="card kr-form-card">
                <h3>
                  {professionals.length > 1
                    ? isManager
                      ? 'Organizar férias e folgas da barbearia'
                      : 'Minhas férias e folgas programadas'
                    : 'Organizar minhas férias e folgas'}
                </h3>
                <p className="kr-sub">
                  {isManager
                    ? 'Os dias marcados aqui somem imediatamente para os clientes no link de agendamento. Se já houver clientes agendados nessas datas, o sistema avisará você antes de finalizar.'
                    : 'Folgas e férias marcadas pela gestão aparecem abaixo para você acompanhar.'}
                </p>

                {vacErr && <p role="alert" className="notice danger">{vacErr}</p>}
                {vacMsg && (
                  <div role="status" className="notice success-notice" style={{ marginBottom: 12 }}>
                    <span>{vacMsg}</span>
                    {onGoToAgendaDay && vacSavedDay && (
                      <button type="button" className="btn small" onClick={() => onGoToAgendaDay(vacSavedDay)}>
                        Ver na Agenda
                      </button>
                    )}
                  </div>
                )}

                {isManager && (
                  <form
                    onSubmit={e => {
                      e.preventDefault();
                      void submitVacation(false);
                    }}
                    style={{ marginTop: 12 }}
                  >
                    <div className="kr-form-grid">
                      {professionals.length > 1 && (
                        <label>
                          Profissional
                          <select value={vacProf} onChange={e => setVacProf(e.target.value)}>
                            {professionals.map(p => (
                              <option key={p.id} value={p.id}>
                                {p.id === identity.id ? `${p.name} (Minha cadeira)` : p.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label>
                        Data inicial *
                        <input type="date" required value={vacStart} onChange={e => setVacStart(e.target.value)} />
                      </label>
                      <label>
                        Data final (opcional)
                        <input
                          type="date"
                          min={vacStart || undefined}
                          value={vacEnd}
                          onChange={e => setVacEnd(e.target.value)}
                        />
                      </label>
                      <label>
                        Motivo
                        <input
                          type="text"
                          maxLength={120}
                          placeholder="Ex.: Férias, folga, viagem"
                          value={vacReason}
                          onChange={e => setVacReason(e.target.value)}
                        />
                      </label>
                    </div>
                    <div className="actions" style={{ marginTop: 12 }}>
                      <button type="submit" className="btn primary" disabled={vacBusy}>
                        <CalendarOff size={15} /> {vacBusy ? 'Salvando…' : 'Marcar folga / férias'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              <div className="card kr-list-card">
                <h3>{isManager && professionals.length > 1 ? 'Folgas e férias cadastradas' : 'Meus períodos marcados'}</h3>
                {(() => {
                  const source = teamList.length > 0 ? teamList : professionals;
                  const visibleProfs = isManager
                    ? source
                    : source.filter(p => p.id === identity.id);
                  const allRows = visibleProfs.flatMap(p =>
                    (p.vacations || []).map(v => ({ profId: p.id, profName: p.name, ...v }))
                  );
                  if (allRows.length === 0) {
                    return <p className="empty-state">Nenhuma folga ou férias cadastrada.</p>;
                  }
                  return (
                    <div className="kr-service-list">
                      {allRows.map(v => (
                        <article className="kr-service-row" key={`${v.profId}-${v.id}`}>
                          <div>
                            <strong>{v.profName}</strong> ·{' '}
                            <span>
                              {v.start.split('-').reverse().join('/')}
                              {v.end && v.end !== v.start ? ` até ${v.end.split('-').reverse().join('/')}` : ''}
                            </span>
                            <div className="kr-cell-sub">{v.reason || 'Folga / Férias'}</div>
                          </div>
                          {isManager && (
                            <button
                              type="button"
                              className="btn small"
                              disabled={vacBusy}
                              onClick={() => void deleteVacation(v.profId, v.id)}
                            >
                              <Trash2 size={14} /> Remover
                            </button>
                          )}
                        </article>
                      ))}
                    </div>
                  );
                })()}
              </div>

              {vacConfirm && (() => {
                const affected = appointments.filter(a => {
                  if (a.professional !== vacConfirm.professional || a.status !== 'booked') return false;
                  const d = a.starts.slice(0, 10);
                  return d >= vacConfirm.start && d <= vacConfirm.end;
                });
                return (
                  <div className="overlay" onClick={() => setVacConfirm(null)}>
                    <section className="modal" role="dialog" aria-modal="true" aria-label="Aviso de clientes agendados" onClick={e => e.stopPropagation()}>
                      <div className="split">
                        <h2>Atenção: clientes agendados nesse período</h2>
                        <button type="button" className="close" aria-label="Fechar" onClick={() => setVacConfirm(null)}>×</button>
                      </div>
                      <p>
                        Existem <strong>{vacConfirm.conflicts}</strong> atendimento(s) já marcado(s) entre{' '}
                        <strong>{vacConfirm.start.split('-').reverse().join('/')}</strong> e{' '}
                        <strong>{vacConfirm.end.split('-').reverse().join('/')}</strong>:
                      </p>
                      {affected.length > 0 && (
                        <ul style={{ margin: '8px 0 12px 18px', fontSize: 13 }}>
                          {affected.slice(0, 8).map(a => (
                            <li key={a.id}>
                              {a.starts.slice(0, 10).split('-').reverse().join('/')} às {a.starts.slice(11, 16)}
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="kr-sub">
                        Ao confirmar, os horários ficam bloqueados para novos clientes e você precisará entrar na Agenda desses dias para avisar/reorganizar os clientes já marcados.
                      </p>
                      <div className="actions">
                        <button type="button" className="btn" onClick={() => setVacConfirm(null)}>Cancelar</button>
                        {onGoToAgendaDay && (
                          <button type="button" className="btn" onClick={() => { const d = vacConfirm.start; setVacConfirm(null); onGoToAgendaDay(d); }}>
                            Abrir Agenda do dia
                          </button>
                        )}
                        <button type="button" className="btn primary" disabled={vacBusy} onClick={() => void submitVacation(true)}>
                          OK, marcar folga mesmo assim
                        </button>
                      </div>
                    </section>
                  </div>
                );
              })()}
            </div>
          )}

          {activeCat === 'team' && isManager && (
            <div className="card kr-form-card">
              <h3>Resumo da equipe e permissões</h3>
              <p className="kr-sub">
                Atualmente você possui <strong>{professionals.length}</strong>{' '}
                {professionals.length === 1 ? 'profissional ativo' : 'profissionais ativos'}.
                Gerencie convites, papéis, comissões individuais e folgas/férias no painel dedicado
                de Funcionários.
              </p>
              <div className="kr-actions-row">
                <button type="button" className="btn primary" onClick={onGoToEmployees}>
                  <Users size={15} /> Abrir gestão de funcionários
                </button>
              </div>
            </div>
          )}

          {activeCat === 'account' && (
            <div className="kr-settings-stack">
              <ProfessionalSettings />
            </div>
          )}

          {activeCat === 'subscription' && isOwner && (
            <div className="kr-settings-stack">
              <Subscription />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
