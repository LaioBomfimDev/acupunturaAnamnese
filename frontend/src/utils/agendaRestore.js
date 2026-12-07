// ============================================================
// Descancelar (07/12/2026): cancelamento marcado sem querer volta para
// "Agendado", no mesmo horário e no mesmo pacote. Só de hoje em diante
// (decisão da administradora): o que passou fica como foi registrado.
// "Agendado" não entra na fila de Evoluções, e o banco recusa a volta de
// atendimento que já tem evolução escrita.
// ============================================================

export const RESTORE_LABEL = 'Voltar para a agenda';
export const CANCELLED_TOOL_LABEL = 'Cancelados';

/** Cancelado pela clínica e Cancelado pelo paciente. Falta não é cancelamento. */
export const RESTORABLE_STATUSES = ['cancelled', 'excused'];

/** Meia-noite local de hoje: o primeiro instante que ainda pode voltar. */
export function restoreFloor(now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

export function canRestore(appointment, now = new Date()) {
  if (!appointment || appointment.kind === 'block') return false;
  if (!RESTORABLE_STATUSES.includes(appointment.status)) return false;
  const start = new Date(appointment.starts_at);
  return !Number.isNaN(start.getTime()) && start >= restoreFloor(now);
}

/**
 * "Esta e as próximas": as canceladas PELA CLÍNICA do mesmo pacote, desta
 * em diante. Cancelamento do paciente em outra data pode ser de verdade,
 * então nunca volta junto.
 */
export function seriesRestoreTargets(rows, appointment, now = new Date()) {
  if (!appointment?.recurrence_group_id) return [];
  const from = new Date(appointment.starts_at).getTime();
  return (Array.isArray(rows) ? rows : [])
    .filter(row => row.recurrence_group_id === appointment.recurrence_group_id
      && row.status === 'cancelled'
      && canRestore(row, now)
      && new Date(row.starts_at).getTime() >= from)
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
}
