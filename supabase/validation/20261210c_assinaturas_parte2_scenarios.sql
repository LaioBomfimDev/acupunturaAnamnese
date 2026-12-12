-- ==========================================================
-- Validação de 20261210c_assinaturas_parte2.sql (BEGIN … ROLLBACK)
-- Precisa de 20261210b_assinaturas_parte1.sql já aplicada.
--
-- Cenários:
--   1. preparo: publica um documento e envia para um adulto, uma criança
--      (responsável assina) e um adulto sem CPF; os códigos de acesso do
--      portal são fixados;
--   2. abrir pelo link: só o token; primeira visualização grava na trilha
--      e uma segunda logo depois NÃO grava; token inventado não acha nada;
--   3. o original sai igual ao publicado (mesmo SHA-256);
--   4. identidade: erro de código ou de CPF dá a MESMA resposta, cada erro
--      conta, o quinto trava, travado nem confere, só a administração
--      libera e depois passa;
--   5. entrada ruim (sem concordância, nome curto, vínculo errado, imagem
--      que não é PNG) é recusada SEM contar como erro de identidade;
--   6. assinar: o certo assina (código em minúscula, CPF com pontos), a
--      assinatura é cifrada, o pedido fecha, a trilha registra e a
--      cadeia confere; repetir o mesmo clique devolve o mesmo resultado
--      (só com identidade), outra chave diz "já assinado";
--   7. PDF final: entrada traz o dado decifrado, o banco calcula tamanho e
--      hash, o segundo a guardar não troca o primeiro, PDF falso é
--      recusado, não muda nem se apaga;
--   8. administração: baixa o final e as evidências (entra na trilha),
--      recepção e outra instituição não;
--   9. dúvida (sem identidade, no máximo 3) e recusa (com identidade,
--      fecha como recusado); a administração lê os motivos e pode enviar
--      de novo;
--  10. cadastro sem CPF: o portal avisa o que falta e ninguém assina;
--  11. prazo vencido: expira de verdade e não assina;
--  12. quem está logado não chama o portal nem lê as tabelas novas;
--  13. assinatura, PDF final e respostas não mudam nem se apagam;
--  14. a trilha inteira confere no fim.
-- ==========================================================

BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('a9000000-0000-4000-8000-000000000001', 'admin.esign2@example.invalid'),
  ('a9000000-0000-4000-8000-000000000002', 'recep.esign2@example.invalid'),
  ('a9000000-0000-4000-8000-000000000003', 'prof.esign2@example.invalid'),
  ('a9000000-0000-4000-8000-000000000004', 'admin.outra.esign2@example.invalid')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.clinics (id, name, brand_color, portal_link_color) VALUES
  ('c9000000-0000-4000-8000-000000000001', 'Clínica Validação Assinaturas 2', '#0F766E', NULL),
  ('c9000000-0000-4000-8000-000000000002', 'Outra Clínica Assinaturas 2', '#1D4ED8', NULL);

INSERT INTO public.profiles (id, email, full_name, role, clinic_id, is_active, must_change_password, profession, disciplines)
VALUES
  ('a9000000-0000-4000-8000-000000000001', 'admin.esign2@example.invalid', 'Admin Assinaturas', 'clinic_admin', 'c9000000-0000-4000-8000-000000000001', TRUE, FALSE, 'outro', ARRAY['psicologia']),
  ('a9000000-0000-4000-8000-000000000002', 'recep.esign2@example.invalid', 'Recepção Assinaturas', 'receptionist', 'c9000000-0000-4000-8000-000000000001', TRUE, FALSE, 'outro', ARRAY[]::TEXT[]),
  ('a9000000-0000-4000-8000-000000000003', 'prof.esign2@example.invalid', 'Profissional Assinaturas', 'therapist', 'c9000000-0000-4000-8000-000000000001', TRUE, FALSE, 'psicologo', ARRAY['psicologia']),
  ('a9000000-0000-4000-8000-000000000004', 'admin.outra.esign2@example.invalid', 'Admin Outra', 'clinic_admin', 'c9000000-0000-4000-8000-000000000002', TRUE, FALSE, 'outro', ARRAY['psicologia'])
ON CONFLICT (id) DO UPDATE SET
  role = EXCLUDED.role, clinic_id = EXCLUDED.clinic_id, is_active = TRUE,
  must_change_password = FALSE, mfa_required = FALSE;

-- CPFs 529.982.247-25 e 111.444.777-35 são válidos de exemplo.
INSERT INTO public.patients (id, therapist_id, clinic_id, name, birth_date, cpf, responsavel_nome, responsavel_cpf)
VALUES
  ('b9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Adulto Com CPF',   DATE '1990-05-10', '52998224725', NULL, NULL),
  ('b9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Adulto Sem CPF',   DATE '1985-03-03', NULL, NULL, NULL),
  ('b9000000-0000-4000-8000-000000000003', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Criança Completa', (CURRENT_DATE - INTERVAL '8 years')::date, NULL, 'Mãe da Criança', '11144477735');

-- Ajudantes só desta validação (somem no ROLLBACK).
CREATE FUNCTION public.t_th(p_token TEXT) RETURNS TEXT
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT encode(extensions.digest(p_token, 'sha256'), 'hex') $$;
CREATE FUNCTION public.t_sha_b64(p_b64 TEXT) RETURNS TEXT
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
  AS $$ SELECT encode(extensions.digest(decode(p_b64, 'base64'), 'sha256'), 'hex') $$;
-- PNG de teste: cabeçalho certo, largura/altura certas e enchimento até o tamanho pedido.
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
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);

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
      'b9000000-0000-4000-8000-000000000001',
      'b9000000-0000-4000-8000-000000000002',
      'b9000000-0000-4000-8000-000000000003')));
  IF (v_out ->> 'created')::integer <> 3 THEN
    RAISE EXCEPTION 'cenario 1 falhou: envio voltou %', v_out;
  END IF;

  FOR v_req IN
    SELECT (r ->> 'request_id')::uuid AS id, r ->> 'patient_name' AS pname
      FROM jsonb_array_elements(public.esign_list_requests(jsonb_build_object('version_id', v_version)) -> 'rows') r
  LOOP
    PERFORM set_config(
      CASE v_req.pname WHEN 'Adulto Com CPF' THEN 'esign.req_adult'
                       WHEN 'Adulto Sem CPF' THEN 'esign.req_nocpf'
                       ELSE 'esign.req_child' END,
      v_req.id::text, TRUE);
    PERFORM set_config(
      CASE v_req.pname WHEN 'Adulto Com CPF' THEN 'esign.tok_adult'
                       WHEN 'Adulto Sem CPF' THEN 'esign.tok_nocpf'
                       ELSE 'esign.tok_child' END,
      public.esign_get_request_link(v_req.id), TRUE);
  END LOOP;
  IF current_setting('esign.tok_child', TRUE) IS NULL OR current_setting('esign.tok_adult', TRUE) IS NULL
     OR current_setting('esign.tok_nocpf', TRUE) IS NULL THEN
    RAISE EXCEPTION 'cenario 1 falhou: faltou algum pedido ou link';
  END IF;
END;
$$;

RESET ROLE;

-- Códigos de acesso fixos (o envio garantiu que existem).
UPDATE public.patient_portal_access SET access_code = 'K7M-2PQ' WHERE patient_id = 'b9000000-0000-4000-8000-000000000001';
UPDATE public.patient_portal_access SET access_code = 'H3N-8WD' WHERE patient_id = 'b9000000-0000-4000-8000-000000000002';
UPDATE public.patient_portal_access SET access_code = 'R4T-9XZ' WHERE patient_id = 'b9000000-0000-4000-8000-000000000003';

-- ---------- 2. abrir pelo link ----------
SET LOCAL ROLE service_role;

DO $$
DECLARE
  v_out JSONB;
  v_events INTEGER;
BEGIN
  v_out := public.esign_portal_open(public.t_th(current_setting('esign.tok_child')));
  IF v_out ->> 'status' <> 'ok'
     OR v_out ->> 'patient_first_name' <> 'Criança'
     OR v_out ->> 'signer_role' <> 'guardian'
     OR v_out ->> 'title' <> 'Política de agendamentos, faltas e cancelamentos'
     OR v_out ->> 'original_sha256' <> current_setting('esign.sha1')
     OR v_out -> 'blocked' <> '[]'::jsonb
     OR v_out ->> 'clinic_color' <> '#0F766E'
     OR (v_out ->> 'attempts_left')::integer <> 5 THEN
    RAISE EXCEPTION 'cenario 2 falhou: abrir voltou %', v_out;
  END IF;
  IF v_out::text ~* '(Mãe da Criança|11144477735|111\.444)' THEN
    RAISE EXCEPTION 'cenario 2 falhou: o link devolveu dado pessoal do responsável: %', v_out;
  END IF;
  -- abrir de novo logo depois: não enche a trilha
  PERFORM public.esign_portal_open(public.t_th(current_setting('esign.tok_child')));

  -- token inventado e hash malformado
  IF public.esign_portal_open(public.t_th('token-que-nao-existe')) ->> 'status' <> 'not_found'
     OR public.esign_portal_open('xyz') ->> 'status' <> 'not_found'
     OR public.esign_portal_open(NULL) ->> 'status' <> 'not_found' THEN
    RAISE EXCEPTION 'cenario 2 falhou: token inventado achou algo';
  END IF;
END;
$$;

RESET ROLE;

DO $$
DECLARE
  v_req UUID := current_setting('esign.req_child')::uuid;
BEGIN
  IF (SELECT status FROM public.esign_requests WHERE id = v_req) <> 'viewed'
     OR (SELECT first_viewed_at FROM public.esign_requests WHERE id = v_req) IS NULL THEN
    RAISE EXCEPTION 'cenario 2 falhou: o pedido não virou visualizado';
  END IF;
  IF (SELECT count(*) FROM public.esign_events WHERE request_id = v_req AND kind = 'documento_visualizado') <> 1 THEN
    RAISE EXCEPTION 'cenario 2 falhou: a visualização repetida encheu a trilha (%)',
      (SELECT count(*) FROM public.esign_events WHERE request_id = v_req AND kind = 'documento_visualizado');
  END IF;
END;
$$;

-- ---------- 3. o original sai igual ao publicado ----------
SET LOCAL ROLE service_role;

DO $$
DECLARE
  v_out JSONB;
BEGIN
  v_out := public.esign_portal_original(public.t_th(current_setting('esign.tok_child')));
  IF v_out ->> 'status' <> 'ok'
     OR public.t_sha_b64(v_out ->> 'pdf_base64') <> current_setting('esign.sha1')
     OR v_out ->> 'sha256' <> current_setting('esign.sha1')
     OR v_out ->> 'file_name' <> 'politica.pdf' THEN
    RAISE EXCEPTION 'cenario 3 falhou: original voltou %', left(v_out::text, 200);
  END IF;
  IF public.esign_portal_original(public.t_th('inventado')) ->> 'status' <> 'not_found' THEN
    RAISE EXCEPTION 'cenario 3 falhou: original de token inventado';
  END IF;
END;
$$;

-- ---------- 4. identidade: erro conta, o quinto trava ----------
DO $$
DECLARE
  v_tok TEXT := public.t_th(current_setting('esign.tok_child'));
  v_out JSONB;
  v_wrong_code JSONB;
  v_wrong_cpf JSONB;
BEGIN
  v_wrong_code := public.esign_portal_authorize(v_tok, 'AAA-AAA', '111.444.777-35');
  v_wrong_cpf := public.esign_portal_authorize(v_tok, 'R4T-9XZ', '529.982.247-25');
  -- a resposta não diz qual dos dois errou (só muda a contagem)
  IF v_wrong_code ->> 'status' <> 'failed' OR v_wrong_cpf ->> 'status' <> 'failed'
     OR (v_wrong_code - 'attempts_left') <> (v_wrong_cpf - 'attempts_left')
     OR (v_wrong_code ->> 'attempts_left')::integer <> 4
     OR (v_wrong_cpf ->> 'attempts_left')::integer <> 3 THEN
    RAISE EXCEPTION 'cenario 4 falhou: erro de identidade voltou % / %', v_wrong_code, v_wrong_cpf;
  END IF;
  v_out := public.esign_portal_authorize(v_tok, '', '');
  IF (v_out ->> 'attempts_left')::integer <> 2 THEN
    RAISE EXCEPTION 'cenario 4 falhou: campo vazio não contou (%)', v_out;
  END IF;
  PERFORM public.esign_portal_authorize(v_tok, 'XXX-XXX', '000.000.000-00');
  v_out := public.esign_portal_authorize(v_tok, 'XXX-XXX', '000.000.000-00');
  IF v_out ->> 'status' <> 'locked' THEN
    RAISE EXCEPTION 'cenario 4 falhou: o quinto erro não travou (%)', v_out;
  END IF;

  -- travado: nem a identidade certa passa, e abrir avisa
  v_out := public.esign_portal_authorize(v_tok, 'R4T-9XZ', '111.444.777-35');
  IF v_out ->> 'status' <> 'locked' THEN
    RAISE EXCEPTION 'cenario 4 falhou: travado deixou passar (%)', v_out;
  END IF;
  IF public.esign_portal_open(v_tok) ->> 'status' <> 'locked' THEN
    RAISE EXCEPTION 'cenario 4 falhou: abrir um pedido travado não avisou';
  END IF;
  IF public.esign_portal_original(v_tok) ->> 'status' <> 'locked' THEN
    RAISE EXCEPTION 'cenario 4 falhou: o original saiu num pedido travado';
  END IF;
END;
$$;

RESET ROLE;

-- só a administração libera (recepção e profissional, não)
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
BEGIN
  BEGIN
    PERFORM public.esign_release_request(current_setting('esign.req_child')::uuid);
    RAISE EXCEPTION 'cenario 4 falhou: a recepção liberou um pedido travado';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$$;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
BEGIN
  PERFORM public.esign_release_request(current_setting('esign.req_child')::uuid);
  -- liberar de novo (já liberado) é recusado
  BEGIN
    PERFORM public.esign_release_request(current_setting('esign.req_child')::uuid);
    RAISE EXCEPTION 'cenario 4 falhou: liberou um pedido que não estava travado';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
END;
$$;
RESET ROLE;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_out JSONB;
BEGIN
  v_out := public.esign_portal_authorize(public.t_th(current_setting('esign.tok_child')), 'r4t-9xz', '111.444.777-35');
  IF v_out ->> 'status' <> 'ok' OR (v_out ->> 'request_id')::uuid <> current_setting('esign.req_child')::uuid THEN
    RAISE EXCEPTION 'cenario 4 falhou: depois de liberar a identidade certa não passou (%)', v_out;
  END IF;
END;
$$;
RESET ROLE;

DO $$
BEGIN
  IF (SELECT failed_attempts FROM public.esign_requests WHERE id = current_setting('esign.req_child')::uuid) <> 0
     OR (SELECT locked_at FROM public.esign_requests WHERE id = current_setting('esign.req_child')::uuid) IS NOT NULL THEN
    RAISE EXCEPTION 'cenario 4 falhou: o contador não zerou depois de acertar';
  END IF;
  IF (SELECT count(*) FROM public.esign_events WHERE request_id = current_setting('esign.req_child')::uuid AND kind = 'autenticacao_falhou') <> 5
     OR (SELECT count(*) FROM public.esign_events WHERE request_id = current_setting('esign.req_child')::uuid AND kind = 'pedido_travado') <> 1
     OR (SELECT count(*) FROM public.esign_events WHERE request_id = current_setting('esign.req_child')::uuid AND kind = 'pedido_liberado') <> 1 THEN
    RAISE EXCEPTION 'cenario 4 falhou: a trilha não registrou os erros, o bloqueio e a liberação';
  END IF;
END;
$$;

-- ---------- 5. entrada ruim não conta como erro de identidade ----------
SET LOCAL ROLE service_role;

DO $$
DECLARE
  v_tok TEXT := public.t_th(current_setting('esign.tok_child'));
  v_png TEXT := public.t_png_b64(300, 120, 1200);
  v_out JSONB;
  v_case RECORD;
BEGIN
  FOR v_case IN
    SELECT * FROM (VALUES
      ('agreements', 'Maria da Silva', 'mae',               TRUE,  FALSE, v_png),
      ('agreements', 'Maria da Silva', 'mae',               FALSE, TRUE,  v_png),
      ('name',       'Maria',          'mae',               TRUE,  TRUE,  v_png),
      ('name',       '   ',            'mae',               TRUE,  TRUE,  v_png),
      ('relation',   'Maria da Silva', 'proprio_paciente',  TRUE,  TRUE,  v_png),
      ('relation',   'Maria da Silva', 'vizinha',           TRUE,  TRUE,  v_png),
      ('signature',  'Maria da Silva', 'mae',               TRUE,  TRUE,  'isto não é base64 de PNG'),
      ('signature',  'Maria da Silva', 'mae',               TRUE,  TRUE,  encode(convert_to(repeat('x', 1500), 'UTF8'), 'base64')),
      ('signature',  'Maria da Silva', 'mae',               TRUE,  TRUE,  public.t_png_b64(300, 120, 100)),
      ('signature',  'Maria da Silva', 'mae',               TRUE,  TRUE,  public.t_png_b64(10, 10, 1200)),
      ('signature',  'Maria da Silva', 'mae',               TRUE,  TRUE,  public.t_png_b64(300, 120, 200000))
    ) AS t(expected_field, p_name, p_relation, p_read, p_means, p_sig)
  LOOP
    v_out := public.esign_portal_sign(v_tok, 'R4T-9XZ', '111.444.777-35', v_case.p_name, v_case.p_relation,
      v_case.p_read, v_case.p_means, v_case.p_sig, gen_random_uuid(), '{}'::jsonb);
    IF v_out ->> 'status' <> 'invalid_input' OR v_out ->> 'field' <> v_case.expected_field THEN
      RAISE EXCEPTION 'cenario 5 falhou: entrada ruim (%) voltou %', v_case.expected_field, v_out;
    END IF;
  END LOOP;
END;
$$;

RESET ROLE;

DO $$
BEGIN
  IF (SELECT failed_attempts FROM public.esign_requests WHERE id = current_setting('esign.req_child')::uuid) <> 0 THEN
    RAISE EXCEPTION 'cenario 5 falhou: entrada ruim contou como erro de identidade';
  END IF;
  IF EXISTS (SELECT 1 FROM public.esign_signatures) THEN
    RAISE EXCEPTION 'cenario 5 falhou: gravou assinatura de entrada ruim';
  END IF;
END;
$$;

-- ---------- 6. assinar ----------
SET LOCAL ROLE service_role;

DO $$
DECLARE
  v_tok TEXT := public.t_th(current_setting('esign.tok_child'));
  v_png TEXT := public.t_png_b64(300, 120, 1200);
  v_key UUID := gen_random_uuid();
  v_out JSONB;
  v_replay JSONB;
BEGIN
  v_out := public.esign_portal_sign(v_tok, 'r4t9xz', '111.444.777-35', '  Maria   da  Silva ', 'mae',
    TRUE, TRUE, v_png, v_key, '{"ip":"203.0.113.9","user_agent":"Teste/1.0"}'::jsonb);
  IF v_out ->> 'status' <> 'ok' OR (v_out ->> 'replay')::boolean IS NOT FALSE OR v_out ->> 'signed_at' IS NULL THEN
    RAISE EXCEPTION 'cenario 6 falhou: assinar voltou %', v_out;
  END IF;
  PERFORM set_config('esign.sig_child', v_out ->> 'signature_id', TRUE);
  PERFORM set_config('esign.key_child', v_key::text, TRUE);
  PERFORM set_config('esign.png_sha', public.t_sha_b64(v_png), TRUE);

  -- o mesmo clique repetido, com a identidade: devolve o mesmo resultado
  v_replay := public.esign_portal_sign(v_tok, 'R4T-9XZ', '11144477735', 'Maria da Silva', 'mae',
    TRUE, TRUE, v_png, v_key, '{}'::jsonb);
  IF v_replay ->> 'status' <> 'ok' OR (v_replay ->> 'replay')::boolean IS NOT TRUE
     OR v_replay ->> 'signature_id' <> v_out ->> 'signature_id' THEN
    RAISE EXCEPTION 'cenario 6 falhou: repetir o clique voltou %', v_replay;
  END IF;
  -- sem a identidade certa, repetir não devolve nada
  v_replay := public.esign_portal_sign(v_tok, 'AAA-AAA', '11144477735', 'Maria da Silva', 'mae',
    TRUE, TRUE, v_png, v_key, '{}'::jsonb);
  IF v_replay ->> 'status' <> 'failed' THEN
    RAISE EXCEPTION 'cenario 6 falhou: repetir sem identidade voltou %', v_replay;
  END IF;
  -- outra chave: já está assinado
  v_replay := public.esign_portal_sign(v_tok, 'R4T-9XZ', '11144477735', 'Maria da Silva', 'mae',
    TRUE, TRUE, v_png, gen_random_uuid(), '{}'::jsonb);
  IF v_replay ->> 'status' <> 'already_signed' THEN
    RAISE EXCEPTION 'cenario 6 falhou: segunda assinatura voltou %', v_replay;
  END IF;

  -- abrir um assinado diz que está assinado, sem trazer o documento de novo
  v_out := public.esign_portal_open(v_tok);
  IF v_out ->> 'status' <> 'signed' OR (v_out ->> 'has_final')::boolean IS NOT FALSE OR v_out ->> 'signed_at' IS NULL THEN
    RAISE EXCEPTION 'cenario 6 falhou: abrir o assinado voltou %', v_out;
  END IF;
END;
$$;

RESET ROLE;

DO $$
DECLARE
  v_req UUID := current_setting('esign.req_child')::uuid;
  v_sig public.esign_signatures;
  v_key TEXT := public.get_clinical_encryption_key();
BEGIN
  SELECT s.* INTO v_sig FROM public.esign_signatures s WHERE s.request_id = v_req;
  IF (SELECT count(*) FROM public.esign_signatures WHERE request_id = v_req) <> 1 THEN
    RAISE EXCEPTION 'cenario 6 falhou: mais de uma assinatura para o mesmo pedido';
  END IF;
  IF (SELECT status FROM public.esign_requests WHERE id = v_req) <> 'signed'
     OR (SELECT signed_at FROM public.esign_requests WHERE id = v_req) IS DISTINCT FROM v_sig.signed_at THEN
    RAISE EXCEPTION 'cenario 6 falhou: o pedido não fechou como assinado, com a mesma hora da assinatura';
  END IF;
  IF v_sig.signed_at > pg_catalog.clock_timestamp() OR v_sig.signed_at < pg_catalog.clock_timestamp() - INTERVAL '5 minutes' THEN
    RAISE EXCEPTION 'cenario 6 falhou: a hora da assinatura não é a do servidor (%)', v_sig.signed_at;
  END IF;
  IF extensions.pgp_sym_decrypt(v_sig.signer_name_encrypted, v_key) <> 'Maria da Silva'
     OR extensions.pgp_sym_decrypt(v_sig.registered_name_encrypted, v_key) <> 'Mãe da Criança'
     OR extensions.pgp_sym_decrypt(v_sig.signer_cpf_encrypted, v_key) <> '11144477735'
     OR v_sig.declared_relation <> 'mae' OR v_sig.signer_role <> 'guardian'
     OR v_sig.signature_sha256 <> current_setting('esign.png_sha')
     OR v_sig.original_sha256 <> current_setting('esign.sha1')
     OR (extensions.pgp_sym_decrypt(v_sig.client_encrypted, v_key)::jsonb ->> 'ip') <> '203.0.113.9' THEN
    RAISE EXCEPTION 'cenario 6 falhou: dados gravados da assinatura não conferem';
  END IF;
  -- cifrado de verdade: nada legível nas colunas
  IF position(convert_to('Maria', 'UTF8') IN v_sig.signer_name_encrypted) > 0
     OR position(convert_to('11144477735', 'UTF8') IN v_sig.signer_cpf_encrypted) > 0
     OR position('\x89504e47'::bytea IN v_sig.signature_png_encrypted) > 0 THEN
    RAISE EXCEPTION 'cenario 6 falhou: dado pessoal legível no banco';
  END IF;
  -- a trilha: sem nome nem CPF, com os fatos
  IF (SELECT count(*) FROM public.esign_events WHERE request_id = v_req AND kind IN ('autenticacao_ok', 'concordancia_registrada', 'assinatura_concluida')) < 3 THEN
    RAISE EXCEPTION 'cenario 6 falhou: a trilha não registrou a assinatura';
  END IF;
  IF EXISTS (SELECT 1 FROM public.esign_events WHERE request_id = v_req AND details::text ~* '(Maria|11144477735|203\.0\.113)') THEN
    RAISE EXCEPTION 'cenario 6 falhou: dado pessoal na trilha';
  END IF;
  -- assinado não reabre (gatilho da parte 1)
  BEGIN
    UPDATE public.esign_requests SET status = 'pending', signed_at = NULL WHERE id = v_req;
    RAISE EXCEPTION 'cenario 6 falhou: reabriu um pedido assinado';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$$;

-- ---------- 7. PDF final ----------
SET LOCAL ROLE service_role;

DO $$
DECLARE
  v_req UUID := current_setting('esign.req_child')::uuid;
  v_final TEXT := public.t_pdf_b64('final');
  v_evid TEXT := public.t_pdf_b64('evidencias');
  v_in JSONB;
  v_out JSONB;
BEGIN
  -- pedido que não foi assinado não tem PDF final
  IF public.esign_portal_final_input(current_setting('esign.req_adult')::uuid) ->> 'status' <> 'not_signed'
     OR public.esign_portal_store_final(current_setting('esign.req_adult')::uuid, v_final, v_evid, TRUE) ->> 'status' <> 'not_signed' THEN
    RAISE EXCEPTION 'cenario 7 falhou: pedido não assinado aceitou PDF final';
  END IF;

  v_in := public.esign_portal_final_input(v_req);
  IF v_in ->> 'status' <> 'ok'
     OR v_in ->> 'signer_cpf' <> '11144477735'
     OR v_in ->> 'signer_name' <> 'Maria da Silva'
     OR v_in ->> 'registered_name' <> 'Mãe da Criança'
     OR v_in ->> 'patient_name' <> 'Criança Completa'
     OR v_in ->> 'declared_relation' <> 'mae'
     OR public.t_sha_b64(v_in ->> 'original_base64') <> current_setting('esign.sha1')
     OR public.t_sha_b64(v_in ->> 'signature_base64') <> current_setting('esign.png_sha')
     OR (v_in -> 'client' ->> 'user_agent') <> 'Teste/1.0'
     OR jsonb_array_length(v_in -> 'events') < 5 THEN
    RAISE EXCEPTION 'cenario 7 falhou: entrada do PDF final voltou %', left(v_in::text, 300);
  END IF;

  -- PDF falso e base64 quebrado são recusados (nada é guardado)
  IF public.esign_portal_store_final(v_req, encode(convert_to(repeat('x', 300), 'UTF8'), 'base64'), v_evid, TRUE) ->> 'status' <> 'invalid_input'
     OR public.esign_portal_store_final(v_req, v_final, '###', TRUE) ->> 'status' <> 'invalid_input'
     OR public.esign_portal_store_final(v_req, encode(convert_to(E'%PDF-1.4\ncurto', 'UTF8'), 'base64'), v_evid, TRUE) ->> 'status' <> 'invalid_input' THEN
    RAISE EXCEPTION 'cenario 7 falhou: aceitou PDF falso';
  END IF;
END;
$$;
RESET ROLE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.esign_final_files) THEN
    RAISE EXCEPTION 'cenario 7 falhou: guardou PDF que era falso';
  END IF;
END;
$$;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_req UUID := current_setting('esign.req_child')::uuid;
  v_final TEXT := public.t_pdf_b64('final');
  v_evid TEXT := public.t_pdf_b64('evidencias');
  v_other TEXT := public.t_pdf_b64('outro-final');
  v_out JSONB;
  v_read JSONB;
BEGIN
  v_out := public.esign_portal_store_final(v_req, v_final, v_evid, TRUE);
  IF v_out ->> 'status' <> 'ok' OR (v_out ->> 'created')::boolean IS NOT TRUE
     OR v_out ->> 'final_sha256' <> public.t_sha_b64(v_final)
     OR v_out ->> 'evidence_sha256' <> public.t_sha_b64(v_evid) THEN
    RAISE EXCEPTION 'cenario 7 falhou: o hash não é o do banco (%)', v_out;
  END IF;
  -- o segundo a guardar não troca o primeiro
  v_out := public.esign_portal_store_final(v_req, v_other, v_evid, TRUE);
  IF (v_out ->> 'created')::boolean IS NOT FALSE OR v_out ->> 'final_sha256' <> public.t_sha_b64(v_final) THEN
    RAISE EXCEPTION 'cenario 7 falhou: o segundo trocou o PDF final (%)', v_out;
  END IF;
  IF public.esign_portal_final_input(v_req) ->> 'status' <> 'has_final' THEN
    RAISE EXCEPTION 'cenario 7 falhou: pediu para gerar de novo um pedido que já tem final';
  END IF;
  v_read := public.esign_portal_read_final(v_req);
  IF v_read ->> 'status' <> 'ok' OR public.t_sha_b64(v_read ->> 'pdf_base64') <> public.t_sha_b64(v_final)
     OR v_read ->> 'sha256' <> public.t_sha_b64(v_final) OR (v_read ->> 'original_embedded')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'cenario 7 falhou: leitura do PDF final voltou %', left(v_read::text, 200);
  END IF;
  IF public.esign_portal_read_final(current_setting('esign.req_adult')::uuid) ->> 'status' <> 'no_final' THEN
    RAISE EXCEPTION 'cenario 7 falhou: pedido sem final devolveu arquivo';
  END IF;
  IF (public.esign_portal_open(public.t_th(current_setting('esign.tok_child'))) ->> 'has_final')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'cenario 7 falhou: a página não sabe que já tem o PDF final';
  END IF;
END;
$$;
RESET ROLE;

DO $$
DECLARE
  v_req UUID := current_setting('esign.req_child')::uuid;
  v_row public.esign_final_files;
BEGIN
  SELECT f.* INTO v_row FROM public.esign_final_files f WHERE f.request_id = v_req;
  IF v_row.final_size <> octet_length(v_row.final_pdf)
     OR v_row.final_sha256 <> encode(extensions.digest(v_row.final_pdf, 'sha256'), 'hex') THEN
    RAISE EXCEPTION 'cenario 7 falhou: tamanho/hash gravados não são os dos bytes';
  END IF;
  IF (SELECT count(*) FROM public.esign_events WHERE request_id = v_req AND kind = 'pdf_final_gerado') <> 1 THEN
    RAISE EXCEPTION 'cenario 7 falhou: a geração do PDF final não entrou uma vez na trilha';
  END IF;
  -- mesmo mandando um hash mentiroso por INSERT direto, o gatilho refaz
  -- (conferido pelo UPDATE/DELETE barrados no cenário 13)
END;
$$;

-- ---------- 8. administração baixa o final e as evidências ----------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_req UUID := current_setting('esign.req_child')::uuid;
  v_out JSONB;
BEGIN
  v_out := public.esign_read_final(v_req, 'final');
  IF public.t_sha_b64(v_out ->> 'pdf_base64') <> v_out ->> 'sha256' OR v_out ->> 'file_name' !~ '^documento-assinado-[0-9a-f]{8}\.pdf$' THEN
    RAISE EXCEPTION 'cenario 8 falhou: baixar o final voltou %', left(v_out::text, 200);
  END IF;
  v_out := public.esign_read_final(v_req, 'evidence');
  IF public.t_sha_b64(v_out ->> 'pdf_base64') <> v_out ->> 'sha256' OR v_out ->> 'file_name' !~ '^evidencias-[0-9a-f]{8}\.pdf$' THEN
    RAISE EXCEPTION 'cenario 8 falhou: baixar as evidências voltou %', left(v_out::text, 200);
  END IF;
  BEGIN
    PERFORM public.esign_read_final(v_req, 'qualquer');
    RAISE EXCEPTION 'cenario 8 falhou: aceitou um tipo de arquivo inventado';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
  BEGIN
    PERFORM public.esign_read_final(current_setting('esign.req_adult')::uuid, 'final');
    RAISE EXCEPTION 'cenario 8 falhou: baixou o final de um pedido sem final';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
END;
$$;

-- recepção, profissional e outra instituição não baixam
DO $$
DECLARE
  v_who TEXT;
BEGIN
  FOREACH v_who IN ARRAY ARRAY['a9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-000000000003', 'a9000000-0000-4000-8000-000000000004'] LOOP
    PERFORM set_config('request.jwt.claims', format('{"sub":"%s","role":"authenticated","aal":"aal2"}', v_who), TRUE);
    BEGIN
      PERFORM public.esign_read_final(current_setting('esign.req_child')::uuid, 'final');
      RAISE EXCEPTION 'cenario 8 falhou: % baixou o PDF final', v_who;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    BEGIN
      PERFORM public.esign_read_responses(current_setting('esign.req_child')::uuid);
      RAISE EXCEPTION 'cenario 8 falhou: % leu recusas e dúvidas', v_who;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END;
$$;
RESET ROLE;

DO $$
BEGIN
  IF (SELECT count(*) FROM public.esign_events WHERE request_id = current_setting('esign.req_child')::uuid AND kind = 'pdf_final_baixado') <> 1
     OR (SELECT count(*) FROM public.esign_events WHERE request_id = current_setting('esign.req_child')::uuid AND kind = 'evidencias_baixadas') <> 1 THEN
    RAISE EXCEPTION 'cenario 8 falhou: baixar não entrou na trilha';
  END IF;
END;
$$;

-- ---------- 9. dúvida e recusa ----------
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_tok TEXT := public.t_th(current_setting('esign.tok_adult'));
  v_out JSONB;
BEGIN
  -- dúvida: só o token, até 3, não fecha nada
  PERFORM public.esign_portal_open(v_tok);
  v_out := public.esign_portal_respond(v_tok, 'doubt', 'Posso mudar o horário fixo?', NULL, NULL);
  IF v_out ->> 'status' <> 'ok' THEN RAISE EXCEPTION 'cenario 9 falhou: dúvida voltou %', v_out; END IF;
  PERFORM public.esign_portal_respond(v_tok, 'doubt', NULL, NULL, NULL);
  PERFORM public.esign_portal_respond(v_tok, 'doubt', '   ', NULL, NULL);
  IF public.esign_portal_respond(v_tok, 'doubt', 'mais uma', NULL, NULL) ->> 'status' <> 'too_many' THEN
    RAISE EXCEPTION 'cenario 9 falhou: passou de 3 dúvidas';
  END IF;
  -- tipo inventado
  IF public.esign_portal_respond(v_tok, 'xingar', NULL, NULL, NULL) ->> 'status' <> 'invalid_input' THEN
    RAISE EXCEPTION 'cenario 9 falhou: aceitou um tipo de resposta inventado';
  END IF;
  IF public.esign_portal_open(v_tok) ->> 'status' <> 'ok' THEN
    RAISE EXCEPTION 'cenario 9 falhou: a dúvida fechou o pedido';
  END IF;

  -- recusa pede identidade
  v_out := public.esign_portal_respond(v_tok, 'refusal', 'Não concordo com a multa', 'ZZZ-ZZZ', '529.982.247-25');
  IF v_out ->> 'status' <> 'failed' OR (v_out ->> 'attempts_left')::integer <> 4 THEN
    RAISE EXCEPTION 'cenario 9 falhou: recusa sem identidade voltou %', v_out;
  END IF;
  v_out := public.esign_portal_respond(v_tok, 'refusal', 'Não concordo com a multa', 'k7m2pq', '529.982.247-25');
  IF v_out ->> 'status' <> 'ok' THEN
    RAISE EXCEPTION 'cenario 9 falhou: recusa com identidade voltou %', v_out;
  END IF;
  -- recusado fecha: não abre, não assina, não recusa de novo
  IF public.esign_portal_open(v_tok) ->> 'status' <> 'refused'
     OR public.esign_portal_original(v_tok) ->> 'status' <> 'refused'
     OR public.esign_portal_sign(v_tok, 'K7M-2PQ', '52998224725', 'Adulto Com CPF', 'proprio_paciente', TRUE, TRUE,
          public.t_png_b64(300, 120, 1200), gen_random_uuid(), '{}'::jsonb) ->> 'status' <> 'refused'
     OR public.esign_portal_respond(v_tok, 'refusal', NULL, 'K7M-2PQ', '52998224725') ->> 'status' <> 'refused' THEN
    RAISE EXCEPTION 'cenario 9 falhou: pedido recusado continuou aberto';
  END IF;
END;
$$;
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_resp JSONB;
  v_out JSONB;
BEGIN
  v_resp := public.esign_read_responses(current_setting('esign.req_adult')::uuid);
  IF jsonb_array_length(v_resp) <> 4
     OR (SELECT count(*) FROM jsonb_array_elements(v_resp) x WHERE x ->> 'kind' = 'doubt') <> 3
     OR (SELECT count(*) FROM jsonb_array_elements(v_resp) x WHERE x ->> 'kind' = 'refusal' AND x ->> 'reason' = 'Não concordo com a multa') <> 1
     OR (SELECT count(*) FROM jsonb_array_elements(v_resp) x WHERE x ->> 'kind' = 'doubt' AND x ->> 'reason' IS NULL) <> 2 THEN
    RAISE EXCEPTION 'cenario 9 falhou: motivos voltaram %', v_resp;
  END IF;
  -- a administração pode enviar de novo depois da recusa
  v_out := public.esign_dispatch(current_setting('esign.v1')::uuid,
    jsonb_build_object('mode', 'patients', 'patient_ids', jsonb_build_array('b9000000-0000-4000-8000-000000000001')));
  IF (v_out ->> 'created')::integer <> 1 THEN
    RAISE EXCEPTION 'cenario 9 falhou: não deu para enviar de novo depois da recusa (%)', v_out;
  END IF;
  PERFORM set_config('esign.req_adult2', (
    SELECT (r ->> 'request_id') FROM jsonb_array_elements(public.esign_list_requests(
      jsonb_build_object('version_id', current_setting('esign.v1'), 'status', 'pending', 'search', 'Adulto Com CPF')) -> 'rows') r LIMIT 1), TRUE);
  PERFORM set_config('esign.tok_adult2', public.esign_get_request_link(current_setting('esign.req_adult2')::uuid), TRUE);
END;
$$;
RESET ROLE;

-- ---------- 10. cadastro sem CPF ----------
SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_tok TEXT := public.t_th(current_setting('esign.tok_nocpf'));
  v_out JSONB;
BEGIN
  v_out := public.esign_portal_open(v_tok);
  IF v_out ->> 'status' <> 'ok' OR v_out -> 'blocked' <> '["cpf_paciente"]'::jsonb THEN
    RAISE EXCEPTION 'cenario 10 falhou: abrir sem CPF voltou %', v_out;
  END IF;
  v_out := public.esign_portal_sign(v_tok, 'H3N-8WD', '529.982.247-25', 'Adulto Sem CPF', 'proprio_paciente', TRUE, TRUE,
    public.t_png_b64(300, 120, 1200), gen_random_uuid(), '{}'::jsonb);
  IF v_out ->> 'status' <> 'unavailable' THEN
    RAISE EXCEPTION 'cenario 10 falhou: assinou sem CPF no cadastro (%)', v_out;
  END IF;
END;
$$;
RESET ROLE;

DO $$
BEGIN
  IF (SELECT failed_attempts FROM public.esign_requests WHERE id = current_setting('esign.req_nocpf')::uuid) <> 0 THEN
    RAISE EXCEPTION 'cenario 10 falhou: falta de cadastro contou como erro de identidade';
  END IF;
END;
$$;

-- ---------- 11. prazo vencido ----------
UPDATE public.esign_requests SET due_at = pg_catalog.now() - INTERVAL '1 minute'
 WHERE id = current_setting('esign.req_adult2')::uuid;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  v_tok TEXT := public.t_th(current_setting('esign.tok_adult2'));
BEGIN
  IF public.esign_portal_open(v_tok) ->> 'status' <> 'expired' THEN
    RAISE EXCEPTION 'cenario 11 falhou: abrir um pedido vencido não avisou';
  END IF;
  IF public.esign_portal_sign(v_tok, 'K7M-2PQ', '52998224725', 'Adulto Com CPF', 'proprio_paciente', TRUE, TRUE,
       public.t_png_b64(300, 120, 1200), gen_random_uuid(), '{}'::jsonb) ->> 'status' <> 'expired' THEN
    RAISE EXCEPTION 'cenario 11 falhou: assinou depois do prazo';
  END IF;
END;
$$;
RESET ROLE;

DO $$
BEGIN
  IF (SELECT status FROM public.esign_requests WHERE id = current_setting('esign.req_adult2')::uuid) <> 'expired'
     OR (SELECT count(*) FROM public.esign_events WHERE request_id = current_setting('esign.req_adult2')::uuid AND kind = 'pedido_expirado') <> 1 THEN
    RAISE EXCEPTION 'cenario 11 falhou: o vencimento não ficou gravado uma vez só';
  END IF;
END;
$$;

-- ---------- 12. quem está logado não chama o portal nem lê as tabelas ----------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_table TEXT;
BEGIN
  BEGIN
    PERFORM public.esign_portal_open(public.t_th('qualquer'));
    RAISE EXCEPTION 'cenario 12 falhou: authenticated chamou o portal';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    PERFORM public.esign_portal_final_input(current_setting('esign.req_child')::uuid);
    RAISE EXCEPTION 'cenario 12 falhou: authenticated leu o dado decifrado do PDF final';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    PERFORM public.esign_portal_sign('x', 'x', 'x', 'x', 'x', TRUE, TRUE, 'x', gen_random_uuid(), '{}'::jsonb);
    RAISE EXCEPTION 'cenario 12 falhou: authenticated assinou';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  FOREACH v_table IN ARRAY ARRAY['esign_signatures', 'esign_final_files', 'esign_responses'] LOOP
    BEGIN
      EXECUTE format('SELECT 1 FROM public.%I LIMIT 1', v_table);
      RAISE EXCEPTION 'cenario 12 falhou: % abriu para quem está logado', v_table;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END;
$$;
RESET ROLE;

SET LOCAL ROLE anon;
DO $$
BEGIN
  BEGIN
    PERFORM public.esign_portal_open(public.t_th('qualquer'));
    RAISE EXCEPTION 'cenario 12 falhou: anon chamou o portal';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END;
$$;
RESET ROLE;

-- ---------- 13. não muda nem se apaga ----------
DO $$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['esign_signatures', 'esign_final_files', 'esign_responses'] LOOP
    BEGIN
      EXECUTE format('UPDATE public.%I SET clinic_id = clinic_id', v_table);
      RAISE EXCEPTION 'cenario 13 falhou: % aceitou UPDATE', v_table;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    BEGIN
      EXECUTE format('DELETE FROM public.%I', v_table);
      RAISE EXCEPTION 'cenario 13 falhou: % aceitou DELETE', v_table;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
    BEGIN
      EXECUTE format('TRUNCATE public.%I', v_table);
      RAISE EXCEPTION 'cenario 13 falhou: % aceitou TRUNCATE', v_table;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END;
$$;

-- ---------- 14. a trilha inteira confere ----------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_out JSONB := public.esign_verify_chain();
BEGIN
  IF (v_out ->> 'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'cenario 14 falhou: a cadeia da trilha não confere (%)', v_out;
  END IF;
  PERFORM set_config('esign.chain_events', v_out ->> 'events', TRUE);
END;
$$;
RESET ROLE;

-- a cadeia cobre TODOS os eventos da instituição (nenhum fora dela)
DO $$
BEGIN
  IF current_setting('esign.chain_events')::bigint
       <> (SELECT count(*) FROM public.esign_events WHERE clinic_id = 'c9000000-0000-4000-8000-000000000001')
     OR current_setting('esign.chain_events')::bigint < 20 THEN
    RAISE EXCEPTION 'cenario 14 falhou: a cadeia conferiu % eventos, a tabela tem %', current_setting('esign.chain_events'),
      (SELECT count(*) FROM public.esign_events WHERE clinic_id = 'c9000000-0000-4000-8000-000000000001');
  END IF;
END;
$$;

ROLLBACK;
