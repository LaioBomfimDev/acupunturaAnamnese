import { useEffect, useState } from 'react';
import { useDismiss } from '../../../hooks/useDismiss';
import { ScreenHelp } from '../../ui/ScreenHelp';
import { AGENDA_HELP } from '../../../data/screenHelp';
import { listCancelledFrom, CANCELLED_LIST_LIMIT } from '../../../services/appointmentService';
import { getStatusLabel } from '../../../utils/agenda';
import {
  CANCELLED_TOOL_LABEL,
  RESTORE_LABEL,
  restoreFloor,
  seriesRestoreTargets,
} from '../../../utils/agendaRestore';

// ============================================================
// Ferramentas → Cancelados (prévia B, 07/12/2026): o que está cancelado
// de hoje em diante, com a volta para a agenda. Lido do banco, nunca do
// estado da tela (que só tem o período visível).
// ============================================================

const plain = value => String(value || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

function whenLabel(iso) {
  const date = new Date(iso);
  const day = date.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
  const time = date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return `${day} · ${time}`;
}

export default function CancelledDialog({
  patientName,
  professionalName,
  onRestore,
  onRestoreSeries,
  onPickTime,
  onClose,
}) {
  const [rows, setRows] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failures, setFailures] = useState({});
  const [reload, setReload] = useState(0);
  const dismiss = useDismiss({ onClose, busy });

  useEffect(() => {
    let active = true;
    listCancelledFrom({ fromIso: restoreFloor().toISOString() })
      .then(list => { if (active) { setRows(list); setLoadError(''); } })
      .catch(err => { if (active) setLoadError(err.message || 'Não foi possível ler os cancelados.'); });
    return () => { active = false; };
  }, [reload]);

  async function run(action) {
    setBusy(true);
    setMessage('');
    try {
      const result = await action();
      if (!result) return;
      setFailures(Object.fromEntries(result.failed.map(item => [item.appointment.id, item])));
      const count = result.restored.length;
      if (count) setMessage(count === 1 ? '1 atendimento voltou para a agenda.' : `${count} atendimentos voltaram para a agenda.`);
      setReload(value => value + 1);
    } finally {
      setBusy(false);
    }
  }

  const query = plain(search).trim();
  const visible = (rows || []).filter(row => !query || plain(patientName(row.patient_id)).includes(query));

  return (
    <div className="ag-dialog-overlay" role="dialog" aria-modal="true" aria-label={CANCELLED_TOOL_LABEL} {...dismiss.backdropProps}>
      <div className="ag-dialog-panel agx-panel" {...dismiss.panelProps}>
        <div className="ag-dialog-head">
          <h3 className="ag-dialog-title">{CANCELLED_TOOL_LABEL}</h3>
          <ScreenHelp topic={AGENDA_HELP.cancelados} />
          <button type="button" className="ag-chip-btn" onClick={onClose} aria-label="Fechar" disabled={busy}>×</button>
        </div>
        <div className="ag-dialog-body">
          <p className="ag-note">De hoje em diante. Voltar deixa o atendimento como Agendado, sem criar evolução.</p>
          {rows?.length > 0 && (
            <input
              type="search"
              className="agx-input"
              placeholder="Buscar paciente"
              aria-label="Buscar paciente"
              value={search}
              onChange={event => setSearch(event.target.value)}
            />
          )}
          {message && <p className="ag-note" role="status">{message}</p>}
          {loadError && <p className="ag-item-exception" role="alert">{loadError}</p>}
          {!loadError && rows === null && <p className="ag-note">Carregando…</p>}
          {!loadError && rows?.length === 0 && <p className="ag-note">Nenhum atendimento cancelado de hoje em diante.</p>}
          {rows?.length >= CANCELLED_LIST_LIMIT && (
            <p className="ag-item-exception">Mostrando os primeiros {CANCELLED_LIST_LIMIT}.</p>
          )}
          <ul className="agx-list">
            {visible.map(row => {
              const failure = failures[row.id];
              const series = row.status === 'cancelled' ? seriesRestoreTargets(rows, row) : [];
              return (
                <li key={row.id} className="agx-row">
                  <div className="agx-info">
                    <b>{patientName(row.patient_id)}</b>
                    <span>{whenLabel(row.starts_at)} · {professionalName(row.professional_id)}</span>
                    <span>
                      {getStatusLabel(row.status)}
                      {row.recurrence_group_id ? ' · pacote' : ''}
                      {row.cancellation_reason ? ` · ${row.cancellation_reason}` : ''}
                    </span>
                    {failure && <span className="ag-item-exception" role="alert">{failure.message}</span>}
                  </div>
                  <div className="agx-actions">
                    <button type="button" className="ag-chip-btn" disabled={busy} onClick={() => run(() => onRestore(row))}>
                      {series.length > 1 ? 'Voltar só esta' : RESTORE_LABEL}
                    </button>
                    {series.length > 1 && (
                      <button type="button" className="ag-chip-btn" disabled={busy} onClick={() => run(() => onRestoreSeries(row))}>
                        Voltar esta e as próximas
                      </button>
                    )}
                    {failure?.overlap && (
                      <button type="button" className="ag-chip-btn" disabled={busy} onClick={() => onPickTime(row)}>
                        Escolher outro horário
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
