-- ==========================================================
-- Validação de 20261211_assinaturas_parte3.sql (BEGIN … ROLLBACK)
-- Precisa de 20261210b e 20261210c já aplicadas.
--
-- Cenários:
--   1. preparo: publica um documento e envia para quatro pacientes
--      (um que assina, um que trava a identidade, um que recusa e duvida,
--      um que fica pendente), mais um paciente de OUTRA instituição;
--   2. a lista nasce sem bloqueio, sem PDF final e com recusas/dúvidas
--      zeradas para a administração; a recepção recebe `responses` nulo;
--   3. cinco erros de identidade bloqueiam o pedido: `request_locked`
--      sobe SÓ nele; liberar desce; o bloqueio do código do portal
--      (`portal_state`) é outra coisa e não se mistura;
--   4. assinado sem PDF final aparece como `has_final = false`; depois de
--      guardar o final, `has_final = true`;
--   5. a contagem de dúvidas e recusas bate com o que o portal gravou,
--      só para a administração;
--   6. conferir arquivo pelo SHA-256: original, assinado e evidências
--      acham o certo (com nome do paciente só nos dois últimos); hash
--      inventado ou de outra instituição não acha; hash malformado é
--      recusado; maiúscula e espaço não atrapalham;
--   7. recepção, profissional, anon e service_role não conferem arquivo;
--   8. conferir não grava nada na trilha e a cadeia continua conferindo;
--   9. o filtro por situação e a contagem continuam iguais aos da parte 1.
-- ==========================================================

BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('a9100000-0000-4000-8000-000000000001', 'admin.esign3@example.invalid'),
  ('a9100000-0000-4000-8000-000000000002', 'recep.esign3@example.invalid'),
  ('a9100000-0000-4000-8000-000000000003', 'prof.esign3@example.invalid'),
  ('a9100000-0000-4000-8000-000000000004', 'admin.outra.esign3@example.invalid')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.clinics (id, name, brand_color, portal_link_color) VALUES
  ('c9100000-0000-4000-8000-000000000001', 'Clínica Validação Assinaturas 3', '#0F766E', NULL),
  ('c9100000-0000-4000-8000-000000000002', 'Outra Clínica Assinaturas 3', '#1D4ED8', NULL);

INSERT INTO public.profiles (id, email, full_name, role, clinic_id, is_active, must_change_password, profession, disciplines)
VALUES
  ('a9100000-0000-4000-8000-000000000001', 'admin.esign3@example.invalid', 'Admin Assinaturas 3', 'clinic_admin', 'c9100000-0000-4000-8000-000000000001', TRUE, FALSE, 'outro', ARRAY['psicologia']),
  ('a9100000-0000-4000-8000-000000000002', 'recep.esign3@example.invalid', 'Recepção Assinaturas 3', 'receptionist', 'c9100000-0000-4000-8000-000000000001', TRUE, FALSE, 'outro', ARRAY[]::TEXT[]),
  ('a9100000-0000-4000-8000-000000000003', 'prof.esign3@example.invalid', 'Profissional Assinaturas 3', 'therapist', 'c9100000-0000-4000-8000-000000000001', TRUE, FALSE, 'psicologo', ARRAY['psicologia']),
  ('a9100000-0000-4000-8000-000000000004', 'admin.outra.esign3@example.invalid', 'Admin Outra 3', 'clinic_admin', 'c9100000-0000-4000-8000-000000000002', TRUE, FALSE, 'outro', ARRAY['psicologia'])
ON CONFLICT (id) DO UPDATE SET
  role = EXCLUDED.role, clinic_id = EXCLUDED.clinic_id, is_active = TRUE,
  must_change_password = FALSE, mfa_required = FALSE;

-- CPFs 529.982.247-25 e 111.444.777-35 são válidos de exemplo.
INSERT INTO public.patients (id, therapist_id, clinic_id, name, birth_date, cpf, responsavel_nome, responsavel_cpf)
VALUES
  ('b9100000-0000-4000-8000-000000000001', 'a9100000-0000-4000-8000-000000000003', 'c9100000-0000-4000-8000-000000000001', 'Paciente Assina',   DATE '1990-05-10', '52998224725', NULL, NULL),
  ('b9100000-0000-4000-8000-000000000002', 'a9100000-0000-4000-8000-000000000003', 'c9100000-0000-4000-8000-000000000001', 'Paciente Trava',    DATE '1985-03-03', '11144477735', NULL, NULL),
  ('b9100000-0000-4000-8000-000000000003', 'a9100000-0000-4000-8000-000000000003', 'c9100000-0000-4000-8000-000000000001', 'Paciente Recusa',   DATE '1979-07-07', '52998224725', NULL, NULL),
  ('b9100000-0000-4000-8000-000000000004', 'a9100000-0000-4000-8000-000000000003', 'c9100000-0000-4000-8000-000000000001', 'Paciente Pendente', DATE '1992-02-02', '11144477735', NULL, NULL),
  ('b9100000-0000-4000-8000-000000000005', 'a9100000-0000-4000-8000-000000000004', 'c9100000-0000-4000-8000-000000000002', 'Paciente De Fora',  DATE '1991-01-01', '52998224725', NULL, NULL);

-- Ajudantes só desta validação (somem no ROLLBACK).
CREATE FUNCTION public.t_th(p_token TEXT) RETURNS TEXT
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT encode(extensions.digest(p_token, 'sha256'), 'hex') $$;
CREATE FUNCTION public.t_sha_b64(p_b64 TEXT) RETURNS TEXT
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT encode(extensions.digest(decode(p_b64, 'base64'), 'sha256'), 'hex') $$;
CREATE FUNCTION public.t_png_b64(p_w INTEGER, p_h INTEGER, p_size INTEGER) RETURNS TEXT
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT replace(encode(
    '\x89504e470d0a1a0a0000000d49484452'::bytea || int4send(p_w) || int4send(p_h)
    || decode(repeat('ab', p_size), 'hex'), 'base64'), E'\n', '') $$;
CREATE FUNCTION public.t_pdf_b64(p_marker TEXT) RETURNS TEXT
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT encode(convert_to(E'%PDF-1.4\n' || repeat(p_marker || ' ', 30) || E'\n%%EOF\n', 'UTF8'), 'base64') $$;

-- ---------- 1. preparo ----------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);

DO $$
DECLARE
  v_out JSONB;
  v_version UUID;
  v_pdf TEXT := encode(convert_to(
    E'%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n'
    || E'3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'UTF8'), 'base64');
  v_req RECORD;
BEGIN
  v_out := public.esign_save_draft(jsonb_build_object(
    'category', 'politica',
    'title', 'Política de agendamentos, faltas e cancelamentos',
    'version_label', '01/2027',
    'description', 'Ciência e concordância com a política da clínica.',
    'signer_mode', 'by_age',
    'effective_from', '2027-01-11',
    'due_days', 14));
  v_version := (v_out ->> 'version_id')::uuid;
  v_out := public.esign_save_draft_pdf(v_version, 'politica.pdf', v_pdf, 0);
  v_out := public.esign_publish_version(v_version, (v_out ->> 'revision')::integer);
  PERFORM set_config('esign.v1', v_version::text, TRUE);
  PERFORM set_config('esign.sha1', v_out ->> 'sha256', TRUE);

  v_out := public.esign_dispatch(v_version, jsonb_build_object('mode', 'patients',
    'patient_ids', jsonb_build_array(
      'b9100000-0000-4000-8000-000000000001',
      'b9100000-0000-4000-8000-000000000002',
      'b9100000-0000-4000-8000-000000000003',
      'b9100000-0000-4000-8000-000000000004')));
  IF (v_out ->> 'created')::integer <> 4 THEN
    RAISE EXCEPTION 'cenario 1 falhou: envio voltou %', v_out;
  END IF;

  FOR v_req IN
    SELECT (r ->> 'request_id')::uuid AS id, r ->> 'patient_name' AS pname
      FROM jsonb_array_elements(public.esign_list_requests(jsonb_build_object('version_id', v_version)) -> 'rows') r
  LOOP
    PERFORM set_config(
      CASE v_req.pname WHEN 'Paciente Assina' THEN 'esign.req_sign'
                       WHEN 'Paciente Trava' THEN 'esign.req_lock'
                       WHEN 'Paciente Recusa' THEN 'esign.req_refuse'
                       ELSE 'esign.req_pend' END,
      v_req.id::text, TRUE);
    PERFORM set_config(
      CASE v_req.pname WHEN 'Paciente Assina' THEN 'esign.tok_sign'
                       WHEN 'Paciente Trava' THEN 'esign.tok_lock'
                       WHEN 'Paciente Recusa' THEN 'esign.tok_refuse'
                       ELSE 'esign.tok_pend' END,
      public.esign_get_request_link(v_req.id), TRUE);
  END LOOP;
  IF current_setting('esign.tok_sign', TRUE) IS NULL OR current_setting('esign.tok_lock', TRUE) IS NULL
     OR current_setting('esign.tok_refuse', TRUE) IS NULL OR current_setting('esign.tok_pend', TRUE) IS NULL THEN
    RAISE EXCEPTION 'cenario 1 falhou: faltou algum pedido ou link';
  END IF;
END;
$$;
RESET ROLE;

-- Códigos de acesso fixos.
UPDATE public.patient_portal_access SET access_code = 'K7M-2PQ' WHERE patient_id = 'b9100000-0000-4000-8000-000000000001';
UPDATE public.patient_portal_access SET access_code = 'H3N-8WD' WHERE patient_id = 'b9100000-0000-4000-8000-000000000002';
UPDATE public.patient_portal_access SET access_code = 'R4T-9XZ' WHERE patient_id = 'b9100000-0000-4000-8000-000000000003';
UPDATE public.patient_portal_access SET access_code = 'M5V-6BC' WHERE patient_id = 'b9100000-0000-4000-8000-000000000004';

-- ---------- 2. a lista nasce limpa ----------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_list JSONB := public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1')));
  v_row JSONB;
BEGIN
  IF jsonb_array_length(v_list -> 'rows') <> 4 THEN
    RAISE EXCEPTION 'cenario 2 falhou: a lista tem % linhas', jsonb_array_length(v_list -> 'rows');
  END IF;
  FOR v_row IN SELECT x FROM jsonb_array_elements(v_list -> 'rows') x LOOP
    IF (v_row ->> 'request_locked')::boolean IS NOT FALSE
       OR (v_row ->> 'has_final')::boolean IS NOT FALSE
       OR v_row -> 'responses' <> '{"refusal": 0, "doubt": 0}'::jsonb THEN
      RAISE EXCEPTION 'cenario 2 falhou: linha inicial veio %', v_row;
    END IF;
  END LOOP;
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_list JSONB := public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1')));
  v_row JSONB;
BEGIN
  IF jsonb_array_length(v_list -> 'rows') <> 4 THEN
    RAISE EXCEPTION 'cenario 2 falhou: a recepção não vê a lista (%)', v_list;
  END IF;
  FOR v_row IN SELECT x FROM jsonb_array_elements(v_list -> 'rows') x LOOP
    -- a recepção vê a situação e o bloqueio, mas não a contagem de recusas e dúvidas
    IF jsonb_typeof(v_row -> 'responses') <> 'null' OR (v_row ->> 'request_locked')::boolean IS NOT FALSE THEN
      RAISE EXCEPTION 'cenario 2 falhou: recepção recebeu % ', v_row;
    END IF;
  END LOOP;
END;
$$;
RESET ROLE;

-- ---------- 3. cinco erros bloqueiam o pedido, e só ele ----------
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_tok TEXT := public.t_th(current_setting('esign.tok_lock'));
  v_out JSONB;
  v_i INTEGER;
BEGIN
  FOR v_i IN 1..5 LOOP
    v_out := public.esign_portal_authorize(v_tok, 'XXX-XXX', '000.000.000-00');
  END LOOP;
  IF v_out ->> 'status' <> 'locked' THEN
    RAISE EXCEPTION 'cenario 3 falhou: o quinto erro não travou (%)', v_out;
  END IF;
END;
$$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_list JSONB := public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1')));
  v_row JSONB;
BEGIN
  FOR v_row IN SELECT x FROM jsonb_array_elements(v_list -> 'rows') x LOOP
    IF (v_row ->> 'request_id')::uuid = current_setting('esign.req_lock')::uuid THEN
      IF (v_row ->> 'request_locked')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'cenario 3 falhou: o pedido travado não aparece travado (%)', v_row;
      END IF;
      -- o código do portal NÃO está bloqueado: são duas coisas diferentes
      IF v_row ->> 'portal_state' <> 'ok' THEN
        RAISE EXCEPTION 'cenario 3 falhou: o erro de identidade mexeu no código do portal (%)', v_row;
      END IF;
    ELSIF (v_row ->> 'request_locked')::boolean IS NOT FALSE THEN
      RAISE EXCEPTION 'cenario 3 falhou: outro pedido apareceu travado (%)', v_row;
    END IF;
  END LOOP;
  PERFORM public.esign_release_request(current_setting('esign.req_lock')::uuid);
  IF (SELECT (x ->> 'request_locked')::boolean
        FROM jsonb_array_elements(public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1'))) -> 'rows') x
       WHERE (x ->> 'request_id')::uuid = current_setting('esign.req_lock')::uuid) IS NOT FALSE THEN
    RAISE EXCEPTION 'cenario 3 falhou: liberar não destravou na lista';
  END IF;
END;
$$;
RESET ROLE;

-- o código do portal bloqueado (8 datas erradas) é outra coisa: aparece em portal_state
UPDATE public.patient_portal_access SET locked_at = now() WHERE patient_id = 'b9100000-0000-4000-8000-000000000004';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_row JSONB;
BEGIN
  SELECT x INTO v_row
    FROM jsonb_array_elements(public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1'))) -> 'rows') x
   WHERE (x ->> 'request_id')::uuid = current_setting('esign.req_pend')::uuid;
  IF v_row ->> 'portal_state' <> 'locked' OR (v_row ->> 'request_locked')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'cenario 3 falhou: código bloqueado e pedido bloqueado se misturaram (%)', v_row;
  END IF;
END;
$$;
RESET ROLE;
UPDATE public.patient_portal_access SET locked_at = NULL WHERE patient_id = 'b9100000-0000-4000-8000-000000000004';

-- ---------- 4. assinado sem PDF final x com PDF final ----------
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_tok TEXT := public.t_th(current_setting('esign.tok_sign'));
  v_out JSONB;
BEGIN
  PERFORM public.esign_portal_open(v_tok);
  v_out := public.esign_portal_sign(v_tok, 'k7m2pq', '529.982.247-25', 'Paciente Assina', 'proprio_paciente',
    TRUE, TRUE, public.t_png_b64(300, 120, 1200), gen_random_uuid(), '{"ip":"203.0.113.9","user_agent":"Teste/1.0"}'::jsonb);
  IF v_out ->> 'status' <> 'ok' THEN
    RAISE EXCEPTION 'cenario 4 falhou: assinar voltou %', v_out;
  END IF;
END;
$$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_row JSONB;
BEGIN
  SELECT x INTO v_row
    FROM jsonb_array_elements(public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1'))) -> 'rows') x
   WHERE (x ->> 'request_id')::uuid = current_setting('esign.req_sign')::uuid;
  IF v_row ->> 'status' <> 'signed' OR (v_row ->> 'has_final')::boolean IS NOT FALSE OR (v_row ->> 'request_locked')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'cenario 4 falhou: assinado sem final veio % ', v_row;
  END IF;
END;
$$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_req UUID := current_setting('esign.req_sign')::uuid;
  v_final TEXT := public.t_pdf_b64('final');
  v_evid TEXT := public.t_pdf_b64('evidencias');
  v_out JSONB;
BEGIN
  v_out := public.esign_portal_store_final(v_req, v_final, v_evid, TRUE);
  IF v_out ->> 'status' <> 'ok' THEN
    RAISE EXCEPTION 'cenario 4 falhou: guardar o final voltou %', v_out;
  END IF;
  PERFORM set_config('esign.final_sha', v_out ->> 'final_sha256', TRUE);
  PERFORM set_config('esign.evid_sha', v_out ->> 'evidence_sha256', TRUE);
END;
$$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_list JSONB := public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1')));
  v_row JSONB;
BEGIN
  SELECT x INTO v_row FROM jsonb_array_elements(v_list -> 'rows') x
   WHERE (x ->> 'request_id')::uuid = current_setting('esign.req_sign')::uuid;
  IF (v_row ->> 'has_final')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'cenario 4 falhou: depois de guardar o final a lista não mostra (%)', v_row;
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(v_list -> 'rows') x WHERE (x ->> 'has_final')::boolean) <> 1 THEN
    RAISE EXCEPTION 'cenario 4 falhou: mais de um pedido com PDF final';
  END IF;
END;
$$;
RESET ROLE;

-- ---------- 5. contagem de dúvidas e recusa ----------
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_tok TEXT := public.t_th(current_setting('esign.tok_refuse'));
BEGIN
  PERFORM public.esign_portal_open(v_tok);
  PERFORM public.esign_portal_respond(v_tok, 'doubt', 'Posso mudar o horário fixo?', NULL, NULL);
  PERFORM public.esign_portal_respond(v_tok, 'doubt', NULL, NULL, NULL);
  IF public.esign_portal_respond(v_tok, 'refusal', 'Não concordo com a multa', 'r4t9xz', '529.982.247-25') ->> 'status' <> 'ok' THEN
    RAISE EXCEPTION 'cenario 5 falhou: a recusa não entrou';
  END IF;
END;
$$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_row JSONB;
BEGIN
  SELECT x INTO v_row
    FROM jsonb_array_elements(public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1'))) -> 'rows') x
   WHERE (x ->> 'request_id')::uuid = current_setting('esign.req_refuse')::uuid;
  IF v_row ->> 'status' <> 'refused' OR v_row -> 'responses' <> '{"refusal": 1, "doubt": 2}'::jsonb THEN
    RAISE EXCEPTION 'cenario 5 falhou: contagem de respostas veio %', v_row;
  END IF;
END;
$$;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_row JSONB;
BEGIN
  SELECT x INTO v_row
    FROM jsonb_array_elements(public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1'))) -> 'rows') x
   WHERE (x ->> 'request_id')::uuid = current_setting('esign.req_refuse')::uuid;
  IF v_row ->> 'status' <> 'refused' OR jsonb_typeof(v_row -> 'responses') <> 'null' THEN
    RAISE EXCEPTION 'cenario 5 falhou: a recepção viu a contagem de respostas (%)', v_row;
  END IF;
END;
$$;
RESET ROLE;

-- ---------- 6. conferir arquivo pelo SHA-256 ----------
-- (a trilha não tem leitura direta: conta como dono do banco, antes de mudar de papel)
DO $$
BEGIN
  PERFORM set_config('esign.events_before',
    (SELECT count(*) FROM public.esign_events WHERE clinic_id = 'c9100000-0000-4000-8000-000000000001')::text, TRUE);
END;
$$;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_out JSONB;
BEGIN
  -- o original da versão
  v_out := public.esign_find_by_hash(current_setting('esign.sha1'));
  IF (v_out ->> 'found')::boolean IS NOT TRUE OR jsonb_array_length(v_out -> 'matches') <> 1
     OR v_out -> 'matches' -> 0 ->> 'kind' <> 'original'
     OR v_out -> 'matches' -> 0 ->> 'version_label' <> '01/2027'
     OR v_out -> 'matches' -> 0 ->> 'title' <> 'Política de agendamentos, faltas e cancelamentos'
     OR jsonb_exists(v_out -> 'matches' -> 0, 'patient_name') OR jsonb_exists(v_out -> 'matches' -> 0, 'request_id') THEN
    RAISE EXCEPTION 'cenario 6 falhou: original voltou %', v_out;
  END IF;

  -- o PDF assinado: traz o paciente e o pedido
  v_out := public.esign_find_by_hash(current_setting('esign.final_sha'));
  IF (v_out ->> 'found')::boolean IS NOT TRUE OR jsonb_array_length(v_out -> 'matches') <> 1
     OR v_out -> 'matches' -> 0 ->> 'kind' <> 'final'
     OR v_out -> 'matches' -> 0 ->> 'patient_name' <> 'Paciente Assina'
     OR (v_out -> 'matches' -> 0 ->> 'request_id')::uuid <> current_setting('esign.req_sign')::uuid
     OR v_out -> 'matches' -> 0 ->> 'signer_role' <> 'patient'
     OR v_out -> 'matches' -> 0 ->> 'signed_at' IS NULL THEN
    RAISE EXCEPTION 'cenario 6 falhou: final voltou %', v_out;
  END IF;

  -- o relatório de evidências
  v_out := public.esign_find_by_hash(current_setting('esign.evid_sha'));
  IF (v_out ->> 'found')::boolean IS NOT TRUE OR v_out -> 'matches' -> 0 ->> 'kind' <> 'evidence' THEN
    RAISE EXCEPTION 'cenario 6 falhou: evidências voltaram %', v_out;
  END IF;

  -- nada de dado pessoal sensível na resposta
  IF public.esign_find_by_hash(current_setting('esign.final_sha'))::text ~* '(52998224725|529\.982|signature|\mip\M|user_agent|203\.0\.113)' THEN
    RAISE EXCEPTION 'cenario 6 falhou: a conferência devolveu CPF, assinatura ou IP';
  END IF;

  -- maiúscula e espaço nas pontas não atrapalham
  v_out := public.esign_find_by_hash('  ' || upper(current_setting('esign.sha1')) || E'\n');
  IF (v_out ->> 'found')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'cenario 6 falhou: maiúscula/espaço atrapalhou (%)', v_out;
  END IF;

  -- hash que não existe
  v_out := public.esign_find_by_hash(repeat('0', 64));
  IF (v_out ->> 'found')::boolean IS NOT FALSE OR jsonb_array_length(v_out -> 'matches') <> 0 THEN
    RAISE EXCEPTION 'cenario 6 falhou: hash inventado achou algo (%)', v_out;
  END IF;

  -- hash malformado, vazio e nulo são recusados
  BEGIN PERFORM public.esign_find_by_hash('abc'); RAISE EXCEPTION 'cenario 6 falhou: aceitou hash curto';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM public.esign_find_by_hash(repeat('g', 64)); RAISE EXCEPTION 'cenario 6 falhou: aceitou hash com letra inválida';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM public.esign_find_by_hash(''); RAISE EXCEPTION 'cenario 6 falhou: aceitou hash vazio';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN PERFORM public.esign_find_by_hash(NULL); RAISE EXCEPTION 'cenario 6 falhou: aceitou hash nulo';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END;
$$;

-- outra instituição não acha o arquivo desta
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000004","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_out JSONB;
BEGIN
  v_out := public.esign_find_by_hash(current_setting('esign.final_sha'));
  IF (v_out ->> 'found')::boolean IS NOT FALSE
     OR (public.esign_find_by_hash(current_setting('esign.sha1')) ->> 'found')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'cenario 6 falhou: outra instituição achou arquivo alheio';
  END IF;
END;
$$;
RESET ROLE;

-- ---------- 7. quem não é da administração não confere ----------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
BEGIN
  BEGIN
    PERFORM public.esign_find_by_hash(current_setting('esign.final_sha'));
    RAISE EXCEPTION 'cenario 7 falhou: a recepção conferiu arquivo';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$$;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000003","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
BEGIN
  BEGIN
    PERFORM public.esign_find_by_hash(current_setting('esign.final_sha'));
    RAISE EXCEPTION 'cenario 7 falhou: o profissional conferiu arquivo';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$$;
RESET ROLE;

SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM public.esign_find_by_hash(current_setting('esign.final_sha'));
    RAISE EXCEPTION 'cenario 7 falhou: anon conferiu arquivo';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$
BEGIN
  BEGIN
    PERFORM public.esign_find_by_hash(current_setting('esign.final_sha'));
    RAISE EXCEPTION 'cenario 7 falhou: service_role conferiu arquivo';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END;
$$;
RESET ROLE;

-- ---------- 8. conferir não grava nada e a trilha confere ----------
DO $$
BEGIN
  IF (SELECT count(*) FROM public.esign_events WHERE clinic_id = 'c9100000-0000-4000-8000-000000000001')
       <> current_setting('esign.events_before')::bigint THEN
    RAISE EXCEPTION 'cenario 8 falhou: conferir arquivo gravou na trilha';
  END IF;
END;
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_out JSONB := public.esign_verify_chain();
BEGIN
  IF (v_out ->> 'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'cenario 8 falhou: a cadeia da trilha não confere (%)', v_out;
  END IF;
END;
$$;

-- ---------- 9. filtro por situação e contagem como na parte 1 ----------
DO $$
DECLARE
  v_all JSONB := public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1')));
  v_signed JSONB := public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1'), 'status', 'signed'));
  v_refused JSONB := public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1'), 'status', 'refused'));
BEGIN
  IF (v_all -> 'counts' ->> 'total')::integer <> 4
     OR (v_all -> 'counts' ->> 'signed')::integer <> 1
     OR (v_all -> 'counts' ->> 'refused')::integer <> 1
     OR ((v_all -> 'counts' ->> 'pending')::integer + (v_all -> 'counts' ->> 'viewed')::integer) <> 2 THEN
    RAISE EXCEPTION 'cenario 9 falhou: contagem veio %', v_all -> 'counts';
  END IF;
  IF jsonb_array_length(v_signed -> 'rows') <> 1 OR (v_signed ->> 'total')::integer <> 1
     OR jsonb_array_length(v_refused -> 'rows') <> 1 THEN
    RAISE EXCEPTION 'cenario 9 falhou: filtro por situação veio % / %', v_signed, v_refused;
  END IF;
  -- outra instituição não vê nada desta
  PERFORM set_config('request.jwt.claims', '{"sub":"a9100000-0000-4000-8000-000000000004","role":"authenticated","aal":"aal2"}', TRUE);
  IF jsonb_array_length(public.esign_list_requests(jsonb_build_object('version_id', current_setting('esign.v1'))) -> 'rows') <> 0 THEN
    RAISE EXCEPTION 'cenario 9 falhou: outra instituição viu pedidos alheios';
  END IF;
END;
$$;
RESET ROLE;

ROLLBACK;
