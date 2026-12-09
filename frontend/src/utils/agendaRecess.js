// ============================================================
// Recesso (07/12/2026): a administração informa o primeiro e o último
// dia; o que está AGENDADO na faixa vira "Cancelado pela clínica" (não
// evolui, não cobra) e os dias ficam marcados como feriado. Só de agora
// em diante: o que já passou hoje não é cancelado.
// ============================================================

export const RECESS_TOOL_LABEL = 'Cadastrar recesso';
export const RECESS_MAX_DAYS = 62;
export const RECESS_OPEN_STATUSES = ['scheduled', 'ready'];

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function parseDay(key) {
  if (!DAY_PATTERN.test(String(key || ''))) return null;
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

function dayKey(date) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Todos os dias da faixa, inclusive as pontas. Para um a mais que o máximo. */
export function recessDays(from, to) {
  const start = parseDay(from);
  const end = parseDay(to);
  if (!start || !end || end < start) return [];

  const days = [];
  for (let date = start; date <= end && days.length <= RECESS_MAX_DAYS;
    date = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)) {
    days.push(dayKey(date));
  }
  return days;
}

/** Mensagem do que falta, ou ''. */
export function validateRecess({ from, to, name } = {}, now = new Date()) {
  if (!parseDay(from) || !parseDay(to)) return 'Informe o primeiro e o último dia do recesso.';
  if (to < from) return 'O último dia não pode ser antes do primeiro.';
  if (from < dayKey(now)) return 'O recesso começa de hoje em diante.';
  if (recessDays(from, to).length > RECESS_MAX_DAYS) {
    return `O recesso pode ter até ${RECESS_MAX_DAYS} dias. Divida em partes.`;
  }
  if (!String(name || '').trim()) return 'Informe o nome do recesso.';
  return '';
}

/** Intervalo [de, até) dos atendimentos atingidos, nunca antes de agora. */
export function recessRange(from, to, now = new Date()) {
  const start = parseDay(from);
  const end = parseDay(to);
  return {
    fromIso: new Date(Math.max(start.getTime(), now.getTime())).toISOString(),
    toIso: new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1).toISOString(),
  };
}

export function recessReason(name) {
  const text = String(name || '').trim();
  return /^recesso/i.test(text) ? text : `Recesso: ${text}`;
}

export function appointmentCountLabel(count) {
  return count === 1 ? '1 atendimento' : `${count} atendimentos`;
}

/**
 * Atendimentos conferidos, um grupo por paciente (na ordem do primeiro
 * horário). A escolha de quem fica é por paciente: sai tudo dele na faixa.
 */
export function groupRecessTargets(targets) {
  const groups = new Map();
  for (const item of (Array.isArray(targets) ? targets : [])) {
    const key = item.patient_id || `sem-paciente-${item.id}`;
    const group = groups.get(key) || { key, patientId: item.patient_id || null, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(group => ({ ...group, items: group.items.sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at)) }))
    .sort((a, b) => new Date(a.items[0].starts_at) - new Date(b.items[0].starts_at));
}

/** Divide o que foi conferido entre o que será cancelado e o que fica (pacientes mantidos). */
export function splitRecessTargets(targets, keptKeys) {
  const kept = keptKeys instanceof Set ? keptKeys : new Set(keptKeys || []);
  const list = Array.isArray(targets) ? targets : [];
  const keyOf = item => item.patient_id || `sem-paciente-${item.id}`;
  return {
    cancel: list.filter(item => !kept.has(keyOf(item))),
    keep: list.filter(item => kept.has(keyOf(item))),
  };
}
