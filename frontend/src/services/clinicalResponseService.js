// ============================================================
// SERVICE: o que chegou e o que espera resposta (escalas, entrevistas e
// anamnese em casa), de todos os pacientes que a pessoa pode ler.
// Migração: supabase/migrations/20261207_central_respostas.sql
//
// Só cabeçalho: nenhuma resposta ou nota vem daqui. Sem fallback local:
// é dado clínico (AGENTS.md §9).
// ============================================================

import { supabase } from '../lib/supabase';

export const CLINICAL_INBOX_MIGRATION_HINT =
  'O aviso de respostas novas ainda não existe no banco. Aplique a migração '
  + 'supabase/migrations/20261207_central_respostas.sql no Supabase.';

function fail(error, fallback) {
  const text = [error?.message, error?.details, error?.hint, error?.code].filter(Boolean).join(' ');
  if (/clinical_response/.test(text) && /does not exist|schema cache|Could not find|PGRST202/i.test(text)) {
    throw new Error(CLINICAL_INBOX_MIGRATION_HINT);
  }
  throw new Error(error?.message || fallback);
}

export function mapInboxRow(row) {
  return {
    kind: row.result_kind,
    id: row.result_id,
    patientId: row.result_patient_id,
    patientName: row.result_patient_name || 'Paciente',
    refId: row.result_ref_id,
    title: row.result_title || '',
    state: row.result_state,
    at: row.result_at,
    respondent: row.result_respondent || '',
    hasRisk: row.result_has_risk === true,
    isNew: row.result_is_new === true,
  };
}

export async function listClinicalResponseInbox(discipline) {
  if (!discipline) return [];
  const { data, error } = await supabase.rpc('list_clinical_response_inbox', { p_discipline: discipline });
  if (error) fail(error, 'Não foi possível conferir o que chegou.');
  return (data || []).map(mapInboxRow);
}

export async function markClinicalResponseSeen(kind, itemId) {
  const { error } = await supabase.rpc('mark_clinical_response_seen', { p_kind: kind, p_item_id: itemId });
  if (error) fail(error, 'Não foi possível marcar como vista.');
}
