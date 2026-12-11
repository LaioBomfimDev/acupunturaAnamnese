// ============================================================
// UTILS: Documentos e assinaturas eletrônicas (partes 1 e 2)
// Migrações: supabase/migrations/20261210b_assinaturas_parte1.sql e
//            supabase/migrations/20261210c_assinaturas_parte2.sql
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

// Eventos da trilha (esign_events_kind_check, última definição na parte 2).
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
  pdf_final_gerado: 'PDF final gerado',
  pdf_final_baixado: 'PDF final baixado',
  evidencias_baixadas: 'Relatório de evidências baixado',
};

// Vínculo de quem assina com o paciente (esign_signatures_relation_check).
// É DECLARADO por quem assina: o sistema não comprova (a folha de
// formalização diz isso). Cada papel só aceita os seus (esign_signatures_pair_check).
export const ESIGN_RELATIONS = [
  { value: 'proprio_paciente', label: 'O próprio paciente', role: 'patient' },
  { value: 'mae', label: 'Mãe', role: 'guardian' },
  { value: 'pai', label: 'Pai', role: 'guardian' },
  { value: 'tutor_legal', label: 'Tutor(a) legal', role: 'guardian' },
  { value: 'curador', label: 'Curador(a)', role: 'guardian' },
  { value: 'outro_responsavel_legal', label: 'Outro responsável legal', role: 'guardian' },
];

export const esignRelationsFor = (role) => ESIGN_RELATIONS.filter((item) => item.role === role);
export const esignRelationLabel = (value) => labelOf(ESIGN_RELATIONS, value);

// O banco confere a identidade (código + CPF) e trava o pedido no 5º erro
// (esign_portal_check_signer). Daqui só se mostra quantas tentativas restam.
export const ESIGN_MAX_ATTEMPTS = 5;

// Medidas da assinatura desenhada (esign_portal_sign): o banco recusa fora delas.
export const ESIGN_SIGNATURE_LIMITS = {
  minBytes: 1000,
  maxBytes: 153600,
  minWidth: 100,
  maxWidth: 1600,
  minHeight: 40,
  maxHeight: 800,
};

// Frases da página do link para o que o banco diz sobre o pedido. Sem
// "culpa" para quem abre: o pedido está fechado por algum motivo e a
// clínica resolve.
export const ESIGN_PORTAL_STATE_MESSAGES = {
  not_found: 'Este link não é válido. Peça um novo à clínica.',
  expired: 'O prazo deste documento terminou. Fale com a clínica para receber um novo link.',
  not_yet: 'Este documento ainda não está disponível. Tente de novo mais tarde.',
  locked: 'O acesso a este documento foi bloqueado depois de muitas tentativas. Fale com a clínica para liberar.',
  refused: 'Você registrou que não concorda com este documento. Se mudou de ideia, fale com a clínica.',
  cancelled: 'Este pedido foi cancelado pela clínica.',
  superseded: 'Este documento foi substituído por uma versão mais nova. Fale com a clínica para receber o novo link.',
  unavailable: 'Não foi possível conferir os dados agora. Fale com a clínica.',
  signed: 'Este documento já foi assinado.',
};

export const esignPortalStateMessage = (status) => ESIGN_PORTAL_STATE_MESSAGES[status] || '';

// O que falta no cadastro (códigos de `blocked` do portal) em frase para quem
// abre o link. Nunca diz qual é o dado, só que a clínica precisa completar.
export const ESIGN_PORTAL_BLOCKED_MESSAGE =
  'A clínica ainda precisa completar o seu cadastro para você poder assinar. Fale com a clínica e abra este link de novo.';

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

// ---------- código de acesso e CPF (página do link) ----------

/** Só dígitos do CPF, até 11. */
export function cpfDigits(value) {
  return String(value ?? '').replace(/\D/g, '').slice(0, 11);
}

/** "11144477735" → "111.444.777-35" enquanto digita. */
export function formatCpfInput(value) {
  const d = cpfDigits(value);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

/** Dígitos verificadores do CPF (só uma ajuda antes de enviar; o banco confere de novo). */
export function isValidCpf(value) {
  const d = cpfDigits(value);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const digit = (len) => {
    let sum = 0;
    for (let i = 0; i < len; i += 1) sum += Number(d[i]) * (len + 1 - i);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return digit(9) === Number(d[9]) && digit(10) === Number(d[10]);
}

// Alfabeto do código da Área do Paciente (sem 0, 1, I, O): o mesmo do banco.
const ACCESS_CODE_CHARS = /[^2-9A-HJ-NP-Z]/g;

/** Código de acesso ("k7m2pq" → "K7M-2PQ"): maiúsculas, sem letra que não existe, com hífen. */
export function formatAccessCodeInput(value) {
  const clean = String(value ?? '').toUpperCase().replace(ACCESS_CODE_CHARS, '').slice(0, 6);
  return clean.length > 3 ? `${clean.slice(0, 3)}-${clean.slice(3)}` : clean;
}

export const isCompleteAccessCode = (value) => /^[2-9A-HJ-NP-Z]{3}-[2-9A-HJ-NP-Z]{3}$/.test(String(value ?? ''));

/** O nome de quem assina precisa de pelo menos duas palavras e 5 letras (esign_portal_sign). */
export function esignNameProblem(value) {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (name.split(' ').filter(Boolean).length < 2 || name.length < 5) {
    return 'Escreva o nome completo, com nome e sobrenome.';
  }
  return null;
}

/** "Maria" (nome do paciente) → frase de cabeçalho conforme quem assina. */
export function esignSignerHeading(role, patientFirstName) {
  const name = String(patientFirstName || '').trim();
  if (role === 'guardian') return name ? `Documento para o responsável por ${name}` : 'Documento para o responsável';
  return name ? `Documento para ${name}` : 'Documento para o paciente';
}
