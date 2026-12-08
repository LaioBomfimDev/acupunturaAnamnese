import { useEffect, useMemo, useState } from 'react';
import {
  deleteAppointments,
  listAppointments,
  rescheduleAppointment,
} from '../../../services/appointmentService';
import { listHolidays } from '../../../services/agendaScheduleService';
import { evaluateSlot } from '../../../utils/agendaExceptions';
import {
  PACKAGE_DELETE_LABEL,
  PACKAGE_EDIT_TITLE,
  PACKAGE_MOVE_LABEL,
  PACKAGE_WEEKDAYS,
  checkPackageMove,
  deletableSessions,
  movableSessions,
  packageMoveOrder,
  packageMoveRange,
  packagePatterns,
  patternLabel,
  planPackageMove,
  sessionsLabel,
} from '../../../utils/agendaPackageEdit';
import { sessionWhen } from '../../../utils/agendaPackageSessions';
import { isDeleteConfirmationValid } from '../../../utils/patientUi';

// "Mexer no pacote" (prévia A, 08/12/2026): mudar o dia e horário das
// sessões que ainda vão acontecer, com a conferência das datas antes de
// gravar, ou excluir o que foi marcado errado.

const dateOf = iso => new Date(iso).toLocaleDateString('pt-BR');

export default function PackageEditSection({
  rows,
  schedules = [],
  canDelete = false,
  disabled = false,
  onBusyChange,
  onChanged,
}) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(null);
  const [context, setContext] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  const movable = useMemo(() => movableSessions(rows), [rows]);
  const patterns = useMemo(() => packagePatterns(movable), [movable]);
  const deletable = useMemo(() => deletableSessions(rows), [rows]);
  const pattern = patterns.find(item => item.key === choice?.key) || null;

  // Agenda e feriados do período vêm do banco: a tela só tem o mês visível.
  const professionalId = movable[0]?.professional_id || null;
  const range = useMemo(() => packageMoveRange(movable), [movable]);
  useEffect(() => {
    if (!open || !range) return undefined;
    let cancelled = false;
    Promise.all([
      listAppointments({ from: range.fromIso, to: range.toIso, professionalId }),
      listHolidays({ from: range.fromDay, to: range.toDay }),
    ])
      .then(([appointments, holidays]) => {
        if (!cancelled) setContext({ range, appointments, holidays });
      })
      .catch(err => {
        if (!cancelled) setError(err.message || 'Não foi possível conferir a agenda.');
      });
    return () => { cancelled = true; };
  }, [open, range, professionalId]);

  const checked = context && context.range === range ? context : null;
  const items = useMemo(() => {
    if (!open || !checked || !pattern) return [];
    const plan = planPackageMove(movable, choice);
    return checkPackageMove(plan, {
      appointments: checked.appointments,
      evaluate: (start, end, row) => evaluateSlot({
        start,
        end,
        schedules: schedules.filter(item => item.professional_id === row.professional_id),
        holidays: checked.holidays,
        blocks: checked.appointments.filter(item => (
          item.kind === 'block' && item.professional_id === row.professional_id
        )),
      }),
    });
  }, [open, checked, pattern, movable, choice, schedules]);

  const ready = items.filter(item => !item.conflict);

  function working(value) {
    setBusy(value);
    onBusyChange?.(value);
  }

  function openForm() {
    const first = patterns[0];
    setError('');
    setDone('');
    setContext(null);
    setChoice({ key: first.key, weekday: first.weekday, time: first.time });
    setOpen(true);
  }

  async function save() {
    const exceptions = ready.filter(item => item.isException);
    if (exceptions.length && !window.confirm(
      `${exceptions.map(item => `${sessionWhen(item.start).day}: ${item.reason}`).join('\n')}\n\n`
      + 'Marcar assim mesmo é permitido, e fica registrado como exceção. Confirmar?',
    )) return;

    working(true);
    setError('');
    const changed = [];
    const failed = [];
    for (const item of packageMoveOrder(items)) {
      try {
        changed.push(await rescheduleAppointment(item.row.id, {
          startsAt: item.start.toISOString(),
          endsAt: item.end.toISOString(),
          isException: item.isException,
          exceptionReason: item.reason,
          // Mudança do pacote, não remarcação de um dia só: continua "Fixo".
          rescheduledFrom: null,
        }));
      } catch (err) {
        failed.push(`${dateOf(item.row.starts_at)}: ${err.message}`);
      }
    }
    working(false);
    setOpen(false);
    if (failed.length) setError(`Não mudaram: ${failed.join(' ')}`);
    if (changed.length) setDone(`${sessionsLabel(changed.length)} no novo dia e horário.`);
    await onChanged?.({ changed, deleted: [] });
  }

  async function remove() {
    const count = deletable.length;
    const when = count === 1
      ? dateOf(deletable[0].starts_at)
      : `de ${dateOf(deletable[0].starts_at)} a ${dateOf(deletable[count - 1].starts_at)}`;
    const typed = window.prompt(
      `Isso apaga ${sessionsLabel(count)} que ainda vão acontecer (${when}) PRA SEMPRE, sem volta.\n\n`
      + 'O que já foi atendido ou registrado como falta fica.\n\n'
      + 'Use só quando o pacote foi marcado errado. Se o paciente desistiu, feche esta janela e '
      + 'use "Parou" em Situação do pacote, que cancela e dá para desfazer.\n\n'
      + 'Para confirmar, digite excluir:',
    );
    if (typed === null) return;
    if (!isDeleteConfirmationValid(typed)) {
      setError('Exclusão não confirmada: digite exatamente "excluir" para apagar.');
      return;
    }

    working(true);
    setError('');
    setDone('');
    setOpen(false);
    try {
      const { deleted, failed } = await deleteAppointments(deletable);
      if (failed.length) {
        setError(`Ficaram: ${failed.map(item => dateOf(item.starts_at)).join(', ')}. ${failed[0].message}`);
      }
      if (deleted.length) setDone(`Excluídas: ${sessionsLabel(deleted.length)}.`);
      await onChanged?.({ changed: [], deleted });
    } catch (err) {
      setError(err.message || 'Não foi possível excluir as sessões.');
    } finally {
      working(false);
    }
  }

  const blocked = busy || disabled;

  return (
    <section className="agpk-situation agpk-edit" aria-label={PACKAGE_EDIT_TITLE}>
      <h4 className="agpk-situation-title">{PACKAGE_EDIT_TITLE}</h4>
      <div className="agpk-situation-actions">
        {movable.length > 0 && (
          <button
            type="button"
            className="ag-btn ag-btn--primary"
            aria-expanded={open}
            disabled={blocked}
            onClick={() => (open ? setOpen(false) : openForm())}
          >
            {PACKAGE_MOVE_LABEL}
          </button>
        )}
        {canDelete && deletable.length > 0 && (
          <button type="button" className="ag-btn ag-btn--danger" disabled={blocked} onClick={remove}>
            {PACKAGE_DELETE_LABEL}
          </button>
        )}
      </div>

      {movable.length === 0 && (
        <p className="agpk-situation-note">
          Não há sessão marcada daqui para a frente. Para continuar, use “Adicionar sessões”.
        </p>
      )}

      {open && choice && (
        <div className="agpk-move">
          <div className="agpk-move-fields">
            {patterns.length > 1 && (
              <label className="agpk-move-which">
                <span>Qual horário muda</span>
                <select
                  value={choice.key}
                  disabled={blocked}
                  onChange={event => {
                    const next = patterns.find(item => item.key === event.target.value);
                    setChoice({ key: next.key, weekday: next.weekday, time: next.time });
                  }}
                >
                  {patterns.map(item => <option key={item.key} value={item.key}>{patternLabel(item)}</option>)}
                </select>
              </label>
            )}
            <label>
              <span>Novo dia</span>
              <select
                value={choice.weekday}
                disabled={blocked}
                onChange={event => setChoice(prev => ({ ...prev, weekday: Number(event.target.value) }))}
              >
                {PACKAGE_WEEKDAYS.map((name, index) => <option key={name} value={index}>{name}</option>)}
              </select>
            </label>
            <label>
              <span>Novo horário</span>
              <input
                type="time"
                value={choice.time}
                disabled={blocked}
                onChange={event => setChoice(prev => ({ ...prev, time: event.target.value }))}
              />
            </label>
          </div>

          {!checked ? (
            !error && <p className="ag-note" role="status">Conferindo a agenda…</p>
          ) : items.length === 0 ? (
            <p className="ag-note">Escolha um dia ou horário diferente do atual.</p>
          ) : (
            <>
              <ul className="agpk-move-list">
                {items.map(item => {
                  const before = sessionWhen(item.row.starts_at);
                  const after = sessionWhen(item.start);
                  return (
                    <li key={item.row.id} data-conflict={item.conflict || undefined}>
                      <span>{before.day} {before.time} → <b>{after.day} {after.time}</b></span>
                      {item.conflict && <small>Horário ocupado: esta fica como está.</small>}
                      {!item.conflict && item.isException && <small>{item.reason}</small>}
                      {!item.conflict && item.row.confirmed_at && (
                        <small>Já estava confirmada: avise o paciente.</small>
                      )}
                    </li>
                  );
                })}
              </ul>
              <div className="ag-warn-actions">
                <button
                  type="button"
                  className="ag-btn ag-btn--primary"
                  disabled={blocked || ready.length === 0}
                  onClick={save}
                >
                  {busy ? 'Salvando…' : `Mudar ${sessionsLabel(ready.length)}`}
                </button>
                <button type="button" className="ag-btn" disabled={busy} onClick={() => setOpen(false)}>
                  Deixar como está
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {error && <div className="ag-alert" role="alert">{error}</div>}
      {done && <p className="ag-note" role="status">{done}</p>}
    </section>
  );
}
