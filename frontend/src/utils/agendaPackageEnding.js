// ============================================================
// Aviso "Pacote acabando" no calendário da Agenda (02/12/2026, pedido
// das profissionais): quando as sessões marcadas juntas (mesmo
// `recurrence_group_id`) estão no fim, a Agenda avisa para ninguém sumir
// da agenda sem querer.
//
// Só Agenda: nada de Financeiro, valor ou pagamento. A conta de sessões
// é a de "Sessões do pacote" (`summarizePackageSessions`), e o aviso
// lembra, nunca encerra nem decide nada.
//
// - 'last'  = sobrou 1 sessão agendada (a última).
// - 'ended' = não sobrou nenhuma agendada e a última foi há pouco.
// - Some sozinho 30 dias depois da última sessão, e some quando o
//   paciente já tem outro atendimento futuro com a mesma pessoa
//   (renovou o pacote ou marcou avulso).
// ============================================================
import { summarizePackageSessions } from './agendaPackageSessions.js';

export const PACKAGE_ENDING_MAX_REMAINING = 1;
export const PACKAGE_ENDING_ACTIVE_DAYS = 30;
/** Janela lida do banco: o que ficou para trás e o que vem pela frente. */
export const PACKAGE_ENDING_PAST_DAYS = 30;
export const PACKAGE_ENDING_FUTURE_DAYS = 180;

const DAY_MS = 86_400_000;

export function packageEndingRange(now = new Date()) {
  return {
    from: new Date(now.getTime() - PACKAGE_ENDING_PAST_DAYS * DAY_MS).toISOString(),
    to: new Date(now.getTime() + PACKAGE_ENDING_FUTURE_DAYS * DAY_MS).toISOString(),
  };
}

function isActive(row) {
  return row && row.kind !== 'block' && row.status !== 'cancelled';
}

/**
 * Pacotes da Agenda que estão acabando.
 * @param appointments linhas de `appointments` da janela (packageEndingRange)
 * @param professionalId só os pacotes dessa pessoa (null = todos)
 * @returns [{ groupId, patientId, professionalId, discipline, state, remaining, lastAppointment, lastStartsAt }]
 */
export function findEndingPackages(appointments, { professionalId = null, now = new Date() } = {}) {
  const list = Array.isArray(appointments) ? appointments : [];
  const bySeries = new Map();
  for (const item of list) {
    if (!item?.recurrence_group_id || item.kind === 'block') continue;
    const rows = bySeries.get(item.recurrence_group_id) || [];
    rows.push(item);
    bySeries.set(item.recurrence_group_id, rows);
  }

  const activeSince = now.getTime() - PACKAGE_ENDING_ACTIVE_DAYS * DAY_MS;
  const result = [];

  for (const [groupId, rows] of bySeries) {
    const counted = rows.filter(isActive);
    if (!counted.length) continue;
    const last = counted.slice().sort((a, b) => new Date(b.starts_at) - new Date(a.starts_at))[0];
    if (new Date(last.starts_at).getTime() < activeSince) continue;
    if (professionalId && last.professional_id !== professionalId) continue;

    const summary = summarizePackageSessions(rows, { now });
    if (summary.remaining > PACKAGE_ENDING_MAX_REMAINING) continue;

    const pending = counted.filter(row => (row.status === 'scheduled' || row.status === 'ready'));
    // Já tem outro atendimento futuro dessa pessoa com o mesmo paciente: não acabou.
    const renewed = list.some(other => (
      isActive(other)
      && other.recurrence_group_id !== groupId
      && other.patient_id === last.patient_id
      && other.professional_id === last.professional_id
      && (other.status === 'scheduled' || other.status === 'ready')
      && new Date(other.starts_at).getTime() >= now.getTime()
    ));
    if (renewed) continue;

    result.push({
      groupId,
      patientId: last.patient_id,
      professionalId: last.professional_id,
      discipline: last.discipline,
      state: summary.remaining === 0 ? 'ended' : 'last',
      remaining: summary.remaining,
      lastAppointment: last,
      lastStartsAt: last.starts_at,
      pendingCount: pending.length,
    });
  }

  return result.sort((a, b) => (
    (a.state === b.state ? 0 : a.state === 'ended' ? -1 : 1)
    || new Date(a.lastStartsAt) - new Date(b.lastStartsAt)
  ));
}

/** "ter 06/10": dia curto no horário local, para a linha do aviso. */
function shortDay(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const weekday = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][date.getDay()];
  return `${weekday} ${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/** Texto de uma linha do aviso (o nome do paciente vem da tela). */
export function packageEndingText(entry) {
  const day = shortDay(entry.lastStartsAt);
  return entry.state === 'ended'
    ? `Acabou o pacote: a última sessão foi ${day} e não há outra marcada.`
    : `Falta só 1 sessão: ${day} é a última do pacote.`;
}

export function packageEndingTitle(entries) {
  const count = entries.length;
  return count === 1 ? '1 pacote acabando' : `${count} pacotes acabando`;
}

export const PACKAGE_ENDING_NOTE =
  'Só lembra, e a decisão é sua: abra a situação do pacote para marcar o que aconteceu, ou adicione mais sessões. '
  + 'Guarda só a situação, sem texto e sem dado clínico.';

/** Situação do pacote (códigos do banco) e o rótulo do botão. "Adicionar" não grava: abre o agendamento. */
export const PACKAGE_OUTCOME_ACTIONS = [
  { id: 'completed', label: 'Acabou' },
  { id: 'paused', label: 'Pausou' },
  { id: 'stopped', label: 'Parou' },
];
export const PACKAGE_RESUME_ACTION = { id: 'resumed', label: 'Voltou / em andamento' };
export const PACKAGE_ADD_SESSIONS_LABEL = 'Adicionar sessões';
export const PACKAGE_SITUATION_TITLE = 'Situação do pacote';

const SITUATION_WORD = { completed: 'Acabou', paused: 'Pausou', stopped: 'Parou' };

/**
 * Situação atual do pacote, ou null (em andamento). A decisão MAIS NOVA vale;
 * "Voltou" (resumed) limpa. Também limpa quando entra sessão nova no pacote
 * depois da decisão (created_at), para o aviso poder voltar sozinho.
 * @param outcomes [{ recurrence_group_id, outcome, decided_at }]
 * @param rows sessões do pacote (com created_at), para detectar sessão nova
 */
export function packageSituation(groupId, outcomes, rows = []) {
  const latest = (Array.isArray(outcomes) ? outcomes : [])
    .filter(item => item.recurrence_group_id === groupId)
    .sort((a, b) => new Date(b.decided_at) - new Date(a.decided_at))[0];
  if (!latest || !SITUATION_WORD[latest.outcome]) return null;
  const decidedAt = new Date(latest.decided_at).getTime();
  const grew = (Array.isArray(rows) ? rows : []).some(row => (
    row.recurrence_group_id === groupId
    && isActive(row)
    && row.created_at
    && new Date(row.created_at).getTime() > decidedAt
  ));
  return grew ? null : { outcome: latest.outcome, decidedAt: latest.decided_at };
}

/** "Pausou em 02/12": a frase da situação na janela do pacote. */
export function packageSituationText(situation) {
  if (!situation) return 'Em andamento';
  const date = new Date(situation.decidedAt);
  const day = Number.isNaN(date.getTime())
    ? ''
    : ` em ${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}`;
  return `${SITUATION_WORD[situation.outcome]}${day}`;
}

/** O aviso "acabando" já foi resolvido para este pacote? */
export function isPackageEndingDecided(entry, outcomes, rows = []) {
  return packageSituation(entry.groupId, outcomes, rows) !== null;
}

/**
 * Sessões que ainda podem ser canceladas ao encerrar o pacote: só as
 * AGENDADAS que ainda NÃO começaram. Cancelar usa status 'cancelled' (cancelado
 * pela clínica), que NUNCA entra na fila de Evoluções; Não compareceu e
 * Cancelado pelo paciente entram, então nunca são usados aqui.
 * `pastOpen` = agendadas que já passaram sem resultado: ficam como estão, a
 * pessoa marca Atendido ou Não compareceu (pode ter acontecido de verdade).
 */
export function leftoverSessions(rows, now = new Date()) {
  const list = (Array.isArray(rows) ? rows : []).filter(row => row && row.kind !== 'block' && row.status === 'scheduled');
  const future = list
    .filter(row => new Date(row.starts_at).getTime() >= now.getTime())
    .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  const pastOpen = list.filter(row => new Date(row.starts_at).getTime() < now.getTime()).length;
  return { future, pastOpen };
}

/** Motivo gravado no cancelamento (aparece no histórico da sessão). */
export const PACKAGE_CANCEL_REASONS = {
  completed: 'Pacote encerrado: acabou',
  paused: 'Pacote pausado',
  stopped: 'Pacote encerrado: paciente parou',
};
