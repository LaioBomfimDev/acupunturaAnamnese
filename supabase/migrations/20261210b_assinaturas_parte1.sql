-- ============================================================
-- Documentos e assinaturas eletrônicas — parte 1 (10/12/2026)
--
-- Escolhas da administração/TI (conversa de 10/12/2026):
--   1A  o documento é um PDF enviado pela administração (original
--       congelado + SHA-256 calculado PELO BANCO, nunca pelo aparelho);
--   2B  na hora de assinar, a pessoa digita de novo o código de acesso
--       da Área do Paciente e o CPF de quem assina, conferidos contra o
--       cadastro (sem e-mail, sem SMS) — vale a parte 2;
--   3A  quem assina por criança é o responsável cadastrado no paciente
--       (menor de 18 → responsável; 18 ou mais → o próprio paciente; a
--       administração pode trocar ao criar o pedido).
--
-- Esta parte entrega o que NÃO depende da tela do paciente:
--   * documento → versões → pedidos por paciente (esign_*);
--   * PDF original guardado no banco, congelado na publicação;
--   * trilha de auditoria SÓ POR ACRÉSCIMO, encadeada por hash
--     (cada evento leva o hash do anterior) + conferência da cadeia;
--   * envio individual e coletivo, link seguro (token aleatório, só o
--     SHA-256 fica indexado; a cópia cifrada serve para copiar de novo),
--     cancelar, renovar, listar com situação e contagens.
-- Parte 2 (portal): ler, reconfirmar, assinar, PDF final e relatório de
-- evidências. Parte 3: painel, filtros avançados, exportação.
--
-- Decisões de desenho que NÃO são óbvias:
--   * Nada aqui é lido ou escrito direto pela tela: RLS ligada, nenhuma
--     policy, REVOKE ALL; tudo por RPC SECURITY DEFINER (como as aba_*).
--   * O PDF mora numa tabela própria (esign_version_pdfs) para que
--     listar versões nunca arraste os bytes. Só entra PDF "de verdade":
--     começa com %PDF-, termina com %%EOF, até 5 MiB.
--   * Versão publicada não muda: gatilho compara TODAS as colunas (só
--     superseded_at/superseded_by saem uma vez, quando a versão seguinte
--     é publicada). Coluna nova nesta tabela entra no gatilho — o teste
--     tests/regression/esign-parte1.test.mjs confere.
--   * Sem FK para profiles: apagar perfil faria ON DELETE SET NULL, que é
--     UPDATE, e o gatilho barra. O registro guarda só o id de quem agiu.
--   * esign_events: sem UPDATE, sem DELETE, sem TRUNCATE (gatilhos). O
--     dono do banco ainda pode desligar gatilho: por isso a cadeia de
--     hash — adulterar uma linha quebra todas as seguintes e
--     esign_verify_chain() acusa a primeira linha quebrada.
--   * Vigência (effective_from) e assinatura (signed_at, parte 2) são
--     colunas separadas: quem assina depois NÃO recebe aceite retroativo.
--   * Documento assinado fica depois da exclusão do paciente (guarda
--     legal; prazo a definir com o jurídico): KEPT_ON_PURPOSE em
--     patient-erasure.test.mjs, FKs RESTRICT.
--   * Parte 2 adiciona esign_signatures/esign_files e os RPCs do portal
--     (service role); a lista de eventos já traz os tipos dela.
--
-- Reverter (antes de haver dado): DROP TABLE esign_events, esign_requests,
-- esign_version_pdfs, esign_versions, esign_documents e DROP FUNCTION das
-- funções esign_*. DROP TABLE não é barrado pelos gatilhos.
-- ============================================================

DO $esign_requires$
DECLARE
  v_name TEXT;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'public.clinics', 'public.profiles', 'public.patients',
    'public.patient_enrollments', 'public.patient_portal_access'
  ] LOOP
    IF to_regclass(v_name) IS NULL THEN
      RAISE EXCEPTION 'Esta migration exige %: aplique as anteriores primeiro.', v_name;
    END IF;
  END LOOP;
  FOREACH v_name IN ARRAY ARRAY[
    'public.can_manage_patient_portal(uuid,uuid)',
    'public.is_receptionist(uuid)',
    'public.can_manage_agenda(uuid,uuid)',
    'public.user_clinic_id(uuid)',
    'public.portal_ensure_access_row(uuid)',
    'public.get_clinical_encryption_key()',
    'public.finance_today()',
    'extensions.digest(text,text)',
    'extensions.gen_random_bytes(integer)',
    'extensions.pgp_sym_encrypt(text,text)',
    'extensions.pgp_sym_decrypt(bytea,text)'
  ] LOOP
    IF to_regprocedure(v_name) IS NULL THEN
      RAISE EXCEPTION 'Esta migration exige a função %: aplique as anteriores primeiro.', v_name;
    END IF;
  END LOOP;
END;
$esign_requires$;

-- ----------------------------------------------------------
-- 1. Ajudantes puros
-- ----------------------------------------------------------

-- Textos padrão das duas declarações obrigatórias (nascem desmarcadas).
-- Cada versão guarda a sua cópia; depois de publicada, nunca muda.
CREATE OR REPLACE FUNCTION public.esign_default_declaration(p_kind TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $esign_default_declaration$
  SELECT CASE p_kind
    WHEN 'read' THEN 'Declaro que tive acesso ao conteúdo integral deste documento, realizei sua leitura, compreendi as informações apresentadas e concordo com as condições estabelecidas.'
    WHEN 'means' THEN 'Reconheço e aceito a utilização deste meio eletrônico para formalizar minha assinatura e manifestação de concordância.'
    ELSE NULL
  END;
$esign_default_declaration$;

-- Texto livre: corta espaço, limita tamanho, vazio vira nulo.
CREATE OR REPLACE FUNCTION public.esign_clean_text(p_value TEXT, p_max INTEGER)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $esign_clean_text$
  SELECT NULLIF(left(btrim(COALESCE(p_value, '')), p_max), '');
$esign_clean_text$;

-- UUID vindo do aparelho: vazio vira nulo, malformado dá erro legível.
CREATE OR REPLACE FUNCTION public.esign_uuid(p_text TEXT)
RETURNS UUID
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $esign_uuid$
BEGIN
  IF p_text IS NULL OR btrim(p_text) = '' THEN
    RETURN NULL;
  END IF;
  IF p_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Identificador inválido.' USING ERRCODE = '22023';
  END IF;
  RETURN p_text::uuid;
END;
$esign_uuid$;

-- CPF com os dois dígitos verificadores; recusa sequência repetida.
-- Mesma regra de isValidCpf (patientService.js): mudou um, muda o outro.
CREATE OR REPLACE FUNCTION public.esign_cpf_valid(p_cpf TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $esign_cpf_valid$
DECLARE
  v_digits TEXT := regexp_replace(COALESCE(p_cpf, ''), '\D', '', 'g');
  v_sum INTEGER;
  v_check INTEGER;
  i INTEGER;
BEGIN
  IF char_length(v_digits) <> 11 OR v_digits ~ '^(\d)\1{10}$' THEN
    RETURN FALSE;
  END IF;
  FOR k IN 9..10 LOOP
    v_sum := 0;
    FOR i IN 1..k LOOP
      v_sum := v_sum + substr(v_digits, i, 1)::integer * (k + 2 - i);
    END LOOP;
    v_check := (v_sum * 10) % 11;
    IF v_check = 10 THEN
      v_check := 0;
    END IF;
    IF v_check <> substr(v_digits, k + 1, 1)::integer THEN
      RETURN FALSE;
    END IF;
  END LOOP;
  RETURN TRUE;
END;
$esign_cpf_valid$;

-- Token do link: 32 bytes aleatórios em base64url (43 caracteres, o mesmo
-- formato do token de sessão da Área do Paciente). Nunca guarda o nome
-- nem o CPF de ninguém.
CREATE OR REPLACE FUNCTION public.esign_new_token()
RETURNS TEXT
LANGUAGE sql
VOLATILE
SET search_path = pg_catalog
AS $esign_new_token$
  SELECT translate(replace(encode(extensions.gen_random_bytes(32), 'base64'), E'\n', ''), '+/=', '-_');
$esign_new_token$;

-- Situação como a pessoa enxerga: pedido aberto que passou do prazo é
-- "expirado" mesmo antes de alguém gravar isso.
CREATE OR REPLACE FUNCTION public.esign_effective_status(p_status TEXT, p_due TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $esign_effective_status$
  SELECT CASE
    WHEN p_status IN ('pending', 'viewed') AND p_due IS NOT NULL AND p_due <= pg_catalog.now() THEN 'expired'
    ELSE p_status
  END;
$esign_effective_status$;

-- Fim do dia "p_day" no fuso da clínica (o prazo vale até 23:59 daquele dia).
CREATE OR REPLACE FUNCTION public.esign_end_of_day(p_day DATE)
RETURNS TIMESTAMPTZ
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $esign_end_of_day$
  SELECT ((p_day + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo');
$esign_end_of_day$;

-- ----------------------------------------------------------
-- 2. Tabelas
-- ----------------------------------------------------------

-- Documento = a "família" (Política de agendamentos, Termo de consentimento…).
-- Título e texto moram nas versões: o que a pessoa assinou nunca muda.
CREATE TABLE IF NOT EXISTS public.esign_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES public.clinics(id) ON DELETE RESTRICT,
  category TEXT NOT NULL,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),

  CONSTRAINT esign_documents_category_check CHECK (
    category IN ('politica', 'consentimento', 'contrato', 'autorizacao', 'ciencia', 'outro')
  )
);

CREATE INDEX IF NOT EXISTS idx_esign_documents_clinic
  ON public.esign_documents (clinic_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.esign_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES public.clinics(id) ON DELETE RESTRICT,
  document_id UUID NOT NULL REFERENCES public.esign_documents(id) ON DELETE RESTRICT,
  version_label TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  -- by_age: menor de 18 assina pelo responsável cadastrado, 18+ o paciente.
  signer_mode TEXT NOT NULL DEFAULT 'by_age',
  effective_from DATE,
  due_days INTEGER,
  declaration_read TEXT NOT NULL DEFAULT public.esign_default_declaration('read'),
  declaration_means TEXT NOT NULL DEFAULT public.esign_default_declaration('means'),
  original_name TEXT,
  original_size INTEGER,
  original_sha256 TEXT,
  revision INTEGER NOT NULL DEFAULT 0,
  published_at TIMESTAMPTZ,
  published_by UUID,
  superseded_at TIMESTAMPTZ,
  superseded_by UUID REFERENCES public.esign_versions(id) ON DELETE RESTRICT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),

  CONSTRAINT esign_versions_label_key UNIQUE (document_id, version_label),
  CONSTRAINT esign_versions_status_check CHECK (status IN ('draft', 'published')),
  CONSTRAINT esign_versions_mode_check CHECK (signer_mode IN ('by_age', 'patient', 'guardian')),
  CONSTRAINT esign_versions_title_check CHECK (char_length(btrim(title)) BETWEEN 3 AND 120),
  CONSTRAINT esign_versions_label_check CHECK (char_length(btrim(version_label)) BETWEEN 1 AND 20),
  CONSTRAINT esign_versions_description_check CHECK (description IS NULL OR char_length(description) <= 600),
  CONSTRAINT esign_versions_due_days_check CHECK (due_days IS NULL OR due_days BETWEEN 1 AND 365),
  CONSTRAINT esign_versions_declaration_check CHECK (
    char_length(btrim(declaration_read)) BETWEEN 20 AND 600
    AND char_length(btrim(declaration_means)) BETWEEN 20 AND 600
  ),
  -- Um ramo por situação; cada coluna obrigatória do ramo com IS NOT NULL
  -- explícito (NULL ~ '...' dá desconhecido e a linha passaria).
  CONSTRAINT esign_versions_published_check CHECK (
    (status = 'draft'
      AND published_at IS NULL AND published_by IS NULL
      AND original_sha256 IS NULL AND original_size IS NULL)
    OR
    (status = 'published'
      AND published_at IS NOT NULL
      AND original_sha256 IS NOT NULL AND original_sha256 ~ '^[0-9a-f]{64}$'
      AND original_size IS NOT NULL AND original_size > 0
      AND original_name IS NOT NULL
      AND effective_from IS NOT NULL)
  ),
  CONSTRAINT esign_versions_superseded_check CHECK (
    (superseded_at IS NULL) = (superseded_by IS NULL)
    AND (superseded_at IS NULL OR status = 'published')
  )
);

CREATE INDEX IF NOT EXISTS idx_esign_versions_document
  ON public.esign_versions (document_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_esign_versions_clinic_status
  ON public.esign_versions (clinic_id, status);

-- O PDF original. Rascunho troca o arquivo à vontade; depois de publicada
-- a versão, a linha não muda nem sai (gatilho).
CREATE TABLE IF NOT EXISTS public.esign_version_pdfs (
  version_id UUID PRIMARY KEY REFERENCES public.esign_versions(id) ON DELETE CASCADE,
  content BYTEA NOT NULL,
  byte_size INTEGER NOT NULL,
  file_name TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),

  CONSTRAINT esign_version_pdfs_size_check CHECK (
    byte_size BETWEEN 100 AND 5242880 AND octet_length(content) = byte_size
  ),
  CONSTRAINT esign_version_pdfs_magic_check CHECK (
    substring(content FROM 1 FOR 5) = '\x255044462d'::bytea
  ),
  CONSTRAINT esign_version_pdfs_name_check CHECK (char_length(file_name) BETWEEN 5 AND 120)
);

-- Um pedido = um paciente que precisa assinar uma versão.
CREATE TABLE IF NOT EXISTS public.esign_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES public.clinics(id) ON DELETE RESTRICT,
  version_id UUID NOT NULL REFERENCES public.esign_versions(id) ON DELETE RESTRICT,
  patient_id UUID NOT NULL REFERENCES public.patients(id) ON DELETE RESTRICT,
  signer_role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  -- SHA-256 do token; a cópia cifrada só existe para a administração
  -- copiar o link de novo (mesmo desenho do link das entrevistas).
  link_token_hash TEXT NOT NULL,
  link_token_encrypted BYTEA NOT NULL,
  available_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  due_at TIMESTAMPTZ,
  first_viewed_at TIMESTAMPTZ,
  signed_at TIMESTAMPTZ,
  refused_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancel_reason TEXT,
  -- Parte 2: erros de autenticação na hora de assinar (5 travam o pedido).
  failed_attempts SMALLINT NOT NULL DEFAULT 0,
  locked_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now()),

  CONSTRAINT esign_requests_token_key UNIQUE (link_token_hash),
  CONSTRAINT esign_requests_token_format CHECK (link_token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT esign_requests_role_check CHECK (signer_role IN ('patient', 'guardian')),
  CONSTRAINT esign_requests_status_check CHECK (
    status IN ('pending', 'viewed', 'signed', 'refused', 'expired', 'cancelled', 'superseded')
  ),
  CONSTRAINT esign_requests_times_check CHECK (
    (status = 'signed') = (signed_at IS NOT NULL)
    AND (status = 'refused') = (refused_at IS NOT NULL)
    AND (status = 'cancelled') = (cancelled_at IS NOT NULL)
  ),
  CONSTRAINT esign_requests_reason_check CHECK (cancel_reason IS NULL OR char_length(cancel_reason) <= 200),
  CONSTRAINT esign_requests_attempts_check CHECK (failed_attempts BETWEEN 0 AND 100)
);

-- Um pedido valendo (aberto, assinado ou vencido) por paciente e versão.
-- Recusado, cancelado e substituído liberam um pedido novo.
CREATE UNIQUE INDEX IF NOT EXISTS esign_requests_one_live
  ON public.esign_requests (version_id, patient_id)
  WHERE status IN ('pending', 'viewed', 'signed', 'expired');
CREATE INDEX IF NOT EXISTS idx_esign_requests_clinic_version
  ON public.esign_requests (clinic_id, version_id, status);
CREATE INDEX IF NOT EXISTS idx_esign_requests_patient
  ON public.esign_requests (patient_id, status);
CREATE INDEX IF NOT EXISTS idx_esign_requests_due
  ON public.esign_requests (clinic_id, due_at)
  WHERE status IN ('pending', 'viewed');

-- Trilha de auditoria: só por acréscimo, encadeada por hash. Sem FK nas
-- colunas de referência (a trilha precisa sobreviver a qualquer cadastro)
-- e sem dado pessoal em details (só códigos, ids e números).
CREATE TABLE IF NOT EXISTS public.esign_events (
  clinic_id UUID NOT NULL REFERENCES public.clinics(id) ON DELETE RESTRICT,
  seq BIGINT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  kind TEXT NOT NULL,
  actor_kind TEXT NOT NULL,
  actor_user_id UUID,
  document_id UUID,
  version_id UUID,
  request_id UUID,
  patient_id UUID,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  prev_hash TEXT NOT NULL,
  event_hash TEXT NOT NULL,

  CONSTRAINT esign_events_pkey PRIMARY KEY (clinic_id, seq),
  CONSTRAINT esign_events_seq_check CHECK (seq >= 1),
  CONSTRAINT esign_events_kind_check CHECK (kind IN (
    'documento_criado', 'versao_criada', 'rascunho_descartado',
    'versao_publicada', 'versao_substituida', 'original_baixado',
    'pedido_criado', 'pedido_cancelado', 'pedido_renovado', 'pedido_expirado',
    'link_copiado',
    -- parte 2 (portal)
    'documento_visualizado', 'assinatura_tentada', 'autenticacao_ok',
    'autenticacao_falhou', 'concordancia_registrada', 'assinatura_concluida',
    'recusa_registrada', 'duvida_registrada', 'pedido_travado', 'pedido_liberado'
  )),
  CONSTRAINT esign_events_actor_check CHECK (actor_kind IN ('staff', 'patient', 'system')),
  CONSTRAINT esign_events_details_check CHECK (
    jsonb_typeof(details) = 'object' AND octet_length(details::text) <= 2000
  ),
  CONSTRAINT esign_events_hash_check CHECK (
    prev_hash ~ '^[0-9a-f]{64}$' AND event_hash ~ '^[0-9a-f]{64}$'
  )
);

CREATE INDEX IF NOT EXISTS idx_esign_events_request
  ON public.esign_events (clinic_id, request_id, seq)
  WHERE request_id IS NOT NULL;

-- ----------------------------------------------------------
-- 3. Trancas: RLS sem policy, nenhum acesso direto
-- ----------------------------------------------------------
DO $esign_lock_tables$
DECLARE
  v_table TEXT;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'esign_documents', 'esign_versions', 'esign_version_pdfs', 'esign_requests', 'esign_events'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', v_table);
  END LOOP;
END;
$esign_lock_tables$;

-- ----------------------------------------------------------
-- 4. Gatilhos de imutabilidade
-- ----------------------------------------------------------

-- Versão publicada não muda nem sai. Rascunho muda e pode ser descartado.
-- A única mexida depois de publicar: ser marcada como substituída, uma vez.
-- Coluna nova em esign_versions: entre aqui também (o teste confere).
CREATE OR REPLACE FUNCTION public.esign_guard_version()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $esign_guard_version$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Versão publicada não se apaga: crie uma nova versão.' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'published' THEN
    IF OLD.superseded_at IS NOT NULL THEN
      RAISE EXCEPTION 'Versão publicada e substituída não muda.' USING ERRCODE = '42501';
    END IF;
    IF (NEW.id, NEW.clinic_id, NEW.document_id, NEW.version_label, NEW.title, NEW.description,
        NEW.status, NEW.signer_mode, NEW.effective_from, NEW.due_days,
        NEW.declaration_read, NEW.declaration_means, NEW.original_name, NEW.original_size,
        NEW.original_sha256, NEW.revision, NEW.published_at, NEW.published_by,
        NEW.created_by, NEW.created_at, NEW.updated_at)
       IS DISTINCT FROM
       (OLD.id, OLD.clinic_id, OLD.document_id, OLD.version_label, OLD.title, OLD.description,
        OLD.status, OLD.signer_mode, OLD.effective_from, OLD.due_days,
        OLD.declaration_read, OLD.declaration_means, OLD.original_name, OLD.original_size,
        OLD.original_sha256, OLD.revision, OLD.published_at, OLD.published_by,
        OLD.created_by, OLD.created_at, OLD.updated_at) THEN
      RAISE EXCEPTION 'Versão publicada não muda: crie uma nova versão.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id <> OLD.id OR NEW.clinic_id <> OLD.clinic_id OR NEW.document_id <> OLD.document_id THEN
    RAISE EXCEPTION 'Documento e instituição da versão não mudam.' USING ERRCODE = '42501';
  END IF;

  -- Rascunho vira publicado só com o hash, o tamanho e o nome do PDF que está
  -- guardado: a garantia não depende de quem chama (RPC, serviço ou console).
  IF NEW.status = 'published' AND NOT EXISTS (
    SELECT 1
      FROM public.esign_version_pdfs p
     WHERE p.version_id = NEW.id
       AND encode(extensions.digest(p.content, 'sha256'), 'hex') = NEW.original_sha256
       AND octet_length(p.content) = NEW.original_size
       AND p.file_name = NEW.original_name
  ) THEN
    RAISE EXCEPTION 'A versão só se publica com o SHA-256 do PDF que está guardado.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$esign_guard_version$;

DROP TRIGGER IF EXISTS trg_esign_guard_version ON public.esign_versions;
CREATE TRIGGER trg_esign_guard_version
  BEFORE UPDATE OR DELETE ON public.esign_versions
  FOR EACH ROW EXECUTE FUNCTION public.esign_guard_version();

-- O PDF de uma versão publicada não troca nem sai.
CREATE OR REPLACE FUNCTION public.esign_guard_version_pdf()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $esign_guard_version_pdf$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.esign_versions v
    WHERE v.id = OLD.version_id AND v.status = 'published'
  ) THEN
    RAISE EXCEPTION 'O PDF de uma versão publicada não muda: crie uma nova versão.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$esign_guard_version_pdf$;

DROP TRIGGER IF EXISTS trg_esign_guard_version_pdf ON public.esign_version_pdfs;
CREATE TRIGGER trg_esign_guard_version_pdf
  BEFORE UPDATE OR DELETE ON public.esign_version_pdfs
  FOR EACH ROW EXECUTE FUNCTION public.esign_guard_version_pdf();

-- Pedido nunca sai; os dados de origem não mudam; a situação só anda pelas
-- transições permitidas (assinado, recusado, cancelado e substituído fecham).
CREATE OR REPLACE FUNCTION public.esign_guard_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $esign_guard_request$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Pedido de assinatura não se apaga: cancele com motivo.' USING ERRCODE = '42501';
  END IF;

  IF (NEW.id, NEW.clinic_id, NEW.version_id, NEW.patient_id, NEW.signer_role,
      NEW.available_at, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.clinic_id, OLD.version_id, OLD.patient_id, OLD.signer_role,
      OLD.available_at, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'Os dados de origem do pedido não mudam.' USING ERRCODE = '42501';
  END IF;

  IF OLD.status IN ('signed', 'refused', 'cancelled', 'superseded') THEN
    RAISE EXCEPTION 'Este pedido já foi encerrado.' USING ERRCODE = '42501';
  END IF;

  IF NEW.status <> OLD.status AND NOT (
    (OLD.status = 'pending' AND NEW.status IN ('viewed', 'signed', 'refused', 'expired', 'cancelled', 'superseded'))
    OR (OLD.status = 'viewed' AND NEW.status IN ('signed', 'refused', 'expired', 'cancelled', 'superseded'))
    OR (OLD.status = 'expired' AND NEW.status IN ('pending', 'cancelled', 'superseded'))
  ) THEN
    RAISE EXCEPTION 'Mudança de situação não permitida (% para %).', OLD.status, NEW.status USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$esign_guard_request$;

DROP TRIGGER IF EXISTS trg_esign_guard_request ON public.esign_requests;
CREATE TRIGGER trg_esign_guard_request
  BEFORE UPDATE OR DELETE ON public.esign_requests
  FOR EACH ROW EXECUTE FUNCTION public.esign_guard_request();

-- A trilha só cresce.
CREATE OR REPLACE FUNCTION public.esign_guard_events()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $esign_guard_events$
BEGIN
  RAISE EXCEPTION 'A trilha de auditoria só recebe novos registros: não se altera nem se apaga.' USING ERRCODE = '42501';
END;
$esign_guard_events$;

DROP TRIGGER IF EXISTS trg_esign_guard_events_row ON public.esign_events;
CREATE TRIGGER trg_esign_guard_events_row
  BEFORE UPDATE OR DELETE ON public.esign_events
  FOR EACH ROW EXECUTE FUNCTION public.esign_guard_events();

DROP TRIGGER IF EXISTS trg_esign_guard_events_truncate ON public.esign_events;
CREATE TRIGGER trg_esign_guard_events_truncate
  BEFORE TRUNCATE ON public.esign_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.esign_guard_events();

-- ----------------------------------------------------------
-- 5. Trilha encadeada
-- ----------------------------------------------------------

-- A fórmula do hash mora num lugar só: quem grava e quem confere usam esta
-- função. Campos separados por "|", datas em UTC com microssegundos, nulo
-- vira vazio, details no texto canônico do jsonb.
CREATE OR REPLACE FUNCTION public.esign_event_hash(
  p_prev TEXT, p_seq BIGINT, p_clinic UUID, p_at TIMESTAMPTZ,
  p_kind TEXT, p_actor_kind TEXT, p_actor UUID,
  p_document UUID, p_version UUID, p_request UUID, p_patient UUID,
  p_details JSONB
)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $esign_event_hash$
  SELECT encode(extensions.digest(
    concat_ws('|',
      p_prev, p_seq::text, p_clinic::text,
      to_char(p_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      p_kind, p_actor_kind, COALESCE(p_actor::text, ''),
      COALESCE(p_document::text, ''), COALESCE(p_version::text, ''),
      COALESCE(p_request::text, ''), COALESCE(p_patient::text, ''),
      p_details::text
    ), 'sha256'), 'hex');
$esign_event_hash$;

-- Grava um evento. Uma fila por instituição (trava de consulta), então a
-- sequência não tem buraco nem repetição. Interna: ninguém de fora chama.
CREATE OR REPLACE FUNCTION public.esign_log_event(
  p_clinic UUID, p_kind TEXT, p_actor_kind TEXT, p_actor UUID,
  p_document UUID, p_version UUID, p_request UUID, p_patient UUID,
  p_details JSONB DEFAULT '{}'::jsonb
)
RETURNS BIGINT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_log_event$
DECLARE
  v_seq BIGINT;
  v_prev TEXT;
  v_at TIMESTAMPTZ := clock_timestamp();
  v_details JSONB := COALESCE(p_details, '{}'::jsonb);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('esign_events:' || p_clinic::text, 0));

  SELECT e.seq, e.event_hash INTO v_seq, v_prev
    FROM public.esign_events e
   WHERE e.clinic_id = p_clinic
   ORDER BY e.seq DESC
   LIMIT 1;
  IF NOT FOUND THEN
    v_seq := 0;
    v_prev := repeat('0', 64);
  END IF;
  v_seq := v_seq + 1;

  INSERT INTO public.esign_events (
    clinic_id, seq, occurred_at, kind, actor_kind, actor_user_id,
    document_id, version_id, request_id, patient_id, details, prev_hash, event_hash
  )
  VALUES (
    p_clinic, v_seq, v_at, p_kind, p_actor_kind, p_actor,
    p_document, p_version, p_request, p_patient, v_details, v_prev,
    public.esign_event_hash(v_prev, v_seq, p_clinic, v_at, p_kind, p_actor_kind, p_actor,
                            p_document, p_version, p_request, p_patient, v_details)
  );
  RETURN v_seq;
END;
$esign_log_event$;

REVOKE ALL ON FUNCTION public.esign_log_event(UUID, TEXT, TEXT, UUID, UUID, UUID, UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.esign_event_hash(TEXT, BIGINT, UUID, TIMESTAMPTZ, TEXT, TEXT, UUID, UUID, UUID, UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------
-- 6. Quem pode: administração mexe; administração e recepção veem
-- ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.esign_require(p_manage BOOLEAN)
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_require$
DECLARE
  v_uid UUID := auth.uid();
  v_clinic UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Entre no sistema para continuar.' USING ERRCODE = '42501';
  END IF;
  v_clinic := public.user_clinic_id(v_uid);
  IF v_clinic IS NOT NULL THEN
    IF public.can_manage_patient_portal(v_clinic, v_uid) THEN
      RETURN v_clinic;
    END IF;
    IF NOT p_manage AND public.is_receptionist(v_uid) AND public.can_manage_agenda(v_clinic, v_uid) THEN
      RETURN v_clinic;
    END IF;
  END IF;
  IF p_manage THEN
    RAISE EXCEPTION 'Só a administração da instituição mexe nos documentos para assinatura.' USING ERRCODE = '42501';
  END IF;
  RAISE EXCEPTION 'Só a administração e a recepção veem os documentos para assinatura.' USING ERRCODE = '42501';
END;
$esign_require$;

REVOKE ALL ON FUNCTION public.esign_require(BOOLEAN) FROM PUBLIC, anon, authenticated;

-- O que falta no cadastro para a pessoa conseguir assinar. Códigos, nunca
-- valores: data_nascimento (entrar na Área do Paciente), cpf_paciente,
-- responsavel_nome, responsavel_cpf.
CREATE OR REPLACE FUNCTION public.esign_signer_missing(p_patient UUID, p_role TEXT)
RETURNS TEXT[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_signer_missing$
DECLARE
  v_missing TEXT[] := ARRAY[]::TEXT[];
  v_pat RECORD;
BEGIN
  SELECT p.birth_date, p.cpf, p.responsavel_nome, p.responsavel_cpf
    INTO v_pat
    FROM public.patients p
   WHERE p.id = p_patient;
  IF NOT FOUND THEN
    RETURN ARRAY['paciente']::TEXT[];
  END IF;

  IF v_pat.birth_date IS NULL THEN
    v_missing := array_append(v_missing, 'data_nascimento'::text);
  END IF;
  IF p_role = 'guardian' THEN
    IF NULLIF(btrim(COALESCE(v_pat.responsavel_nome, '')), '') IS NULL THEN
      v_missing := array_append(v_missing, 'responsavel_nome'::text);
    END IF;
    IF NOT public.esign_cpf_valid(v_pat.responsavel_cpf) THEN
      v_missing := array_append(v_missing, 'responsavel_cpf'::text);
    END IF;
  ELSIF NOT public.esign_cpf_valid(v_pat.cpf) THEN
    v_missing := array_append(v_missing, 'cpf_paciente'::text);
  END IF;
  RETURN v_missing;
END;
$esign_signer_missing$;

REVOKE ALL ON FUNCTION public.esign_signer_missing(UUID, TEXT) FROM PUBLIC, anon, authenticated;

-- Pedidos abertos que passaram do prazo viram "expirado" de verdade, com o
-- registro na trilha. Chamada pela listagem; interna.
CREATE OR REPLACE FUNCTION public.esign_expire_overdue(p_clinic UUID)
RETURNS INTEGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_expire_overdue$
DECLARE
  v_row RECORD;
  v_count INTEGER := 0;
BEGIN
  FOR v_row IN
    UPDATE public.esign_requests r
       SET status = 'expired', updated_at = pg_catalog.now()
     WHERE r.clinic_id = p_clinic
       AND r.status IN ('pending', 'viewed')
       AND r.due_at IS NOT NULL
       AND r.due_at <= pg_catalog.now()
    RETURNING r.id, r.version_id, r.patient_id, r.due_at
  LOOP
    PERFORM public.esign_log_event(
      p_clinic, 'pedido_expirado', 'system', NULL,
      NULL, v_row.version_id, v_row.id, v_row.patient_id,
      jsonb_build_object('due_at', v_row.due_at)
    );
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$esign_expire_overdue$;

REVOKE ALL ON FUNCTION public.esign_expire_overdue(UUID) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------
-- 7. RPCs da administração: documento e versão
-- ----------------------------------------------------------

-- Cria ou atualiza um RASCUNHO. Sem version_id: cria (e o documento, se não
-- veio document_id; com document_id, é uma nova versão e parte da mais
-- recente). Com version_id: atualiza com checagem de revisão.
CREATE OR REPLACE FUNCTION public.esign_save_draft(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_save_draft$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_uid UUID := auth.uid();
  v_payload JSONB := COALESCE(p_payload, '{}'::jsonb);
  v_version_id UUID;
  v_document_id UUID;
  v_row public.esign_versions;
  v_current JSONB := '{}'::jsonb;
  v_category TEXT;
  v_title TEXT;
  v_label TEXT;
  v_description TEXT;
  v_mode TEXT;
  v_effective DATE;
  v_due INTEGER;
  v_read TEXT;
  v_means TEXT;
  v_revision INTEGER;
  v_created BOOLEAN := FALSE;
BEGIN
  IF jsonb_typeof(v_payload) <> 'object' THEN
    RAISE EXCEPTION 'Dados do documento inválidos.' USING ERRCODE = '22023';
  END IF;
  v_version_id := public.esign_uuid(v_payload ->> 'version_id');
  v_document_id := public.esign_uuid(v_payload ->> 'document_id');

  IF v_version_id IS NOT NULL THEN
    SELECT v.* INTO v_row
      FROM public.esign_versions v
     WHERE v.id = v_version_id AND v.clinic_id = v_clinic
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Versão não encontrada.' USING ERRCODE = '42501';
    END IF;
    IF v_row.status <> 'draft' THEN
      RAISE EXCEPTION 'Esta versão já foi publicada e não muda. Crie uma nova versão.' USING ERRCODE = '22023';
    END IF;
    IF NULLIF(v_payload ->> 'expected_revision', '')::integer IS DISTINCT FROM v_row.revision THEN
      RAISE EXCEPTION 'Outra pessoa alterou este rascunho. Reabra para ver a versão mais nova.' USING ERRCODE = '40001';
    END IF;
    v_document_id := v_row.document_id;
    v_current := to_jsonb(v_row);
  ELSIF v_document_id IS NOT NULL THEN
    SELECT to_jsonb(v) - 'id' - 'version_label' - 'effective_from' INTO v_current
      FROM public.esign_versions v
     WHERE v.document_id = v_document_id AND v.clinic_id = v_clinic
     ORDER BY v.created_at DESC
     LIMIT 1;
    IF v_current IS NULL THEN
      RAISE EXCEPTION 'Documento não encontrado.' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_category := CASE
    WHEN v_payload ? 'category' THEN v_payload ->> 'category'
    WHEN v_document_id IS NOT NULL THEN (SELECT d.category FROM public.esign_documents d WHERE d.id = v_document_id)
    ELSE NULL
  END;
  v_title := CASE WHEN v_payload ? 'title' THEN public.esign_clean_text(v_payload ->> 'title', 120) ELSE v_current ->> 'title' END;
  v_label := CASE WHEN v_payload ? 'version_label' THEN public.esign_clean_text(v_payload ->> 'version_label', 20) ELSE v_current ->> 'version_label' END;
  v_description := CASE WHEN v_payload ? 'description' THEN public.esign_clean_text(v_payload ->> 'description', 600) ELSE v_current ->> 'description' END;
  v_mode := COALESCE(CASE WHEN v_payload ? 'signer_mode' THEN v_payload ->> 'signer_mode' ELSE v_current ->> 'signer_mode' END, 'by_age');
  v_effective := CASE WHEN v_payload ? 'effective_from' THEN NULLIF(v_payload ->> 'effective_from', '')::date ELSE (v_current ->> 'effective_from')::date END;
  v_due := CASE WHEN v_payload ? 'due_days' THEN NULLIF(v_payload ->> 'due_days', '')::integer ELSE (v_current ->> 'due_days')::integer END;
  v_read := COALESCE(
    CASE WHEN v_payload ? 'declaration_read' THEN public.esign_clean_text(v_payload ->> 'declaration_read', 600) ELSE v_current ->> 'declaration_read' END,
    public.esign_default_declaration('read'));
  v_means := COALESCE(
    CASE WHEN v_payload ? 'declaration_means' THEN public.esign_clean_text(v_payload ->> 'declaration_means', 600) ELSE v_current ->> 'declaration_means' END,
    public.esign_default_declaration('means'));

  IF v_category IS NULL OR v_category NOT IN ('politica', 'consentimento', 'contrato', 'autorizacao', 'ciencia', 'outro') THEN
    RAISE EXCEPTION 'Escolha a categoria do documento.' USING ERRCODE = '22023';
  END IF;
  IF v_title IS NULL OR char_length(v_title) < 3 THEN
    RAISE EXCEPTION 'Informe o título do documento (de 3 a 120 letras).' USING ERRCODE = '22023';
  END IF;
  IF v_label IS NULL THEN
    RAISE EXCEPTION 'Informe a versão do documento (por exemplo 01/2027).' USING ERRCODE = '22023';
  END IF;
  IF v_mode NOT IN ('by_age', 'patient', 'guardian') THEN
    RAISE EXCEPTION 'Escolha quem assina: pela idade, o paciente ou o responsável.' USING ERRCODE = '22023';
  END IF;
  IF v_due IS NOT NULL AND v_due NOT BETWEEN 1 AND 365 THEN
    RAISE EXCEPTION 'O prazo sugerido vai de 1 a 365 dias.' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_read) < 20 OR char_length(v_means) < 20 THEN
    RAISE EXCEPTION 'As duas declarações de concordância precisam ter texto (mínimo 20 letras).' USING ERRCODE = '22023';
  END IF;

  IF v_version_id IS NULL THEN
    IF v_document_id IS NULL THEN
      INSERT INTO public.esign_documents (clinic_id, category, created_by)
      VALUES (v_clinic, v_category, v_uid)
      RETURNING id INTO v_document_id;
      PERFORM public.esign_log_event(v_clinic, 'documento_criado', 'staff', v_uid,
        v_document_id, NULL, NULL, NULL, jsonb_build_object('category', v_category));
    ELSE
      UPDATE public.esign_documents d SET category = v_category WHERE d.id = v_document_id AND d.clinic_id = v_clinic;
    END IF;
    IF EXISTS (SELECT 1 FROM public.esign_versions v WHERE v.document_id = v_document_id AND v.version_label = v_label) THEN
      RAISE EXCEPTION 'Já existe a versão % deste documento.', v_label USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.esign_versions (
      clinic_id, document_id, version_label, title, description, signer_mode,
      effective_from, due_days, declaration_read, declaration_means, created_by
    )
    VALUES (
      v_clinic, v_document_id, v_label, v_title, v_description, v_mode,
      v_effective, v_due, v_read, v_means, v_uid
    )
    RETURNING id, revision INTO v_version_id, v_revision;
    v_created := TRUE;
    PERFORM public.esign_log_event(v_clinic, 'versao_criada', 'staff', v_uid,
      v_document_id, v_version_id, NULL, NULL, jsonb_build_object('version_label', v_label));
  ELSE
    IF EXISTS (
      SELECT 1 FROM public.esign_versions v
       WHERE v.document_id = v_document_id AND v.version_label = v_label AND v.id <> v_version_id
    ) THEN
      RAISE EXCEPTION 'Já existe a versão % deste documento.', v_label USING ERRCODE = '22023';
    END IF;
    UPDATE public.esign_documents d SET category = v_category WHERE d.id = v_document_id AND d.clinic_id = v_clinic;
    UPDATE public.esign_versions v
       SET version_label = v_label, title = v_title, description = v_description,
           signer_mode = v_mode, effective_from = v_effective, due_days = v_due,
           declaration_read = v_read, declaration_means = v_means,
           revision = v.revision + 1, updated_at = pg_catalog.now()
     WHERE v.id = v_version_id
    RETURNING v.revision INTO v_revision;
  END IF;

  RETURN jsonb_build_object(
    'version_id', v_version_id, 'document_id', v_document_id,
    'revision', v_revision, 'created', v_created
  );
END;
$esign_save_draft$;

-- Anexa (ou troca) o PDF do rascunho. O arquivo chega em base64.
CREATE OR REPLACE FUNCTION public.esign_save_draft_pdf(
  p_version_id UUID,
  p_file_name TEXT,
  p_pdf_base64 TEXT,
  p_expected_revision INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_save_draft_pdf$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_status TEXT;
  v_revision INTEGER;
  v_bytes BYTEA;
  v_name TEXT := public.esign_clean_text(regexp_replace(COALESCE(p_file_name, ''), '^.*[\\/]', ''), 120);
  v_tail BYTEA;
  v_new_revision INTEGER;
BEGIN
  SELECT v.status, v.revision INTO v_status, v_revision
    FROM public.esign_versions v
   WHERE v.id = p_version_id AND v.clinic_id = v_clinic
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Versão não encontrada.' USING ERRCODE = '42501';
  END IF;
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'Esta versão já foi publicada e não muda. Crie uma nova versão.' USING ERRCODE = '22023';
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_revision THEN
    RAISE EXCEPTION 'Outra pessoa alterou este rascunho. Reabra para ver a versão mais nova.' USING ERRCODE = '40001';
  END IF;
  IF v_name IS NULL OR v_name !~* '\.pdf$' OR char_length(v_name) < 5 THEN
    RAISE EXCEPTION 'Envie um arquivo PDF (o nome termina em .pdf).' USING ERRCODE = '22023';
  END IF;

  BEGIN
    v_bytes := decode(COALESCE(p_pdf_base64, ''), 'base64');
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'O arquivo não chegou inteiro. Tente enviar de novo.' USING ERRCODE = '22023';
  END;
  IF octet_length(v_bytes) > 5242880 THEN
    RAISE EXCEPTION 'O PDF passa de 5 MB. Reduza o arquivo e envie de novo.' USING ERRCODE = '22023';
  END IF;
  IF octet_length(v_bytes) < 100 OR substring(v_bytes FROM 1 FOR 5) <> '\x255044462d'::bytea THEN
    RAISE EXCEPTION 'Este arquivo não é um PDF.' USING ERRCODE = '22023';
  END IF;
  v_tail := substring(v_bytes FROM greatest(octet_length(v_bytes) - 1023, 1));
  IF position('\x2525454f46'::bytea IN v_tail) = 0 THEN
    RAISE EXCEPTION 'O PDF parece cortado no fim. Salve o arquivo de novo e envie outra vez.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.esign_version_pdfs (version_id, content, byte_size, file_name)
  VALUES (p_version_id, v_bytes, octet_length(v_bytes), v_name)
  ON CONFLICT ON CONSTRAINT esign_version_pdfs_pkey DO UPDATE
    SET content = EXCLUDED.content,
        byte_size = EXCLUDED.byte_size,
        file_name = EXCLUDED.file_name,
        uploaded_at = timezone('utc', pg_catalog.now());

  UPDATE public.esign_versions v
     SET original_name = v_name, revision = v.revision + 1, updated_at = pg_catalog.now()
   WHERE v.id = p_version_id
  RETURNING v.revision INTO v_new_revision;

  RETURN jsonb_build_object('version_id', p_version_id, 'revision', v_new_revision,
                            'file_name', v_name, 'size', octet_length(v_bytes));
END;
$esign_save_draft_pdf$;

-- Publica: confere, calcula o SHA-256 do PDF NO BANCO, congela e, se havia
-- uma versão anterior valendo, marca-a como substituída (e fecha os pedidos
-- ainda abertos dela: quem precisa da versão nova ganha pedido novo).
CREATE OR REPLACE FUNCTION public.esign_publish_version(p_version_id UUID, p_expected_revision INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_publish_version$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_uid UUID := auth.uid();
  v_ver RECORD;
  v_sha TEXT;
  v_size INTEGER;
  v_name TEXT;
  v_prev UUID;
  v_superseded INTEGER := 0;
  v_published_at TIMESTAMPTZ;
BEGIN
  SELECT v.id, v.document_id, v.status, v.revision, v.title, v.version_label, v.effective_from
    INTO v_ver
    FROM public.esign_versions v
   WHERE v.id = p_version_id AND v.clinic_id = v_clinic
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Versão não encontrada.' USING ERRCODE = '42501';
  END IF;
  IF v_ver.status <> 'draft' THEN
    RAISE EXCEPTION 'Esta versão já foi publicada.' USING ERRCODE = '22023';
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_ver.revision THEN
    RAISE EXCEPTION 'Outra pessoa alterou este rascunho. Reabra para ver a versão mais nova.' USING ERRCODE = '40001';
  END IF;
  IF v_ver.effective_from IS NULL THEN
    RAISE EXCEPTION 'Informe a data de início da vigência antes de publicar.' USING ERRCODE = '22023';
  END IF;

  SELECT encode(extensions.digest(p.content, 'sha256'), 'hex'), octet_length(p.content), p.file_name
    INTO v_sha, v_size, v_name
    FROM public.esign_version_pdfs p
   WHERE p.version_id = p_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Anexe o PDF do documento antes de publicar.' USING ERRCODE = '22023';
  END IF;

  -- Duas publicações do mesmo documento ao mesmo tempo esperam uma pela outra.
  PERFORM pg_advisory_xact_lock(hashtextextended('esign_doc:' || v_ver.document_id::text, 0));

  SELECT v.id INTO v_prev
    FROM public.esign_versions v
   WHERE v.document_id = v_ver.document_id
     AND v.status = 'published'
     AND v.superseded_at IS NULL
     AND v.id <> p_version_id
   ORDER BY v.published_at DESC
   LIMIT 1
     FOR UPDATE;

  v_published_at := pg_catalog.now();
  UPDATE public.esign_versions v
     SET status = 'published', original_sha256 = v_sha, original_size = v_size, original_name = v_name,
         published_at = v_published_at, published_by = v_uid,
         revision = v.revision + 1, updated_at = v_published_at
   WHERE v.id = p_version_id;

  PERFORM public.esign_log_event(v_clinic, 'versao_publicada', 'staff', v_uid,
    v_ver.document_id, p_version_id, NULL, NULL,
    jsonb_build_object('version_label', v_ver.version_label, 'sha256', v_sha, 'size', v_size));

  IF v_prev IS NOT NULL THEN
    UPDATE public.esign_versions v
       SET superseded_at = v_published_at, superseded_by = p_version_id
     WHERE v.id = v_prev;
    UPDATE public.esign_requests r
       SET status = 'superseded', updated_at = v_published_at
     WHERE r.version_id = v_prev AND r.status IN ('pending', 'viewed', 'expired');
    GET DIAGNOSTICS v_superseded = ROW_COUNT;
    PERFORM public.esign_log_event(v_clinic, 'versao_substituida', 'staff', v_uid,
      v_ver.document_id, v_prev, NULL, NULL,
      jsonb_build_object('superseded_by', p_version_id, 'requests_closed', v_superseded));
  END IF;

  RETURN jsonb_build_object('version_id', p_version_id, 'sha256', v_sha, 'size', v_size,
                            'published_at', v_published_at, 'requests_closed', v_superseded);
END;
$esign_publish_version$;

-- Descarta um rascunho (só rascunho; versão publicada nunca sai).
CREATE OR REPLACE FUNCTION public.esign_discard_draft(p_version_id UUID)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_discard_draft$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_uid UUID := auth.uid();
  v_ver RECORD;
BEGIN
  SELECT v.id, v.document_id, v.status, v.version_label INTO v_ver
    FROM public.esign_versions v
   WHERE v.id = p_version_id AND v.clinic_id = v_clinic
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Versão não encontrada.' USING ERRCODE = '42501';
  END IF;
  IF v_ver.status <> 'draft' THEN
    RAISE EXCEPTION 'Versão publicada não se descarta: ela fica no histórico.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.esign_versions v WHERE v.id = p_version_id;
  IF NOT EXISTS (SELECT 1 FROM public.esign_versions v WHERE v.document_id = v_ver.document_id) THEN
    DELETE FROM public.esign_documents d WHERE d.id = v_ver.document_id;
  END IF;
  PERFORM public.esign_log_event(v_clinic, 'rascunho_descartado', 'staff', v_uid,
    v_ver.document_id, p_version_id, NULL, NULL, jsonb_build_object('version_label', v_ver.version_label));
END;
$esign_discard_draft$;

-- O PDF original (rascunho ou publicado), em base64, para a administração
-- conferir e baixar. Baixar um publicado entra na trilha.
CREATE OR REPLACE FUNCTION public.esign_read_original(p_version_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_read_original$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_uid UUID := auth.uid();
  v_ver RECORD;
  v_pdf RECORD;
BEGIN
  SELECT v.id, v.document_id, v.status, v.original_sha256 INTO v_ver
    FROM public.esign_versions v
   WHERE v.id = p_version_id AND v.clinic_id = v_clinic;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Versão não encontrada.' USING ERRCODE = '42501';
  END IF;
  SELECT p.file_name, p.byte_size, p.content INTO v_pdf
    FROM public.esign_version_pdfs p
   WHERE p.version_id = p_version_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Esta versão ainda não tem PDF.' USING ERRCODE = '22023';
  END IF;
  IF v_ver.status = 'published' THEN
    PERFORM public.esign_log_event(v_clinic, 'original_baixado', 'staff', v_uid,
      v_ver.document_id, p_version_id, NULL, NULL, '{}'::jsonb);
  END IF;
  RETURN jsonb_build_object(
    'file_name', v_pdf.file_name, 'size', v_pdf.byte_size, 'sha256', v_ver.original_sha256,
    'pdf_base64', replace(encode(v_pdf.content, 'base64'), E'\n', '')
  );
END;
$esign_read_original$;

-- Versões do documento com a contagem de pedidos por situação. A recepção
-- só vê as publicadas; rascunho é da administração.
CREATE OR REPLACE FUNCTION public.esign_list_versions()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_list_versions$
DECLARE
  v_clinic UUID := public.esign_require(FALSE);
  v_manage BOOLEAN := public.can_manage_patient_portal(public.user_clinic_id(auth.uid()), auth.uid());
  v_result JSONB;
BEGIN
  PERFORM public.esign_expire_overdue(v_clinic);

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'version_id', v.id,
      'document_id', v.document_id,
      'category', d.category,
      'title', v.title,
      'version_label', v.version_label,
      'description', v.description,
      'status', v.status,
      'signer_mode', v.signer_mode,
      'effective_from', v.effective_from,
      'due_days', v.due_days,
      'declaration_read', v.declaration_read,
      'declaration_means', v.declaration_means,
      'original_name', v.original_name,
      'original_size', v.original_size,
      'original_sha256', v.original_sha256,
      'has_pdf', EXISTS (SELECT 1 FROM public.esign_version_pdfs p WHERE p.version_id = v.id),
      'revision', v.revision,
      'published_at', v.published_at,
      'superseded_at', v.superseded_at,
      'superseded_by', v.superseded_by,
      'created_at', v.created_at,
      'counts', (
        SELECT jsonb_build_object(
          'total', count(*),
          'pending', count(*) FILTER (WHERE r.status = 'pending'),
          'viewed', count(*) FILTER (WHERE r.status = 'viewed'),
          'signed', count(*) FILTER (WHERE r.status = 'signed'),
          'refused', count(*) FILTER (WHERE r.status = 'refused'),
          'expired', count(*) FILTER (WHERE r.status = 'expired'),
          'cancelled', count(*) FILTER (WHERE r.status = 'cancelled'),
          'superseded', count(*) FILTER (WHERE r.status = 'superseded')
        )
        FROM public.esign_requests r
        WHERE r.version_id = v.id
      )
    ) ORDER BY d.created_at DESC, v.created_at DESC), '[]'::jsonb)
    INTO v_result
    FROM public.esign_versions v
    JOIN public.esign_documents d ON d.id = v.document_id
   WHERE v.clinic_id = v_clinic
     AND (v_manage OR v.status = 'published');
  RETURN v_result;
END;
$esign_list_versions$;

-- ----------------------------------------------------------
-- 8. RPCs da administração: envio, link, andamento
-- ----------------------------------------------------------

-- Cria os pedidos. p_scope: {mode:'patients', patient_ids:[…]} |
-- {mode:'all_active'} | {mode:'discipline', discipline:'psicologia'} |
-- {mode:'signed_version', version_id:'…'} (quem já assinou a versão
-- anterior). p_options: {signer_role:'patient'|'guardian', due_on:'AAAA-MM-DD'}.
-- Quem já tem pedido valendo é pulado (nunca duplica). Máximo 2000 por vez.
CREATE OR REPLACE FUNCTION public.esign_dispatch(p_version_id UUID, p_scope JSONB, p_options JSONB DEFAULT '{}'::jsonb)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_dispatch$
DECLARE
  c_max CONSTANT INTEGER := 2000;
  v_clinic UUID := public.esign_require(TRUE);
  v_uid UUID := auth.uid();
  v_scope JSONB := COALESCE(p_scope, '{}'::jsonb);
  v_options JSONB := COALESCE(p_options, '{}'::jsonb);
  v_mode TEXT := v_scope ->> 'mode';
  v_ver RECORD;
  v_ids UUID[] := ARRAY[]::UUID[];
  v_discipline TEXT;
  v_from_version UUID;
  v_override TEXT := NULLIF(v_options ->> 'signer_role', '');
  v_due_on DATE := NULLIF(v_options ->> 'due_on', '')::date;
  v_due_at TIMESTAMPTZ;
  v_today DATE := public.finance_today();
  v_pat RECORD;
  v_role TEXT;
  v_token TEXT;
  v_request UUID;
  v_missing TEXT[];
  n_seen INTEGER := 0;
  n_created INTEGER := 0;
  n_existing INTEGER := 0;
  n_inactive INTEGER := 0;
  n_unavailable INTEGER := 0;
  n_not_found INTEGER := 0;
BEGIN
  SELECT v.id, v.document_id, v.status, v.superseded_at, v.signer_mode, v.due_days
    INTO v_ver
    FROM public.esign_versions v
   WHERE v.id = p_version_id AND v.clinic_id = v_clinic;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Versão não encontrada.' USING ERRCODE = '42501';
  END IF;
  IF v_ver.status <> 'published' THEN
    RAISE EXCEPTION 'Publique a versão antes de enviar para assinatura.' USING ERRCODE = '22023';
  END IF;
  IF v_ver.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION 'Esta versão foi substituída por outra mais nova: envie a versão atual.' USING ERRCODE = '22023';
  END IF;
  IF v_override IS NOT NULL AND v_override NOT IN ('patient', 'guardian') THEN
    RAISE EXCEPTION 'Escolha quem assina: o paciente ou o responsável.' USING ERRCODE = '22023';
  END IF;
  IF v_mode IS NULL OR v_mode NOT IN ('patients', 'all_active', 'discipline', 'signed_version') THEN
    RAISE EXCEPTION 'Escolha para quem enviar.' USING ERRCODE = '22023';
  END IF;

  IF v_mode = 'patients' THEN
    IF jsonb_typeof(v_scope -> 'patient_ids') IS DISTINCT FROM 'array'
       OR jsonb_array_length(v_scope -> 'patient_ids') = 0 THEN
      RAISE EXCEPTION 'Escolha pelo menos um paciente.' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(v_scope -> 'patient_ids') > c_max THEN
      RAISE EXCEPTION 'Envie para no máximo % pacientes por vez.', c_max USING ERRCODE = '22023';
    END IF;
    SELECT COALESCE(array_agg(DISTINCT u.id), ARRAY[]::UUID[])
      INTO v_ids
      FROM (SELECT public.esign_uuid(x) AS id FROM jsonb_array_elements_text(v_scope -> 'patient_ids') x) u
     WHERE u.id IS NOT NULL;
  ELSIF v_mode = 'discipline' THEN
    v_discipline := public.esign_clean_text(v_scope ->> 'discipline', 30);
    IF v_discipline IS NULL OR v_discipline !~ '^[a-z_]{2,30}$' THEN
      RAISE EXCEPTION 'Escolha a especialidade.' USING ERRCODE = '22023';
    END IF;
  ELSIF v_mode = 'signed_version' THEN
    v_from_version := public.esign_uuid(v_scope ->> 'version_id');
    IF v_from_version IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.esign_versions v WHERE v.id = v_from_version AND v.clinic_id = v_clinic
    ) THEN
      RAISE EXCEPTION 'Escolha a versão anterior.' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_due_on IS NOT NULL THEN
    v_due_at := public.esign_end_of_day(v_due_on);
    IF v_due_at <= pg_catalog.now() THEN
      RAISE EXCEPTION 'O prazo precisa ser uma data a partir de hoje.' USING ERRCODE = '22023';
    END IF;
  ELSIF v_ver.due_days IS NOT NULL THEN
    v_due_at := public.esign_end_of_day(v_today + v_ver.due_days);
  END IF;

  FOR v_pat IN
    SELECT p.id, p.birth_date, p.archived_at, p.suspended_at, p.erased_at
      FROM public.patients p
     WHERE p.clinic_id = v_clinic
       AND (
         (v_mode = 'patients' AND p.id = ANY (v_ids))
         OR v_mode = 'all_active'
         OR (v_mode = 'discipline' AND EXISTS (
               SELECT 1 FROM public.patient_enrollments e
                WHERE e.patient_id = p.id AND e.discipline = v_discipline AND e.status = 'active'))
         OR (v_mode = 'signed_version' AND EXISTS (
               SELECT 1 FROM public.esign_requests r
                WHERE r.patient_id = p.id AND r.version_id = v_from_version AND r.status = 'signed'))
       )
     ORDER BY p.name, p.id
  LOOP
    n_seen := n_seen + 1;
    IF n_seen > c_max THEN
      RAISE EXCEPTION 'Esta escolha passa de % pacientes. Divida em grupos menores (por especialidade, por exemplo).', c_max
        USING ERRCODE = '22023';
    END IF;

    IF v_pat.erased_at IS NOT NULL OR v_pat.archived_at IS NOT NULL THEN
      n_unavailable := n_unavailable + 1;
      CONTINUE;
    END IF;
    IF v_pat.suspended_at IS NOT NULL AND v_mode <> 'patients' THEN
      n_inactive := n_inactive + 1;
      CONTINUE;
    END IF;

    v_role := COALESCE(
      v_override,
      CASE v_ver.signer_mode
        WHEN 'patient' THEN 'patient'
        WHEN 'guardian' THEN 'guardian'
        ELSE CASE
          WHEN v_pat.birth_date IS NOT NULL
               AND pg_catalog.date_part('year', pg_catalog.age(v_today::timestamp, v_pat.birth_date::timestamp)) < 18
            THEN 'guardian'
          ELSE 'patient'
        END
      END
    );

    v_token := public.esign_new_token();
    v_request := NULL;
    INSERT INTO public.esign_requests (
      clinic_id, version_id, patient_id, signer_role,
      link_token_hash, link_token_encrypted, due_at, created_by
    )
    VALUES (
      v_clinic, p_version_id, v_pat.id, v_role,
      encode(extensions.digest(v_token, 'sha256'), 'hex'),
      extensions.pgp_sym_encrypt(v_token, public.get_clinical_encryption_key()),
      v_due_at, v_uid
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_request;
    IF v_request IS NULL THEN
      n_existing := n_existing + 1;
      CONTINUE;
    END IF;

    -- O link só serve com o login da Área do Paciente: garante que o
    -- paciente tenha código (não reativa acesso desligado nem destrava).
    IF v_pat.birth_date IS NOT NULL THEN
      PERFORM public.portal_ensure_access_row(v_pat.id);
    END IF;

    v_missing := public.esign_signer_missing(v_pat.id, v_role);
    PERFORM public.esign_log_event(v_clinic, 'pedido_criado', 'staff', v_uid,
      v_ver.document_id, p_version_id, v_request, v_pat.id,
      jsonb_build_object('signer_role', v_role, 'due_at', v_due_at, 'missing', to_jsonb(v_missing)));
    n_created := n_created + 1;
  END LOOP;

  IF v_mode = 'patients' THEN
    n_not_found := GREATEST(cardinality(v_ids) - n_seen, 0);
  END IF;

  RETURN jsonb_build_object(
    'created', n_created,
    'skipped_existing', n_existing,
    'skipped_inactive', n_inactive,
    'skipped_unavailable', n_unavailable,
    'not_found', n_not_found
  );
END;
$esign_dispatch$;

-- Lista os pedidos com situação, contagens e o que falta no cadastro.
-- p_filters: version_id, document_id, status, discipline, search, limit
-- (até 200, padrão 50), offset. As contagens obedecem aos filtros, menos
-- o de situação. Passa de prazo aqui vira "expirado" de verdade.
CREATE OR REPLACE FUNCTION public.esign_list_requests(p_filters JSONB DEFAULT '{}'::jsonb)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_list_requests$
DECLARE
  v_clinic UUID := public.esign_require(FALSE);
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
        'disciplines', g.disciplines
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

-- O token do link, para a administração ou a recepção copiarem de novo.
-- Só enquanto o pedido está aberto e no prazo. Entra na trilha.
CREATE OR REPLACE FUNCTION public.esign_get_request_link(p_request_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_get_request_link$
DECLARE
  v_clinic UUID := public.esign_require(FALSE);
  v_uid UUID := auth.uid();
  v_row RECORD;
  v_token TEXT;
BEGIN
  SELECT r.id, r.version_id, r.patient_id, r.status, r.due_at, r.link_token_encrypted, v.document_id
    INTO v_row
    FROM public.esign_requests r
    JOIN public.esign_versions v ON v.id = r.version_id
   WHERE r.id = p_request_id AND r.clinic_id = v_clinic;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado.' USING ERRCODE = '42501';
  END IF;
  IF public.esign_effective_status(v_row.status, v_row.due_at) NOT IN ('pending', 'viewed') THEN
    RAISE EXCEPTION 'Este pedido já fechou: foi assinado, recusado, cancelado, substituído ou passou do prazo. Para reabrir, a administração renova o pedido.'
      USING ERRCODE = '22023';
  END IF;

  v_token := extensions.pgp_sym_decrypt(v_row.link_token_encrypted, public.get_clinical_encryption_key());
  PERFORM public.esign_log_event(v_clinic, 'link_copiado', 'staff', v_uid,
    v_row.document_id, v_row.version_id, v_row.id, v_row.patient_id, '{}'::jsonb);
  RETURN v_token;
END;
$esign_get_request_link$;

-- Cancela um pedido aberto, com motivo (de 3 a 200 letras).
CREATE OR REPLACE FUNCTION public.esign_cancel_request(p_request_id UUID, p_reason TEXT)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_cancel_request$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_uid UUID := auth.uid();
  v_reason TEXT := public.esign_clean_text(p_reason, 200);
  v_row RECORD;
BEGIN
  IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
    RAISE EXCEPTION 'Diga o motivo do cancelamento (de 3 a 200 letras).' USING ERRCODE = '22023';
  END IF;
  SELECT r.id, r.version_id, r.patient_id, r.status, v.document_id INTO v_row
    FROM public.esign_requests r
    JOIN public.esign_versions v ON v.id = r.version_id
   WHERE r.id = p_request_id AND r.clinic_id = v_clinic
     FOR UPDATE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado.' USING ERRCODE = '42501';
  END IF;
  IF v_row.status NOT IN ('pending', 'viewed', 'expired') THEN
    RAISE EXCEPTION 'Este pedido já foi encerrado e não se cancela.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.esign_requests r
     SET status = 'cancelled', cancelled_at = pg_catalog.now(), cancel_reason = v_reason, updated_at = pg_catalog.now()
   WHERE r.id = p_request_id;
  PERFORM public.esign_log_event(v_clinic, 'pedido_cancelado', 'staff', v_uid,
    v_row.document_id, v_row.version_id, v_row.id, v_row.patient_id, '{}'::jsonb);
END;
$esign_cancel_request$;

-- Renova um pedido aberto ou vencido: link novo (o antigo deixa de valer),
-- prazo novo (p_due_on, ou o prazo sugerido da versão a partir de hoje, ou
-- sem prazo) e, se estava expirado, volta a pendente.
CREATE OR REPLACE FUNCTION public.esign_renew_request(p_request_id UUID, p_due_on DATE DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_renew_request$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_uid UUID := auth.uid();
  v_row RECORD;
  v_due_at TIMESTAMPTZ;
  v_token TEXT;
BEGIN
  SELECT r.id, r.version_id, r.patient_id, r.status, v.document_id, v.due_days, v.superseded_at INTO v_row
    FROM public.esign_requests r
    JOIN public.esign_versions v ON v.id = r.version_id
   WHERE r.id = p_request_id AND r.clinic_id = v_clinic
     FOR UPDATE OF r;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado.' USING ERRCODE = '42501';
  END IF;
  IF v_row.status NOT IN ('pending', 'viewed', 'expired') THEN
    RAISE EXCEPTION 'Este pedido já foi encerrado. Para pedir de novo, envie outro pedido.' USING ERRCODE = '22023';
  END IF;
  IF v_row.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION 'Esta versão foi substituída: envie a versão atual.' USING ERRCODE = '22023';
  END IF;

  IF p_due_on IS NOT NULL THEN
    v_due_at := public.esign_end_of_day(p_due_on);
    IF v_due_at <= pg_catalog.now() THEN
      RAISE EXCEPTION 'O prazo precisa ser uma data a partir de hoje.' USING ERRCODE = '22023';
    END IF;
  ELSIF v_row.due_days IS NOT NULL THEN
    v_due_at := public.esign_end_of_day(public.finance_today() + v_row.due_days);
  END IF;

  v_token := public.esign_new_token();
  UPDATE public.esign_requests r
     SET link_token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex'),
         link_token_encrypted = extensions.pgp_sym_encrypt(v_token, public.get_clinical_encryption_key()),
         due_at = v_due_at,
         status = CASE WHEN r.status = 'expired' THEN 'pending' ELSE r.status END,
         failed_attempts = 0,
         locked_at = NULL,
         updated_at = pg_catalog.now()
   WHERE r.id = p_request_id;
  PERFORM public.esign_log_event(v_clinic, 'pedido_renovado', 'staff', v_uid,
    v_row.document_id, v_row.version_id, v_row.id, v_row.patient_id,
    jsonb_build_object('due_at', v_due_at));
END;
$esign_renew_request$;

-- Confere a cadeia de hash da trilha da instituição, do primeiro ao último
-- evento. ok=false devolve a primeira linha quebrada (alteração, buraco ou
-- troca de ordem).
CREATE OR REPLACE FUNCTION public.esign_verify_chain()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $esign_verify_chain$
DECLARE
  v_clinic UUID := public.esign_require(TRUE);
  v_prev TEXT := repeat('0', 64);
  v_expected BIGINT := 1;
  v_count BIGINT := 0;
  v_broken BIGINT;
  v_row RECORD;
BEGIN
  FOR v_row IN
    SELECT e.* FROM public.esign_events e WHERE e.clinic_id = v_clinic ORDER BY e.seq
  LOOP
    IF v_row.seq <> v_expected
       OR v_row.prev_hash <> v_prev
       OR v_row.event_hash <> public.esign_event_hash(
            v_prev, v_row.seq, v_row.clinic_id, v_row.occurred_at, v_row.kind, v_row.actor_kind,
            v_row.actor_user_id, v_row.document_id, v_row.version_id, v_row.request_id,
            v_row.patient_id, v_row.details) THEN
      v_broken := v_row.seq;
      EXIT;
    END IF;
    v_prev := v_row.event_hash;
    v_expected := v_expected + 1;
    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', v_broken IS NULL,
    'events', v_count,
    'first_broken_seq', v_broken,
    'head_hash', CASE WHEN v_count = 0 THEN NULL ELSE v_prev END
  );
END;
$esign_verify_chain$;

-- ----------------------------------------------------------
-- 9. Permissões das RPCs
-- ----------------------------------------------------------
DO $esign_grants$
DECLARE
  v_sig TEXT;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'esign_save_draft(jsonb)',
    'esign_save_draft_pdf(uuid,text,text,integer)',
    'esign_publish_version(uuid,integer)',
    'esign_discard_draft(uuid)',
    'esign_read_original(uuid)',
    'esign_list_versions()',
    'esign_dispatch(uuid,jsonb,jsonb)',
    'esign_list_requests(jsonb)',
    'esign_get_request_link(uuid)',
    'esign_cancel_request(uuid,text)',
    'esign_renew_request(uuid,date)',
    'esign_verify_chain()'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', v_sig);
  END LOOP;
END;
$esign_grants$;
