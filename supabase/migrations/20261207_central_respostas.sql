-- ==========================================================
-- Escalas e entrevistas num lugar só (07/12/2026)
-- REQUER: 20261011_patient_instruments_portal,
-- 20261012_instrument_result_responsible, 20261016_clinical_interviews e
-- 20261016c_home_anamnese.
--
-- Por quê: para saber se uma escala, entrevista ou anamnese enviada tinha
-- sido respondida, a equipe abria paciente por paciente.
--
-- Desenho:
--   * list_clinical_response_inbox devolve só o cabeçalho do que chegou e
--     do que espera resposta: quem, o quê, quando. Nenhuma resposta, nota
--     ou texto clínico sai daqui (para ler, as RPCs de cada paciente).
--   * Mesma fronteira de leitura de hoje: can_read_patient_instruments
--     (quem atende o paciente na área e a administração; recepção nunca).
--   * "Nova" é por pessoa: a administração abrir não apaga o aviso de
--     quem atende. clinical_response_views guarda só ids.
--   * Só conta como nova o que chegou depois desta tela existir, para o
--     primeiro dia não nascer com tudo antigo marcado como novo.
--   * Formulários livres da administração (kind 'form') ficam de fora.
--   * Marcar como vista NÃO é o "Vi o alerta" de risco, que continua
--     próprio (acknowledge_instrument_risk).
--
-- Reverter: DROP das duas funções e DROP TABLE
-- public.clinical_response_views.
-- ==========================================================

DO $requires$
BEGIN
  IF to_regclass('public.patient_interview_responses') IS NULL
     OR to_regclass('public.patient_instrument_applications') IS NULL
     OR to_regclass('public.home_anamnese_templates') IS NULL
     OR to_regprocedure('public.can_read_patient_instruments(uuid,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Aplique antes 20261011, 20261012, 20261016 e 20261016c.';
  END IF;
END;
$requires$;

CREATE TABLE IF NOT EXISTS public.clinical_response_views (
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  item_kind TEXT NOT NULL,
  item_id UUID NOT NULL,
  seen_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT clinical_response_views_pkey PRIMARY KEY (user_id, item_kind, item_id),
  CONSTRAINT clinical_response_views_kind_check CHECK (item_kind IN ('scale', 'interview', 'anamnese'))
);

ALTER TABLE public.clinical_response_views ENABLE ROW LEVEL SECURITY;
-- Nenhuma policy: só pelas funções abaixo.
REVOKE ALL ON TABLE public.clinical_response_views FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.list_clinical_response_inbox(p_discipline TEXT)
RETURNS TABLE (
  result_kind TEXT,
  result_id UUID,
  result_patient_id UUID,
  result_patient_name TEXT,
  result_ref_id TEXT,
  result_title TEXT,
  result_state TEXT,
  result_at TIMESTAMPTZ,
  result_respondent TEXT,
  result_has_risk BOOLEAN,
  result_is_new BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $list_clinical_response_inbox$
DECLARE
  v_uid UUID := auth.uid();
  v_clinic UUID;
  v_since CONSTANT TIMESTAMPTZ := '2026-12-07 00:00:00-03';
BEGIN
  IF v_uid IS NULL OR NOT public.can_access_clinical_data(v_uid) THEN
    RETURN;
  END IF;
  v_clinic := public.user_clinic_id(v_uid);

  RETURN QUERY
  WITH items AS (
    -- Escala respondida em casa.
    SELECT 'scale'::TEXT AS kind, a.id, a.patient_id, a.instrument_id::TEXT AS ref_id,
           NULL::TEXT AS title, 'answered'::TEXT AS state, a.created_at AS at,
           NULL::TEXT AS respondent,
           (a.has_risk AND a.risk_acknowledged_at IS NULL) AS has_risk
    FROM public.patient_instrument_applications a
    WHERE a.clinic_id = v_clinic AND a.discipline = p_discipline
      AND a.source = 'area_do_paciente' AND a.voided_at IS NULL
    UNION ALL
    -- Escala enviada para casa, ainda sem resposta.
    SELECT 'scale', f.id, f.patient_id, f.instrument_id::TEXT, f.form_title::TEXT,
           'waiting', f.created_at, NULL, FALSE
    FROM public.patient_form_assignments f
    WHERE f.clinic_id = v_clinic AND f.discipline = p_discipline
      AND f.kind = 'instrument' AND f.status IN ('pending', 'in_progress')
    UNION ALL
    -- Anamnese em casa: respondida ou esperando.
    SELECT 'anamnese', f.id, f.patient_id, f.anamnese_id::TEXT, f.form_title::TEXT,
           CASE WHEN f.status = 'submitted' THEN 'answered' ELSE 'waiting' END,
           COALESCE(f.submitted_at, f.created_at), NULL, FALSE
    FROM public.patient_form_assignments f
    WHERE f.clinic_id = v_clinic AND f.discipline = p_discipline
      AND f.kind = 'anamnese' AND f.status IN ('pending', 'in_progress', 'submitted')
    UNION ALL
    -- Entrevista por link: respondida ou esperando um link ainda válido.
    SELECT 'interview', r.id, r.patient_id, r.interview_id::TEXT, r.title::TEXT,
           CASE WHEN r.status = 'submitted' THEN 'answered' ELSE 'waiting' END,
           COALESCE(r.submitted_at, r.created_at), r.recipient_label::TEXT, FALSE
    FROM public.patient_interview_responses r
    WHERE r.clinic_id = v_clinic AND r.discipline = p_discipline
      AND r.channel = 'link' AND r.voided_at IS NULL
      AND (r.status = 'submitted'
        OR (r.status IN ('pending', 'in_progress') AND r.link_expires_at > pg_catalog.now()))
  ),
  -- A regra de acesso é conferida uma vez por paciente.
  allowed AS (
    SELECT candidate.patient_id,
           COALESCE(NULLIF(pg_catalog.btrim(p.nome_social), ''), p.name)::TEXT AS patient_name
    FROM (SELECT DISTINCT items.patient_id FROM items) candidate
    JOIN public.patients p ON p.id = candidate.patient_id
    WHERE p.clinic_id = v_clinic
      AND p.archived_at IS NULL
      AND p.erased_at IS NULL
      AND public.can_read_patient_instruments(candidate.patient_id, p_discipline, v_uid)
  )
  SELECT i.kind, i.id, i.patient_id, allowed.patient_name, i.ref_id, i.title, i.state, i.at,
         i.respondent, i.has_risk,
         (i.state = 'answered' AND i.at >= v_since AND NOT EXISTS (
           SELECT 1 FROM public.clinical_response_views v
           WHERE v.user_id = v_uid AND v.item_kind = i.kind AND v.item_id = i.id
         ))
  FROM items i
  JOIN allowed ON allowed.patient_id = i.patient_id
  -- O que espera e o que tem risco nunca ficam de fora do corte.
  ORDER BY i.has_risk DESC, (i.state = 'waiting') DESC, i.at DESC
  LIMIT 500;
END;
$list_clinical_response_inbox$;

REVOKE ALL ON FUNCTION public.list_clinical_response_inbox(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_clinical_response_inbox(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_clinical_response_seen(p_kind TEXT, p_item_id UUID)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $mark_clinical_response_seen$
DECLARE
  v_uid UUID := auth.uid();
  v_patient UUID;
  v_discipline TEXT;
BEGIN
  IF v_uid IS NULL OR NOT public.can_access_clinical_data(v_uid) THEN
    RAISE EXCEPTION
      'Acesso negado: conclua a troca da senha temporária ou reative o usuário.'
      USING ERRCODE = '42501';
  END IF;

  IF p_kind = 'scale' THEN
    SELECT a.patient_id, a.discipline INTO v_patient, v_discipline
    FROM public.patient_instrument_applications a WHERE a.id = p_item_id;
  ELSIF p_kind = 'interview' THEN
    SELECT r.patient_id, r.discipline INTO v_patient, v_discipline
    FROM public.patient_interview_responses r WHERE r.id = p_item_id;
  ELSIF p_kind = 'anamnese' THEN
    SELECT f.patient_id, f.discipline INTO v_patient, v_discipline
    FROM public.patient_form_assignments f WHERE f.id = p_item_id AND f.kind = 'anamnese';
  END IF;

  IF v_patient IS NULL OR NOT public.can_read_patient_instruments(v_patient, v_discipline, v_uid) THEN
    RAISE EXCEPTION 'Acesso negado: o paciente não está em atendimento nesta área com você.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.clinical_response_views (user_id, item_kind, item_id)
  VALUES (v_uid, p_kind, p_item_id)
  ON CONFLICT ON CONSTRAINT clinical_response_views_pkey DO NOTHING;
END;
$mark_clinical_response_seen$;

REVOKE ALL ON FUNCTION public.mark_clinical_response_seen(TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_clinical_response_seen(TEXT, UUID) TO authenticated;
