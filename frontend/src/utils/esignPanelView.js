// ============================================================
// Documentos e assinaturas — o painel da administração (Gestão → Documentos
// e assinaturas, opção C de 11/12/2026: abas de pasta).
// Só contas e frases, sem tela nem rede: o número de cada aba, os filtros
// por situação, o que cada linha pode fazer e o resumo de um envio.
//
// O banco confere cada ação de novo (esign_*): esconder um botão aqui nunca
// é a proteção, só a clareza.
// ============================================================

import {
  ESIGN_OPEN_STATUSES,
  ESIGN_REQUEST_STATUSES,
  canCopyEsignLink,
  summarizeEsignCounts,
} from './esign.js';
import { canReleaseEsignRequest, esignFinalPending, esignResponseCounts } from './esignPanel.js';

export const ESIGN_TABS = {
  requests: 'requests',
  documents: 'documents',
  verify: 'verify',
};

const plural = (n, one, many) => (n === 1 ? one : many);

// ---------- abas ----------

/**
 * Números e linhas das três abas. Sem dado ainda (carregando ou fonte que
 * falhou) o número fica nulo e a aba mostra traço, nunca zero.
 */
export function esignTabSummary({ counts, versions }) {
  const sums = summarizeEsignCounts(counts);
  const list = Array.isArray(versions) ? versions : null;
  const documents = list ? new Set(list.map(item => item.document_id)).size : null;
  const drafts = list ? list.filter(item => item.status === 'draft').length : null;
  const expired = sums.expired;
  return {
    requests: {
      number: sums.open,
      hint: sums.open === null ? '' : expired ? `${expired} com prazo vencido` : 'sem resposta',
      alert: Boolean(expired),
    },
    documents: {
      number: documents,
      hint: drafts === null ? '' : drafts ? `${drafts} ${plural(drafts, 'rascunho', 'rascunhos')}` : 'publicados',
      alert: false,
    },
    verify: { number: null, hint: 'trilha e arquivos', alert: false },
  };
}

// ---------- filtros por situação ----------

/** Fichas de situação com a contagem de cada uma ("Todos" soma tudo o que o filtro de cima deixa). */
export function esignStatusChips(counts) {
  const sums = counts && typeof counts === 'object' ? counts : null;
  const num = key => (sums ? Number(sums[key]) || 0 : null);
  const chips = [{ value: '', label: 'Todos', count: num('total') }];
  for (const status of ESIGN_REQUEST_STATUSES) {
    // "Substituído" só aparece quando existe: é consequência de versão nova, não filtro do dia a dia.
    if (status.value === 'superseded' && !num('superseded')) continue;
    chips.push({ value: status.value, label: pluralStatus(status.value), count: num(status.value) });
  }
  return chips;
}

const STATUS_PLURAL = {
  pending: 'Pendentes',
  viewed: 'Visualizados',
  signed: 'Assinados',
  refused: 'Recusados',
  expired: 'Expirados',
  cancelled: 'Cancelados',
  superseded: 'Substituídos',
};
const pluralStatus = value => STATUS_PLURAL[value] || value;

// ---------- o que cada linha pode fazer ----------

/**
 * Ações de uma linha de pedido, na ordem do menu. `canManage` = administração
 * (a recepção só copia o link e olha a lista).
 */
export function esignRowActions(row, { canManage = false } = {}) {
  if (!row) return [];
  const actions = [];
  if (canCopyEsignLink(row)) actions.push('copy');
  if (!canManage) return actions;
  if (['pending', 'viewed', 'expired'].includes(row.status)) actions.push('renew');
  if (canReleaseEsignRequest(row)) actions.push('release');
  if (row.status === 'signed' && !esignFinalPending(row)) actions.push('final', 'evidence');
  const responses = esignResponseCounts(row);
  if (responses && (responses.refusal > 0 || responses.doubt > 0)) actions.push('responses');
  if (['refused', 'cancelled'].includes(row.status) && !row.version_superseded) actions.push('resend');
  if (ESIGN_OPEN_STATUSES.includes(row.status)) actions.push('cancel');
  return actions;
}

export const ESIGN_ACTION_LABELS = {
  copy: 'Copiar mensagem com o link',
  renew: 'Renovar prazo',
  release: 'Liberar pedido',
  final: 'Baixar PDF assinado',
  evidence: 'Baixar relatório de evidências',
  responses: 'Ver o motivo e as dúvidas',
  resend: 'Enviar de novo',
  cancel: 'Cancelar pedido',
};

/** "2 dúvidas e 1 recusa" para a linha; vazio quando não há. */
export function esignResponsesLine(row) {
  const counts = esignResponseCounts(row);
  if (!counts) return '';
  const parts = [];
  if (counts.refusal) parts.push(`${counts.refusal} ${plural(counts.refusal, 'recusa', 'recusas')}`);
  if (counts.doubt) parts.push(`${counts.doubt} ${plural(counts.doubt, 'dúvida', 'dúvidas')}`);
  return parts.join(' e ');
}

// ---------- envio ----------

/** Linhas do resultado de "Enviar para assinar" (só o que aconteceu, com o plural certo). */
export function esignDispatchSummary(result) {
  const n = key => Number(result?.[key]) || 0;
  const lines = [];
  const created = n('created');
  lines.push(created
    ? `${created} ${plural(created, 'pedido criado', 'pedidos criados')}.`
    : 'Nenhum pedido novo foi criado.');
  const existing = n('skipped_existing');
  if (existing) lines.push(`${existing} ${plural(existing, 'paciente já tinha', 'pacientes já tinham')} um pedido valendo deste documento (não foi duplicado).`);
  const inactive = n('skipped_inactive');
  if (inactive) lines.push(`${inactive} ${plural(inactive, 'paciente inativo ficou', 'pacientes inativos ficaram')} de fora.`);
  const unavailable = n('skipped_unavailable');
  if (unavailable) lines.push(`${unavailable} ${plural(unavailable, 'paciente arquivado ou excluído ficou', 'pacientes arquivados ou excluídos ficaram')} de fora.`);
  const missing = n('not_found');
  if (missing) lines.push(`${missing} ${plural(missing, 'paciente escolhido não foi encontrado', 'pacientes escolhidos não foram encontrados')}.`);
  return lines;
}

// ---------- rascunho e publicação ----------

/**
 * Pendências de um rascunho antes de publicar (o banco recusa do mesmo jeito;
 * aqui a tela avisa antes de abrir a janela de confirmação).
 */
export function esignPublishIssues(version) {
  const issues = [];
  if (!version?.has_pdf) issues.push('Anexe o PDF do documento.');
  if (!version?.effective_from) issues.push('Informe a data de início da vigência.');
  return issues;
}

/** A versão pode receber pedidos? (publicada e não substituída). */
export const esignCanSend = version => version?.status === 'published' && !version?.superseded_at;

/** "5 de 12 assinaram" / "nenhum pedido ainda". */
export function esignVersionProgress(version) {
  const total = Number(version?.counts?.total) || 0;
  if (!total) return 'nenhum pedido ainda';
  const signed = Number(version?.counts?.signed) || 0;
  return `${signed} de ${total} ${plural(total, 'assinou', 'assinaram')}`;
}

/** Data de hoje no calendário da clínica ("AAAA-MM-DD"), para o nome da planilha e o menor prazo. */
export function esignTodayIso(now = new Date()) {
  return now.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
}

/** Motivo do cancelamento: de 3 a 200 letras (esign_cancel_request). */
export function esignCancelReasonProblem(value) {
  const text = String(value ?? '').trim();
  if (text.length < 3) return 'Diga o motivo do cancelamento (de 3 a 200 letras).';
  if (text.length > 200) return 'O motivo passa de 200 letras. Resuma um pouco.';
  return '';
}
