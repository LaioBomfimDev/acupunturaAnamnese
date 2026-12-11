// ============================================================
// UTILS: Documentos e assinaturas eletrônicas (parte 1 — base)
// Migração: supabase/migrations/20261210b_assinaturas_parte1.sql
//
// As listas fechadas abaixo ESPELHAM os CHECKs do banco (mudou um, muda o
// outro; o teste tests/regression/esign-parte1.test.mjs confere). O banco
// é quem manda: nada aqui libera assinatura nem calcula hash.
//
// O link do documento leva só o token do pedido, no fragmento (#), que o
// navegador não envia ao servidor nem deixa em log de acesso. Nunca leva
// nome, CPF, telefone ou data de nascimento.
// ============================================================

export const ESIGN_MAX_PDF_BYTES = 5 * 1024 * 1024; // = esign_version_pdfs_size_check
export const ESIGN_LINK_PATH = '/documento';

export const ESIGN_CATEGORIES = [
  { value: 'politica', label: 'Política da clínica' },
  { value: 'consentimento', label: 'Termo de consentimento' },
  { value: 'contrato', label: 'Contrato de serviços' },
  { value: 'autorizacao', label: 'Autorização' },
  { value: 'ciencia', label: 'Termo de ciência' },
  { value: 'outro', label: 'Outro' },
];

// Quem assina: pela idade (menor → responsável, 18+ → paciente), ou forçado.
export const ESIGN_SIGNER_MODES = [
  { value: 'by_age', label: 'Pela idade (menor de 18: o responsável; 18 ou mais: o paciente)' },
  { value: 'patient', label: 'Sempre o paciente' },
  { value: 'guardian', label: 'Sempre o responsável' },
];

export const ESIGN_SIGNER_ROLES = [
  { value: 'patient', label: 'Paciente' },
  { value: 'guardian', label: 'Responsável' },
];

// Situações do pedido (esign_requests_status_check), na ordem do fluxo.
export const ESIGN_REQUEST_STATUSES = [
  { value: 'pending', label: 'Pendente' },
  { value: 'viewed', label: 'Visualizado' },
  { value: 'signed', label: 'Assinado' },
  { value: 'refused', label: 'Recusado' },
  { value: 'expired', label: 'Expirado' },
  { value: 'cancelled', label: 'Cancelado' },
  { value: 'superseded', label: 'Substituído' },
];

// Quem ainda precisa agir (entra em "sem resposta").
export const ESIGN_OPEN_STATUSES = ['pending', 'viewed'];
// Encerradas: não reabrem (esign_guard_request).
export const ESIGN_CLOSED_STATUSES = ['signed', 'refused', 'cancelled', 'superseded'];

export const ESIGN_VERSION_STATUSES = [
  { value: 'draft', label: 'Rascunho' },
  { value: 'published', label: 'Publicado' },
];

// O que o cadastro ainda precisa ter para o pedido poder ser assinado
// (esign_signer_missing). A tela diz o que falta; o banco é quem confere.
export const ESIGN_MISSING_LABELS = {
  data_nascimento: 'Data de nascimento do paciente',
  cpf_paciente: 'CPF do paciente',
  responsavel_nome: 'Nome do responsável',
  responsavel_cpf: 'CPF do responsável',
};

export const ESIGN_PORTAL_STATES = {
  ok: 'Acesso liberado',
  none: 'Sem código de acesso',
  locked: 'Código bloqueado',
  inactive: 'Código desativado',
};

// Eventos da trilha (esign_events_kind_check). Os de "parte 2" já existem no
// banco para a assinatura pelo portal; a parte 1 só grava os de cima.
export const ESIGN_EVENT_LABELS = {
  documento_criado: 'Documento criado',
  versao_criada: 'Versão criada',
  rascunho_descartado: 'Rascunho descartado',
  versao_publicada: 'Versão publicada',
  versao_substituida: 'Versão substituída',
  original_baixado: 'PDF original baixado',
  pedido_criado: 'Pedido criado',
  pedido_cancelado: 'Pedido cancelado',
  pedido_renovado: 'Pedido renovado',
  pedido_expirado: 'Pedido expirado',
  link_copiado: 'Link copiado',
  documento_visualizado: 'Documento visualizado',
  assinatura_tentada: 'Assinatura iniciada',
  autenticacao_ok: 'Identidade confirmada',
  autenticacao_falhou: 'Identidade não confirmada',
  concordancia_registrada: 'Concordância registrada',
  assinatura_concluida: 'Assinatura concluída',
  recusa_registrada: 'Recusa registrada',
  duvida_registrada: 'Dúvida registrada',
  pedido_travado: 'Pedido bloqueado',
  pedido_liberado: 'Pedido liberado',
};

// Formas de envio do pedido (esign_dispatch → p_scope.mode).
export const ESIGN_DISPATCH_MODES = [
  { value: 'patients', label: 'Pacientes escolhidos' },
  { value: 'all_active', label: 'Todos os pacientes ativos' },
  { value: 'discipline', label: 'Pacientes de uma especialidade' },
  { value: 'signed_version', label: 'Quem assinou a versão anterior' },
];

export const ESIGN_MAX_DISPATCH = 2000; // = limite de esign_dispatch

function labelOf(list, value, fallback = '—') {
  const found = list.find((item) => item.value === value);
  return found ? found.label : (value || fallback);
}

export const esignCategoryLabel = (value) => labelOf(ESIGN_CATEGORIES, value);
export const esignSignerRoleLabel = (value) => labelOf(ESIGN_SIGNER_ROLES, value);
export const esignRequestStatusLabel = (value) => labelOf(ESIGN_REQUEST_STATUSES, value);
export const esignVersionStatusLabel = (value) => labelOf(ESIGN_VERSION_STATUSES, value);
export const esignEventLabel = (kind) => ESIGN_EVENT_LABELS[kind] || kind || '—';

/** "Falta: CPF do responsável e Nome do responsável." — vazio quando nada falta. */
export function esignMissingSummary(codes) {
  const labels = (Array.isArray(codes) ? codes : [])
    .map((code) => ESIGN_MISSING_LABELS[code])
    .filter(Boolean);
  if (labels.length === 0) return '';
  if (labels.length === 1) return `Falta: ${labels[0]}.`;
  return `Falta: ${labels.slice(0, -1).join(', ')} e ${labels[labels.length - 1]}.`;
}

/**
 * Link que a pessoa copia e manda (WhatsApp, à mão). O token vai depois do
 * "#": não chega ao servidor, não aparece em log de acesso nem em histórico
 * de proxy. Sem token, sem link (nunca devolve uma URL quebrada).
 */
export function esignLinkUrl(origin, token) {
  const cleanToken = String(token || '').trim();
  if (!/^[A-Za-z0-9_-]{43}$/.test(cleanToken)) return '';
  const base = String(origin || '').replace(/\/+$/, '');
  if (!base) return '';
  return `${base}${ESIGN_LINK_PATH}#${cleanToken}`;
}

/**
 * Texto da mensagem para a pessoa copiar e mandar sozinha (nunca é enviada
 * pelo sistema). Sem dado do paciente: o link já leva ao documento certo.
 */
export function buildEsignLinkMessage({ clinicName, documentTitle, link, dueAt } = {}) {
  const clinic = String(clinicName || '').trim();
  const title = String(documentTitle || '').trim();
  const lines = [
    clinic ? `Olá! Aqui é da ${clinic}.` : 'Olá!',
    title
      ? `Precisamos da sua leitura e assinatura no documento "${title}".`
      : 'Precisamos da sua leitura e assinatura em um documento.',
    'Para acessar, abra o link e entre com o código de acesso da Área do Paciente:',
    String(link || '').trim(),
  ];
  const due = formatEsignDate(dueAt);
  if (due) lines.push(`Prazo sugerido: até ${due}.`);
  return lines.filter(Boolean).join('\n\n');
}

/** "AAAA-MM-DD" ou ISO → "DD/MM/AAAA" (data do calendário, sem trocar de dia por fuso). */
export function formatEsignDate(value) {
  if (!value) return '';
  const text = String(value);
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (ymd && text.length === 10) return `${ymd[3]}/${ymd[2]}/${ymd[1]}`;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

/** Tamanho legível: 1,2 MB / 340 KB. */
export function formatEsignSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** Os primeiros bytes de um PDF são "%PDF-". Conferência rápida antes de enviar. */
export function isPdfBytes(bytes) {
  if (!bytes || bytes.length < 5) return false;
  return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

/**
 * Confere o arquivo escolhido ANTES de mandar. Devolve a mensagem do
 * problema ou null. O banco confere tudo de novo (esign_save_draft_pdf).
 */
export function esignPdfProblem(file) {
  if (!file) return 'Escolha o arquivo PDF.';
  const name = String(file.name || '');
  if (!/\.pdf$/i.test(name)) return 'Envie um arquivo PDF (o nome termina em .pdf).';
  if (!(Number(file.size) > 0)) return 'O arquivo está vazio.';
  if (file.size > ESIGN_MAX_PDF_BYTES) {
    return `O PDF passa de ${formatEsignSize(ESIGN_MAX_PDF_BYTES)}. Reduza o arquivo e envie de novo.`;
  }
  return null;
}

/** Bytes → base64, em pedaços (btoa com arquivo grande de uma vez estoura a pilha). */
export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** base64 → bytes (para baixar o PDF original que o banco devolve). */
export function base64ToBytes(base64) {
  const binary = atob(String(base64 || ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Totais por situação, para os quadros: "sem resposta" = pendente + visualizado.
 * Conta a partir do `counts` que o banco devolve; faltando, traço (null),
 * nunca zero inventado.
 */
export function summarizeEsignCounts(counts) {
  if (!counts || typeof counts !== 'object') {
    return { total: null, open: null, signed: null, refused: null, expired: null, closed: null };
  }
  const num = (key) => Number(counts[key]) || 0;
  return {
    total: num('total'),
    open: num('pending') + num('viewed'),
    signed: num('signed'),
    refused: num('refused'),
    expired: num('expired'),
    closed: num('cancelled') + num('superseded'),
  };
}

/** O pedido ainda pode ter o link copiado? (aberto e dentro do prazo — o banco confere de novo). */
export function canCopyEsignLink(request) {
  return Boolean(request) && ESIGN_OPEN_STATUSES.includes(request.status);
}

/** O pedido tem pendência de cadastro que impede a assinatura? */
export function esignRequestBlocked(request) {
  return Array.isArray(request?.missing) && request.missing.length > 0;
}
