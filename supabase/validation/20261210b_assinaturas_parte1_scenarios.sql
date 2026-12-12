-- ==========================================================
-- Validação de 20261210b_assinaturas_parte1.sql (BEGIN … ROLLBACK)
--
-- Cenários:
--   1. rascunho: cria documento + versão; sem PDF não publica; revisão
--      velha (CAS) é recusada; versão repetida é recusada;
--   2. PDF: arquivo que não é PDF, PDF cortado e PDF grande são recusados;
--      o PDF certo entra;
--   3. publicar: o SHA-256 gravado é o do arquivo (conferido por fora),
--      vigência obrigatória, rascunho vira publicado;
--   4. publicado não muda: nem pela RPC, nem por UPDATE/DELETE direto, nem
--      o PDF dele;
--   5. envio para todos os ativos: ativo cria, inativo e arquivado ficam de
--      fora, quem não tem CPF/nascimento é marcado (códigos), criança fica
--      com o responsável e adulto com o paciente, o código de acesso do
--      portal nasce, outra instituição não é tocada, repetir não duplica;
--   6. envio por lista: inativo entra quando escolhido, id de outra
--      instituição vira "não encontrado", pela especialidade, papel
--      forçado;
--   7. listar: contagens, busca, filtro de situação, recepção lê,
--      profissional não;
--   8. link: recepção copia, o token tem 43 letras e o hash confere, entra
--      na trilha; profissional não copia;
--   9. cancelar (só administração, com motivo) e pedir de novo;
--  10. prazo: vencido vira expirado de verdade (com trilha), link recusado,
--      renovar troca o link e reabre;
--  11. nova versão: a anterior fica substituída, os pedidos abertos dela
--      fecham, o assinado fica, e "quem assinou a anterior" recebe o novo;
--      não envia versão substituída nem rascunho;
--  12. situação do pedido: encerrado não reabre, dados de origem e pedido
--      não se apagam nem mudam;
--  13. trilha: UPDATE, DELETE e TRUNCATE barrados; a cadeia confere; com
--      o gatilho desligado de propósito, adulterar uma linha é achado;
--  14. tabelas fechadas para quem está logado (sem acesso direto);
--  15. administração de outra instituição não alcança nada.
-- ==========================================================

BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('a9000000-0000-4000-8000-000000000001', 'admin.esign@example.invalid'),
  ('a9000000-0000-4000-8000-000000000002', 'recep.esign@example.invalid'),
  ('a9000000-0000-4000-8000-000000000003', 'prof.esign@example.invalid'),
  ('a9000000-0000-4000-8000-000000000004', 'admin.outra.esign@example.invalid')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.clinics (id, name) VALUES
  ('c9000000-0000-4000-8000-000000000001', 'Clínica Validação Assinaturas'),
  ('c9000000-0000-4000-8000-000000000002', 'Outra Clínica Assinaturas');

INSERT INTO public.profiles (id, email, full_name, role, clinic_id, is_active, must_change_password, profession, disciplines)
VALUES
  ('a9000000-0000-4000-8000-000000000001', 'admin.esign@example.invalid', 'Admin Assinaturas', 'clinic_admin', 'c9000000-0000-4000-8000-000000000001', TRUE, FALSE, 'outro', ARRAY['psicologia']),
  ('a9000000-0000-4000-8000-000000000002', 'recep.esign@example.invalid', 'Recepção Assinaturas', 'receptionist', 'c9000000-0000-4000-8000-000000000001', TRUE, FALSE, 'outro', ARRAY[]::TEXT[]),
  ('a9000000-0000-4000-8000-000000000003', 'prof.esign@example.invalid', 'Profissional Assinaturas', 'therapist', 'c9000000-0000-4000-8000-000000000001', TRUE, FALSE, 'psicologo', ARRAY['psicologia']),
  ('a9000000-0000-4000-8000-000000000004', 'admin.outra.esign@example.invalid', 'Admin Outra', 'clinic_admin', 'c9000000-0000-4000-8000-000000000002', TRUE, FALSE, 'outro', ARRAY['psicologia'])
ON CONFLICT (id) DO UPDATE SET
  role = EXCLUDED.role, clinic_id = EXCLUDED.clinic_id, is_active = TRUE,
  must_change_password = FALSE, mfa_required = FALSE;

-- Pacientes (CPFs 529.982.247-25 e 111.444.777-35 são válidos de exemplo).
INSERT INTO public.patients (id, therapist_id, clinic_id, name, birth_date, cpf, responsavel_nome, responsavel_cpf, suspended_at, archived_at)
VALUES
  ('b9000000-0000-4000-8000-000000000001', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Adulto Com CPF',      DATE '1990-05-10', '52998224725', NULL, NULL, NULL, NULL),
  ('b9000000-0000-4000-8000-000000000002', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Adulto Sem CPF',      DATE '1985-03-03', NULL, NULL, NULL, NULL, NULL),
  ('b9000000-0000-4000-8000-000000000003', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Criança Completa',    (CURRENT_DATE - INTERVAL '8 years')::date, NULL, 'Mãe da Criança', '11144477735', NULL, NULL),
  ('b9000000-0000-4000-8000-000000000004', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Criança Sem CPF Resp', (CURRENT_DATE - INTERVAL '6 years')::date, NULL, 'Pai Sem CPF', NULL, NULL, NULL),
  ('b9000000-0000-4000-8000-000000000005', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Adulto Inativo',     DATE '1980-01-01', '52998224725', NULL, NULL, now(), NULL),
  ('b9000000-0000-4000-8000-000000000006', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Adulto Arquivado',    DATE '1975-02-02', '52998224725', NULL, NULL, NULL, now()),
  ('b9000000-0000-4000-8000-000000000007', 'a9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'Sem Nascimento',      NULL,              '52998224725', NULL, NULL, NULL, NULL),
  ('b9000000-0000-4000-8000-000000000008', 'a9000000-0000-4000-8000-000000000004', 'c9000000-0000-4000-8000-000000000002', 'Paciente de Outra',   DATE '1992-02-02', '52998224725', NULL, NULL, NULL, NULL);

-- Matrícula nasce com sessão: o gatilho de produção (set_enrollment_defaults) recusa INSERT sem
-- sessão. Uma sessão de serviço em nome do profissional basta; o banco de teste sem esse gatilho
-- ignora a linha. A sessão é limpa logo depois.
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000003","role":"service_role"}', TRUE);

INSERT INTO public.patient_enrollments (patient_id, clinic_id, discipline, status) VALUES
  ('b9000000-0000-4000-8000-000000000003', 'c9000000-0000-4000-8000-000000000001', 'psicologia', 'active'),
  ('b9000000-0000-4000-8000-000000000001', 'c9000000-0000-4000-8000-000000000001', 'nutricao', 'active');

SELECT set_config('request.jwt.claims', '', TRUE);

-- ---------- 14. nenhum acesso direto às tabelas ----------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);

DO $$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['esign_documents', 'esign_versions', 'esign_version_pdfs', 'esign_requests', 'esign_events'] LOOP
    BEGIN
      EXECUTE format('SELECT 1 FROM public.%I LIMIT 1', v_table);
      RAISE EXCEPTION 'cenario 14 falhou: % abriu para quem está logado', v_table;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END;
$$;

-- ---------- 1. rascunho ----------
DO $$
DECLARE
  v_out JSONB;
BEGIN
  v_out := public.esign_save_draft(jsonb_build_object(
    'category', 'politica',
    'title', 'Política de agendamentos, faltas e cancelamentos',
    'version_label', '01/2027',
    'description', 'Ciência e concordância com a política da clínica.',
    'signer_mode', 'by_age',
    'effective_from', '2027-01-11',
    'due_days', 14));
  IF (v_out ->> 'created')::boolean IS NOT TRUE OR (v_out ->> 'revision')::integer <> 0 THEN
    RAISE EXCEPTION 'cenario 1 falhou: rascunho voltou %', v_out;
  END IF;
  PERFORM set_config('esign.v1', v_out ->> 'version_id', TRUE);
  PERFORM set_config('esign.d1', v_out ->> 'document_id', TRUE);

  -- sem PDF não publica
  BEGIN
    PERFORM public.esign_publish_version((v_out ->> 'version_id')::uuid, 0);
    RAISE EXCEPTION 'cenario 1 falhou: publicou sem PDF';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  -- revisão velha
  BEGIN
    PERFORM public.esign_save_draft(jsonb_build_object('version_id', v_out ->> 'version_id', 'expected_revision', 7, 'title', 'Outro título'));
    RAISE EXCEPTION 'cenario 1 falhou: aceitou revisão velha';
  EXCEPTION WHEN serialization_failure THEN
    NULL;
  END;

  -- atualizar com a revisão certa sobe a revisão
  v_out := public.esign_save_draft(jsonb_build_object(
    'version_id', v_out ->> 'version_id', 'expected_revision', 0,
    'title', 'Política de agendamentos, faltas e cancelamentos da Clínica'));
  IF (v_out ->> 'revision')::integer <> 1 THEN
    RAISE EXCEPTION 'cenario 1 falhou: revisão depois de salvar é %', v_out ->> 'revision';
  END IF;

  -- outra versão com o mesmo rótulo no mesmo documento
  BEGIN
    PERFORM public.esign_save_draft(jsonb_build_object(
      'document_id', current_setting('esign.d1'), 'version_label', '01/2027'));
    RAISE EXCEPTION 'cenario 1 falhou: repetiu o rótulo da versão';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
END;
$$;

-- ---------- 2. PDF ----------
DO $$
DECLARE
  v_version UUID := current_setting('esign.v1')::uuid;
  v_pdf TEXT := encode(convert_to(
    E'%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n'
    || E'3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'UTF8'), 'base64');
  v_out JSONB;
BEGIN
  -- não é PDF
  BEGIN
    PERFORM public.esign_save_draft_pdf(v_version, 'politica.pdf',
      encode(convert_to(repeat('texto qualquer sem ser pdf. ', 20), 'UTF8'), 'base64'), 1);
    RAISE EXCEPTION 'cenario 2 falhou: aceitou arquivo que não é PDF';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  -- PDF cortado (sem %%EOF no fim)
  BEGIN
    PERFORM public.esign_save_draft_pdf(v_version, 'politica.pdf',
      encode(convert_to(E'%PDF-1.4\n' || repeat('conteudo de um pdf cortado. ', 12), 'UTF8'), 'base64'), 1);
    RAISE EXCEPTION 'cenario 2 falhou: aceitou PDF cortado';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  -- nome sem .pdf
  BEGIN
    PERFORM public.esign_save_draft_pdf(v_version, 'politica.docx', v_pdf, 1);
    RAISE EXCEPTION 'cenario 2 falhou: aceitou nome sem .pdf';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  -- base64 quebrado
  BEGIN
    PERFORM public.esign_save_draft_pdf(v_version, 'politica.pdf', '###não é base64###', 1);
    RAISE EXCEPTION 'cenario 2 falhou: aceitou base64 inválido';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  -- passa de 5 MB
  BEGIN
    PERFORM public.esign_save_draft_pdf(v_version, 'grande.pdf',
      encode(convert_to(E'%PDF-1.4\n' || repeat('x', 5300000) || E'\n%%EOF\n', 'UTF8'), 'base64'), 1);
    RAISE EXCEPTION 'cenario 2 falhou: aceitou PDF de mais de 5 MB';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;

  -- o certo entra (caminho com pasta é cortado)
  v_out := public.esign_save_draft_pdf(v_version, 'C:\Users\x\politica.pdf', v_pdf, 1);
  IF v_out ->> 'file_name' <> 'politica.pdf' OR (v_out ->> 'revision')::integer <> 2 THEN
    RAISE EXCEPTION 'cenario 2 falhou: PDF certo voltou %', v_out;
  END IF;
END;
$$;

-- ---------- 3. publicar ----------
DO $$
DECLARE
  v_version UUID := current_setting('esign.v1')::uuid;
  v_out JSONB;
BEGIN
  -- sem vigência não publica
  PERFORM public.esign_save_draft(jsonb_build_object('version_id', v_version, 'expected_revision', 2, 'effective_from', NULL));
  BEGIN
    PERFORM public.esign_publish_version(v_version, 3);
    RAISE EXCEPTION 'cenario 3 falhou: publicou sem vigência';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
  PERFORM public.esign_save_draft(jsonb_build_object('version_id', v_version, 'expected_revision', 3, 'effective_from', '2027-01-11'));

  v_out := public.esign_publish_version(v_version, 4);
  IF v_out ->> 'sha256' !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'cenario 3 falhou: hash inválido %', v_out;
  END IF;
  PERFORM set_config('esign.sha1', v_out ->> 'sha256', TRUE);
END;
$$;

-- ---------- 4. publicado não muda ----------
DO $$
DECLARE
  v_version UUID := current_setting('esign.v1')::uuid;
BEGIN
  BEGIN
    PERFORM public.esign_save_draft(jsonb_build_object('version_id', v_version, 'expected_revision', 5, 'title', 'Mudou depois de publicar'));
    RAISE EXCEPTION 'cenario 4 falhou: editou versão publicada';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
  BEGIN
    PERFORM public.esign_discard_draft(v_version);
    RAISE EXCEPTION 'cenario 4 falhou: descartou versão publicada';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
  BEGIN
    PERFORM public.esign_save_draft_pdf(v_version, 'outro.pdf',
      encode(convert_to(E'%PDF-1.4\n' || repeat('substituto. ', 20) || E'\n%%EOF\n', 'UTF8'), 'base64'), 5);
    RAISE EXCEPTION 'cenario 4 falhou: trocou o PDF da versão publicada';
  EXCEPTION WHEN invalid_parameter_value THEN
    NULL;
  END;
END;
$$;

RESET ROLE;

DO $$
DECLARE
  v_version UUID := current_setting('esign.v1')::uuid;
  v_sha TEXT;
BEGIN
  -- 3 (conferência por fora): o hash gravado é o SHA-256 do arquivo guardado
  SELECT encode(extensions.digest(p.content, 'sha256'), 'hex') INTO v_sha FROM public.esign_version_pdfs p WHERE p.version_id = v_version;
  IF v_sha IS DISTINCT FROM current_setting('esign.sha1')
     OR v_sha IS DISTINCT FROM (SELECT original_sha256 FROM public.esign_versions WHERE id = v_version) THEN
    RAISE EXCEPTION 'cenario 3 falhou: hash gravado % não é o do arquivo %', current_setting('esign.sha1'), v_sha;
  END IF;

  -- 4 (mesmo com acesso total, os gatilhos barram)
  BEGIN
    UPDATE public.esign_versions SET title = 'Adulterado' WHERE id = v_version;
    RAISE EXCEPTION 'cenario 4 falhou: UPDATE direto passou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.esign_versions SET original_sha256 = repeat('a', 64) WHERE id = v_version;
    RAISE EXCEPTION 'cenario 4 falhou: troca do hash passou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- publicar por fora da RPC: hash que não é o do PDF guardado é barrado,
  -- o hash certo passa (rascunho criado e limpo aqui mesmo, só para isso)
  DECLARE
    v_doc UUID;
    v_draft UUID;
    v_bytes BYTEA := convert_to(E'%PDF-1.4\n' || repeat('rascunho de conferencia. ', 10) || E'\n%%EOF\n', 'UTF8');
  BEGIN
    INSERT INTO public.esign_documents (clinic_id, category) VALUES ('c9000000-0000-4000-8000-000000000001', 'outro') RETURNING id INTO v_doc;
    INSERT INTO public.esign_versions (clinic_id, document_id, version_label, title, effective_from)
    VALUES ('c9000000-0000-4000-8000-000000000001', v_doc, 'conf', 'Rascunho de conferência', DATE '2027-01-11') RETURNING id INTO v_draft;
    INSERT INTO public.esign_version_pdfs (version_id, content, byte_size, file_name)
    VALUES (v_draft, v_bytes, octet_length(v_bytes), 'conf.pdf');
    BEGIN
      UPDATE public.esign_versions SET status = 'published', original_sha256 = repeat('b', 64), original_size = octet_length(v_bytes),
             original_name = 'conf.pdf', published_at = now() WHERE id = v_draft;
      RAISE EXCEPTION 'cenario 4 falhou: publicou com hash que não é do PDF';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
      UPDATE public.esign_versions SET status = 'published', original_sha256 = encode(extensions.digest(v_bytes, 'sha256'), 'hex'),
             original_size = octet_length(v_bytes) + 1, original_name = 'conf.pdf', published_at = now() WHERE id = v_draft;
      RAISE EXCEPTION 'cenario 4 falhou: publicou com tamanho diferente do PDF';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    UPDATE public.esign_versions SET status = 'published', original_sha256 = encode(extensions.digest(v_bytes, 'sha256'), 'hex'),
           original_size = octet_length(v_bytes), original_name = 'conf.pdf', published_at = now() WHERE id = v_draft;
    IF (SELECT status FROM public.esign_versions WHERE id = v_draft) <> 'published' THEN
      RAISE EXCEPTION 'cenario 4 falhou: o hash certo deveria publicar';
    END IF;
    -- desfaz só esta conferência (a versão publicada acima não sai por DELETE):
    -- o erro volta a sub-transação inteira e nada disso fica para os cenários seguintes
    RAISE EXCEPTION 'esign_cleanup';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'esign_cleanup' THEN RAISE; END IF;
  END;
  BEGIN
    DELETE FROM public.esign_versions WHERE id = v_version;
    RAISE EXCEPTION 'cenario 4 falhou: DELETE direto passou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.esign_version_pdfs SET content = content || '\x20'::bytea, byte_size = byte_size + 1 WHERE version_id = v_version;
    RAISE EXCEPTION 'cenario 4 falhou: UPDATE do PDF passou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.esign_version_pdfs WHERE version_id = v_version;
    RAISE EXCEPTION 'cenario 4 falhou: DELETE do PDF passou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);

-- ---------- 5. envio para todos os ativos ----------
DO $$
DECLARE
  v_version UUID := current_setting('esign.v1')::uuid;
  v_out JSONB;
  v_list JSONB;
  v_row JSONB;
BEGIN
  v_out := public.esign_dispatch(v_version, '{"mode":"all_active"}'::jsonb);
  IF (v_out ->> 'created')::integer <> 5
     OR (v_out ->> 'skipped_inactive')::integer <> 1
     OR (v_out ->> 'skipped_unavailable')::integer <> 1
     OR (v_out ->> 'skipped_existing')::integer <> 0 THEN
    RAISE EXCEPTION 'cenario 5 falhou: envio voltou %', v_out;
  END IF;

  -- repetir não duplica
  v_out := public.esign_dispatch(v_version, '{"mode":"all_active"}'::jsonb);
  IF (v_out ->> 'created')::integer <> 0 OR (v_out ->> 'skipped_existing')::integer <> 5 THEN
    RAISE EXCEPTION 'cenario 5 falhou: repetir duplicou %', v_out;
  END IF;

  v_list := public.esign_list_requests(jsonb_build_object('version_id', v_version));
  IF (v_list ->> 'total')::integer <> 5 OR (v_list -> 'counts' ->> 'pending')::integer <> 5 THEN
    RAISE EXCEPTION 'cenario 5 falhou: lista voltou %', v_list -> 'counts';
  END IF;

  -- quem assina: criança com o responsável, adulto com o paciente
  SELECT r INTO v_row FROM jsonb_array_elements(v_list -> 'rows') r WHERE r ->> 'patient_name' = 'Criança Completa';
  IF v_row ->> 'signer_role' <> 'guardian' OR v_row -> 'missing' <> '[]'::jsonb OR v_row ->> 'portal_state' <> 'ok' THEN
    RAISE EXCEPTION 'cenario 5 falhou: criança completa %', v_row;
  END IF;
  SELECT r INTO v_row FROM jsonb_array_elements(v_list -> 'rows') r WHERE r ->> 'patient_name' = 'Criança Sem CPF Resp';
  IF v_row ->> 'signer_role' <> 'guardian' OR v_row -> 'missing' <> '["responsavel_cpf"]'::jsonb THEN
    RAISE EXCEPTION 'cenario 5 falhou: criança sem CPF do responsável %', v_row;
  END IF;
  SELECT r INTO v_row FROM jsonb_array_elements(v_list -> 'rows') r WHERE r ->> 'patient_name' = 'Adulto Sem CPF';
  IF v_row ->> 'signer_role' <> 'patient' OR v_row -> 'missing' <> '["cpf_paciente"]'::jsonb THEN
    RAISE EXCEPTION 'cenario 5 falhou: adulto sem CPF %', v_row;
  END IF;
  SELECT r INTO v_row FROM jsonb_array_elements(v_list -> 'rows') r WHERE r ->> 'patient_name' = 'Sem Nascimento';
  IF v_row -> 'missing' <> '["data_nascimento"]'::jsonb OR v_row ->> 'portal_state' <> 'none' THEN
    RAISE EXCEPTION 'cenario 5 falhou: sem nascimento %', v_row;
  END IF;
  SELECT r INTO v_row FROM jsonb_array_elements(v_list -> 'rows') r WHERE r ->> 'patient_name' = 'Adulto Com CPF';
  IF v_row -> 'missing' <> '[]'::jsonb OR v_row -> 'disciplines' <> '["nutricao"]'::jsonb THEN
    RAISE EXCEPTION 'cenario 5 falhou: adulto com CPF %', v_row;
  END IF;
END;
$$;

-- ---------- 6. envio por lista, especialidade e papel forçado ----------
DO $$
DECLARE
  v_version UUID := current_setting('esign.v1')::uuid;
  v_out JSONB;
BEGIN
  -- o inativo entra quando é escolhido; o de outra instituição não existe para esta
  v_out := public.esign_dispatch(v_version, jsonb_build_object('mode', 'patients',
    'patient_ids', jsonb_build_array('b9000000-0000-4000-8000-000000000005', 'b9000000-0000-4000-8000-000000000008', 'b9000000-0000-4000-8000-000000000003')));
  IF (v_out ->> 'created')::integer <> 1 OR (v_out ->> 'skipped_existing')::integer <> 1 OR (v_out ->> 'not_found')::integer <> 1 THEN
    RAISE EXCEPTION 'cenario 6 falhou: envio por lista voltou %', v_out;
  END IF;

  -- especialidade: só a criança está matriculada em psicologia e já tem pedido
  v_out := public.esign_dispatch(v_version, '{"mode":"discipline","discipline":"psicologia"}'::jsonb);
  IF (v_out ->> 'created')::integer <> 0 OR (v_out ->> 'skipped_existing')::integer <> 1 THEN
    RAISE EXCEPTION 'cenario 6 falhou: por especialidade voltou %', v_out;
  END IF;

  -- papel forçado: adulto com responsável cadastrado assina pelo responsável
  PERFORM public.esign_cancel_request(
    (SELECT (r ->> 'request_id')::uuid FROM jsonb_array_elements(public.esign_list_requests('{"search":"Adulto Com CPF"}'::jsonb) -> 'rows') r LIMIT 1),
    'Reenvio com outro signatário');
  v_out := public.esign_dispatch(v_version, jsonb_build_object('mode', 'patients',
    'patient_ids', jsonb_build_array('b9000000-0000-4000-8000-000000000001')), '{"signer_role":"guardian"}'::jsonb);
  IF (v_out ->> 'created')::integer <> 1 THEN
    RAISE EXCEPTION 'cenario 6 falhou: reenvio voltou %', v_out;
  END IF;
  IF (SELECT r ->> 'signer_role' FROM jsonb_array_elements(public.esign_list_requests('{"search":"Adulto Com CPF","status":"pending"}'::jsonb) -> 'rows') r LIMIT 1) <> 'guardian'
     OR (SELECT r -> 'missing' FROM jsonb_array_elements(public.esign_list_requests('{"search":"Adulto Com CPF","status":"pending"}'::jsonb) -> 'rows') r LIMIT 1) <> '["responsavel_nome","responsavel_cpf"]'::jsonb THEN
    RAISE EXCEPTION 'cenario 6 falhou: papel forçado não valeu';
  END IF;

  -- escolha inválida
  BEGIN
    PERFORM public.esign_dispatch(v_version, '{"mode":"todos_os_planetas"}'::jsonb);
    RAISE EXCEPTION 'cenario 6 falhou: aceitou modo inválido';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_dispatch(v_version, '{"mode":"all_active"}'::jsonb, '{"due_on":"2020-01-01"}'::jsonb);
    RAISE EXCEPTION 'cenario 6 falhou: aceitou prazo no passado';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END;
$$;

-- ---------- 7. listar: busca, situação, quem pode ----------
DO $$
DECLARE
  v_version UUID := current_setting('esign.v1')::uuid;
  v_list JSONB;
BEGIN
  v_list := public.esign_list_requests(jsonb_build_object('version_id', v_version, 'search', 'criança', 'limit', 1));
  IF (v_list ->> 'total')::integer <> 2 OR jsonb_array_length(v_list -> 'rows') <> 1 THEN
    RAISE EXCEPTION 'cenario 7 falhou: busca por nome voltou %', v_list ->> 'total';
  END IF;
  v_list := public.esign_list_requests(jsonb_build_object('version_id', v_version, 'status', 'cancelled'));
  IF (v_list ->> 'total')::integer <> 1 THEN
    RAISE EXCEPTION 'cenario 7 falhou: filtro de situação voltou %', v_list ->> 'total';
  END IF;
  v_list := public.esign_list_requests(jsonb_build_object('version_id', v_version, 'discipline', 'psicologia'));
  IF (v_list ->> 'total')::integer <> 1 THEN
    RAISE EXCEPTION 'cenario 7 falhou: filtro de especialidade voltou %', v_list ->> 'total';
  END IF;
  BEGIN
    PERFORM public.esign_list_requests('{"status":"inventada"}'::jsonb);
    RAISE EXCEPTION 'cenario 7 falhou: aceitou situação inventada';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END;
$$;

-- recepção lê (publicadas) mas não mexe
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000002","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
DECLARE
  v_version UUID := current_setting('esign.v1')::uuid;
  v_request UUID;
  v_token TEXT;
BEGIN
  IF (public.esign_list_requests(jsonb_build_object('version_id', v_version)) ->> 'total')::integer < 5 THEN
    RAISE EXCEPTION 'cenario 7 falhou: recepção não leu a lista';
  END IF;
  IF jsonb_array_length(public.esign_list_versions()) <> 1 THEN
    RAISE EXCEPTION 'cenario 7 falhou: recepção deveria ver só as versões publicadas';
  END IF;

  -- 8. recepção copia o link
  SELECT (r ->> 'request_id')::uuid INTO v_request
    FROM jsonb_array_elements(public.esign_list_requests('{"search":"Criança Completa"}'::jsonb) -> 'rows') r LIMIT 1;
  v_token := public.esign_get_request_link(v_request);
  IF v_token !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'cenario 8 falhou: token com formato errado (%)', length(v_token);
  END IF;
  PERFORM set_config('esign.req_crianca', v_request::text, TRUE);
  PERFORM set_config('esign.token_crianca', v_token, TRUE);

  -- recepção não cria, não cancela, não renova, não publica, não confere cadeia
  BEGIN
    PERFORM public.esign_dispatch(v_version, '{"mode":"all_active"}'::jsonb);
    RAISE EXCEPTION 'cenario 7 falhou: recepção enviou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_cancel_request(v_request, 'motivo qualquer');
    RAISE EXCEPTION 'cenario 7 falhou: recepção cancelou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_renew_request(v_request);
    RAISE EXCEPTION 'cenario 7 falhou: recepção renovou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_save_draft('{"category":"politica","title":"Tentativa","version_label":"x"}'::jsonb);
    RAISE EXCEPTION 'cenario 7 falhou: recepção criou rascunho';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_read_original(v_version);
    RAISE EXCEPTION 'cenario 7 falhou: recepção baixou o original';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_verify_chain();
    RAISE EXCEPTION 'cenario 7 falhou: recepção conferiu a cadeia';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

-- profissional não entra
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000003","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
BEGIN
  BEGIN
    PERFORM public.esign_list_requests('{}'::jsonb);
    RAISE EXCEPTION 'cenario 7 falhou: profissional listou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_get_request_link(current_setting('esign.req_crianca')::uuid);
    RAISE EXCEPTION 'cenario 8 falhou: profissional copiou o link';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_list_versions();
    RAISE EXCEPTION 'cenario 7 falhou: profissional listou versões';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

-- outra instituição não alcança nada
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000004","role":"authenticated","aal":"aal2"}', TRUE);
DO $$
BEGIN
  IF (public.esign_list_requests('{}'::jsonb) ->> 'total')::integer <> 0
     OR jsonb_array_length(public.esign_list_versions()) <> 0 THEN
    RAISE EXCEPTION 'cenario 15 falhou: administração de outra instituição enxergou dados';
  END IF;
  BEGIN
    PERFORM public.esign_get_request_link(current_setting('esign.req_crianca')::uuid);
    RAISE EXCEPTION 'cenario 15 falhou: copiou link de outra instituição';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_dispatch(current_setting('esign.v1')::uuid, '{"mode":"all_active"}'::jsonb);
    RAISE EXCEPTION 'cenario 15 falhou: enviou versão de outra instituição';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_cancel_request(current_setting('esign.req_crianca')::uuid, 'tentativa indevida');
    RAISE EXCEPTION 'cenario 15 falhou: cancelou pedido de outra instituição';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);

-- ---------- 9. cancelar e pedir de novo ----------
DO $$
DECLARE
  v_version UUID := current_setting('esign.v1')::uuid;
  v_request UUID;
  v_out JSONB;
BEGIN
  SELECT (r ->> 'request_id')::uuid INTO v_request
    FROM jsonb_array_elements(public.esign_list_requests('{"search":"Sem Nascimento"}'::jsonb) -> 'rows') r LIMIT 1;

  BEGIN
    PERFORM public.esign_cancel_request(v_request, '  ');
    RAISE EXCEPTION 'cenario 9 falhou: cancelou sem motivo';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  PERFORM public.esign_cancel_request(v_request, 'Cadastro será corrigido antes');
  BEGIN
    PERFORM public.esign_get_request_link(v_request);
    RAISE EXCEPTION 'cenario 9 falhou: copiou link de pedido cancelado';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.esign_cancel_request(v_request, 'de novo');
    RAISE EXCEPTION 'cenario 9 falhou: cancelou duas vezes';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  v_out := public.esign_dispatch(v_version, jsonb_build_object('mode', 'patients',
    'patient_ids', jsonb_build_array('b9000000-0000-4000-8000-000000000007')));
  IF (v_out ->> 'created')::integer <> 1 THEN
    RAISE EXCEPTION 'cenario 9 falhou: pedir de novo voltou %', v_out;
  END IF;
END;
$$;

-- ---------- 10. prazo: expirar e renovar ----------
RESET ROLE;
UPDATE public.esign_requests SET due_at = now() - INTERVAL '1 hour'
 WHERE id = current_setting('esign.req_crianca')::uuid;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);

DO $$
DECLARE
  v_request UUID := current_setting('esign.req_crianca')::uuid;
  v_list JSONB;
  v_token TEXT;
BEGIN
  v_list := public.esign_list_requests('{"search":"Criança Completa"}'::jsonb);
  IF (v_list -> 'rows' -> 0 ->> 'status') <> 'expired' THEN
    RAISE EXCEPTION 'cenario 10 falhou: pedido vencido segue %', v_list -> 'rows' -> 0 ->> 'status';
  END IF;
  BEGIN
    PERFORM public.esign_get_request_link(v_request);
    RAISE EXCEPTION 'cenario 10 falhou: copiou link de pedido vencido';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  PERFORM public.esign_renew_request(v_request, (CURRENT_DATE + 10));
  v_token := public.esign_get_request_link(v_request);
  IF v_token = current_setting('esign.token_crianca') THEN
    RAISE EXCEPTION 'cenario 10 falhou: renovar manteve o mesmo link';
  END IF;
  v_list := public.esign_list_requests('{"search":"Criança Completa"}'::jsonb);
  IF (v_list -> 'rows' -> 0 ->> 'status') <> 'pending' THEN
    RAISE EXCEPTION 'cenario 10 falhou: renovado segue %', v_list -> 'rows' -> 0 ->> 'status';
  END IF;
  PERFORM set_config('esign.token_crianca2', v_token, TRUE);
END;
$$;

-- ---------- 11. nova versão: substitui, fecha o aberto, preserva o assinado ----------
RESET ROLE;
-- simula (só aqui) um pedido assinado, que a parte 2 faz pelo portal
UPDATE public.esign_requests
   SET status = 'signed', signed_at = now()
 WHERE id = (SELECT id FROM public.esign_requests
              WHERE patient_id = 'b9000000-0000-4000-8000-000000000001' AND status = 'pending' LIMIT 1);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);

DO $$
DECLARE
  v_v1 UUID := current_setting('esign.v1')::uuid;
  v_out JSONB;
  v_v2 UUID;
  v_pdf TEXT := encode(convert_to(E'%PDF-1.4\n' || repeat('versao dois do termo. ', 12) || E'\n%%EOF\n', 'UTF8'), 'base64');
  v_signed INTEGER;
BEGIN
  v_out := public.esign_save_draft(jsonb_build_object('document_id', current_setting('esign.d1'), 'version_label', '02/2027', 'effective_from', '2027-03-01'));
  v_v2 := (v_out ->> 'version_id')::uuid;
  IF NOT (v_out ->> 'created')::boolean THEN
    RAISE EXCEPTION 'cenario 11 falhou: nova versão não nasceu';
  END IF;
  -- herdou título, declarações e quem assina da versão anterior
  IF (SELECT r ->> 'title' FROM jsonb_array_elements(public.esign_list_versions()) r WHERE r ->> 'version_id' = v_v2::text)
     <> 'Política de agendamentos, faltas e cancelamentos da Clínica' THEN
    RAISE EXCEPTION 'cenario 11 falhou: nova versão não herdou o título';
  END IF;
  PERFORM public.esign_save_draft_pdf(v_v2, 'politica-v2.pdf', v_pdf, 0);

  -- rascunho não se envia
  BEGIN
    PERFORM public.esign_dispatch(v_v2, '{"mode":"all_active"}'::jsonb);
    RAISE EXCEPTION 'cenario 11 falhou: enviou rascunho';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  v_out := public.esign_publish_version(v_v2, 1);
  IF (v_out ->> 'requests_closed')::integer < 4 THEN
    RAISE EXCEPTION 'cenario 11 falhou: pedidos abertos da v1 fechados = %', v_out ->> 'requests_closed';
  END IF;
  PERFORM set_config('esign.v2', v_v2::text, TRUE);

  -- v1 substituída: não se envia mais, mas o assinado fica assinado
  BEGIN
    PERFORM public.esign_dispatch(v_v1, '{"mode":"all_active"}'::jsonb);
    RAISE EXCEPTION 'cenario 11 falhou: enviou versão substituída';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  SELECT (r -> 'counts' ->> 'signed')::integer INTO v_signed
    FROM jsonb_array_elements(public.esign_list_versions()) r WHERE r ->> 'version_id' = v_v1::text;
  IF v_signed <> 1 THEN
    RAISE EXCEPTION 'cenario 11 falhou: assinados da v1 = %', v_signed;
  END IF;
  IF (SELECT r ->> 'superseded_by' FROM jsonb_array_elements(public.esign_list_versions()) r WHERE r ->> 'version_id' = v_v1::text) <> v_v2::text THEN
    RAISE EXCEPTION 'cenario 11 falhou: v1 não aponta para a v2';
  END IF;

  -- só quem assinou a anterior recebe a nova
  v_out := public.esign_dispatch(v_v2, jsonb_build_object('mode', 'signed_version', 'version_id', v_v1));
  IF (v_out ->> 'created')::integer <> 1 THEN
    RAISE EXCEPTION 'cenario 11 falhou: envio a quem assinou a anterior voltou %', v_out;
  END IF;
  -- o link do pedido da v1 fechada não se copia mais
  BEGIN
    PERFORM public.esign_get_request_link(current_setting('esign.req_crianca')::uuid);
    RAISE EXCEPTION 'cenario 11 falhou: copiou link de pedido substituído';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END;
$$;

RESET ROLE;

-- ---------- 12. pedido: origem e situação ----------
DO $$
DECLARE
  v_closed UUID;
  v_open UUID;
BEGIN
  SELECT id INTO v_closed FROM public.esign_requests WHERE status = 'signed' LIMIT 1;
  SELECT id INTO v_open FROM public.esign_requests WHERE status = 'pending' LIMIT 1;

  BEGIN
    UPDATE public.esign_requests SET status = 'pending', signed_at = NULL WHERE id = v_closed;
    RAISE EXCEPTION 'cenario 12 falhou: reabriu pedido assinado';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- pedido encerrado não muda nada, nem o prazo
  BEGIN
    UPDATE public.esign_requests SET due_at = now() + INTERVAL '30 days' WHERE id = v_closed;
    RAISE EXCEPTION 'cenario 12 falhou: mexeu no prazo de pedido assinado';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.esign_requests SET patient_id = 'b9000000-0000-4000-8000-000000000002' WHERE id = v_open;
    RAISE EXCEPTION 'cenario 12 falhou: trocou o paciente do pedido';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.esign_requests SET signer_role = 'patient' WHERE id = v_open AND signer_role = 'guardian';
    IF FOUND THEN RAISE EXCEPTION 'cenario 12 falhou: trocou o papel de quem assina'; END IF;
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.esign_requests WHERE id = v_open;
    RAISE EXCEPTION 'cenario 12 falhou: apagou pedido';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.esign_requests SET status = 'signed' WHERE id = v_open;
    RAISE EXCEPTION 'cenario 12 falhou: assinou sem signed_at (CHECK)';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;

-- ---------- 13. trilha ----------
DO $$
DECLARE
  v_n BIGINT;
  v_out JSONB;
  v_victim BIGINT;
  v_clinic UUID := 'c9000000-0000-4000-8000-000000000001';
BEGIN
  SELECT count(*) INTO v_n FROM public.esign_events WHERE clinic_id = v_clinic;
  IF v_n < 20 THEN
    RAISE EXCEPTION 'cenario 13 falhou: poucos eventos (%)', v_n;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.esign_events WHERE clinic_id = v_clinic AND kind = 'link_copiado')
     OR NOT EXISTS (SELECT 1 FROM public.esign_events WHERE clinic_id = v_clinic AND kind = 'pedido_expirado')
     OR NOT EXISTS (SELECT 1 FROM public.esign_events WHERE clinic_id = v_clinic AND kind = 'versao_substituida')
     OR NOT EXISTS (SELECT 1 FROM public.esign_events WHERE clinic_id = v_clinic AND kind = 'pedido_cancelado')
     OR NOT EXISTS (SELECT 1 FROM public.esign_events WHERE clinic_id = v_clinic AND kind = 'pedido_renovado') THEN
    RAISE EXCEPTION 'cenario 13 falhou: faltam eventos esperados na trilha';
  END IF;
  -- a trilha não leva dado pessoal: nenhum details tem nome nem CPF
  IF EXISTS (SELECT 1 FROM public.esign_events WHERE details::text ~* '(Criança|Adulto|Mãe|52998224725|11144477735)') THEN
    RAISE EXCEPTION 'cenario 13 falhou: dado pessoal na trilha';
  END IF;

  BEGIN
    UPDATE public.esign_events SET kind = 'link_copiado' WHERE clinic_id = v_clinic AND seq = 1;
    RAISE EXCEPTION 'cenario 13 falhou: UPDATE na trilha passou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM public.esign_events WHERE clinic_id = v_clinic AND seq = 1;
    RAISE EXCEPTION 'cenario 13 falhou: DELETE na trilha passou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    TRUNCATE public.esign_events;
    RAISE EXCEPTION 'cenario 13 falhou: TRUNCATE na trilha passou';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- cadeia confere
  PERFORM set_config('request.jwt.claims', '{"sub":"a9000000-0000-4000-8000-000000000001","role":"authenticated","aal":"aal2"}', TRUE);
  v_out := public.esign_verify_chain();
  -- (verify_chain pede papel authenticated só pela regra de quem pode; aqui
  --  o dono do banco chama direto e a regra lê o auth.uid() do claim acima)
  IF (v_out ->> 'ok')::boolean IS NOT TRUE OR (v_out ->> 'events')::bigint <> v_n THEN
    RAISE EXCEPTION 'cenario 13 falhou: cadeia não confere %', v_out;
  END IF;

  -- adulteração de propósito (gatilho desligado só aqui): a cadeia acusa a linha
  SELECT seq INTO v_victim FROM public.esign_events WHERE clinic_id = v_clinic AND seq > 3 ORDER BY seq LIMIT 1;
  ALTER TABLE public.esign_events DISABLE TRIGGER trg_esign_guard_events_row;
  UPDATE public.esign_events SET details = details || '{"adulterado":true}'::jsonb WHERE clinic_id = v_clinic AND seq = v_victim;
  ALTER TABLE public.esign_events ENABLE TRIGGER trg_esign_guard_events_row;
  v_out := public.esign_verify_chain();
  IF (v_out ->> 'ok')::boolean IS NOT FALSE OR (v_out ->> 'first_broken_seq')::bigint <> v_victim THEN
    RAISE EXCEPTION 'cenario 13 falhou: adulteração não foi achada %', v_out;
  END IF;
END;
$$;

ROLLBACK;
