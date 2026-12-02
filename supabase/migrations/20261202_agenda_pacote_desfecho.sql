-- Desfecho do pacote da Agenda (02/12/2026, pedido das profissionais).
--
-- Quando o pacote (sessões com o mesmo recurrence_group_id) acaba, a
-- Agenda avisa e a pessoa escolhe: acabou (avaliação concluída), pausou ou
-- parou. "Adicionar sessões" não grava nada aqui: abre o agendamento.
--
-- É decisão ADMINISTRATIVA da Agenda, não prontuário: só um código
-- fechado, sem texto livre e sem paciente. O paciente se acha pelo
-- agendamento da série, então a exclusão de paciente não deixa dado
-- pessoal aqui (por isso a tabela fica fora de admin_decide_patient_deletion).
--
-- Histórico não se edita nem se apaga: a decisão mais nova vale. Ela vale
-- para aquele fim (last_session_at); se o pacote ganhar mais sessões, o
-- aviso volta no fim novo.
-- Gravar só pela função (RLS ligada, sem policy de escrita).

CREATE TABLE IF NOT EXISTS public.agenda_package_outcomes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id UUID NOT NULL REFERENCES public.clinics(id) ON DELETE CASCADE,
  recurrence_group_id UUID NOT NULL,
  outcome TEXT NOT NULL,
  last_session_at TIMESTAMPTZ NOT NULL,
  decided_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT agenda_package_outcomes_outcome_check
    CHECK (outcome IS NOT NULL AND outcome IN ('completed', 'paused', 'stopped'))
);

CREATE INDEX IF NOT EXISTS agenda_package_outcomes_group_idx
  ON public.agenda_package_outcomes (recurrence_group_id, decided_at DESC);

ALTER TABLE public.agenda_package_outcomes ENABLE ROW LEVEL SECURITY;

-- Leitura: quem já vê a agenda da clínica. Escrita: só pela função.
DROP POLICY IF EXISTS agenda_package_outcomes_select ON public.agenda_package_outcomes;
CREATE POLICY agenda_package_outcomes_select ON public.agenda_package_outcomes
  FOR SELECT TO authenticated
  USING (public.can_manage_agenda(clinic_id) OR public.is_super_admin());

REVOKE ALL ON public.agenda_package_outcomes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.agenda_package_outcomes TO authenticated;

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
  IF p_outcome IS NULL OR p_outcome NOT IN ('completed', 'paused', 'stopped') THEN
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
    RAISE EXCEPTION 'Sem permissão para registrar o desfecho deste pacote.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.agenda_package_outcomes (clinic_id, recurrence_group_id, outcome, last_session_at, decided_by)
  VALUES (v_clinic, p_group_id, p_outcome, p_last_session_at, auth.uid())
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.agenda_set_package_outcome(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agenda_set_package_outcome(UUID, TEXT, TIMESTAMPTZ) TO authenticated;
