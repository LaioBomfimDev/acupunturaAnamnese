// ============================================================
// SERVICE: Documentos e assinaturas eletrônicas (lado da administração)
// Migração: supabase/migrations/20261210b_assinaturas_parte1.sql
//
// Tudo passa pelas RPCs `esign_*` (as tabelas não têm leitura direta, RLS
// ligada e sem policy). Administração faz tudo; recepção só lê a lista e
// copia o link (esign_require no banco). Sem fallback local: documento
// assinado é prova (AGENTS.md §9). Migração ausente é erro claro, nunca
// lista vazia calada.
//
// O que NÃO passa por aqui: o lado do paciente (leitura, confirmação de
// identidade, assinatura), que é a parte 2.
// ============================================================

import { supabase } from '../lib/supabase';
import { bytesToBase64, esignLinkUrl } from '../utils/esign';

export const ESIGN_MIGRATION_HINT =
  'Documentos e assinaturas ainda não existem no banco. Aplique a migração '
  + 'supabase/migrations/20261210b_assinaturas_parte1.sql no Supabase.';

export function isMissingEsignSchema(error) {
  const text = [error?.message, error?.details, error?.hint, error?.code].filter(Boolean).join(' ');
  return /esign_/.test(text) && /does not exist|schema cache|Could not find|PGRST202|42883/i.test(text);
}

function fail(error, fallback) {
  if (isMissingEsignSchema(error)) throw new Error(ESIGN_MIGRATION_HINT);
  const err = new Error(error?.message || fallback);
  // 40001 = outra pessoa mexeu no rascunho (revisão velha): a tela recarrega.
  err.code = error?.code || '';
  err.isConflict = error?.code === '40001';
  throw err;
}

async function call(name, args, fallback) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) fail(error, fallback);
  return data;
}

// ---------- documento e versão ----------

/** Cria ou atualiza o rascunho. Com `versionId`, exige `expectedRevision` (CAS). */
export async function saveEsignDraft(fields) {
  const payload = {};
  const map = {
    versionId: 'version_id',
    documentId: 'document_id',
    expectedRevision: 'expected_revision',
    category: 'category',
    title: 'title',
    versionLabel: 'version_label',
    description: 'description',
    signerMode: 'signer_mode',
    effectiveFrom: 'effective_from',
    dueDays: 'due_days',
    declarationRead: 'declaration_read',
    declarationMeans: 'declaration_means',
  };
  Object.entries(map).forEach(([from, to]) => {
    if (fields[from] !== undefined) payload[to] = fields[from];
  });
  return call('esign_save_draft', { p_payload: payload }, 'Não foi possível salvar o rascunho.');
}

/** Envia o PDF do rascunho. `file` é um File/Blob; o banco confere tipo, tamanho e fim do arquivo. */
export async function uploadEsignDraftPdf({ versionId, file, expectedRevision }) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return call('esign_save_draft_pdf', {
    p_version_id: versionId,
    p_file_name: file.name,
    p_pdf_base64: bytesToBase64(bytes),
    p_expected_revision: expectedRevision,
  }, 'Não foi possível enviar o PDF.');
}

/** Publica: o banco calcula o SHA-256 do PDF e congela a versão. */
export async function publishEsignVersion({ versionId, expectedRevision }) {
  return call('esign_publish_version', {
    p_version_id: versionId,
    p_expected_revision: expectedRevision,
  }, 'Não foi possível publicar a versão.');
}

export async function discardEsignDraft(versionId) {
  await call('esign_discard_draft', { p_version_id: versionId }, 'Não foi possível descartar o rascunho.');
}

/** { file_name, size, sha256, pdf_base64 } — baixar um publicado entra na trilha. */
export async function readEsignOriginal(versionId) {
  return call('esign_read_original', { p_version_id: versionId }, 'Não foi possível abrir o PDF.');
}

export async function listEsignVersions() {
  const data = await call('esign_list_versions', {}, 'Não foi possível carregar os documentos.');
  return Array.isArray(data) ? data : [];
}

// ---------- pedidos ----------

/**
 * Cria os pedidos. `scope`: { mode: 'patients', patient_ids: [...] } |
 * { mode: 'all_active' } | { mode: 'discipline', discipline } |
 * { mode: 'signed_version', version_id }.
 * `options`: { signer_role: 'patient' | 'guardian', due_on: 'AAAA-MM-DD' }.
 * Devolve { created, skipped_existing, skipped_inactive, skipped_unavailable, not_found }.
 */
export async function dispatchEsign({ versionId, scope, options = {} }) {
  return call('esign_dispatch', {
    p_version_id: versionId,
    p_scope: scope,
    p_options: options,
  }, 'Não foi possível criar os pedidos.');
}

/** filtros: version_id, document_id, status, discipline, search, limit, offset. */
export async function listEsignRequests(filters = {}) {
  const data = await call('esign_list_requests', { p_filters: filters }, 'Não foi possível carregar os pedidos.');
  return {
    rows: Array.isArray(data?.rows) ? data.rows : [],
    total: Number(data?.total) || 0,
    counts: data?.counts || null,
  };
}

/** O link para copiar (token só no fragmento). Entra na trilha como "Link copiado". */
export async function getEsignRequestLink({ requestId, origin }) {
  const token = await call('esign_get_request_link', { p_request_id: requestId }, 'Não foi possível gerar o link.');
  const url = esignLinkUrl(origin, token);
  if (!url) throw new Error('O link veio em formato inesperado. Tente de novo.');
  return url;
}

export async function cancelEsignRequest({ requestId, reason }) {
  await call('esign_cancel_request', { p_request_id: requestId, p_reason: reason }, 'Não foi possível cancelar o pedido.');
}

/** Link novo e prazo novo; reabre o que expirou. `dueOn` opcional ("AAAA-MM-DD"). */
export async function renewEsignRequest({ requestId, dueOn = null }) {
  await call('esign_renew_request', { p_request_id: requestId, p_due_on: dueOn }, 'Não foi possível renovar o pedido.');
}

/** Confere a cadeia de hash da trilha. { ok, events, first_broken_seq, head_hash } */
export async function verifyEsignChain() {
  return call('esign_verify_chain', {}, 'Não foi possível conferir a trilha.');
}
