// ============================================================
// SERVICE: painel de Documentos e assinaturas (parte 3, administração)
// Migração: supabase/migrations/20261211_assinaturas_parte3.sql
//
// Só chama RPCs `esign_*` (as tabelas não têm leitura direta). Sem fallback
// local: documento assinado é prova (AGENTS.md §9). Migração ausente é erro
// claro, nunca lista vazia calada.
//
// Mora num arquivo à parte de esignService.js de propósito: aquele serviço
// nunca calcula nem envia hash (a tela não manda SHA-256 ao publicar), e esta
// conferência manda o código de um arquivo para o banco PROCURAR, nunca para
// gravar.
// ============================================================

import { supabase } from '../lib/supabase';
import { ESIGN_MIGRATION_HINT, isMissingEsignSchema } from './esignService';
import { ESIGN_EXPORT_MAX_ROWS, ESIGN_EXPORT_PAGE, normalizeFileHash } from '../utils/esignPanel';

export const ESIGN_PARTE3_HINT = `${ESIGN_MIGRATION_HINT} Para o painel, aplique também 20261211_assinaturas_parte3.sql.`;

function fail(error, fallback) {
  if (isMissingEsignSchema(error)) throw new Error(ESIGN_PARTE3_HINT);
  const err = new Error(error?.message || fallback);
  err.code = error?.code || '';
  throw err;
}

/**
 * Procura um arquivo pelo código SHA-256 (só a administração; o banco confere).
 * { found, matches: [{ kind: original|final|evidence, title, version_label, patient_name?, signed_at?, … }] }
 */
export async function findEsignFileByHash(rawHash) {
  const { hash, error: problem } = normalizeFileHash(rawHash);
  if (problem) throw new Error(problem);
  const { data, error } = await supabase.rpc('esign_find_by_hash', { p_hash: hash });
  if (error) fail(error, 'Não foi possível conferir o arquivo.');
  return { found: Boolean(data?.found), matches: Array.isArray(data?.matches) ? data.matches : [] };
}

/**
 * Todas as linhas da lista com o filtro atual, lidas de 200 em 200, para a
 * planilha. Passou do teto: devolve o que coube e `truncated: true` — a tela
 * diz, nunca entrega uma planilha cortada em silêncio.
 */
export async function listEsignRequestsForExport(filters = {}) {
  const rows = [];
  let total = 0;
  for (let offset = 0; offset < ESIGN_EXPORT_MAX_ROWS; offset += ESIGN_EXPORT_PAGE) {
    const { data, error } = await supabase.rpc('esign_list_requests', {
      p_filters: { ...filters, limit: ESIGN_EXPORT_PAGE, offset },
    });
    if (error) fail(error, 'Não foi possível carregar a lista para a planilha.');
    const page = Array.isArray(data?.rows) ? data.rows : [];
    total = Number(data?.total) || 0;
    rows.push(...page);
    if (page.length < ESIGN_EXPORT_PAGE || rows.length >= total) break;
  }
  return { rows, total, truncated: rows.length < total };
}
