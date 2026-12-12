// ============================================================
// Documentos e assinaturas — o passo a passo da página do link (/documento)
// Só contas e frases, sem tela nem rede: o que cada passo exige, o que dizer
// de cada resposta do servidor e as medidas da assinatura desenhada.
//
// O banco confere tudo de novo (esign_portal_*): nada daqui libera assinatura.
// As frases vêm de utils/esign.js (ESIGN_PORTAL_STATE_MESSAGES etc.).
// ============================================================

import {
  ESIGN_MAX_ATTEMPTS,
  ESIGN_PORTAL_BLOCKED_MESSAGE,
  ESIGN_PORTAL_STATE_MESSAGES,
  ESIGN_SIGNATURE_LIMITS,
  esignNameProblem,
  esignRelationsFor,
  isCompleteAccessCode,
  isValidCpf,
} from './esign.js';

// Opção B (escolhida em 11/12/2026): um passo por tela, cinco no total.
export const ESIGN_STEPS = [
  { id: 'read', label: 'Ler o documento' },
  { id: 'who', label: 'Quem assina' },
  { id: 'data', label: 'Seus dados' },
  { id: 'agree', label: 'Concordância' },
  { id: 'sign', label: 'Assinatura' },
];

// ESPELHO de ESIGN_METHOD_TEXT em supabase/functions/_shared/esignPdf.ts
// (mudou um, muda o outro; o teste confere). Texto a validar com o jurídico.
export const ESIGN_METHOD_TEXT = [
  'Assinatura eletrônica simples: não usa certificado digital ICP-Brasil.',
  'A pessoa recebeu da clínica um link exclusivo deste pedido, abriu o documento e o leu na própria página.',
  'Para assinar, informou o código de acesso da Área do Paciente e o CPF de quem assina, conferidos pelo sistema com o cadastro da clínica.',
  'Marcou as duas declarações acima (leitura e concordância; aceite do meio eletrônico) e desenhou a assinatura na tela.',
  'A data e a hora são as do servidor do sistema (UTC). O vínculo com o paciente (mãe, pai, tutor legal…) é declarado por quem assina e não é comprovado por documento.',
  'O SHA-256 do documento original está nesta folha: qualquer alteração no arquivo muda esse código.',
];

// Menos que isto de traço no quadro não é assinatura (um toque sem querer).
export const ESIGN_MIN_STROKE_LENGTH = 60; // pixels do quadro

export const ESIGN_DOUBT_MAX = 600;

// ---------- o que cada passo pede ----------

/**
 * Frase do que falta para sair do passo, ou '' quando pode seguir.
 * `values`: { code, cpf, name, relation, agreeRead, agreeMeans, hasInk, documentReady, role }.
 */
export function esignStepProblem(stepId, values = {}) {
  switch (stepId) {
    case 'read':
      return values.documentReady ? '' : 'Aguarde o documento abrir para poder continuar.';
    case 'who':
      // Erro de digitação nunca chega ao servidor: lá cada erro gasta uma das 5 tentativas.
      if (!isCompleteAccessCode(values.code)) return 'Digite o código de acesso completo (por exemplo ABC-234).';
      if (!isValidCpf(values.cpf)) return 'Confira o CPF: ele não está completo ou tem algum número errado.';
      return '';
    case 'data': {
      const name = esignNameProblem(values.name);
      if (name) return name;
      const allowed = esignRelationsFor(values.role === 'guardian' ? 'guardian' : 'patient');
      if (!values.relation || !allowed.some(item => item.value === values.relation)) {
        return values.role === 'guardian' ? 'Escolha o vínculo com o paciente.' : 'Confirme que você é o próprio paciente.';
      }
      return '';
    }
    case 'agree':
      return values.agreeRead && values.agreeMeans ? '' : 'Marque as duas declarações para continuar.';
    case 'sign':
      return values.hasInk ? '' : 'Desenhe a assinatura no quadro.';
    default:
      return '';
  }
}

/** "Ainda restam 3 tentativas." / "Ainda resta 1 tentativa." */
export function esignAttemptsText(left) {
  const n = Math.max(0, Math.floor(Number(left)) || 0);
  return `Ainda ${n === 1 ? 'resta' : 'restam'} ${n} ${n === 1 ? 'tentativa' : 'tentativas'}.`;
}

// ---------- o que dizer de cada resposta do servidor ----------

const IDENTITY_FAIL = 'Código ou CPF não conferem.';

/**
 * Resposta de authorize / recusa / assinatura quando a identidade não passou.
 * O servidor dá a MESMA resposta para código errado e CPF errado: a tela
 * também não diz qual foi. Devolve { kind: 'failed' | 'locked' | 'state', text }.
 */
export function esignIdentityOutcome(result) {
  const status = result?.status;
  if (status === 'failed') {
    const left = result?.attempts_left;
    const text = left == null ? IDENTITY_FAIL : `${IDENTITY_FAIL} ${esignAttemptsText(left)}`;
    return { kind: 'failed', text };
  }
  if (status === 'locked') return { kind: 'locked', text: ESIGN_PORTAL_STATE_MESSAGES.locked };
  if (status === 'unavailable') return { kind: 'state', text: ESIGN_PORTAL_STATE_MESSAGES.unavailable };
  return { kind: 'state', text: ESIGN_PORTAL_STATE_MESSAGES[status] || ESIGN_PORTAL_STATE_MESSAGES.unavailable };
}

/** Campo recusado pelo servidor (invalid_input) → frase para a pessoa. */
export function esignInvalidInputText(field) {
  switch (field) {
    case 'agreements': return 'Marque as duas declarações para continuar.';
    case 'name': return 'Escreva o nome completo, com nome e sobrenome.';
    case 'relation': return 'Escolha o vínculo com o paciente.';
    case 'signature': return 'A assinatura não foi aceita. Toque em “Limpar e refazer” e desenhe de novo, um pouco maior.';
    default: return 'Não foi possível concluir. Confira os dados e tente de novo.';
  }
}

/** Em qual passo voltar quando o servidor recusa um campo. */
export function esignStepForField(field) {
  if (field === 'agreements') return 'agree';
  if (field === 'name' || field === 'relation') return 'data';
  return 'sign';
}

/**
 * O que a página mostra para a resposta de `open`.
 * 'steps' (pode assinar), 'blocked' (cadastro incompleto), 'signed' (já
 * assinado), 'invalid' (link que não existe) ou 'state' (prazo, bloqueio,
 * recusa, cancelamento…).
 */
export function esignPortalView(result) {
  const status = result?.status;
  if (status === 'ok') return Array.isArray(result?.blocked) && result.blocked.length > 0 ? 'blocked' : 'steps';
  if (status === 'signed') return 'signed';
  if (status === 'not_found' || !status) return 'invalid';
  return 'state';
}

export function esignPortalViewText(result) {
  const view = esignPortalView(result);
  if (view === 'blocked') return ESIGN_PORTAL_BLOCKED_MESSAGE;
  if (view === 'invalid') return ESIGN_PORTAL_STATE_MESSAGES.not_found;
  return ESIGN_PORTAL_STATE_MESSAGES[result?.status] || ESIGN_PORTAL_STATE_MESSAGES.unavailable;
}

/** "10/12/2026 às 14:32 (horário de Brasília)" — a hora é a do servidor, mostrada em Brasília. */
export function formatEsignMoment(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const time = date.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
  return `${day} às ${time} (horário de Brasília)`;
}

// ---------- assinatura desenhada ----------

/** Só o base64 do PNG, sem o "data:image/png;base64,". */
export function signatureBase64(dataUrl) {
  const text = String(dataUrl ?? '');
  const comma = text.indexOf(',');
  return /^data:image\/png;base64,/i.test(text) && comma > 0 ? text.slice(comma + 1) : '';
}

/** Tamanho em bytes de um base64 (sem decodificar). */
export function base64ByteLength(base64) {
  const clean = String(base64 ?? '').replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

/** Frase do que há de errado com a imagem (antes de mandar), ou ''. */
export function signatureProblem(dataUrl, width, height) {
  const base64 = signatureBase64(dataUrl);
  if (!base64) return 'Desenhe a assinatura no quadro.';
  const bytes = base64ByteLength(base64);
  const limits = ESIGN_SIGNATURE_LIMITS;
  if (bytes < limits.minBytes) return esignInvalidInputText('signature');
  if (bytes > limits.maxBytes) return 'A assinatura ficou pesada demais. Toque em “Limpar e refazer” e desenhe de novo, com menos traços.';
  if (width < limits.minWidth || width > limits.maxWidth || height < limits.minHeight || height > limits.maxHeight) {
    return esignInvalidInputText('signature');
  }
  return '';
}

/** Comprimento do traço (soma das distâncias entre pontos de cada linha). */
export function strokeLength(strokes) {
  let total = 0;
  for (const stroke of Array.isArray(strokes) ? strokes : []) {
    for (let i = 1; i < stroke.length; i += 1) {
      total += Math.hypot(stroke[i].x - stroke[i - 1].x, stroke[i].y - stroke[i - 1].y);
    }
  }
  return total;
}

export const esignHasEnoughInk = strokes => strokeLength(strokes) >= ESIGN_MIN_STROKE_LENGTH;

export { ESIGN_MAX_ATTEMPTS };
