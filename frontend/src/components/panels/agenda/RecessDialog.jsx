import { useState } from 'react';
import { useDismiss } from '../../../hooks/useDismiss';
import { ScreenHelp } from '../../ui/ScreenHelp';
import { AGENDA_HELP } from '../../../data/screenHelp';
import { DismissPrompt } from '../../ui/DismissPrompt';
import { cancelForRecess, listRecessTargets } from '../../../services/appointmentService';
import { listHolidays, saveHoliday } from '../../../services/agendaScheduleService';
import {
  RECESS_TOOL_LABEL,
  appointmentCountLabel,
  recessDays,
  recessRange,
  groupRecessTargets,
  recessReason,
  splitRecessTargets,
  validateRecess,
} from '../../../utils/agendaRecess';
import { CANCELLED_TOOL_LABEL } from '../../../utils/agendaRestore';

// ============================================================
// Cadastrar recesso (07/12/2026), só administração. Dois passos: ver o
// que será cancelado e confirmar. Cancela exatamente o que foi mostrado.
// ============================================================

const dayTime = iso => new Date(iso).toLocaleString('pt-BR', {
  weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});

export default function RecessDialog({ patientName, professionalName, onDone, onClose }) {
  const [form, setForm] = useState({ from: '', to: '', name: 'Recesso' });
  const [preview, setPreview] = useState(null);
  // Pacientes que NÃO entram no recesso: seguem com tudo marcado.
  const [kept, setKept] = useState(() => new Set());
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dismiss = useDismiss({ onClose, busy, guardUnsaved: true });

  const split = splitRecessTargets(preview || [], kept);
  const groups = groupRecessTargets(preview || []);

  function change(field, value) {
    setForm(prev => ({ ...prev, [field]: value }));
    // Mudou a faixa: a conferência anterior não vale mais.
    setPreview(null);
    setKept(new Set());
    setError('');
  }

  function toggleKept(key) {
    setKept(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handlePreview(event) {
    event.preventDefault();
    const problem = validateRecess(form);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      setPreview(await listRecessTargets(recessRange(form.from, form.to)));
    } catch (err) {
      setError(err.message || 'Não foi possível ler os atendimentos.');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirm() {
    setBusy(true);
    setError('');
    try {
      const marked = new Set((await listHolidays({ from: form.from, to: form.to })).map(item => item.day));
      for (const day of recessDays(form.from, form.to)) {
        if (!marked.has(day)) await saveHoliday({ day, name: form.name });
      }
      const cancelled = await cancelForRecess(split.cancel.map(item => item.id), { reason: recessReason(form.name) });
      const stayed = split.keep.length ? ` ${appointmentCountLabel(split.keep.length)} ${split.keep.length === 1 ? 'foi mantido' : 'foram mantidos'}.` : '';
      setResult(`Dias marcados. ${appointmentCountLabel(cancelled.length)} ${cancelled.length === 1 ? 'cancelado' : 'cancelados'} pela clínica.${stayed}`);
      dismiss.markSaved();
      onDone(cancelled);
    } catch (err) {
      setError(err.message || 'Não foi possível cadastrar o recesso.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ag-dialog-overlay" role="dialog" aria-modal="true" aria-label={RECESS_TOOL_LABEL} {...dismiss.backdropProps}>
      <form className="ag-dialog-panel agx-panel" onSubmit={handlePreview} {...dismiss.panelProps}>
        <DismissPrompt dismiss={dismiss} />
        <div className="ag-dialog-head">
          <h3 className="ag-dialog-title">{RECESS_TOOL_LABEL}</h3>
          <ScreenHelp topic={AGENDA_HELP.cancelados} />
          <button type="button" className="ag-chip-btn" onClick={dismiss.requestDismiss} aria-label="Fechar" disabled={busy}>×</button>
        </div>
        <div className="ag-dialog-body">
          {result ? (
            <>
              <p className="ag-note" role="status">{result}</p>
              <p className="ag-note">
                Nenhuma mensagem foi enviada: avise os pacientes. Para voltar algum atendimento,
                use Ferramentas → {CANCELLED_TOOL_LABEL}.
              </p>
              <button type="button" className="ag-btn ag-btn--primary" onClick={onClose}>Concluir</button>
            </>
          ) : (
            <>
              <div className="agx-dates">
                <label>Primeiro dia
                  <input type="date" className="agx-input" value={form.from} onChange={event => change('from', event.target.value)} />
                </label>
                <label>Último dia
                  <input type="date" className="agx-input" value={form.to} onChange={event => change('to', event.target.value)} />
                </label>
              </div>
              <label className="agx-label">Nome
                <input type="text" className="agx-input" maxLength={60} value={form.name} onChange={event => change('name', event.target.value)} />
              </label>
              {error && <p className="ag-item-exception" role="alert">{error}</p>}

              {preview === null ? (
                <button type="submit" className="ag-btn ag-btn--primary" disabled={busy}>
                  {busy ? 'Lendo…' : 'Ver o que será cancelado'}
                </button>
              ) : (
                <>
                  <p className="ag-note">
                    {preview.length === 0
                      ? 'Nenhum atendimento agendado nesses dias. Os dias ficam marcados na agenda.'
                      : 'Tire a marca de quem vai ser atendido normalmente: esses pacientes seguem com tudo marcado. Quem fica marcado vira “Cancelado pela clínica”, não vai para Evoluções, não cobra e sessão de pacote não é reposta.'}
                  </p>
                  <ul className="agx-list">
                    {groups.map(group => {
                      const stays = kept.has(group.key);
                      return (
                        <li key={group.key} className="agx-row" data-kept={stays || undefined}>
                          <label className="agx-check">
                            <input
                              type="checkbox"
                              checked={!stays}
                              disabled={busy}
                              onChange={() => toggleKept(group.key)}
                              aria-label={`Cancelar os atendimentos de ${patientName(group.patientId)}`}
                            />
                            <span className="agx-info">
                              <b>{patientName(group.patientId)}</b>
                              <span>
                                {group.items.map(item => (
                                  `${dayTime(item.starts_at)} · ${professionalName(item.professional_id)}${item.recurrence_group_id ? ' · pacote' : ''}`
                                )).join(' | ')}
                              </span>
                              {stays && <span className="agx-kept">Fica: segue com tudo marcado.</span>}
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                  <button type="button" className="ag-btn ag-btn--primary" onClick={handleConfirm} disabled={busy}>
                    {busy
                      ? 'Gravando…'
                      : split.cancel.length === 0
                        ? 'Marcar os dias'
                        : `Cancelar ${appointmentCountLabel(split.cancel.length)} e marcar os dias`}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </form>
    </div>
  );
}
