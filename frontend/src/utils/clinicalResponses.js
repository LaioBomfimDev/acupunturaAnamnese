// ============================================================
// Contas da tela "Escalas e entrevistas": o aviso do que chegou, os
// selos da lista de pacientes e o histórico único de um paciente. Funções
// puras; quem pode ver o quê é decidido no banco.
// ============================================================

export const RESPONSE_KIND_LABELS = {
  scale: 'Escala',
  interview: 'Entrevista',
  anamnese: 'Anamnese em casa',
};

const time = value => (value ? new Date(value).getTime() || 0 : 0);

/** Respostas novas para quem está logado, risco primeiro, depois as recentes. */
export function newResponses(inbox) {
  return (inbox || [])
    .filter(item => item.isNew)
    .sort((a, b) => (Number(b.hasRisk) - Number(a.hasRisk)) || (time(b.at) - time(a.at)));
}

/** patientId → { fresh, waiting, risk } para os selos da lista. */
export function inboxByPatient(inbox) {
  const map = new Map();
  for (const item of inbox || []) {
    const entry = map.get(item.patientId) || { fresh: 0, waiting: 0, risk: false };
    if (item.isNew) entry.fresh += 1;
    if (item.state === 'waiting') entry.waiting += 1;
    if (item.hasRisk) entry.risk = true;
    map.set(item.patientId, entry);
  }
  return map;
}

/**
 * Tudo de um paciente numa lista só, do mais recente para o mais antigo.
 * Envio cancelado fica de fora; resposta anulada continua, marcada.
 */
export function buildResponseHistory({ applications = [], requests = [], interviews = [], anamneses = [] }) {
  const items = [];
  for (const application of applications) {
    items.push({
      kind: 'scale',
      id: application.id,
      refId: application.instrumentId,
      state: application.voidedAt ? 'voided' : 'answered',
      at: application.appliedAt,
      home: application.source === 'area_do_paciente',
      source: application,
    });
  }
  for (const request of requests) {
    // Enviada e respondida já aparece como aplicação.
    if (request.status !== 'pending' && request.status !== 'in_progress') continue;
    items.push({ kind: 'scale', id: request.id, refId: request.instrumentId, state: 'waiting', at: request.sentAt, home: true, source: request });
  }
  for (const response of interviews) {
    if (response.status === 'cancelled') continue;
    const answered = response.status === 'submitted';
    items.push({
      kind: 'interview',
      id: response.id,
      refId: response.interviewId,
      state: response.voidedAt ? 'voided' : answered ? 'answered' : 'waiting',
      at: answered ? response.submittedAt : response.createdAt,
      home: response.channel === 'link',
      source: response,
    });
  }
  for (const request of anamneses) {
    if (request.status === 'cancelled') continue;
    const answered = request.status === 'submitted';
    items.push({
      kind: 'anamnese',
      id: request.id,
      refId: request.anamneseId,
      state: answered ? 'answered' : 'waiting',
      at: answered ? request.submittedAt : request.sentAt,
      home: true,
      source: request,
    });
  }
  return items.sort((a, b) => time(b.at) - time(a.at));
}

/** [{ label: 'Dezembro de 2026', items }] na ordem do histórico. */
export function groupHistoryByMonth(history) {
  const groups = [];
  for (const item of history) {
    const date = item.at ? new Date(item.at) : null;
    const text = date && !Number.isNaN(date.getTime())
      ? date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
      : 'sem data';
    const label = text.charAt(0).toUpperCase() + text.slice(1);
    if (groups.at(-1)?.label !== label) groups.push({ label, items: [] });
    groups.at(-1).items.push(item);
  }
  return groups;
}
