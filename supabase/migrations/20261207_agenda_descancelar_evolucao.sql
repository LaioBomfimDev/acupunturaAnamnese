-- Descancelar na Agenda (07/12/2026): atendimento com evolução escrita não
-- volta a ficar em aberto (Agendado) nem vira cancelamento da clínica, para
-- a evolução não ficar presa a um atendimento que "não aconteceu".
-- No banco porque a RLS esconde de recepção e colegas as evoluções dos
-- outros: a tela não consegue conferir sozinha.
-- Reverter: DROP TRIGGER trg_appointments_keep_evolved_status.
CREATE OR REPLACE FUNCTION public.appointments_keep_evolved_status()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status IS DISTINCT FROM NEW.status
     AND NEW.status IN ('scheduled', 'ready', 'cancelled')
     AND EXISTS (SELECT 1 FROM public.patient_evolutions pe WHERE pe.appointment_id = OLD.id)
  THEN
    RAISE EXCEPTION 'appointment_has_evolution: este atendimento já tem evolução escrita.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.appointments_keep_evolved_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_appointments_keep_evolved_status ON public.appointments;
CREATE TRIGGER trg_appointments_keep_evolved_status
  BEFORE UPDATE OF status ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION public.appointments_keep_evolved_status();
