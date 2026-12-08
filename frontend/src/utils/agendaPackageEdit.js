// ============================================================
// Mexer no pacote (08/12/2026, prévia A): o paciente trocou de dia e o
// pacote inteiro precisa acompanhar, sem marcar "Acabou" ou "Pausou" e
// sem apagar para agendar de novo.
//
// Só o que ainda vai acontecer muda ou sai: atendimento, falta e
// cancelamento do paciente ficam como foram registrados. A sessão mudada
// continua no mesmo pacote e continua "Fixa" (não é remarcação avulsa).
//
// Sem React e sem Supabase: quem chama entrega as linhas do banco.
// ============================================================
import { findOverlap, toDayKey } from './agenda.js';

export const PACKAGE_EDIT_TITLE = 'Mexer no pacote';
export const PACKAGE_MOVE_LABEL = 'Mudar dia e horário';
export const PACKAGE_DELETE_LABEL = 'Excluir pacote…';

export const PACKAGE_WEEKDAYS = [
  'domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado',
];

const pad = value => String(value).padStart(2, '0');
const timeOf = date => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
const startsFrom = (row, now) => new Date(row.starts_at).getTime() >= now.getTime();
const byStart = (a, b) => new Date(a.starts_at) - new Date(b.starts_at);

/** Agendadas que ainda não começaram: as únicas que mudam de dia. */
export function movableSessions(rows, now = new Date()) {
  return (Array.isArray(rows) ? rows : [])
    .filter(row => row && row.kind !== 'block'
      && (row.status === 'scheduled' || row.status === 'ready')
      && startsFrom(row, now))
    .sort(byStart);
}

/**
 * O que "Excluir pacote" apaga: o que ainda não começou e não tem
 * resultado (agendada ou cancelada pela clínica).
 */
export function deletableSessions(rows, now = new Date()) {
  return (Array.isArray(rows) ? rows : [])
    .filter(row => row && row.kind !== 'block'
      && ['scheduled', 'ready', 'cancelled'].includes(row.status)
      && startsFrom(row, now))
    .sort(byStart);
}

function patternKey(row) {
  const date = new Date(row.starts_at);
  return `${date.getDay()}-${timeOf(date)}`;
}

/** Os horários fixos que o pacote tem hoje: quem vem 2x por semana tem dois. */
export function packagePatterns(sessions) {
  const found = new Map();
  for (const row of sessions) {
    const key = patternKey(row);
    const date = new Date(row.starts_at);
    const item = found.get(key) || { key, weekday: date.getDay(), time: timeOf(date), count: 0 };
    item.count += 1;
    found.set(key, item);
  }
  // O mais usado primeiro: é o que quase sempre se quer mudar.
  return [...found.values()].sort((a, b) => b.count - a.count);
}

export function patternLabel(pattern) {
  const count = pattern.count === 1 ? '1 sessão' : `${pattern.count} sessões`;
  return `${PACKAGE_WEEKDAYS[pattern.weekday]} ${pattern.time} (${count})`;
}

/**
 * Datas novas: cada sessão vai para o dia escolhido da MESMA semana, com a
 * mesma duração. Se a primeira cairia no passado, todas andam uma semana,
 * para o intervalo entre elas não mudar.
 */
export function planPackageMove(sessions, { key, weekday, time }, now = new Date()) {
  const [hour, minute] = String(time || '').split(':').map(Number);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return [];

  const chosen = sessions.filter(row => patternKey(row) === key).sort(byStart);
  const target = (row, extraDays) => {
    const old = new Date(row.starts_at);
    return new Date(
      old.getFullYear(), old.getMonth(),
      old.getDate() - old.getDay() + Number(weekday) + extraDays,
      hour, minute,
    );
  };
  const shift = chosen.length && target(chosen[0], 0).getTime() < now.getTime() ? 7 : 0;

  return chosen.map(row => {
    const start = target(row, shift);
    const length = new Date(row.ends_at) - new Date(row.starts_at);
    return { row, start, end: new Date(start.getTime() + length) };
  }).filter(item => item.start.getTime() !== new Date(item.row.starts_at).getTime());
}

/**
 * Marca em cada data nova o que a impede (horário ocupado) ou a torna
 * exceção (feriado, fora da jornada, bloqueio). Sessão sem vaga fica onde
 * está, e por isso volta a ocupar o horário antigo na conferência.
 */
export function checkPackageMove(plan, { appointments = [], evaluate = null } = {}) {
  const busy = new Set();
  let changed = true;
  while (changed) {
    changed = false;
    const leaving = new Set(plan.filter(item => !busy.has(item.row.id)).map(item => item.row.id));
    const staying = appointments.filter(item => !leaving.has(item.id));
    const taken = [];
    for (const item of plan) {
      if (busy.has(item.row.id)) continue;
      const candidate = {
        id: item.row.id,
        professional_id: item.row.professional_id,
        starts_at: item.start.toISOString(),
        ends_at: item.end.toISOString(),
      };
      if (findOverlap(staying, candidate) || findOverlap(taken, { ...candidate, id: null })) {
        busy.add(item.row.id);
        changed = true;
        break;
      }
      taken.push({ ...candidate, kind: 'appointment', status: 'scheduled' });
    }
  }

  return plan.map(item => {
    const evaluation = evaluate ? evaluate(item.start, item.end, item.row) : null;
    return {
      ...item,
      conflict: busy.has(item.row.id),
      isException: Boolean(evaluation?.isException),
      reason: evaluation?.reason || '',
    };
  });
}

/**
 * Ordem de gravação: indo para mais tarde começa pela última, para uma
 * sessão não esbarrar no horário antigo da seguinte (o banco recusa).
 */
export function packageMoveOrder(items) {
  const ready = items.filter(item => !item.conflict);
  const later = ready.length && ready[0].start > new Date(ready[0].row.starts_at);
  return later ? [...ready].reverse() : ready;
}

/** Período a ler do banco para conferir qualquer dia escolhido. */
export function packageMoveRange(sessions) {
  if (!sessions.length) return null;
  const first = new Date(sessions[0].starts_at);
  const last = new Date(sessions[sessions.length - 1].starts_at);
  const from = new Date(first.getFullYear(), first.getMonth(), first.getDate() - 7);
  const to = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 15);
  return {
    fromIso: from.toISOString(), toIso: to.toISOString(), fromDay: toDayKey(from), toDay: toDayKey(to),
  };
}

export function sessionsLabel(count) {
  return count === 1 ? '1 sessão' : `${count} sessões`;
}
