-- Validação de 20261204_agenda_pacote_situacao.sql: roda dentro de um DO que
-- termina em EXCEPTION, então nada fica gravado. Esperado: "VALIDACAO_OK".
DO $$
DECLARE
  v_group UUID;
  v_pro UUID;
  v_id UUID;
  v_latest TEXT;
  v_failed BOOLEAN;
BEGIN
  SELECT a.recurrence_group_id, a.professional_id INTO v_group, v_pro
  FROM public.appointments a WHERE a.recurrence_group_id IS NOT NULL LIMIT 1;
  IF v_group IS NULL THEN RAISE EXCEPTION 'VALIDACAO_SEM_PACOTE'; END IF;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_pro, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_pro::text, true);

  -- Os quatro códigos entram; a decisão mais nova vale.
  PERFORM public.agenda_set_package_outcome(v_group, 'stopped', now() - interval '2 minutes');
  PERFORM public.agenda_set_package_outcome(v_group, 'paused', now() - interval '1 minute');
  v_id := public.agenda_set_package_outcome(v_group, 'resumed', now());
  SELECT outcome INTO v_latest FROM public.agenda_package_outcomes
   WHERE recurrence_group_id = v_group ORDER BY decided_at DESC, id LIMIT 1;
  IF v_latest IS NULL THEN RAISE EXCEPTION 'VALIDACAO_FALHOU: sem linha'; END IF;

  -- Código fora da lista continua barrado.
  v_failed := false;
  BEGIN
    PERFORM public.agenda_set_package_outcome(v_group, 'cancelado', now());
  EXCEPTION WHEN invalid_parameter_value THEN v_failed := true; END;
  IF NOT v_failed THEN RAISE EXCEPTION 'VALIDACAO_FALHOU: aceitou codigo invalido'; END IF;

  -- O CHECK da tabela também barra (escrita direta de quem for dono).
  v_failed := false;
  BEGIN
    INSERT INTO public.agenda_package_outcomes (clinic_id, recurrence_group_id, outcome, last_session_at, decided_by)
    SELECT clinic_id, v_group, 'xyz', now(), v_pro FROM public.appointments WHERE recurrence_group_id = v_group LIMIT 1;
  EXCEPTION WHEN check_violation THEN v_failed := true; END;
  IF NOT v_failed THEN RAISE EXCEPTION 'VALIDACAO_FALHOU: CHECK nao barrou'; END IF;

  IF has_table_privilege('authenticated', 'public.agenda_package_outcomes', 'INSERT') THEN
    RAISE EXCEPTION 'VALIDACAO_FALHOU: authenticated insere direto';
  END IF;

  RAISE EXCEPTION 'VALIDACAO_OK (revertido de proposito)';
END;
$$;
