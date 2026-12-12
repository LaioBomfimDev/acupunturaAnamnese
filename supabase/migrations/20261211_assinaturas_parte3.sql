-- ============================================================
-- Documentos e assinaturas eletrônicas — parte 3 (11/12/2026)
--
-- Continua 20261210b e 20261210c (precisam estar aplicadas) e entrega o
-- que o painel da administração precisa, SEM tela ainda e SEM tabela nova:
--   * esign_list_requests passa a dizer, em cada pedido, se ele está
--     BLOQUEADO (5 erros de identidade, `request_locked`), se já tem o PDF
--     final (`has_final`; assinado sem final = "gerando") e, só para a
--     administração, quantas recusas e dúvidas ele tem (`responses`);
--   * esign_find_by_hash: a administração cola o SHA-256 de um arquivo e o
--     banco diz se ele é o original de alguma versão, o PDF assinado ou o
--     relatório de evidências de algum pedido da própria instituição.
--
-- Decisões de desenho que NÃO são óbvias:
--   * Pedido bloqueado e código de acesso do portal bloqueado são coisas
--     diferentes: `request_locked` vem do pedido (`locked_at`, liberado por
--     esign_release_request) e `portal_state = 'locked'` vem da Área do
--     Paciente (8 datas erradas, liberado em Pacientes). A tela não pode
--     misturar os dois.
--   * A contagem de recusas e dúvidas só sai para quem pode ler o motivo
--     (`can_manage_patient_portal`, a administração). A recepção já vê a
--     situação (Recusado) e nada além disso.
--   * A conferência por hash é só leitura e não entra na trilha: devolve a
--     quem já pode baixar o arquivo (administração) o que ela já enxerga.
--     Não devolve CPF, assinatura nem endereço; só título, versão, nome do
--     paciente, vínculo e data. Procura só na instituição de quem pergunta,
--     então hash de outra instituição responde "não achei".
--   * "Não achei" não prova que o arquivo é falso: pode ser um PDF de outra
--     origem, ou um assinado que ainda não foi gerado. A tela diz isso.
--
-- Reverter: voltar esign_list_requests à versão de 20261210b e
-- DROP FUNCTION public.esign_find_by_hash(text). Nada de dado muda.
-- ============================================================

DO $esign3_requires$
DECLARE
  v_name TEXT;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'public.esign_requests', 'public.esign_versions', 'public.esign_final_files',
    'public.esign_responses', 'public.patients', 'public.patient_portal_access',
    'public.patient_enrollments'
  ] LOOP
    IF to_regclass(v_name) IS NULL THEN
      RAISE EXCEPTION 'Esta migration exige %: aplique 20261210b e 20261210c primeiro.', v_name;
    END IF;
  END LOOP;
  FOREACH v_name IN ARRAY ARRAY[
    'public.esign_require(boolean)',
    'public.esign_uuid(text)',
    'public.esign_clean_text(text,integer)',
    'public.esign_expire_overdue(uuid)',
    'public.esign_effective_status(text,timestamp with time zone)',
    'public.esign_signer_missing(uuid,text)',
    'public.can_manage_patient_portal(uuid,uuid)',
    'public.user_clinic_id(uuid)'
  ] LOOP
    IF to_regprocedure(v_name) IS NULL THEN
      RAISE EXCEPTION 'Esta migration exige a função %: aplique as anteriores primeiro.', v_name;
    END IF;
  END LOOP;
END;
$esign3_requires$;

-- ----------------------------------------------------------
-- 1. Lista de pedidos com bloqueio, PDF final e contagem de respostas
--    (mesma assinatura e mesmo formato de 20261210b; só acrescenta chaves)
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.esign_list_requests(p_filters JSONB DEFAULT '{}'::jsonb)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_list_requests$
DECLARE
  v_clinic UUID := public.esign_require(FALSE);
  v_manage BOOLEAN := public.can_manage_patient_portal(public.user_clinic_id(auth.uid()), auth.uid());
  v_filters JSONB := COALESCE(p_filters, '{}'::jsonb);
  v_version UUID := public.esign_uuid(v_filters ->> 'version_id');
  v_document UUID := public.esign_uuid(v_filters ->> 'document_id');
  v_status TEXT := NULLIF(v_filters ->> 'status', '');
  v_discipline TEXT := public.esign_clean_text(v_filters ->> 'discipline', 30);
  v_search TEXT := public.esign_clean_text(v_filters ->> 'search', 80);
  v_like TEXT;
  v_limit INTEGER := LEAST(GREATEST(COALESCE(NULLIF(v_filters ->> 'limit', '')::integer, 50), 1), 200);
  v_offset INTEGER := GREATEST(COALESCE(NULLIF(v_filters ->> 'offset', '')::integer, 0), 0);
  v_result JSONB;
BEGIN
  IF v_status IS NOT NULL AND v_status NOT IN ('pending', 'viewed', 'signed', 'refused', 'expired', 'cancelled', 'superseded') THEN
    RAISE EXCEPTION 'Situação inválida.' USING ERRCODE = '22023';
  END IF;
  IF v_search IS NOT NULL THEN
    v_like := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  END IF;

  PERFORM public.esign_expire_overdue(v_clinic);

  WITH base AS (
    SELECT r.id, r.version_id, r.patient_id, r.signer_role,
           public.esign_effective_status(r.status, r.due_at) AS status,
           r.available_at, r.first_viewed_at, r.signed_at, r.due_at,
           (r.locked_at IS NOT NULL AND r.status IN ('pending', 'viewed')) AS request_locked,
           EXISTS (SELECT 1 FROM public.esign_final_files f WHERE f.request_id = r.id) AS has_final,
           v.title, v.version_label, v.document_id, v.superseded_at,
           COALESCE(NULLIF(btrim(p.nome_social), ''), p.name) AS patient_name,
           CASE
             WHEN a.id IS NULL THEN 'none'
             WHEN a.locked_at IS NOT NULL THEN 'locked'
             WHEN a.is_active IS NOT TRUE THEN 'inactive'
             ELSE 'ok'
           END AS portal_state,
           COALESCE((
             SELECT jsonb_agg(e.discipline ORDER BY e.discipline)
               FROM public.patient_enrollments e
              WHERE e.patient_id = p.id AND e.status = 'active'
           ), '[]'::jsonb) AS disciplines
      FROM public.esign_requests r
      JOIN public.esign_versions v ON v.id = r.version_id
      JOIN public.patients p ON p.id = r.patient_id
      LEFT JOIN public.patient_portal_access a ON a.patient_id = r.patient_id
     WHERE r.clinic_id = v_clinic
       AND (v_version IS NULL OR r.version_id = v_version)
       AND (v_document IS NULL OR v.document_id = v_document)
       AND (v_like IS NULL OR p.name ILIKE v_like OR p.nome_social ILIKE v_like)
       AND (v_discipline IS NULL OR EXISTS (
             SELECT 1 FROM public.patient_enrollments e2
              WHERE e2.patient_id = p.id AND e2.discipline = v_discipline AND e2.status = 'active'))
  ),
  filtered AS (
    SELECT * FROM base b WHERE v_status IS NULL OR b.status = v_status
  ),
  page AS (
    SELECT * FROM filtered f ORDER BY lower(f.patient_name), f.id LIMIT v_limit OFFSET v_offset
  )
  SELECT jsonb_build_object(
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'request_id', g.id,
        'patient_id', g.patient_id,
        'patient_name', g.patient_name,
        'version_id', g.version_id,
        'document_id', g.document_id,
        'title', g.title,
        'version_label', g.version_label,
        'signer_role', g.signer_role,
        'status', g.status,
        'available_at', g.available_at,
        'first_viewed_at', g.first_viewed_at,
        'signed_at', g.signed_at,
        'due_at', g.due_at,
        'version_superseded', g.superseded_at IS NOT NULL,
        'missing', CASE
          WHEN g.status IN ('pending', 'viewed', 'expired')
            THEN to_jsonb(public.esign_signer_missing(g.patient_id, g.signer_role))
          ELSE '[]'::jsonb END,
        'portal_state', g.portal_state,
        'disciplines', g.disciplines,
        'request_locked', g.request_locked,
        'has_final', g.has_final,
        'responses', CASE
          WHEN v_manage THEN jsonb_build_object(
            'refusal', (SELECT count(*) FROM public.esign_responses x WHERE x.request_id = g.id AND x.kind = 'refusal'),
            'doubt', (SELECT count(*) FROM public.esign_responses x WHERE x.request_id = g.id AND x.kind = 'doubt'))
          ELSE NULL END
      ) ORDER BY lower(g.patient_name), g.id)
      FROM page g
    ), '[]'::jsonb),
    'total', (SELECT count(*) FROM filtered),
    'counts', jsonb_build_object(
      'total', (SELECT count(*) FROM base),
      'pending', (SELECT count(*) FROM base b WHERE b.status = 'pending'),
      'viewed', (SELECT count(*) FROM base b WHERE b.status = 'viewed'),
      'signed', (SELECT count(*) FROM base b WHERE b.status = 'signed'),
      'refused', (SELECT count(*) FROM base b WHERE b.status = 'refused'),
      'expired', (SELECT count(*) FROM base b WHERE b.status = 'expired'),
      'cancelled', (SELECT count(*) FROM base b WHERE b.status = 'cancelled'),
      'superseded', (SELECT count(*) FROM base b WHERE b.status = 'superseded')
    )
  ) INTO v_result;
  RETURN v_result;
END;
$esign_list_requests$;

-- ----------------------------------------------------------
-- 2. Conferir um arquivo pelo SHA-256 (só a administração)
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.esign_find_by_hash(p_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_find_by_hash$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  -- quem cola o código costuma levar espaço e quebra de linha junto
  v_hash TEXT := lower(regexp_replace(COALESCE(p_hash, ''), '\s+', '', 'g'));
  v_matches JSONB;
BEGIN
  IF v_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Informe o código SHA-256 do arquivo: 64 letras e números.' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(jsonb_agg(m.item ORDER BY m.ord, m.sort_key), '[]'::jsonb) INTO v_matches
    FROM (
      -- o PDF original de uma versão (o mesmo para todos os destinatários)
      SELECT 1 AS ord, v.version_label || v.id::text AS sort_key,
             jsonb_build_object(
               'kind', 'original',
               'version_id', v.id,
               'document_id', v.document_id,
               'title', v.title,
               'version_label', v.version_label,
               'version_status', v.status
             ) AS item
        FROM public.esign_versions v
       WHERE v.clinic_id = v_clinic AND v.original_sha256 = v_hash
      UNION ALL
      -- o PDF assinado e o relatório de evidências de um pedido
      SELECT 2, r.id::text || k.kind,
             jsonb_build_object(
               'kind', k.kind,
               'request_id', r.id,
               'version_id', v.id,
               'document_id', v.document_id,
               'title', v.title,
               'version_label', v.version_label,
               'patient_name', COALESCE(NULLIF(btrim(p.nome_social), ''), p.name),
               'signer_role', r.signer_role,
               'signed_at', r.signed_at
             )
        FROM public.esign_final_files f
        JOIN public.esign_requests r ON r.id = f.request_id
        JOIN public.esign_versions v ON v.id = r.version_id
        JOIN public.patients p ON p.id = r.patient_id
        CROSS JOIN LATERAL (
          VALUES ('final', f.final_sha256), ('evidence', f.evidence_sha256)
        ) AS k(kind, sha)
       WHERE f.clinic_id = v_clinic AND k.sha = v_hash
    ) m;

  RETURN jsonb_build_object('found', jsonb_array_length(v_matches) > 0, 'matches', v_matches);
END;
$esign_find_by_hash$;

-- ----------------------------------------------------------
-- 3. Permissões (a lista já era do authenticated; a nova também)
-- ----------------------------------------------------------
DO $esign3_grants$
DECLARE
  v_sig TEXT;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'esign_list_requests(jsonb)',
    'esign_find_by_hash(text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', v_sig);
  END LOOP;
END;
$esign3_grants$;
