-- Situação do pacote em TODO pacote da Agenda (04/12/2026).
--
-- Antes (20261202) o desfecho só aparecia no aviso "Pacote acabando". Agora
-- a janela "Sessões do pacote" tem a seção "Situação do pacote" em qualquer
-- pacote: Acabou, Pausou, Parou e "Voltou / em andamento" (desfaz).
--
-- 'resumed' (voltou) é só mais um registro no histórico: a decisão mais nova
-- vale, então 'resumed' limpa a situação sem apagar nada. Continua sendo um
-- código fechado, sem paciente e sem texto.
--
-- O que muda: o CHECK passa a aceitar 'resumed' e a função aceita o mesmo
-- código. Nenhuma linha existente é tocada.

ALTER TABLE public.agenda_package_outcomes
  DROP CONSTRAINT IF EXISTS agenda_package_outcomes_outcome_check;
ALTER TABLE public.agenda_package_outcomes
  ADD CONSTRAINT agenda_package_outcomes_outcome_check
  CHECK (outcome IS NOT NULL AND outcome IN ('completed', 'paused', 'stopped', 'resumed'));

CREATE OR REPLACE FUNCTION public.agenda_set_package_outcome(
  p_group_id UUID,
  p_outcome TEXT,
  p_last_session_at TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_clinic UUID;
  v_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sessão expirada. Entre de novo.' USING ERRCODE = '42501';
  END IF;
  IF p_group_id IS NULL OR p_last_session_at IS NULL THEN
    RAISE EXCEPTION 'Pacote não informado.' USING ERRCODE = '22023';
  END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('completed', 'paused', 'stopped', 'resumed') THEN
    RAISE EXCEPTION 'Desfecho inválido.' USING ERRCODE = '22023';
  END IF;

  -- A clínica vem do próprio pacote, nunca do aparelho.
  SELECT a.clinic_id INTO v_clinic
  FROM public.appointments a
  WHERE a.recurrence_group_id = p_group_id
  LIMIT 1;

  IF v_clinic IS NULL THEN
    RAISE EXCEPTION 'Pacote não encontrado.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.can_manage_agenda(v_clinic) THEN
    RAISE EXCEPTION 'Sem permissão para registrar a situação deste pacote.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.agenda_package_outcomes (clinic_id, recurrence_group_id, outcome, last_session_at, decided_by)
  VALUES (v_clinic, p_group_id, p_outcome, p_last_session_at, auth.uid())
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.agenda_set_package_outcome(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agenda_set_package_outcome(UUID, TEXT, TIMESTAMPTZ) TO authenticated;
