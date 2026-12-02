-- Validação de 20261202_agenda_pacote_desfecho.sql: chama a função de verdade.
-- Tudo roda dentro de um DO que termina em EXCEPTION, então nada fica gravado.
-- Resultado esperado: erro com a mensagem "VALIDACAO_OK ...".
DO $$
DECLARE
  v_group UUID;
  v_pro UUID;
  v_clinic UUID;
  v_id UUID;
  v_count INT;
  v_failed BOOLEAN;
BEGIN
  SELECT a.recurrence_group_id, a.professional_id, a.clinic_id
    INTO v_group, v_pro, v_clinic
  FROM public.appointments a
  WHERE a.recurrence_group_id IS NOT NULL
  LIMIT 1;

  IF v_group IS NULL THEN
    RAISE EXCEPTION 'VALIDACAO_SEM_PACOTE: nenhuma série para testar';
  END IF;

  -- Sem login: recusa.
  BEGIN
    PERFORM public.agenda_set_package_outcome(v_group, 'paused', now());
    RAISE EXCEPTION 'VALIDACAO_FALHOU: aceitou sem login';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Com o login de quem atende.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_pro, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_pro::text, true);

  v_id := public.agenda_set_package_outcome(v_group, 'paused', now());
  SELECT count(*) INTO v_count FROM public.agenda_package_outcomes WHERE id = v_id AND clinic_id = v_clinic AND decided_by = v_pro;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'VALIDACAO_FALHOU: linha nao gravada com clinica e autor certos';
  END IF;

  -- Desfecho fora da lista: recusa.
  v_failed := false;
  BEGIN
    PERFORM public.agenda_set_package_outcome(v_group, 'qualquer', now());
  EXCEPTION WHEN invalid_parameter_value THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'VALIDACAO_FALHOU: aceitou desfecho invalido'; END IF;

  -- Pacote que não existe: recusa.
  v_failed := false;
  BEGIN
    PERFORM public.agenda_set_package_outcome(gen_random_uuid(), 'stopped', now());
  EXCEPTION WHEN no_data_found THEN
    v_failed := true;
  END;
  IF NOT v_failed THEN RAISE EXCEPTION 'VALIDACAO_FALHOU: aceitou pacote inexistente'; END IF;

  -- Escrita direta continua barrada para quem não é dono da tabela.
  IF has_table_privilege('authenticated', 'public.agenda_package_outcomes', 'INSERT') THEN
    RAISE EXCEPTION 'VALIDACAO_FALHOU: authenticated pode inserir direto';
  END IF;
  IF has_function_privilege('anon', 'public.agenda_set_package_outcome(uuid,text,timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'VALIDACAO_FALHOU: anon executa a funcao';
  END IF;

  RAISE EXCEPTION 'VALIDACAO_OK (revertido de proposito)';
END;
$$;
