import { useEffect, useMemo, useState } from 'react';
import { useDismiss } from '../../../hooks/useDismiss';
import {
  cancelSeriesFrom,
  listPackageOutcomes,
  listSeriesSessions,
  setPackageOutcome,
} from '../../../services/appointmentService';
import {
  PACKAGE_ADD_SESSIONS_LABEL,
  PACKAGE_CANCEL_REASONS,
  PACKAGE_OUTCOME_ACTIONS,
  PACKAGE_RESUME_ACTION,
  PACKAGE_SITUATION_TITLE,
  leftoverSessions,
  packageSituation,
  packageSituationText,
} from '../../../utils/agendaPackageEnding';
import { seriesKindOf, seriesLabelOf, rescheduledLabel } from '../../../utils/agendaSettings';
import {
  PACKAGE_SESSIONS_FINANCE_NOTE,
  PACKAGE_SESSIONS_TITLE,
  packageSessionsNote,
  packageSessionsTiles,
  sessionStatusLabel,
  sessionWhen,
  summarizePackageSessions,
} from '../../../utils/agendaPackageSessions';
import { ScreenHelp } from '../../ui/ScreenHelp';
import PackageEditSection from './PackageEditSection';
import { AGENDA_HELP } from '../../../data/screenHelp';

// ============================================================
// "Sessões do pacote" (prévia A, 03/11/2026): janela com o pacote
// inteiro, aberta do detalhe do atendimento. No computador fica no meio
// da tela; no celular e no tablet o .ag-dialog-* já vira painel de baixo.
// Tocar numa sessão fecha a janela e leva a Agenda até ela (onOpenSession).
// As linhas vêm do banco (listSeriesSessions), nunca do estado da tela.
// ============================================================

export default function PackageSessionsDialog({
  appointment,
  subtitle = '',
  agendaSettings,
  onClose,
  onOpenSession,
  onSituationChange = null,
  onSessionsCancelled = null,
  onAddSessions = null,
  schedules = [],
  canDelete = false,
  onSessionsEdited = null,
}) {
  const groupId = appointment?.recurrence_group_id || null;
  const [state, setState] = useState({ groupId: null, rows: [], error: '' });
  // Situação do pacote (Acabou / Pausou / Parou / Voltou): lida do banco ao abrir.
  const [outcomes, setOutcomes] = useState([]);
  const [outcomesError, setOutcomesError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const dismiss = useDismiss({ onClose, busy: busy || editing });
  const [actionError, setActionError] = useState('');
  // Depois de Acabou/Pausou/Parou com sessões ainda marcadas: pergunta se cancela.
  const [askCancel, setAskCancel] = useState(null);
  const [cancelNote, setCancelNote] = useState('');

  useEffect(() => {
    if (!groupId) return undefined;
    let cancelled = false;
    listSeriesSessions(groupId)
      .then(rows => { if (!cancelled) setState({ groupId, rows, error: '' }); })
      .catch(err => {
        if (!cancelled) setState({ groupId, rows: [], error: err.message || 'Não foi possível ler as sessões do pacote.' });
      });
    return () => { cancelled = true; };
  }, [groupId]);

  useEffect(() => {
    if (!groupId) return undefined;
    let cancelled = false;
    listPackageOutcomes([groupId])
      .then(rows => { if (!cancelled) { setOutcomes(rows); setOutcomesError(''); } })
      .catch(err => { if (!cancelled) setOutcomesError(err.message || 'Não foi possível ler a situação do pacote.'); });
    return () => { cancelled = true; };
  }, [groupId]);

  const loading = state.groupId !== groupId;
  const now = useMemo(() => new Date(), []);
  const summary = useMemo(
    () => summarizePackageSessions(state.rows, { currentId: appointment?.id, now }),
    [state.rows, appointment?.id, now],
  );
  const note = packageSessionsNote(summary, { currentStatus: appointment?.status });
  const situation = useMemo(
    () => packageSituation(groupId, outcomes, state.rows),
    [groupId, outcomes, state.rows],
  );

  async function decide(outcome) {
    setBusy(true);
    setActionError('');
    setCancelNote('');
    setAskCancel(null);
    try {
      // Lê o pacote de novo na hora: a conta das sessões que sobram é a do banco.
      const fresh = await listSeriesSessions(groupId);
      const live = fresh.filter(row => row.kind !== 'block' && row.status !== 'cancelled');
      const last = live.slice().sort((a, b) => new Date(b.starts_at) - new Date(a.starts_at))[0] || appointment;
      await setPackageOutcome({ groupId, outcome, lastSessionAt: last.starts_at });
      const row = {
        recurrence_group_id: groupId, outcome, last_session_at: last.starts_at, decided_at: new Date().toISOString(),
      };
      setOutcomes(prev => [row, ...prev]);
      setState({ groupId, rows: fresh, error: '' });
      onSituationChange?.(row);
      if (outcome !== 'resumed') {
        const left = leftoverSessions(fresh, new Date());
        if (left.future.length > 0 || left.pastOpen > 0) setAskCancel({ outcome, ...left });
      }
    } catch (err) {
      setActionError(err.message || 'Não foi possível registrar a situação do pacote.');
    } finally {
      setBusy(false);
    }
  }

  async function handleEdited(result) {
    setAskCancel(null);
    onSessionsEdited?.(result);
    try {
      setState({ groupId, rows: await listSeriesSessions(groupId), error: '' });
    } catch (err) {
      setState({ groupId, rows: [], error: err.message || 'Não foi possível ler as sessões do pacote.' });
    }
  }

  // Cancela SÓ as agendadas que ainda não começaram, como "Cancelado pela
  // clínica": esse status nunca entra em Evoluções. Atendido, Não compareceu,
  // Cancelado pelo paciente e as que já passaram não são tocadas.
  async function cancelLeftover() {
    if (!askCancel) return;
    setBusy(true);
    setActionError('');
    try {
      const cancelled = await cancelSeriesFrom(groupId, {
        fromIso: new Date().toISOString(),
        reason: PACKAGE_CANCEL_REASONS[askCancel.outcome] || null,
      });
      onSessionsCancelled?.(cancelled);
      const fresh = await listSeriesSessions(groupId);
      setState({ groupId, rows: fresh, error: '' });
      setCancelNote(cancelled.length === 1 ? '1 sessão marcada foi cancelada.' : `${cancelled.length} sessões marcadas foram canceladas.`);
      const left = leftoverSessions(fresh, new Date());
      setAskCancel(left.pastOpen > 0 ? { outcome: askCancel.outcome, future: [], pastOpen: left.pastOpen } : null);
    } catch (err) {
      setActionError(err.message || 'Não foi possível cancelar as sessões.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ag-dialog-overlay" role="dialog" aria-modal="true" aria-label={PACKAGE_SESSIONS_TITLE} {...dismiss.backdropProps}>
      <div className="ag-dialog-panel agpk-panel" {...dismiss.panelProps}>
        <div className="ag-dialog-head">
          <div className="agpk-head-text">
            <h3 className="ag-dialog-title">{PACKAGE_SESSIONS_TITLE}</h3>
            {subtitle && <p className="agpk-subtitle">{subtitle}</p>}
          </div>
          <div className="agpk-head-actions">
            <ScreenHelp topic={AGENDA_HELP.pacote} />
            <button type="button" className="ag-chip-btn" onClick={onClose} aria-label="Fechar">×</button>
          </div>
        </div>

        <div className="ag-dialog-body">
          {loading ? (
            <p className="ag-note" role="status">Lendo as sessões do pacote…</p>
          ) : state.error ? (
            <div className="ag-alert" role="alert">{state.error}</div>
          ) : summary.items.length === 0 ? (
            <p className="ag-empty">Nenhuma sessão deste pacote encontrada.</p>
          ) : (
            <>
              <div className="agpk-tiles">
                {packageSessionsTiles(summary).map(tile => (
                  <div key={tile.id} className={`agpk-tile${tile.id === 'remaining' ? ' agpk-tile--main' : ''}`}>
                    <b>{tile.value}</b>
                    <span>{tile.label}</span>
                  </div>
                ))}
              </div>

              <div className="agpk-bar" aria-hidden="true">
                {summary.items.map(item => (
                  <i key={item.id} data-status={item.status} className={item.isCurrent ? 'is-current' : undefined} />
                ))}
              </div>

              {note && <p className="ag-note">{note}</p>}

              <PackageEditSection
                rows={state.rows}
                schedules={schedules}
                canDelete={canDelete}
                disabled={busy}
                onBusyChange={setEditing}
                onChanged={handleEdited}
              />

              <section className="agpk-situation" aria-label={PACKAGE_SITUATION_TITLE}>
                <div className="agpk-situation-head">
                  <h4 className="agpk-situation-title">{PACKAGE_SITUATION_TITLE}</h4>
                  <span className="agpk-situation-now" data-situation={situation?.outcome || 'active'}>
                    {packageSituationText(situation)}
                  </span>
                </div>
                <div className="agpk-situation-actions">
                  {PACKAGE_OUTCOME_ACTIONS.map(action => (
                    <button
                      key={action.id}
                      type="button"
                      className="ag-btn"
                      aria-pressed={situation?.outcome === action.id}
                      disabled={busy}
                      onClick={() => decide(action.id)}
                    >
                      {action.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="ag-btn ag-btn--primary"
                    disabled={busy}
                    onClick={() => onAddSessions?.(appointment)}
                  >
                    {PACKAGE_ADD_SESSIONS_LABEL}
                  </button>
                  {situation && (
                    <button type="button" className="ag-btn" disabled={busy} onClick={() => decide(PACKAGE_RESUME_ACTION.id)}>
                      {PACKAGE_RESUME_ACTION.label}
                    </button>
                  )}
                </div>
                <p className="agpk-situation-note">
                  Opcional: não precisa marcar nada para mudar o dia. Só registra o que aconteceu com o pacote. Não muda o cadastro do paciente: não exclui nem inativa.
                </p>
                {outcomesError && <div className="ag-alert" role="alert">{outcomesError}</div>}
                {actionError && <div className="ag-alert" role="alert">{actionError}</div>}
                {cancelNote && <p className="ag-note" role="status">{cancelNote}</p>}
                {askCancel && (
                  <div className="ag-warn agpk-cancel" role="group" aria-label="Sessões que sobraram">
                    {askCancel.future.length > 0 && (
                      <>
                        <p className="ag-warn-title">
                          {askCancel.future.length === 1
                            ? 'Ainda há 1 sessão marcada neste pacote.'
                            : `Ainda há ${askCancel.future.length} sessões marcadas neste pacote.`}
                        </p>
                        <p className="ag-warn-note">
                          {askCancel.outcome === 'paused'
                            ? 'Se o paciente vai voltar logo, pode manter. '
                            : ''}
                          Cancelar tira só as marcadas que ainda não começaram, como "Cancelado pela clínica". Isso
                          não vira falta nem atendimento, então não vai para Evoluções. O que já foi atendido não muda.
                        </p>
                        <div className="ag-warn-actions">
                          <button type="button" className="ag-btn ag-btn--primary" disabled={busy} onClick={cancelLeftover}>
                            {askCancel.future.length === 1 ? 'Cancelar a sessão marcada' : `Cancelar as ${askCancel.future.length} sessões marcadas`}
                          </button>
                          <button type="button" className="ag-btn" disabled={busy} onClick={() => setAskCancel(null)}>
                            Manter marcadas
                          </button>
                        </div>
                      </>
                    )}
                    {askCancel.pastOpen > 0 && (
                      <p className="ag-warn-note">
                        {askCancel.pastOpen === 1
                          ? '1 sessão já passou sem resultado marcado.'
                          : `${askCancel.pastOpen} sessões já passaram sem resultado marcado.`}
                        {' '}Essas não são canceladas: abra cada uma e marque Atendido ou Não compareceu (são elas que vão para Evoluções).
                      </p>
                    )}
                    {askCancel.future.length === 0 && (
                      <div className="ag-warn-actions">
                        <button type="button" className="ag-btn" onClick={() => setAskCancel(null)}>Entendi</button>
                      </div>
                    )}
                  </div>
                )}
              </section>

              <ul className="agpk-list">
                {summary.items.map(item => {
                  const when = sessionWhen(item.row.starts_at, now);
                  const extras = [
                    item.isCurrent ? 'Esta sessão' : '',
                    seriesKindOf(item.row) === 'one-off'
                      ? `${seriesLabelOf('one-off', agendaSettings)}: ${rescheduledLabel(item.row).replace(/^R/, 'r') || 'remarcada só desta vez'}`
                      : '',
                    item.pastWithoutOutcome ? 'Já passou: falta marcar o resultado' : '',
                  ].filter(Boolean);
                  return (
                    <li key={item.id} className={item.isCurrent ? 'is-current' : undefined}>
                      <button
                        type="button"
                        className="agpk-row"
                        onClick={() => onOpenSession?.(item.row)}
                        aria-current={item.isCurrent ? 'true' : undefined}
                      >
                        <span className="agpk-num">{item.number ?? '–'}</span>
                        <span className="agpk-when">
                          <b>{when.day}</b> · {when.time}
                          {extras.length > 0 && <small>{extras.join(' · ')}</small>}
                        </span>
                        <span className="agpk-status" data-status={item.status}>{sessionStatusLabel(item.status)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <p className="agpk-finance">{PACKAGE_SESSIONS_FINANCE_NOTE}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
