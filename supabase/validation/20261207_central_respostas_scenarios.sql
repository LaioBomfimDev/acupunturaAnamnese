-- Cenários da 20261207_central_respostas. Rode a migration e este bloco
-- dentro de BEGIN … ROLLBACK: nada fica gravado. Só conta, nunca mostra
-- nome de paciente. O resultado sai na mensagem de erro final (de
-- propósito: aborta a transação).
DO $cenarios$
DECLARE
  v_admin UUID;
  v_reception UUID;
  v_row RECORD;
  v_total INT; v_waiting INT; v_new INT; v_reception_total INT := -1; v_anon INT;
  v_marked TEXT := 'sem item para marcar';
  v_foreign TEXT := 'não testado';
BEGIN
  SELECT p.id INTO v_admin FROM public.profiles p
   WHERE p.role = 'clinic_admin' AND p.is_active AND public.can_access_clinical_data(p.id)
   ORDER BY (SELECT count(*) FROM public.patients x WHERE x.clinic_id = p.clinic_id) DESC LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'CENARIO: nenhuma administração ativa'; END IF;
  SELECT p.id INTO v_reception FROM public.profiles p
   WHERE p.role = 'receptionist' AND p.is_active LIMIT 1;

  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  SELECT count(*) INTO v_anon FROM public.list_clinical_response_inbox('psicologia');

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_admin::text, true);
  SELECT count(*), count(*) FILTER (WHERE result_state = 'waiting'), count(*) FILTER (WHERE result_is_new)
    INTO v_total, v_waiting, v_new FROM public.list_clinical_response_inbox('psicologia');

  SELECT result_kind, result_id INTO v_row FROM public.list_clinical_response_inbox('psicologia')
   WHERE result_state = 'answered' LIMIT 1;
  IF FOUND THEN
    PERFORM public.mark_clinical_response_seen(v_row.result_kind, v_row.result_id);
    PERFORM public.mark_clinical_response_seen(v_row.result_kind, v_row.result_id);
    SELECT 'linhas=' || count(*) INTO v_marked FROM public.clinical_response_views WHERE user_id = v_admin;
  END IF;

  BEGIN
    PERFORM public.mark_clinical_response_seen('scale', gen_random_uuid());
    v_foreign := 'ACEITOU (errado)';
  EXCEPTION WHEN insufficient_privilege THEN v_foreign := 'recusado';
  END;

  IF v_reception IS NOT NULL THEN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_reception, 'role', 'authenticated', 'aal', 'aal2')::text, true);
    PERFORM set_config('request.jwt.claim.sub', v_reception::text, true);
    SELECT count(*) INTO v_reception_total FROM public.list_clinical_response_inbox('psicologia');
  END IF;

  RAISE EXCEPTION 'CENARIO OK sem_login=% admin_total=% esperando=% novas=% marcar=% item_alheio=% recepcao=%',
    v_anon, v_total, v_waiting, v_new, v_marked, v_foreign, v_reception_total;
END;
$cenarios$;
