// ============================================================
// Documentos e assinaturas — chamadas da página do link (sem login)
//
// Só conversa com a Edge Function esign-portal. Quem abre o link não tem
// conta: vale o token do link (que vem no fragmento "#", nunca vai ao
// servidor por navegação) e, para assinar, recusar ou baixar o PDF final,
// o código de acesso da Área do Paciente + o CPF de quem assina.
//
// Nada daqui é guardado no aparelho: nem token, nem código, nem CPF, nem a
// imagem da assinatura. Ficam na memória da página, enquanto ela estiver
// aberta. Sem fallback local: assinatura é prova (AGENTS.md §9).
// ============================================================

import { supabase } from '../lib/supabase';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export class EsignPortalError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'EsignPortalError';
    Object.assign(this, details);
  }
}

/** Token do link: o que vem depois do "#" (sem "#"); vazio se não parece um token. */
export function readEsignTokenFromHash(hash) {
  const token = String(hash || '').replace(/^#/, '').trim();
  return TOKEN_PATTERN.test(token) ? token : '';
}

async function readErrorBody(error) {
  if (typeof error?.context?.json !== 'function') return null;
  try {
    return await error.context.json();
  } catch {
    return null;
  }
}

/**
 * Chama uma ação da função. Resposta com `status` (ok, failed, locked,
 * signed…) volta como dado, para a página decidir o que mostrar; só falha
 * de rede, limite de uso e pedido malformado viram EsignPortalError.
 */
export async function callEsignPortal(action, payload = {}) {
  const { data, error } = await supabase.functions.invoke('esign-portal', { body: { action, ...payload } });
  if (error) {
    const body = await readErrorBody(error);
    // 400 com `status` (ex.: invalid_input + field) e 404 do link inválido são
    // respostas normais do fluxo, não falha de conexão.
    if (body?.status) return body;
    throw new EsignPortalError(
      body?.error || 'Sem conexão com a clínica agora. Confira a internet e tente de novo.',
      {
        status: error.context?.status || 0,
        offline: !body,
        retryAfterSeconds: body?.retryAfterSeconds || 0,
      },
    );
  }
  if (data?.error && !data?.status) throw new EsignPortalError(data.error);
  return data;
}

export const openEsignDocument = (token) => callEsignPortal('open', { token });
export const readEsignOriginal = (token) => callEsignPortal('original', { token });
export const sendEsignDoubt = ({ token, reason }) => callEsignPortal('doubt', { token, reason });
export const checkEsignSigner = ({ token, code, cpf }) => callEsignPortal('authorize', { token, code, cpf });
export const refuseEsignDocument = ({ token, code, cpf, reason }) =>
  callEsignPortal('refuse', { token, code, cpf, reason });
export const downloadSignedEsign = ({ token, code, cpf }) => callEsignPortal('download_final', { token, code, cpf });

/** Chave que torna o clique de assinar repetível sem assinar duas vezes (UUID v4). */
export function newEsignIdempotencyKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Assina. `signature` é o PNG desenhado ("data:image/png;base64,…" ou só o
 * base64). Use a MESMA `idempotencyKey` ao repetir o clique depois de uma
 * falha de rede: o banco devolve a mesma assinatura em vez de duplicar.
 */
export function signEsignDocument({
  token, code, cpf, name, relation, agreeRead, agreeMeans, signature, idempotencyKey,
}) {
  return callEsignPortal('sign', {
    token, code, cpf, name, relation, agreeRead, agreeMeans, signature, idempotencyKey,
  });
}
