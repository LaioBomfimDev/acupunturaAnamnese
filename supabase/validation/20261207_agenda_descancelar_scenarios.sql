-- Validação da 20261207 em BEGIN … ROLLBACK (nada fica gravado).
-- Usa um atendimento que já tem evolução e um sem; só mostra OK/FALHOU,
-- sem nome, id ou texto de paciente.
BEGIN;

DO $$
DECLARE
  v_evolved UUID;
  v_free UUID;
BEGIN
  SELECT pe.appointment_id INTO v_evolved
  FROM public.patient_evolutions pe
  WHERE pe.appointment_id IS NOT NULL
  LIMIT 1;

  IF v_evolved IS NULL THEN
    RAISE EXCEPTION 'sem atendimento evoluído para validar';
  END IF;

  BEGIN
    UPDATE public.appointments SET status = 'scheduled' WHERE id = v_evolved;
    RAISE EXCEPTION 'FALHOU: evoluído voltou para Agendado';
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'OK: evoluído não volta para Agendado';
  END;

  SELECT a.id INTO v_free
  FROM public.appointments a
  WHERE a.kind = 'appointment' AND a.status = 'scheduled' AND a.starts_at > now()
    AND NOT EXISTS (SELECT 1 FROM public.patient_evolutions pe WHERE pe.appointment_id = a.id)
  LIMIT 1;

  IF v_free IS NOT NULL THEN
    UPDATE public.appointments SET status = 'cancelled' WHERE id = v_free;
    UPDATE public.appointments SET status = 'scheduled' WHERE id = v_free;
    IF EXISTS (SELECT 1 FROM public.appointments WHERE id = v_free AND status = 'scheduled') THEN
      RAISE NOTICE 'OK: sem evolução cancela e volta';
    END IF;
  END IF;
END;
$$;

ROLLBACK;
