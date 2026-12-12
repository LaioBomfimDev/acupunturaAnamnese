// ============================================================
// Documentos e assinaturas — peças do painel da administração (parte 3).
// Contas e textos que valem para qualquer desenho de tela: o que impede um
// pedido de ser assinado, a planilha da lista e a conferência de arquivo por
// SHA-256. Tudo puro (sem rede), para testar sem navegador.
//
// A fonte de cada texto é utils/esign.js (situações, vínculos, o que falta no
// cadastro); aqui só se junta. O banco confere de novo: nada daqui autoriza.
// ============================================================

import {
  ESIGN_OPEN_STATUSES,
  ESIGN_PORTAL_STATES,
  esignCategoryLabel,
  esignMissingSummary,
  esignRequestStatusLabel,
  esignSignerRoleLabel,
  formatEsignDate,
} from './esign.js';

// Tipos de arquivo que a conferência por hash reconhece (esign_find_by_hash).
export const ESIGN_FILE_KINDS = {
  original: 'PDF original da versão',
  final: 'PDF assinado',
  evidence: 'Relatório de evidências',
};

// Teto da planilha: a lista é lida de 200 em 200 (limite do banco) e a tela
// avisa em vez de entregar uma planilha cortada sem dizer.
export const ESIGN_EXPORT_PAGE = 200;
export const ESIGN_EXPORT_MAX_ROWS = 5000;

// ---------- o que impede um pedido ----------

/**
 * Pendências de um pedido que ainda pode ser assinado, em frases para a tela.
 * Pedido bloqueado (5 erros de código ou CPF) e código de acesso bloqueado
 * (Área do Paciente) são coisas diferentes e saem separadas: a primeira
 * resolve em "Liberar pedido"; a segunda, na ficha do paciente.
 */
export function esignRequestIssues(request) {
  if (!request) return [];
  const open = ESIGN_OPEN_STATUSES.includes(request.status) || request.status === 'expired';
  if (!open) return [];
  const issues = [];
  const missing = esignMissingSummary(request.missing);
  if (missing) issues.push(missing);
  if (request.request_locked) issues.push('Pedido bloqueado: erros de código ou CPF na hora de confirmar.');
  const portal = request.portal_state;
  if (portal && portal !== 'ok' && ESIGN_PORTAL_STATES[portal]) issues.push(ESIGN_PORTAL_STATES[portal]);
  return issues;
}

/** O pedido bloqueado pode ser liberado pela administração? (o banco confere de novo) */
export function canReleaseEsignRequest(request) {
  return Boolean(request?.request_locked) && ESIGN_OPEN_STATUSES.includes(request.status);
}

/** Assinado mas o PDF final ainda não foi guardado: a tela diz "gerando", nunca "perdido". */
export function esignFinalPending(request) {
  return request?.status === 'signed' && request?.has_final === false;
}

/** Recusas e dúvidas de um pedido (só a administração recebe; recepção vê nulo). */
export function esignResponseCounts(request) {
  const raw = request?.responses;
  if (!raw || typeof raw !== 'object') return null;
  return { refusal: Number(raw.refusal) || 0, doubt: Number(raw.doubt) || 0 };
}

// ---------- planilha da lista ----------

// Marca de ordem de bytes: o Excel só abre o acento certo em UTF-8 com ela.
const CSV_BOM = String.fromCharCode(0xfeff);

export const ESIGN_CSV_COLUMNS = [
  'Paciente', 'Documento', 'Versão', 'Quem assina', 'Situação',
  'Prazo', 'Visto em', 'Assinado em', 'Pendências',
];

/**
 * Uma célula de planilha. Texto que começa com = + - @ (ou tabulação) vira
 * fórmula no Excel: um nome de paciente digitado assim rodaria na máquina de
 * quem abre o arquivo. O apóstrofo na frente trava isso sem esconder o texto.
 */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  text = text.replace(/\r\n|\r|\n/g, ' ');
  if (/^[=+\-@\t]/.test(text)) text = `'${text}`;
  return /[";]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Planilha da lista que está na tela: ponto e vírgula (Excel em português),
 * UTF-8 com marca de ordem (acento certo ao abrir) e fim de linha CRLF.
 * Nunca leva CPF, código de acesso, link nem assinatura: só o que a lista já mostra.
 */
export function buildEsignRequestsCsv(rows) {
  const lines = [ESIGN_CSV_COLUMNS.map(csvCell).join(';')];
  for (const row of Array.isArray(rows) ? rows : []) {
    lines.push([
      row.patient_name,
      row.title,
      row.version_label,
      esignSignerRoleLabel(row.signer_role),
      esignRequestStatusLabel(row.status),
      formatEsignDate(row.due_at),
      formatEsignDate(row.first_viewed_at),
      formatEsignDate(row.signed_at),
      esignRequestIssues(row).join(' '),
    ].map(csvCell).join(';'));
  }
  return `${CSV_BOM}${lines.join('\r\n')}\r\n`;
}

/** "assinaturas-2026-12-11.csv" (data do calendário da clínica, a que a tela já usa). */
export function esignExportFileName(isoDate) {
  const ymd = /^(\d{4}-\d{2}-\d{2})/.exec(String(isoDate ?? ''));
  return `assinaturas-${ymd ? ymd[1] : 'lista'}.csv`;
}

// ---------- conferir arquivo por SHA-256 ----------

/** Só o código: tira espaço e quebra de linha, põe em minúscula; confere 64 letras e números. */
export function normalizeFileHash(value) {
  const hash = String(value ?? '').replace(/\s+/g, '').toLowerCase();
  if (!hash) return { hash: '', error: 'Informe o código SHA-256 do arquivo ou escolha o PDF.' };
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    return { hash, error: 'O código SHA-256 tem 64 letras e números (de 0 a 9 e de a até f).' };
  }
  return { hash, error: '' };
}

/** SHA-256 de bytes, no navegador (o PDF escolhido não sai do aparelho). */
export async function sha256Hex(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error('Este navegador não consegue calcular o código do arquivo.');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * O que dizer do resultado de esign_find_by_hash. "Não achei" NUNCA vira
 * "é falso": pode ser um PDF de outra origem ou um assinado ainda não gerado.
 */
export function describeFileMatches(result) {
  const matches = Array.isArray(result?.matches) ? result.matches : [];
  if (!result?.found || matches.length === 0) {
    return {
      found: false,
      title: 'Não achei este arquivo entre os guardados.',
      note: 'Isso não prova que ele seja falso: pode ser um PDF de outra origem, de outra instituição, '
        + 'ou um assinado que ainda não foi gerado. Confira se é o arquivo certo e tente de novo.',
      items: [],
    };
  }
  const items = matches.map((match) => {
    const kind = ESIGN_FILE_KINDS[match.kind] || 'Arquivo';
    const doc = [match.title, match.version_label ? `versão ${match.version_label}` : ''].filter(Boolean).join(', ');
    if (match.kind === 'original') {
      return { kind: match.kind, label: kind, text: `${kind}: ${doc}.` };
    }
    const who = match.patient_name ? ` de ${match.patient_name}` : '';
    const role = match.signer_role ? ` (${esignSignerRoleLabel(match.signer_role).toLowerCase()})` : '';
    const when = match.signed_at ? `, assinado em ${formatEsignDate(match.signed_at)}` : '';
    return { kind: match.kind, label: kind, text: `${kind}${who}${role}: ${doc}${when}.` };
  });
  return {
    found: true,
    title: items.length === 1 ? 'Achei: este arquivo é um dos guardados.' : 'Achei: este arquivo aparece mais de uma vez.',
    note: 'O código confere com o guardado na trilha desta instituição.',
    items,
  };
}

/** Rótulo curto do documento para a planilha e para a tela. */
export const esignDocumentLine = (row) => [esignCategoryLabel(row?.category), row?.title].filter(Boolean).join(' · ');
