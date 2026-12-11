-- ============================================================
-- Documentos e assinaturas eletrônicas — parte 2 (11/12/2026)
--
-- Continua 20261210b_assinaturas_parte1.sql (que precisa estar aplicada) e
-- entrega o lado de quem assina, SEM tela ainda:
--   * esign_signatures  — a assinatura (uma por pedido, nunca muda): quem
--     assinou (nome digitado, CPF e nome do cadastro, vínculo declarado),
--     a imagem desenhada, as duas concordâncias, a hora do SERVIDOR (UTC)
--     e o aparelho/IP, tudo que é pessoal CIFRADO;
--   * esign_final_files — o PDF final (original + folha de formalização) e
--     o relatório de evidências; tamanho e SHA-256 saem do BANCO (gatilho),
--     nunca de quem mandou os bytes; não muda nem sai;
--   * esign_responses   — recusa e dúvida (motivo curto e opcional, cifrado);
--   * RPCs do portal, SÓ para service_role (a Edge Function esign-portal):
--     abrir o pedido pelo token, ler o original, conferir a identidade,
--     assinar, recusar/duvidar e guardar/ler o PDF final;
--   * RPCs da administração: baixar o PDF final e as evidências, ler
--     recusas/dúvidas, liberar um pedido travado.
--
-- Decisões (conversa de 10/12/2026): 2B (na hora de assinar a pessoa digita
-- de novo o código de acesso da Área do Paciente + o CPF de quem assina,
-- conferidos AQUI, no servidor); 3A (quem assina é o responsável cadastrado
-- ou o próprio paciente; o pedido já nasce com o papel certo); sem e-mail.
--
-- Decisões de desenho que NÃO são óbvias:
--   * Ponto fraco conhecido da 2B (a levar ao jurídico): quem lê o código
--     de acesso na clínica poderia assinar no lugar de alguém que tenha
--     CPF conhecido. A defesa é a trilha (quem gerou/copiou/viu o link, IP,
--     aparelho), 5 erros travam o pedido e o PDF final descreve o método
--     (method_version).
--   * O original (PDF da versão) é o MESMO para todos os destinatários,
--     então não leva dado pessoal: ler o original só pede o token do link.
--     O que é pessoal (nome, CPF mascarado, assinatura) só aparece depois de
--     o código + CPF baterem.
--   * Erro de identidade nunca diz qual campo errou. Cinco erros seguidos
--     travam o pedido (locked_at) até a administração liberar. Depois de
--     assinado o pedido não aceita mais UPDATE (gatilho da parte 1), então
--     o contador só existe ANTES de assinar; baixar a cópia assinada é
--     limitado por taxa na Edge Function.
--   * O PDF final é feito na Edge Function (pdf-lib) e guardado depois de
--     o pedido já estar assinado: a assinatura vale por si e o PDF pode ser
--     refeito (pedido assinado sem PDF final = "gerando", nunca perdido).
--     Quem guardou primeiro vence; as próximas leituras devolvem o guardado.
--   * Coluna nova nas tabelas abaixo: revisar os gatilhos de acréscimo.
--   * Sem FK para patients nas tabelas novas (o paciente chega pelo
--     pedido, que já está em KEPT_ON_PURPOSE da exclusão de paciente).
--
-- Reverter (antes de haver dado): DROP TABLE esign_responses,
-- esign_final_files, esign_signatures e DROP FUNCTION das funções
-- esign_portal_*, esign_read_final, esign_release_request,
-- esign_read_responses; voltar o CHECK de tipos de evento da parte 1.
-- ============================================================

DO $esign2_requires$
DECLARE
  v_name TEXT;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'public.esign_requests', 'public.esign_events', 'public.esign_versions',
    'public.esign_version_pdfs', 'public.clinics', 'public.patients',
    'public.patient_portal_access'
  ] LOOP
    IF to_regclass(v_name) IS NULL THEN
      RAISE EXCEPTION 'Esta migration exige %: aplique 20261210b_assinaturas_parte1.sql primeiro.', v_name;
    END IF;
  END LOOP;
  FOREACH v_name IN ARRAY ARRAY[
    'public.esign_log_event(uuid,text,text,uuid,uuid,uuid,uuid,uuid,jsonb)',
    'public.esign_require(boolean)',
    'public.esign_signer_missing(uuid,text)',
    'public.esign_cpf_valid(text)',
    'public.esign_clean_text(text,integer)',
    'public.get_clinical_encryption_key()',
    'extensions.digest(bytea,text)',
    'extensions.pgp_sym_encrypt(text,text)',
    'extensions.pgp_sym_decrypt(bytea,text)',
    'extensions.pgp_sym_encrypt_bytea(bytea,text)',
    'extensions.pgp_sym_decrypt_bytea(bytea,text)'
  ] LOOP
    IF to_regprocedure(v_name) IS NULL THEN
      RAISE EXCEPTION 'Esta migration exige a função %: aplique as anteriores primeiro.', v_name;
    END IF;
  END LOOP;
END;
$esign2_requires$;

-- ----------------------------------------------------------
-- 1. Tipos de evento da trilha: acrescenta os do PDF final
--    (a lista inteira, como na parte 1; mudou um, muda o outro:
--    ESIGN_EVENT_LABELS em frontend/src/utils/esign.js)
-- ----------------------------------------------------------
ALTER TABLE public.esign_events DROP CONSTRAINT IF EXISTS esign_events_kind_check;
ALTER TABLE public.esign_events ADD CONSTRAINT esign_events_kind_check CHECK (kind IN (
  'documento_criado', 'versao_criada', 'rascunho_descartado',
  'versao_publicada', 'versao_substituida', 'original_baixado',
  'pedido_criado', 'pedido_cancelado', 'pedido_renovado', 'pedido_expirado',
  'link_copiado',
  'documento_visualizado', 'assinatura_tentada', 'autenticacao_ok',
  'autenticacao_falhou', 'concordancia_registrada', 'assinatura_concluida',
  'recusa_registrada', 'duvida_registrada', 'pedido_travado', 'pedido_liberado',
  -- parte 2: PDF final e evidências
  'pdf_final_gerado', 'pdf_final_baixado', 'evidencias_baixadas'
));

-- ----------------------------------------------------------
-- 2. Ajudantes puros
-- ----------------------------------------------------------

-- Só os dígitos (CPF digitado com ou sem pontos).
CREATE OR REPLACE FUNCTION public.esign_digits(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $esign_digits$
  SELECT regexp_replace(COALESCE(p_text, ''), '\D', '', 'g');
$esign_digits$;

-- Código de acesso para comparar: sem hífen nem espaço, em maiúsculas
-- ("k7m-2pq" e "K7M2PQ" são o mesmo código).
CREATE OR REPLACE FUNCTION public.esign_code_key(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $esign_code_key$
  SELECT upper(regexp_replace(COALESCE(p_text, ''), '[^A-Za-z0-9]', '', 'g'));
$esign_code_key$;

-- ----------------------------------------------------------
-- 3. Tabelas
-- ----------------------------------------------------------

-- A assinatura. Uma por pedido; o pedido assinado nunca volta atrás.
CREATE TABLE IF NOT EXISTS public.esign_signatures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES public.esign_requests(id) ON DELETE RESTRICT,
  clinic_id UUID NOT NULL REFERENCES public.clinics(id) ON DELETE RESTRICT,
  version_id UUID NOT NULL REFERENCES public.esign_versions(id) ON DELETE RESTRICT,
  signer_role TEXT NOT NULL,
  -- Vínculo DECLARADO por quem assina (o sistema não o confirma).
  declared_relation TEXT NOT NULL,
  -- Tudo que identifica a pessoa fica cifrado (chave do Vault).
  signer_name_encrypted BYTEA NOT NULL,
  registered_name_encrypted BYTEA NOT NULL,
  signer_cpf_encrypted BYTEA NOT NULL,
  signature_png_encrypted BYTEA NOT NULL,
  signature_sha256 TEXT NOT NULL,
  client_encrypted BYTEA,
  -- Cópia do SHA-256 do original que a pessoa leu e concordou.
  original_sha256 TEXT NOT NULL,
  agreed_read BOOLEAN NOT NULL,
  agreed_means BOOLEAN NOT NULL,
  method_version SMALLINT NOT NULL,
  idempotency_key UUID NOT NULL,
  signed_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),

  CONSTRAINT esign_signatures_request_key UNIQUE (request_id),
  CONSTRAINT esign_signatures_role_check CHECK (signer_role IN ('patient', 'guardian')),
  CONSTRAINT esign_signatures_relation_check CHECK (
    declared_relation IN ('proprio_paciente', 'mae', 'pai', 'tutor_legal', 'curador', 'outro_responsavel_legal')
  ),
  CONSTRAINT esign_signatures_pair_check CHECK (
    (signer_role = 'patient' AND declared_relation = 'proprio_paciente')
    OR (signer_role = 'guardian' AND declared_relation <> 'proprio_paciente')
  ),
  CONSTRAINT esign_signatures_hashes_check CHECK (
    signature_sha256 ~ '^[0-9a-f]{64}$' AND original_sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT esign_signatures_agreed_check CHECK (agreed_read IS TRUE AND agreed_means IS TRUE),
  CONSTRAINT esign_signatures_method_check CHECK (method_version >= 1)
);

-- O PDF final e o relatório de evidências. Tamanho e hash vêm do gatilho.
CREATE TABLE IF NOT EXISTS public.esign_final_files (
  request_id UUID PRIMARY KEY REFERENCES public.esign_requests(id) ON DELETE RESTRICT,
  clinic_id UUID NOT NULL REFERENCES public.clinics(id) ON DELETE RESTRICT,
  final_pdf BYTEA NOT NULL,
  final_size INTEGER NOT NULL,
  final_sha256 TEXT NOT NULL,
  evidence_pdf BYTEA NOT NULL,
  evidence_size INTEGER NOT NULL,
  evidence_sha256 TEXT NOT NULL,
  -- false = o original não pôde ser incorporado (PDF protegido/ilegível) e o
  -- final traz só a folha de formalização com o hash do original.
  original_embedded BOOLEAN NOT NULL DEFAULT TRUE,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),

  CONSTRAINT esign_final_files_final_check CHECK (
    final_size BETWEEN 100 AND 10485760
    AND substring(final_pdf FROM 1 FOR 5) = '\x255044462d'::bytea
    AND final_sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT esign_final_files_evidence_check CHECK (
    evidence_size BETWEEN 100 AND 10485760
    AND substring(evidence_pdf FROM 1 FOR 5) = '\x255044462d'::bytea
    AND evidence_sha256 ~ '^[0-9a-f]{64}$'
  )
);

-- Recusa e dúvida de quem recebeu o link.
CREATE TABLE IF NOT EXISTS public.esign_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES public.esign_requests(id) ON DELETE RESTRICT,
  clinic_id UUID NOT NULL REFERENCES public.clinics(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL,
  reason_encrypted BYTEA,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),

  CONSTRAINT esign_responses_kind_check CHECK (kind IN ('refusal', 'doubt'))
);

CREATE INDEX IF NOT EXISTS idx_esign_responses_request
  ON public.esign_responses (request_id, created_at);

DO $esign2_lock_tables$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['esign_signatures', 'esign_final_files', 'esign_responses'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', v_table);
  END LOOP;
END;
$esign2_lock_tables$;

-- ----------------------------------------------------------
-- 4. Gatilhos: só acréscimo; o PDF final tem tamanho e hash do banco
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.esign_guard_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $esign_guard_append_only$
BEGIN
  RAISE EXCEPTION 'Este registro de assinatura só recebe novas linhas: não se altera nem se apaga.' USING ERRCODE = '42501';
END;
$esign_guard_append_only$;

DO $esign2_guards$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['esign_signatures', 'esign_final_files', 'esign_responses'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_append_only ON public.%I', v_table, v_table);
    EXECUTE format(
      'CREATE TRIGGER trg_%s_append_only BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.esign_guard_append_only()',
      v_table, v_table);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_truncate ON public.%I', v_table, v_table);
    EXECUTE format(
      'CREATE TRIGGER trg_%s_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.esign_guard_append_only()',
      v_table, v_table);
  END LOOP;
END;
$esign2_guards$;

-- Tamanho e SHA-256 dos dois PDFs são calculados AQUI, sobre os bytes que
-- chegaram: o que a Edge Function disser não vale.
CREATE OR REPLACE FUNCTION public.esign_final_files_fill()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $esign_final_files_fill$
BEGIN
  NEW.final_size := octet_length(NEW.final_pdf);
  NEW.final_sha256 := encode(extensions.digest(NEW.final_pdf, 'sha256'), 'hex');
  NEW.evidence_size := octet_length(NEW.evidence_pdf);
  NEW.evidence_sha256 := encode(extensions.digest(NEW.evidence_pdf, 'sha256'), 'hex');
  RETURN NEW;
END;
$esign_final_files_fill$;

DROP TRIGGER IF EXISTS trg_esign_final_files_fill ON public.esign_final_files;
CREATE TRIGGER trg_esign_final_files_fill
  BEFORE INSERT ON public.esign_final_files
  FOR EACH ROW EXECUTE FUNCTION public.esign_final_files_fill();

-- ----------------------------------------------------------
-- 5. Portal: estado do pedido e conferência de identidade (internas)
-- ----------------------------------------------------------

-- Situação do pedido para quem chegou pelo link. Passou do prazo vira
-- "expirado" de verdade (com trilha). Trava a linha do pedido até o fim da
-- transação: duas chamadas ao mesmo tempo andam uma de cada vez.
-- Devolve: not_found, signed, refused, cancelled, superseded, expired,
-- not_yet (ainda não liberado), locked (5 erros) ou open.
CREATE OR REPLACE FUNCTION public.esign_portal_gate(p_request_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_gate$
DECLARE
  v_req public.esign_requests;
  v_doc UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  SELECT r.* INTO v_req
    FROM public.esign_requests r
   WHERE r.id = p_request_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_req.status IN ('signed', 'refused', 'cancelled', 'superseded', 'expired') THEN
    RETURN v_req.status;
  END IF;
  IF v_req.due_at IS NOT NULL AND v_req.due_at <= v_now THEN
    UPDATE public.esign_requests r
       SET status = 'expired', updated_at = v_now
     WHERE r.id = v_req.id;
    SELECT v.document_id INTO v_doc FROM public.esign_versions v WHERE v.id = v_req.version_id;
    PERFORM public.esign_log_event(v_req.clinic_id, 'pedido_expirado', 'system', NULL,
      v_doc, v_req.version_id, v_req.id, v_req.patient_id,
      jsonb_build_object('due_at', v_req.due_at));
    RETURN 'expired';
  END IF;
  IF v_req.available_at > v_now THEN
    RETURN 'not_yet';
  END IF;
  IF v_req.locked_at IS NOT NULL THEN
    RETURN 'locked';
  END IF;
  RETURN 'open';
END;
$esign_portal_gate$;

-- Confere código de acesso + CPF de quem assina contra o CADASTRO. Os dois
-- são comparados sempre (sem curto-circuito) e a resposta nunca diz qual
-- errou. p_count = true (pedido ainda aberto): cada erro conta, o quinto
-- trava o pedido. p_count = false (já assinado): só registra o erro na
-- trilha; quem limita é a taxa da Edge Function.
-- Devolve {status: ok | failed | locked | unavailable | not_found, attempts_left}.
CREATE OR REPLACE FUNCTION public.esign_portal_check_signer(
  p_request_id UUID, p_code TEXT, p_cpf TEXT, p_count BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_check_signer$
DECLARE
  c_max_attempts CONSTANT INTEGER := 5;
  v_req public.esign_requests;
  v_doc UUID;
  v_code TEXT;
  v_active BOOLEAN;
  v_cpf TEXT;
  v_archived TIMESTAMPTZ;
  v_ok_code BOOLEAN;
  v_ok_cpf BOOLEAN;
  v_attempts INTEGER;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  SELECT r.* INTO v_req
    FROM public.esign_requests r
   WHERE r.id = p_request_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  IF p_count AND v_req.locked_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'locked', 'attempts_left', 0);
  END IF;

  SELECT a.access_code, a.is_active,
         CASE v_req.signer_role WHEN 'guardian' THEN pt.responsavel_cpf ELSE pt.cpf END,
         pt.archived_at
    INTO v_code, v_active, v_cpf, v_archived
    FROM public.patients pt
    LEFT JOIN public.patient_portal_access a ON a.patient_id = pt.id
   WHERE pt.id = v_req.patient_id;
  IF NOT FOUND OR v_archived IS NOT NULL OR v_code IS NULL OR v_active IS NOT TRUE
     OR NOT public.esign_cpf_valid(v_cpf) THEN
    -- Sem código ativo ou sem CPF no cadastro ninguém consegue assinar:
    -- a clínica precisa acertar o cadastro. Não conta como tentativa.
    RETURN jsonb_build_object('status', 'unavailable');
  END IF;

  v_ok_code := public.esign_code_key(p_code) = public.esign_code_key(v_code);
  v_ok_cpf := public.esign_digits(p_cpf) = public.esign_digits(v_cpf);

  SELECT v.document_id INTO v_doc FROM public.esign_versions v WHERE v.id = v_req.version_id;

  IF v_ok_code AND v_ok_cpf THEN
    IF p_count AND v_req.failed_attempts > 0 THEN
      UPDATE public.esign_requests r
         SET failed_attempts = 0, updated_at = v_now
       WHERE r.id = v_req.id;
    END IF;
    PERFORM public.esign_log_event(v_req.clinic_id, 'autenticacao_ok', 'patient', NULL,
      v_doc, v_req.version_id, v_req.id, v_req.patient_id, '{}'::jsonb);
    RETURN jsonb_build_object('status', 'ok');
  END IF;

  IF NOT p_count THEN
    PERFORM public.esign_log_event(v_req.clinic_id, 'autenticacao_falhou', 'patient', NULL,
      v_doc, v_req.version_id, v_req.id, v_req.patient_id, '{}'::jsonb);
    RETURN jsonb_build_object('status', 'failed');
  END IF;

  v_attempts := LEAST(v_req.failed_attempts + 1, 100);
  UPDATE public.esign_requests r
     SET failed_attempts = v_attempts,
         locked_at = CASE WHEN v_attempts >= c_max_attempts THEN v_now ELSE NULL END,
         updated_at = v_now
   WHERE r.id = v_req.id;
  PERFORM public.esign_log_event(v_req.clinic_id, 'autenticacao_falhou', 'patient', NULL,
    v_doc, v_req.version_id, v_req.id, v_req.patient_id,
    jsonb_build_object('attempt', v_attempts));
  IF v_attempts >= c_max_attempts THEN
    PERFORM public.esign_log_event(v_req.clinic_id, 'pedido_travado', 'system', NULL,
      v_doc, v_req.version_id, v_req.id, v_req.patient_id,
      jsonb_build_object('attempts', v_attempts));
    RETURN jsonb_build_object('status', 'locked', 'attempts_left', 0);
  END IF;
  RETURN jsonb_build_object('status', 'failed', 'attempts_left', c_max_attempts - v_attempts);
END;
$esign_portal_check_signer$;

-- ----------------------------------------------------------
-- 6. Portal: o que a Edge Function esign-portal chama (service_role)
-- ----------------------------------------------------------

-- Abre o pedido pelo SHA-256 do token. Sem login: devolve só o que é do
-- documento e o primeiro nome do paciente. Registra a primeira visualização
-- (e no máximo uma por hora depois, para a trilha não virar um rolo de
-- recarregamentos).
CREATE OR REPLACE FUNCTION public.esign_portal_open(p_token_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_open$
DECLARE
  v_req public.esign_requests;
  v_ver RECORD;
  v_clinic RECORD;
  v_first TEXT;
  v_gate TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_missing TEXT[];
  v_blocked TEXT[] := ARRAY[]::TEXT[];
  v_code TEXT;
  v_active BOOLEAN;
  v_last_view TIMESTAMPTZ;
  v_has_final BOOLEAN;
  v_signed_at TIMESTAMPTZ;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  SELECT r.id INTO v_req.id FROM public.esign_requests r WHERE r.link_token_hash = p_token_hash;
  IF v_req.id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  v_gate := public.esign_portal_gate(v_req.id);
  SELECT r.* INTO v_req FROM public.esign_requests r WHERE r.id = v_req.id;
  SELECT c.name AS clinic_name, COALESCE(c.portal_link_color, c.brand_color) AS clinic_color
    INTO v_clinic
    FROM public.clinics c
   WHERE c.id = v_req.clinic_id;

  IF v_gate NOT IN ('open', 'signed') THEN
    RETURN jsonb_build_object(
      'status', v_gate,
      'clinic_name', v_clinic.clinic_name,
      'clinic_color', v_clinic.clinic_color
    );
  END IF;

  SELECT v.title, v.description, v.version_label, v.effective_from, v.published_at,
         v.original_name, v.original_size, v.original_sha256,
         v.declaration_read, v.declaration_means, d.category
    INTO v_ver
    FROM public.esign_versions v
    JOIN public.esign_documents d ON d.id = v.document_id
   WHERE v.id = v_req.version_id;
  SELECT split_part(btrim(COALESCE(NULLIF(btrim(pt.nome_social), ''), pt.name)), ' ', 1)
    INTO v_first
    FROM public.patients pt
   WHERE pt.id = v_req.patient_id;

  IF v_gate = 'signed' THEN
    SELECT EXISTS (SELECT 1 FROM public.esign_final_files f WHERE f.request_id = v_req.id)
      INTO v_has_final;
    SELECT s.signed_at INTO v_signed_at FROM public.esign_signatures s WHERE s.request_id = v_req.id;
    RETURN jsonb_build_object(
      'status', 'signed',
      'clinic_name', v_clinic.clinic_name,
      'clinic_color', v_clinic.clinic_color,
      'patient_first_name', v_first,
      'title', v_ver.title,
      'version_label', v_ver.version_label,
      'signed_at', COALESCE(v_signed_at, v_req.signed_at),
      'has_final', v_has_final
    );
  END IF;

  -- O que impede de assinar por falta de cadastro (códigos, nunca valores).
  v_missing := public.esign_signer_missing(v_req.patient_id, v_req.signer_role);
  SELECT COALESCE(array_agg(m), ARRAY[]::TEXT[]) INTO v_blocked
    FROM unnest(v_missing) AS m
   WHERE m <> 'data_nascimento';
  SELECT a.access_code, a.is_active INTO v_code, v_active
    FROM public.patient_portal_access a
   WHERE a.patient_id = v_req.patient_id;
  IF v_code IS NULL OR v_active IS NOT TRUE THEN
    v_blocked := array_append(v_blocked, 'codigo_acesso'::text);
  END IF;

  IF v_req.status = 'pending' THEN
    UPDATE public.esign_requests r
       SET status = 'viewed', first_viewed_at = v_now, updated_at = v_now
     WHERE r.id = v_req.id;
    PERFORM public.esign_log_event(v_req.clinic_id, 'documento_visualizado', 'patient', NULL,
      (SELECT v.document_id FROM public.esign_versions v WHERE v.id = v_req.version_id),
      v_req.version_id, v_req.id, v_req.patient_id, jsonb_build_object('first', TRUE));
  ELSE
    SELECT max(e.occurred_at) INTO v_last_view
      FROM public.esign_events e
     WHERE e.clinic_id = v_req.clinic_id AND e.request_id = v_req.id AND e.kind = 'documento_visualizado';
    IF v_last_view IS NULL OR v_last_view < v_now - INTERVAL '1 hour' THEN
      PERFORM public.esign_log_event(v_req.clinic_id, 'documento_visualizado', 'patient', NULL,
        (SELECT v.document_id FROM public.esign_versions v WHERE v.id = v_req.version_id),
        v_req.version_id, v_req.id, v_req.patient_id, jsonb_build_object('first', FALSE));
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'status', 'ok',
    'clinic_name', v_clinic.clinic_name,
    'clinic_color', v_clinic.clinic_color,
    'patient_first_name', v_first,
    'signer_role', v_req.signer_role,
    'category', v_ver.category,
    'title', v_ver.title,
    'description', v_ver.description,
    'version_label', v_ver.version_label,
    'effective_from', v_ver.effective_from,
    'published_at', v_ver.published_at,
    'due_at', v_req.due_at,
    'original_name', v_ver.original_name,
    'original_size', v_ver.original_size,
    'original_sha256', v_ver.original_sha256,
    'declaration_read', v_ver.declaration_read,
    'declaration_means', v_ver.declaration_means,
    'blocked', to_jsonb(v_blocked),
    'attempts_left', GREATEST(5 - v_req.failed_attempts, 0)
  );
END;
$esign_portal_open$;

-- O PDF original, para ler na página. É o mesmo arquivo de todos os
-- destinatários (sem dado pessoal): basta o token. Quem já assinou pode
-- reler; pedido fechado de outro jeito, travado ou fora do prazo, não.
CREATE OR REPLACE FUNCTION public.esign_portal_original(p_token_hash TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_original$
DECLARE
  v_id UUID;
  v_gate TEXT;
  v_ver RECORD;
  v_pdf RECORD;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  SELECT r.id INTO v_id FROM public.esign_requests r WHERE r.link_token_hash = p_token_hash;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  v_gate := public.esign_portal_gate(v_id);
  IF v_gate NOT IN ('open', 'signed') THEN
    RETURN jsonb_build_object('status', v_gate);
  END IF;
  SELECT v.original_sha256, p.file_name, p.content, p.byte_size INTO v_ver
    FROM public.esign_requests r
    JOIN public.esign_versions v ON v.id = r.version_id
    JOIN public.esign_version_pdfs p ON p.version_id = v.id
   WHERE r.id = v_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  RETURN jsonb_build_object(
    'status', 'ok',
    'file_name', v_ver.file_name,
    'size', v_ver.byte_size,
    'sha256', v_ver.original_sha256,
    'pdf_base64', replace(encode(v_ver.content, 'base64'), E'\n', '')
  );
END;
$esign_portal_original$;

-- Confere a identidade (código + CPF) para um pedido ainda aberto OU já
-- assinado (baixar a cópia assinada). Devolve o id do pedido quando passa.
CREATE OR REPLACE FUNCTION public.esign_portal_authorize(p_token_hash TEXT, p_code TEXT, p_cpf TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_authorize$
DECLARE
  v_id UUID;
  v_gate TEXT;
  v_check JSONB;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  SELECT r.id INTO v_id FROM public.esign_requests r WHERE r.link_token_hash = p_token_hash;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  v_gate := public.esign_portal_gate(v_id);
  IF v_gate NOT IN ('open', 'signed') THEN
    RETURN jsonb_build_object('status', v_gate);
  END IF;
  v_check := public.esign_portal_check_signer(v_id, p_code, p_cpf, v_gate = 'open');
  IF v_check ->> 'status' <> 'ok' THEN
    RETURN v_check;
  END IF;
  RETURN jsonb_build_object('status', 'ok', 'request_id', v_id, 'request_status', v_gate);
END;
$esign_portal_authorize$;

-- Assina. Tudo na mesma transação: confere o pedido, a identidade, as duas
-- concordâncias e a imagem; grava a assinatura com a hora do SERVIDOR (UTC),
-- fecha o pedido como assinado e deixa o rastro na trilha. Repetir o mesmo
-- clique (mesma p_idempotency_key) devolve o mesmo resultado.
-- Resultados: ok, already_signed, invalid_input (field), failed/locked/
-- unavailable (identidade) e as situações fechadas do pedido.
CREATE OR REPLACE FUNCTION public.esign_portal_sign(
  p_token_hash TEXT,
  p_code TEXT,
  p_cpf TEXT,
  p_name TEXT,
  p_relation TEXT,
  p_agree_read BOOLEAN,
  p_agree_means BOOLEAN,
  p_signature_b64 TEXT,
  p_idempotency_key UUID,
  p_client JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_sign$
DECLARE
  c_method_version CONSTANT SMALLINT := 1;
  v_id UUID;
  v_gate TEXT;
  v_req public.esign_requests;
  v_ver RECORD;
  v_existing public.esign_signatures;
  v_check JSONB;
  v_name TEXT;
  v_png BYTEA;
  v_width INTEGER;
  v_height INTEGER;
  v_key TEXT := public.get_clinical_encryption_key();
  v_registered TEXT;
  v_cpf TEXT;
  v_sig UUID;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_client JSONB := COALESCE(p_client, '{}'::jsonb);
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  SELECT r.id INTO v_id FROM public.esign_requests r WHERE r.link_token_hash = p_token_hash;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  v_gate := public.esign_portal_gate(v_id);
  SELECT r.* INTO v_req FROM public.esign_requests r WHERE r.id = v_id;

  -- Já assinado: o mesmo clique repetido (queda de rede) devolve o mesmo
  -- resultado, mas só para quem ainda prova a identidade.
  IF v_gate = 'signed' THEN
    SELECT s.* INTO v_existing FROM public.esign_signatures s WHERE s.request_id = v_id;
    IF FOUND AND p_idempotency_key IS NOT NULL AND v_existing.idempotency_key = p_idempotency_key THEN
      v_check := public.esign_portal_check_signer(v_id, p_code, p_cpf, FALSE);
      IF v_check ->> 'status' = 'ok' THEN
        RETURN jsonb_build_object('status', 'ok', 'replay', TRUE, 'request_id', v_id,
          'signature_id', v_existing.id, 'signed_at', v_existing.signed_at);
      END IF;
      RETURN v_check;
    END IF;
    RETURN jsonb_build_object('status', 'already_signed');
  END IF;
  IF v_gate <> 'open' THEN
    RETURN jsonb_build_object('status', v_gate);
  END IF;

  -- Entradas: erro aqui NÃO conta como tentativa de identidade.
  IF p_agree_read IS NOT TRUE OR p_agree_means IS NOT TRUE THEN
    RETURN jsonb_build_object('status', 'invalid_input', 'field', 'agreements');
  END IF;
  IF p_idempotency_key IS NULL THEN
    RETURN jsonb_build_object('status', 'invalid_input', 'field', 'idempotency_key');
  END IF;
  v_name := public.esign_clean_text(regexp_replace(COALESCE(p_name, ''), '\s+', ' ', 'g'), 120);
  IF v_name IS NULL OR char_length(v_name) < 5 OR v_name !~ '^\S+ \S+' THEN
    RETURN jsonb_build_object('status', 'invalid_input', 'field', 'name');
  END IF;
  IF NOT (
    (v_req.signer_role = 'patient' AND p_relation = 'proprio_paciente')
    OR (v_req.signer_role = 'guardian'
        AND p_relation IN ('mae', 'pai', 'tutor_legal', 'curador', 'outro_responsavel_legal'))
  ) THEN
    RETURN jsonb_build_object('status', 'invalid_input', 'field', 'relation');
  END IF;
  BEGIN
    v_png := decode(COALESCE(p_signature_b64, ''), 'base64');
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('status', 'invalid_input', 'field', 'signature');
  END;
  IF octet_length(v_png) NOT BETWEEN 1000 AND 153600
     OR substring(v_png FROM 1 FOR 8) <> '\x89504e470d0a1a0a'::bytea
     OR substring(v_png FROM 13 FOR 4) <> '\x49484452'::bytea THEN
    RETURN jsonb_build_object('status', 'invalid_input', 'field', 'signature');
  END IF;
  v_width := get_byte(v_png, 16) * 16777216 + get_byte(v_png, 17) * 65536 + get_byte(v_png, 18) * 256 + get_byte(v_png, 19);
  v_height := get_byte(v_png, 20) * 16777216 + get_byte(v_png, 21) * 65536 + get_byte(v_png, 22) * 256 + get_byte(v_png, 23);
  IF v_width NOT BETWEEN 100 AND 1600 OR v_height NOT BETWEEN 40 AND 800 THEN
    RETURN jsonb_build_object('status', 'invalid_input', 'field', 'signature');
  END IF;

  -- Identidade (código + CPF). Falhar devolve o resultado e FICA o contador.
  v_check := public.esign_portal_check_signer(v_id, p_code, p_cpf, TRUE);
  IF v_check ->> 'status' <> 'ok' THEN
    RETURN v_check;
  END IF;

  SELECT v.document_id, v.original_sha256 INTO v_ver
    FROM public.esign_versions v WHERE v.id = v_req.version_id;
  SELECT CASE v_req.signer_role
           WHEN 'guardian' THEN COALESCE(NULLIF(btrim(pt.responsavel_nome), ''), v_name)
           ELSE COALESCE(NULLIF(btrim(pt.nome_social), ''), pt.name)
         END,
         CASE v_req.signer_role WHEN 'guardian' THEN pt.responsavel_cpf ELSE pt.cpf END
    INTO v_registered, v_cpf
    FROM public.patients pt
   WHERE pt.id = v_req.patient_id;

  INSERT INTO public.esign_signatures (
    request_id, clinic_id, version_id, signer_role, declared_relation,
    signer_name_encrypted, registered_name_encrypted, signer_cpf_encrypted,
    signature_png_encrypted, signature_sha256, client_encrypted,
    original_sha256, agreed_read, agreed_means, method_version, idempotency_key, signed_at
  )
  VALUES (
    v_id, v_req.clinic_id, v_req.version_id, v_req.signer_role, p_relation,
    extensions.pgp_sym_encrypt(v_name, v_key),
    extensions.pgp_sym_encrypt(v_registered, v_key),
    extensions.pgp_sym_encrypt(public.esign_digits(v_cpf), v_key),
    extensions.pgp_sym_encrypt_bytea(v_png, v_key),
    encode(extensions.digest(v_png, 'sha256'), 'hex'),
    extensions.pgp_sym_encrypt(
      jsonb_build_object(
        'ip', left(COALESCE(v_client ->> 'ip', ''), 64),
        'user_agent', left(COALESCE(v_client ->> 'user_agent', ''), 300)
      )::text, v_key),
    v_ver.original_sha256, TRUE, TRUE, c_method_version, p_idempotency_key, v_now
  )
  RETURNING id INTO v_sig;

  UPDATE public.esign_requests r
     SET status = 'signed', signed_at = v_now, failed_attempts = 0, updated_at = v_now
   WHERE r.id = v_id;

  PERFORM public.esign_log_event(v_req.clinic_id, 'concordancia_registrada', 'patient', NULL,
    v_ver.document_id, v_req.version_id, v_id, v_req.patient_id,
    jsonb_build_object('read', TRUE, 'means', TRUE, 'original_sha256', v_ver.original_sha256));
  PERFORM public.esign_log_event(v_req.clinic_id, 'assinatura_concluida', 'patient', NULL,
    v_ver.document_id, v_req.version_id, v_id, v_req.patient_id,
    jsonb_build_object('signature_id', v_sig, 'relation', p_relation,
                       'method_version', c_method_version, 'original_sha256', v_ver.original_sha256));

  RETURN jsonb_build_object('status', 'ok', 'replay', FALSE, 'request_id', v_id,
    'signature_id', v_sig, 'signed_at', v_now);
END;
$esign_portal_sign$;

-- Recusa ou dúvida. Recusar exige a identidade (código + CPF) e fecha o
-- pedido como recusado (a administração pode enviar de novo). Dúvida só pede
-- o token, não fecha nada e vale até 3 por pedido. Motivo: curto e opcional.
CREATE OR REPLACE FUNCTION public.esign_portal_respond(
  p_token_hash TEXT, p_kind TEXT, p_reason TEXT, p_code TEXT, p_cpf TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_respond$
DECLARE
  v_id UUID;
  v_gate TEXT;
  v_req public.esign_requests;
  v_doc UUID;
  v_check JSONB;
  v_reason TEXT := public.esign_clean_text(p_reason, 300);
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_count INTEGER;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('refusal', 'doubt') THEN
    RETURN jsonb_build_object('status', 'invalid_input', 'field', 'kind');
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  SELECT r.id INTO v_id FROM public.esign_requests r WHERE r.link_token_hash = p_token_hash;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;
  v_gate := public.esign_portal_gate(v_id);
  IF v_gate <> 'open' THEN
    RETURN jsonb_build_object('status', v_gate);
  END IF;
  SELECT r.* INTO v_req FROM public.esign_requests r WHERE r.id = v_id;
  SELECT v.document_id INTO v_doc FROM public.esign_versions v WHERE v.id = v_req.version_id;

  IF p_kind = 'doubt' THEN
    SELECT count(*) INTO v_count FROM public.esign_responses x WHERE x.request_id = v_id AND x.kind = 'doubt';
    IF v_count >= 3 THEN
      RETURN jsonb_build_object('status', 'too_many');
    END IF;
    INSERT INTO public.esign_responses (request_id, clinic_id, kind, reason_encrypted)
    VALUES (v_id, v_req.clinic_id, 'doubt',
      CASE WHEN v_reason IS NULL THEN NULL
           ELSE extensions.pgp_sym_encrypt(v_reason, public.get_clinical_encryption_key()) END);
    PERFORM public.esign_log_event(v_req.clinic_id, 'duvida_registrada', 'patient', NULL,
      v_doc, v_req.version_id, v_id, v_req.patient_id, jsonb_build_object('has_reason', v_reason IS NOT NULL));
    RETURN jsonb_build_object('status', 'ok');
  END IF;

  v_check := public.esign_portal_check_signer(v_id, p_code, p_cpf, TRUE);
  IF v_check ->> 'status' <> 'ok' THEN
    RETURN v_check;
  END IF;
  INSERT INTO public.esign_responses (request_id, clinic_id, kind, reason_encrypted)
  VALUES (v_id, v_req.clinic_id, 'refusal',
    CASE WHEN v_reason IS NULL THEN NULL
         ELSE extensions.pgp_sym_encrypt(v_reason, public.get_clinical_encryption_key()) END);
  UPDATE public.esign_requests r
     SET status = 'refused', refused_at = v_now, failed_attempts = 0, updated_at = v_now
   WHERE r.id = v_id;
  PERFORM public.esign_log_event(v_req.clinic_id, 'recusa_registrada', 'patient', NULL,
    v_doc, v_req.version_id, v_id, v_req.patient_id, jsonb_build_object('has_reason', v_reason IS NOT NULL));
  RETURN jsonb_build_object('status', 'ok');
END;
$esign_portal_respond$;

-- Tudo que a Edge Function precisa para montar o PDF final e o relatório de
-- evidências de um pedido ASSINADO que ainda não tem arquivo final. Traz
-- dado pessoal decifrado: só service_role chama e nada disso é logado.
CREATE OR REPLACE FUNCTION public.esign_portal_final_input(p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_final_input$
DECLARE
  v_key TEXT := public.get_clinical_encryption_key();
  v_req public.esign_requests;
  v_sig public.esign_signatures;
  v_ver RECORD;
  v_pdf RECORD;
  v_pat RECORD;
  v_events JSONB;
  v_chain JSONB;
BEGIN
  SELECT r.* INTO v_req FROM public.esign_requests r WHERE r.id = p_request_id;
  IF NOT FOUND OR v_req.status <> 'signed' THEN
    RETURN jsonb_build_object('status', 'not_signed');
  END IF;
  IF EXISTS (SELECT 1 FROM public.esign_final_files f WHERE f.request_id = p_request_id) THEN
    RETURN jsonb_build_object('status', 'has_final');
  END IF;
  SELECT s.* INTO v_sig FROM public.esign_signatures s WHERE s.request_id = p_request_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_signed');
  END IF;
  SELECT v.title, v.version_label, v.effective_from, v.published_at, v.original_name,
         v.original_sha256, v.declaration_read, v.declaration_means, d.category,
         c.name AS clinic_name
    INTO v_ver
    FROM public.esign_versions v
    JOIN public.esign_documents d ON d.id = v.document_id
    JOIN public.clinics c ON c.id = v.clinic_id
   WHERE v.id = v_req.version_id;
  SELECT p.content INTO v_pdf FROM public.esign_version_pdfs p WHERE p.version_id = v_req.version_id;
  SELECT COALESCE(NULLIF(btrim(pt.nome_social), ''), pt.name) AS patient_name
    INTO v_pat
    FROM public.patients pt WHERE pt.id = v_req.patient_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'seq', e.seq, 'at', e.occurred_at, 'kind', e.kind, 'actor', e.actor_kind,
           'event_hash', e.event_hash) ORDER BY e.seq), '[]'::jsonb)
    INTO v_events
    FROM public.esign_events e
   WHERE e.clinic_id = v_req.clinic_id AND e.request_id = p_request_id;

  RETURN jsonb_build_object(
    'status', 'ok',
    'request_id', p_request_id,
    'clinic_name', v_ver.clinic_name,
    'category', v_ver.category,
    'title', v_ver.title,
    'version_label', v_ver.version_label,
    'effective_from', v_ver.effective_from,
    'published_at', v_ver.published_at,
    'original_name', v_ver.original_name,
    'original_sha256', v_ver.original_sha256,
    'declaration_read', v_ver.declaration_read,
    'declaration_means', v_ver.declaration_means,
    'original_base64', replace(encode(v_pdf.content, 'base64'), E'\n', ''),
    'patient_name', v_pat.patient_name,
    'signer_role', v_sig.signer_role,
    'declared_relation', v_sig.declared_relation,
    'signer_name', extensions.pgp_sym_decrypt(v_sig.signer_name_encrypted, v_key),
    'registered_name', extensions.pgp_sym_decrypt(v_sig.registered_name_encrypted, v_key),
    'signer_cpf', extensions.pgp_sym_decrypt(v_sig.signer_cpf_encrypted, v_key),
    'signature_base64', replace(encode(extensions.pgp_sym_decrypt_bytea(v_sig.signature_png_encrypted, v_key), 'base64'), E'\n', ''),
    'signature_sha256', v_sig.signature_sha256,
    'client', CASE WHEN v_sig.client_encrypted IS NULL THEN '{}'::jsonb
                   ELSE extensions.pgp_sym_decrypt(v_sig.client_encrypted, v_key)::jsonb END,
    'method_version', v_sig.method_version,
    'signed_at', v_sig.signed_at,
    'request_created_at', v_req.created_at,
    'first_viewed_at', v_req.first_viewed_at,
    'events', v_events
  );
END;
$esign_portal_final_input$;

-- Guarda o PDF final e o relatório (base64). Só pedido assinado. Tamanho e
-- hash saem do banco (gatilho). Se já existe, não troca: devolve o que
-- está guardado (duas gerações ao mesmo tempo → vale a primeira).
CREATE OR REPLACE FUNCTION public.esign_portal_store_final(
  p_request_id UUID, p_final_b64 TEXT, p_evidence_b64 TEXT, p_original_embedded BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_store_final$
DECLARE
  v_req public.esign_requests;
  v_doc UUID;
  v_final BYTEA;
  v_evidence BYTEA;
  v_row public.esign_final_files;
  v_created BOOLEAN := FALSE;
BEGIN
  SELECT r.* INTO v_req FROM public.esign_requests r WHERE r.id = p_request_id FOR UPDATE;
  IF NOT FOUND OR v_req.status <> 'signed' THEN
    RETURN jsonb_build_object('status', 'not_signed');
  END IF;
  BEGIN
    v_final := decode(COALESCE(p_final_b64, ''), 'base64');
    v_evidence := decode(COALESCE(p_evidence_b64, ''), 'base64');
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('status', 'invalid_input');
  END;
  IF octet_length(v_final) NOT BETWEEN 100 AND 10485760
     OR octet_length(v_evidence) NOT BETWEEN 100 AND 10485760
     OR substring(v_final FROM 1 FOR 5) <> '\x255044462d'::bytea
     OR substring(v_evidence FROM 1 FOR 5) <> '\x255044462d'::bytea THEN
    RETURN jsonb_build_object('status', 'invalid_input');
  END IF;

  INSERT INTO public.esign_final_files (
    request_id, clinic_id, final_pdf, final_size, final_sha256,
    evidence_pdf, evidence_size, evidence_sha256, original_embedded
  )
  VALUES (
    p_request_id, v_req.clinic_id, v_final, 0, repeat('0', 64),
    v_evidence, 0, repeat('0', 64), COALESCE(p_original_embedded, TRUE)
  )
  ON CONFLICT ON CONSTRAINT esign_final_files_pkey DO NOTHING
  RETURNING * INTO v_row;
  IF FOUND THEN
    v_created := TRUE;
  ELSE
    SELECT f.* INTO v_row FROM public.esign_final_files f WHERE f.request_id = p_request_id;
  END IF;

  IF v_created THEN
    SELECT v.document_id INTO v_doc FROM public.esign_versions v WHERE v.id = v_req.version_id;
    PERFORM public.esign_log_event(v_req.clinic_id, 'pdf_final_gerado', 'system', NULL,
      v_doc, v_req.version_id, p_request_id, v_req.patient_id,
      jsonb_build_object('final_sha256', v_row.final_sha256, 'evidence_sha256', v_row.evidence_sha256,
                         'final_size', v_row.final_size, 'original_embedded', v_row.original_embedded));
  END IF;
  RETURN jsonb_build_object('status', 'ok', 'created', v_created,
    'final_sha256', v_row.final_sha256, 'evidence_sha256', v_row.evidence_sha256);
END;
$esign_portal_store_final$;

-- Lê o PDF final guardado (a Edge Function só chama depois de a identidade
-- bater ou logo depois de assinar).
CREATE OR REPLACE FUNCTION public.esign_portal_read_final(p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_portal_read_final$
DECLARE
  v_row public.esign_final_files;
BEGIN
  SELECT f.* INTO v_row FROM public.esign_final_files f WHERE f.request_id = p_request_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'no_final');
  END IF;
  RETURN jsonb_build_object(
    'status', 'ok',
    'size', v_row.final_size,
    'sha256', v_row.final_sha256,
    'original_embedded', v_row.original_embedded,
    'pdf_base64', replace(encode(v_row.final_pdf, 'base64'), E'\n', '')
  );
END;
$esign_portal_read_final$;

-- ----------------------------------------------------------
-- 7. RPCs da administração (authenticated)
-- ----------------------------------------------------------

-- Baixa o PDF final ('final') ou o relatório de evidências ('evidence').
-- Só a administração; entra na trilha.
CREATE OR REPLACE FUNCTION public.esign_read_final(p_request_id UUID, p_kind TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_read_final$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_uid UUID := auth.uid();
  v_req public.esign_requests;
  v_row public.esign_final_files;
  v_doc UUID;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('final', 'evidence') THEN
    RAISE EXCEPTION 'Escolha o PDF assinado ou o relatório de evidências.' USING ERRCODE = '22023';
  END IF;
  SELECT r.* INTO v_req FROM public.esign_requests r WHERE r.id = p_request_id AND r.clinic_id = v_clinic;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado.' USING ERRCODE = '42501';
  END IF;
  SELECT f.* INTO v_row FROM public.esign_final_files f WHERE f.request_id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Este pedido ainda não tem o PDF final: ele é gerado quando a pessoa assina.' USING ERRCODE = '22023';
  END IF;
  SELECT v.document_id INTO v_doc FROM public.esign_versions v WHERE v.id = v_req.version_id;
  PERFORM public.esign_log_event(v_clinic,
    CASE p_kind WHEN 'final' THEN 'pdf_final_baixado' ELSE 'evidencias_baixadas' END,
    'staff', v_uid, v_doc, v_req.version_id, v_req.id, v_req.patient_id, '{}'::jsonb);
  RETURN jsonb_build_object(
    'file_name', CASE p_kind WHEN 'final' THEN 'documento-assinado-' ELSE 'evidencias-' END
                 || substr(replace(p_request_id::text, '-', ''), 1, 8) || '.pdf',
    'size', CASE p_kind WHEN 'final' THEN v_row.final_size ELSE v_row.evidence_size END,
    'sha256', CASE p_kind WHEN 'final' THEN v_row.final_sha256 ELSE v_row.evidence_sha256 END,
    'original_embedded', v_row.original_embedded,
    'pdf_base64', replace(encode(CASE p_kind WHEN 'final' THEN v_row.final_pdf ELSE v_row.evidence_pdf END, 'base64'), E'\n', '')
  );
END;
$esign_read_final$;

-- Destrava um pedido que errou a identidade 5 vezes. Só a administração.
CREATE OR REPLACE FUNCTION public.esign_release_request(p_request_id UUID)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_release_request$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_uid UUID := auth.uid();
  v_req public.esign_requests;
  v_doc UUID;
BEGIN
  SELECT r.* INTO v_req
    FROM public.esign_requests r
   WHERE r.id = p_request_id AND r.clinic_id = v_clinic
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado.' USING ERRCODE = '42501';
  END IF;
  IF v_req.status NOT IN ('pending', 'viewed') OR v_req.locked_at IS NULL THEN
    RAISE EXCEPTION 'Este pedido não está bloqueado.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.esign_requests r
     SET failed_attempts = 0, locked_at = NULL, updated_at = pg_catalog.now()
   WHERE r.id = v_req.id;
  SELECT v.document_id INTO v_doc FROM public.esign_versions v WHERE v.id = v_req.version_id;
  PERFORM public.esign_log_event(v_clinic, 'pedido_liberado', 'staff', v_uid,
    v_doc, v_req.version_id, v_req.id, v_req.patient_id, '{}'::jsonb);
END;
$esign_release_request$;

-- Recusas e dúvidas de um pedido, com o motivo (quando a pessoa escreveu).
CREATE OR REPLACE FUNCTION public.esign_read_responses(p_request_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_read_responses$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_key TEXT := public.get_clinical_encryption_key();
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.esign_requests r WHERE r.id = p_request_id AND r.clinic_id = v_clinic
  ) THEN
    RAISE EXCEPTION 'Pedido não encontrado.' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'kind', x.kind,
             'created_at', x.created_at,
             'reason', CASE WHEN x.reason_encrypted IS NULL THEN NULL
                            ELSE extensions.pgp_sym_decrypt(x.reason_encrypted, v_key) END
           ) ORDER BY x.created_at)
      FROM public.esign_responses x
     WHERE x.request_id = p_request_id
  ), '[]'::jsonb);
END;
$esign_read_responses$;

-- ----------------------------------------------------------
-- 8. Permissões
-- ----------------------------------------------------------
DO $esign2_grants$
DECLARE
  v_sig TEXT;
BEGIN
  -- Internas: ninguém de fora chama (as públicas, que são definer, sim).
  FOREACH v_sig IN ARRAY ARRAY[
    'esign_digits(text)',
    'esign_code_key(text)',
    'esign_portal_gate(uuid)',
    'esign_portal_check_signer(uuid,text,text,boolean)',
    'esign_final_files_fill()',
    'esign_guard_append_only()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', v_sig);
  END LOOP;

  -- Portal: SÓ a Edge Function (service_role).
  FOREACH v_sig IN ARRAY ARRAY[
    'esign_portal_open(text)',
    'esign_portal_original(text)',
    'esign_portal_authorize(text,text,text)',
    'esign_portal_sign(text,text,text,text,text,boolean,boolean,text,uuid,jsonb)',
    'esign_portal_respond(text,text,text,text,text)',
    'esign_portal_final_input(uuid)',
    'esign_portal_store_final(uuid,text,text,boolean)',
    'esign_portal_read_final(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', v_sig);
  END LOOP;

  -- Administração.
  FOREACH v_sig IN ARRAY ARRAY[
    'esign_read_final(uuid,text)',
    'esign_release_request(uuid)',
    'esign_read_responses(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', v_sig);
  END LOOP;
END;
$esign2_grants$;
