// ============================================================
// SERVICE: Agenda / agendamentos
// Migração: supabase/migrations/20260809_appointments.sql
//
// Agendamento é dado ADMINISTRATIVO (quem, quando, com quem). Nada aqui
// lê ou escreve prontuário — o registro clínico continua criptografado
// na sua própria tabela, com o seu próprio caminho de gravação.
//
// A autoridade sobre dupla marcação é o banco (constraint
// appointments_no_overlap). A checagem no cliente existe só para dar
// mensagem melhor antes da ida ao servidor.
//
// Sem a migração aplicada → erro EXPLÍCITO citando o arquivo.
// Login local (teste) usa localStorage.
// ============================================================

import { supabase, getAuthenticatedUser } from '../lib/supabase';
import { LOCAL_DEVELOPMENT_MODE } from '../lib/localDevelopmentMode';
import { DISCIPLINE_IDS } from '../data/disciplines';
import { APPOINTMENT_STATUS_IDS, FREEING_STATUSES, findOverlap } from '../utils/agenda';
import { validateCompletedStart } from '../utils/completedAppointment';
import { RESTORABLE_STATUSES } from '../utils/agendaRestore.js';
import { RECESS_OPEN_STATUSES } from '../utils/agendaRecess.js';
import { APPOINTMENT_TYPES, APPOINTMENT_TYPE_IDS, isTypeAllowedInArea } from '../utils/appointmentTypes.js';

const LOCAL_APPOINTMENTS_KEY = 'acup_local_appointments';

const APPOINTMENT_COLUMNS =
  'id,clinic_id,patient_id,professional_id,discipline,starts_at,ends_at,status,note,cancellation_reason,'
  + 'kind,appointment_type,modality,block_type,room,confirmed_at,checked_in_at,recurrence_group_id,is_exception,exception_reason,'
  + 'rescheduled_from,billing_type,convenio_id,coverage_id,created_by,created_at,updated_at';

// Espelha o CHECK appointments_kind_check da migração 20260810.
export const APPOINTMENT_KINDS = ['appointment', 'block'];

// Espelha appointments_modality_check (migração 20260818). Nulo é
// válido só para bloqueio — atendimento sempre escolhe um dos dois.
export const APPOINTMENT_MODALITIES = [
  { id: 'presencial', label: 'Presencial' },
  { id: 'online', label: 'Online' },
];

export const APPOINTMENT_MODALITY_IDS = APPOINTMENT_MODALITIES.map(item => item.id);

// Catálogo único em utils/appointmentTypes.js, espelho de
// appointments_type_check (20261104b). Nulo é válido: nem toda clínica
// classifica o atendimento. Tipo novo só vale nas áreas dele.
export { APPOINTMENT_TYPES, APPOINTMENT_TYPE_IDS };

// Espelha appointments_block_type_check (migração 20260823). Só se
// aplica a kind='block' — bloqueio não tem paciente nem disciplina,
// isto é só uma categoria dentro da hora reservada. Sem 'anamnese':
// aqui anamnese é sempre ligada a um paciente real, nunca é bloqueio.
export const APPOINTMENT_BLOCK_TYPES = [
  { id: 'reuniao', label: 'Reunião' },
  { id: 'entrevista', label: 'Entrevista' },
  { id: 'outro', label: 'Outro' },
];

export const APPOINTMENT_BLOCK_TYPE_IDS = APPOINTMENT_BLOCK_TYPES.map(item => item.id);

export const AGENDA_MIGRATION_HINT =
  'Estrutura de agenda ausente no banco. Aplique a migração ' +
  'supabase/migrations/20260809_appointments.sql no Supabase.';

// "Como paga" (20261102): coverage_id e o gatilho da carteira.
export const AGENDA_BILLING_MIGRATION_HINT =
  'A Agenda ainda não sabe quem paga no banco. Aplique a migração '
  + 'supabase/migrations/20261102_agenda_convenio.sql no Supabase.';

export const BILLING_TYPES = ['particular', 'convenio'];

/** Erro do gatilho de quem paga → frase para quem está marcando. */
// Espelha appointments_type_check (20261104b): tipo novo só nas áreas dele.
export const TYPE_AREA_MESSAGE = 'Este tipo de atendimento não é desta área. Escolha outro tipo ou outra área.';

export function billingErrorMessage(error) {
  const text = [error?.message, error?.details].filter(Boolean).join(' ');
  if (/appointments_type_check/.test(text)) return TYPE_AREA_MESSAGE;
  if (/coverage_id/.test(text) && /does not exist|schema cache|Could not find|42703/i.test(text)) {
    return AGENDA_BILLING_MIGRATION_HINT;
  }
  if (/carteira_de_outro_paciente/.test(text)) return 'A carteira escolhida é de outro paciente. Escolha de novo o convênio.';
  if (/carteira_de_outra_operadora/.test(text)) return 'A carteira escolhida é de outra operadora. Escolha de novo o convênio.';
  if (/carteira_desativada/.test(text)) return 'Esta carteira foi desativada na ficha do paciente. Escolha outra ou marque Particular.';
  if (/convenio_sem_operadora|convenio_de_outra_clinica/.test(text)) return 'Escolha a operadora do convênio ou marque Particular.';
  if (/convenio_sem_paciente/.test(text)) return 'Bloqueio de horário não tem convênio.';
  if (/appointment_has_payment/.test(text) && /quem paga/.test(text)) {
    return 'Este atendimento tem pagamento registrado. Anule o pagamento no Financeiro antes de mudar quem paga.';
  }
  // Fase 2 do convênio (20261103): atendimento numa guia em lote não muda,
  // e com pagamento só dia e profissional mudam.
  if (/appointment_has_payment/.test(text) && /área, tipo ou paciente/.test(text)) {
    return 'Este atendimento tem pagamento registrado. Anule o pagamento no Financeiro antes de mudar área, tipo ou paciente.';
  }
  const lote = text.match(/guia_no_lote: este atendimento está na (guia \S+ no lote \S+)/);
  if (lote) {
    return `Este atendimento está na ${lote[1]} do convênio e não muda. No Financeiro → Guias, reenvie a guia em novo lote (com o motivo) antes de mudar.`;
  }
  if (/guia_ja_enviada/.test(text)) {
    return 'A guia deste atendimento já foi enviada a esta operadora: não dá para trocar a operadora. Registre um atendimento novo.';
  }
  return null;
}

/** Quem paga, como vai para o banco: particular nunca leva operadora nem carteira. */
export function billingColumns(input) {
  if (input?.billingType === 'convenio') {
    return {
      billing_type: 'convenio',
      convenio_id: input.convenioId || null,
      coverage_id: input.coverageId || null,
    };
  }
  return { billing_type: 'particular', convenio_id: null, coverage_id: null };
}

export function isMissingAgendaSchemaError(error) {
  const text = [error?.message, error?.details, error?.hint, error?.code]
    .filter(Boolean)
    .join(' ');
  return /appointments|can_manage_agenda/.test(text)
    && /does not exist|schema cache|Could not find/i.test(text);
}

/**
 * Traduz o erro da constraint de exclusão. O Postgres devolve algo como
 * 'conflicting key value violates exclusion constraint', que não diz
 * nada para quem está na recepção.
 */
export function isOverlapError(error) {
  const text = [error?.message, error?.details, error?.code].filter(Boolean).join(' ');
  return /appointments_no_overlap/.test(text) || error?.code === '23P01';
}

/**
 * RLS barrou a gravação. O Postgres devolve só "new row violates row-level
 * security policy", sem dizer qual das três condições falhou — a tela
 * precisa listar as causas possíveis, não repetir o texto cru.
 */
export function isRlsPolicyError(error) {
  const text = [error?.message, error?.details].filter(Boolean).join(' ');
  return error?.code === '42501' || /row-level security policy/i.test(text);
}

function rlsInsertMessage(error) {
  return 'Não foi possível gravar: paciente e profissional precisam pertencer a esta clínica '
    + 'e você precisa estar ativo nela. Motivos mais comuns — paciente sem clínica definida '
    + '(cadastro antigo), paciente arquivado/removido, ou sua conta perdeu acesso à agenda. '
    + `Confira o cadastro do paciente e, se persistir, avise o suporte. (erro original: ${error.message})`;
}

function rlsUpdateMessage(error) {
  return 'Não foi possível gravar: sua conta não tem mais permissão de agenda nesta clínica '
    + '(inativada ou clínica trocada). Faça login de novo; se persistir, avise o suporte. '
    + `(erro original: ${error.message})`;
}

function rlsDeleteMessage(error) {
  return 'Não foi possível excluir: só quem é Admin da clínica (ou SuperAdm) pode apagar um '
    + 'agendamento. Se o paciente cancelou ou faltou, use "Cancelar" em vez de excluir — isso '
    + `mantém o histórico. (erro original: ${error.message})`;
}

function assertValid(input) {
  const kind = input?.kind || 'appointment';
  if (!APPOINTMENT_KINDS.includes(kind)) {
    throw new Error(`Tipo de registro inválido: ${kind || '(vazio)'}.`);
  }

  // Bloqueio (almoço, reunião, férias) não tem paciente nem disciplina —
  // é hora reservada do profissional, não atendimento.
  if (kind === 'appointment') {
    if (!input?.patientId) throw new Error('Selecione o paciente.');
    if (!DISCIPLINE_IDS.includes(input?.discipline)) {
      throw new Error(`Disciplina inválida: ${input?.discipline || '(vazia)'}.`);
    }
  } else if (input?.patientId) {
    throw new Error('Bloqueio de horário não recebe paciente.');
  }

  if (!input?.professionalId) throw new Error('Selecione o profissional.');

  // Exceção sem motivo é ruído: daqui a um ano ninguém sabe por que
  // aquele sábado foi marcado. Espelha o CHECK appointments_exception_reason.
  if (input?.isException === true && !String(input?.exceptionReason || '').trim()) {
    throw new Error('Informe o motivo da exceção de horário.');
  }

  if (input?.appointmentType && !APPOINTMENT_TYPE_IDS.includes(input.appointmentType)) {
    throw new Error(`Tipo de atendimento inválido: ${input.appointmentType}.`);
  }
  if (input?.appointmentType && !isTypeAllowedInArea(input?.discipline, input.appointmentType)) {
    throw new Error(TYPE_AREA_MESSAGE);
  }

  if (kind === 'appointment' && input?.modality && !APPOINTMENT_MODALITY_IDS.includes(input.modality)) {
    throw new Error(`Modalidade inválida: ${input.modality}.`);
  }

  if (kind === 'block' && input?.blockType && !APPOINTMENT_BLOCK_TYPE_IDS.includes(input.blockType)) {
    throw new Error(`Categoria de bloqueio inválida: ${input.blockType}.`);
  }

  if (input?.billingType && !BILLING_TYPES.includes(input.billingType)) {
    throw new Error(`Forma de pagamento inválida: ${input.billingType}.`);
  }
  if (input?.billingType === 'convenio') {
    if (kind === 'block') throw new Error('Bloqueio de horário não tem convênio.');
    if (!input.convenioId) throw new Error('Escolha a operadora do convênio ou marque Particular.');
  }

  const start = new Date(input?.startsAt);
  const end = new Date(input?.endsAt);
  if (Number.isNaN(start.getTime())) throw new Error('Início do atendimento inválido.');
  if (Number.isNaN(end.getTime())) throw new Error('Término do atendimento inválido.');
  if (end <= start) throw new Error('O término precisa ser depois do início.');

  return { start, end };
}

function assertStatus(status) {
  if (!APPOINTMENT_STATUS_IDS.includes(status)) {
    throw new Error(`Status de agendamento inválido: ${status || '(vazio)'}.`);
  }
}

// ---------- fallback local ----------

function getLocalAppointments() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_APPOINTMENTS_KEY) || '[]');
  } catch {
    return [];
  }
}

function saveLocalAppointments(list) {
  localStorage.setItem(LOCAL_APPOINTMENTS_KEY, JSON.stringify(list));
}

// ---------- API pública ----------

/**
 * Agendamentos da instituição num intervalo. `from` e `to` são
 * instantes (ISO), não datas soltas: o calendário monta o intervalo do
 * mês visível no fuso local e manda pronto.
 */
export async function listAppointments({ from, to, professionalId = null, patientId = null, runtime } = {}) {
  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const start = from ? new Date(from).getTime() : -Infinity;
    const end = to ? new Date(to).getTime() : Infinity;
    return getLocalAppointments()
      .filter(item => {
        const itemStart = new Date(item.starts_at).getTime();
        if (itemStart < start || itemStart > end) return false;
        if (professionalId && item.professional_id !== professionalId) return false;
        return !patientId || item.patient_id === patientId;
      })
      .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  }

  let query = client.from('appointments').select(APPOINTMENT_COLUMNS);
  if (from) query = query.gte('starts_at', new Date(from).toISOString());
  if (to) query = query.lte('starts_at', new Date(to).toISOString());
  if (professionalId) query = query.eq('professional_id', professionalId);
  if (patientId) query = query.eq('patient_id', patientId);

  const { data, error } = await query.order('starts_at', { ascending: true }).limit(2000);

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    throw new Error(error.message || 'Não foi possível carregar a agenda.');
  }

  return data || [];
}

/**
 * Cria um agendamento. `knownAppointments` é opcional e serve só para
 * avisar de conflito antes do round-trip; o banco continua decidindo.
 */
export async function createAppointment(input, { knownAppointments = null, runtime } = {}) {
  const { start, end } = assertValid(input);

  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const kind = input.kind || 'appointment';

  const payload = {
    patient_id: kind === 'block' ? null : input.patientId,
    professional_id: input.professionalId,
    discipline: kind === 'block' ? null : input.discipline,
    starts_at: start.toISOString(),
    ends_at: end.toISOString(),
    status: input.status || 'scheduled',
    note: input.note?.trim() || null,
    kind,
    appointment_type: input.appointmentType || null,
    // Bloqueio não escolhe modalidade — não é atendimento. Atendimento
    // sem escolha explícita assume presencial, que é o caso comum de
    // uma clínica física.
    modality: kind === 'block' ? null : (input.modality || 'presencial'),
    // Espelho de modality: só bloqueio tem categoria, atendimento não.
    block_type: kind === 'block' ? (input.blockType || 'outro') : null,
    room: input.room?.trim() || null,
    recurrence_group_id: input.recurrenceGroupId || null,
    // Marcar fora da jornada é permitido; passar despercebido, não. Sem
    // este par a taxa de ocupação do dashboard mente.
    is_exception: input.isException === true,
    exception_reason: input.isException === true
      ? String(input.exceptionReason || '').trim()
      : null,
    // Como paga: o gatilho do banco confere carteira × paciente × operadora.
    ...billingColumns(kind === 'block' ? null : input),
  };
  // Só "Registrar atendimento realizado" nasce confirmado; o agendamento
  // comum confirma depois (botão ou link do WhatsApp).
  if (input.confirmedAt) payload.confirmed_at = new Date(input.confirmedAt).toISOString();
  assertStatus(payload.status);

  // Só atendimento disputa horário. Bloqueio convive com tudo de
  // propósito: ele avisa, não barra (§6.1 do plano).
  if (knownAppointments && kind === 'appointment') {
    const conflict = findOverlap(knownAppointments, {
      ...payload,
      professional_id: payload.professional_id,
    });
    if (conflict) {
      throw new Error('Esse profissional já tem atendimento nesse horário.');
    }
  }

  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const list = getLocalAppointments();
    const record = {
      ...payload,
      id: `local-${Date.now()}`,
      clinic_id: 'local-clinic',
      created_by: user.id,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      cancellation_reason: null,
    };
    list.push(record);
    saveLocalAppointments(list);
    return record;
  }

  const { data, error } = await client.from('appointments')
    .insert(payload)
    .select(APPOINTMENT_COLUMNS)
    .single();

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    if (isOverlapError(error)) {
      throw new Error('Esse profissional já tem atendimento nesse horário.');
    }
    if (isRlsPolicyError(error)) throw new Error(rlsInsertMessage(error));
    throw new Error(error.message || 'Não foi possível criar o agendamento.');
  }

  return data;
}

/**
 * "Registrar atendimento realizado": o paciente foi atendido sem ter
 * sido marcado. Grava já como Atendido e confirmado (confirmado no
 * horário em que esteve lá), para cair direto na fila de Evoluções. A
 * janela (passado, até 30 dias) é conferida aqui também, não só na tela.
 * Sem aviso de jornada: o atendimento já aconteceu.
 */
export async function registerCompletedAppointment(input, { now = new Date(), knownAppointments = null, runtime } = {}) {
  if (input?.kind && input.kind !== 'appointment') {
    throw new Error('Só atendimento com paciente pode ser registrado como realizado.');
  }
  const problem = validateCompletedStart(new Date(input?.startsAt), now);
  if (problem) throw new Error(problem);

  return createAppointment(
    {
      ...input,
      kind: 'appointment',
      status: 'attended',
      confirmedAt: input.startsAt,
      isException: false,
      exceptionReason: null,
    },
    { knownAppointments, runtime },
  );
}

export const EVOLVED_STATUS_MESSAGE = 'Este atendimento já tem evolução escrita, '
  + 'então não pode voltar para Agendado nem virar cancelamento da clínica.';

/** Trava do banco (20261207): atendimento evoluído não volta a ficar em aberto. */
export function isEvolvedStatusError(error) {
  return /appointment_has_evolution/.test(String(error?.message || ''));
}

/**
 * Muda o status. É o caminho normal de "cancelar": apagar destruiria o
 * histórico de que o BI depende, então cancelamento é estado, não
 * exclusão.
 */
export async function updateAppointmentStatus(id, status, { reason = null, runtime } = {}) {
  if (!id) throw new Error('Agendamento não informado.');
  assertStatus(status);

  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const patch = { status };
  if (status === 'cancelled') patch.cancellation_reason = reason?.trim() || null;

  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const list = getLocalAppointments();
    const found = list.find(item => item.id === id);
    if (!found) throw new Error('Agendamento não encontrado.');
    Object.assign(found, patch, { updated_at: new Date().toISOString() });
    saveLocalAppointments(list);
    return found;
  }

  const { data, error } = await client.from('appointments')
    .update(patch)
    .eq('id', id)
    .select(APPOINTMENT_COLUMNS)
    .single();

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isEvolvedStatusError(error)) throw new Error(EVOLVED_STATUS_MESSAGE);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    if (isRlsPolicyError(error)) throw new Error(rlsUpdateMessage(error));
    throw new Error(error.message || 'Não foi possível atualizar o agendamento.');
  }

  return data;
}

/**
 * Registra que o paciente confirmou a presença (telefone, WhatsApp).
 *
 * Não mexe no status: confirmar é sobre o contato, não sobre o
 * atendimento. Um confirmado pode faltar, e um não confirmado pode
 * aparecer — misturar os dois estragaria as duas informações.
 */
export async function confirmAppointment(id, { undo = false, at = null, runtime } = {}) {
  if (!id) throw new Error('Agendamento não informado.');

  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const patch = { confirmed_at: undo ? null : (at ? new Date(at) : new Date()).toISOString() };
  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const list = getLocalAppointments();
    const found = list.find(item => item.id === id);
    if (!found) throw new Error('Agendamento não encontrado.');
    Object.assign(found, patch, { updated_at: new Date().toISOString() });
    saveLocalAppointments(list);
    return found;
  }

  const { data, error } = await client.from('appointments')
    .update(patch)
    .eq('id', id)
    .select(APPOINTMENT_COLUMNS)
    .single();

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    if (isRlsPolicyError(error)) throw new Error(rlsUpdateMessage(error));
    throw new Error(error.message || 'Não foi possível registrar a confirmação.');
  }

  return data;
}

function isPending(item) {
  return item.kind === 'appointment'
    && !item.confirmed_at
    && (item.status === 'scheduled' || item.status === 'ready');
}

function isMissingConfirmationTokenError(error) {
  const text = [error?.message, error?.details, error?.hint, error?.code]
    .filter(Boolean)
    .join(' ');
  return /confirmation_token/.test(text) && /does not exist|schema cache|Could not find/i.test(text);
}

/**
 * Fila de confirmação: atendimentos futuros que ninguém confirmou ainda.
 *
 * Busca própria (não delega a listAppointments) só para incluir
 * confirmation_token — colocar essa coluna no APPOINTMENT_COLUMNS
 * compartilhado quebraria toda leitura de agenda enquanto a migração
 * 20260901_appointment_confirmation_token.sql não tivesse rodado. Sem a
 * coluna, cai no fallback: mesma lista, só sem o link de WhatsApp.
 */
export async function listPendingConfirmations({ from, to, professionalId = null, runtime } = {}) {
  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const appointments = await listAppointments({ from, to, professionalId, runtime });
    return appointments.filter(isPending);
  }

  let query = client.from('appointments').select(`${APPOINTMENT_COLUMNS},confirmation_token`);
  if (from) query = query.gte('starts_at', new Date(from).toISOString());
  if (to) query = query.lte('starts_at', new Date(to).toISOString());
  if (professionalId) query = query.eq('professional_id', professionalId);

  const { data, error } = await query.order('starts_at', { ascending: true }).limit(2000);

  if (error) {
    if (isMissingConfirmationTokenError(error)) {
      const appointments = await listAppointments({ from, to, professionalId, runtime });
      return appointments.filter(isPending);
    }
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    throw new Error(error.message || 'Não foi possível carregar a fila de confirmação.');
  }

  return (data || []).filter(isPending);
}

/**
 * Faltosos: atendimentos marcados 'no_show' ou 'excused' no período.
 *
 * Mesmo espírito de listPendingConfirmations — filtra em memória o que
 * listAppointments já traz, sem query própria. Filtrar por paciente é
 * responsabilidade de quem chama (a lista de nomes já vive no chamador).
 */
export async function listMissedAppointments({ from, to, professionalId = null, runtime } = {}) {
  const appointments = await listAppointments({ from, to, professionalId, runtime });
  return appointments.filter(item => (
    item.kind === 'appointment'
    && (item.status === 'no_show' || item.status === 'excused')
  ));
}

export const RETURN_VIEW_MIGRATION_HINT =
  'View de retornos pendentes ausente no banco. Aplique a migração ' +
  'supabase/migrations/20260901_patients_awaiting_return.sql no Supabase.';

function isMissingReturnViewError(error) {
  const text = [error?.message, error?.details, error?.hint, error?.code]
    .filter(Boolean)
    .join(' ');
  return /patients_awaiting_return/.test(text) && /does not exist|schema cache|Could not find/i.test(text);
}

/**
 * Pacientes cujo último atendimento não teve retorno agendado depois.
 *
 * Sem cron/notificação no projeto: a view faz a conta pesada (último
 * 'attended' de cada paciente x ausência de marcação futura), aqui só
 * lê o resultado e filtra por dias mínimos.
 */
export async function listPatientsAwaitingReturn({ minDays = 0, runtime } = {}) {
  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const appointments = getLocalAppointments().filter(item => item.kind === 'appointment');
    const lastAttendedByPatient = new Map();
    for (const item of appointments) {
      if (item.status !== 'attended') continue;
      const current = lastAttendedByPatient.get(item.patient_id);
      if (!current || new Date(item.starts_at) > new Date(current.starts_at)) {
        lastAttendedByPatient.set(item.patient_id, item);
      }
    }

    const now = Date.now();
    const results = [];
    for (const [patientId, last] of lastAttendedByPatient) {
      const hasFutureBooking = appointments.some(item => (
        item.patient_id === patientId
        && (item.status === 'scheduled' || item.status === 'ready')
        && new Date(item.starts_at) > new Date(last.starts_at)
      ));
      if (hasFutureBooking) continue;

      const daysSince = Math.floor((now - new Date(last.starts_at).getTime()) / 86400000);
      if (daysSince < minDays) continue;

      results.push({
        patient_id: patientId,
        professional_id: last.professional_id,
        last_attended_at: last.starts_at,
        days_since: daysSince,
      });
    }
    return results.sort((a, b) => b.days_since - a.days_since);
  }

  let query = client.from('patients_awaiting_return')
    .select('patient_id,clinic_id,patient_name,professional_id,last_attended_at,days_since');
  if (minDays > 0) query = query.gte('days_since', minDays);

  const { data, error } = await query.order('days_since', { ascending: false });

  if (error) {
    if (isMissingReturnViewError(error)) throw new Error(RETURN_VIEW_MIGRATION_HINT);
    throw new Error(error.message || 'Não foi possível carregar os retornos pendentes.');
  }

  return data || [];
}

export const PENDING_EVOLUTIONS_VIEW_MIGRATION_HINT =
  'View de atendimentos aguardando evolução ausente no banco. Aplique a migração ' +
  'supabase/migrations/20260903_patient_evolutions.sql no Supabase.';

function isMissingPendingEvolutionsViewError(error) {
  const text = [error?.message, error?.details, error?.hint, error?.code]
    .filter(Boolean)
    .join(' ');
  return /appointments_awaiting_evolution/.test(text) && /does not exist|schema cache|Could not find/i.test(text);
}

/**
 * Atendimentos concluídos (atendido, faltou ou falta justificada) que
 * ainda não têm evolução registrada — sem filtro de período, de
 * propósito: o objetivo é não deixar nada esquecido para trás.
 *
 * Só mostra os PRÓPRIOS atendimentos do profissional (a view no banco já
 * filtra por auth.uid(), admin vê a clínica inteira) — ver comentário na
 * migração 20260903 sobre por que isto não pode ser clínica inteira como
 * `patients_awaiting_return`.
 *
 * `patientId` filtra pra um paciente só (ficha do paciente/timeline de
 * evolução) — mesma view, só um `.eq()` a mais; o RLS de quem pode ver o
 * quê continua todo no banco.
 */
export async function listAppointmentsAwaitingEvolution({ patientId, runtime } = {}) {
  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    // Import tardio evita ciclo de módulo (patientEvolutionService não
    // depende de appointmentService, mas ambos vivem em services/).
    const { LOCAL_PATIENT_EVOLUTIONS_KEY } = await import('./patientEvolutionService');
    let existingEvolutions;
    try {
      existingEvolutions = JSON.parse(localStorage.getItem(LOCAL_PATIENT_EVOLUTIONS_KEY) || '[]');
    } catch {
      existingEvolutions = [];
    }
    const appointmentIdsWithEvolution = new Set(
      existingEvolutions.map(item => item.appointment_id).filter(Boolean),
    );

    return getLocalAppointments()
      .filter(item => (
        item.kind === 'appointment'
        && ['attended', 'no_show', 'excused'].includes(item.status)
        && (item.professional_id === user.id)
        && !appointmentIdsWithEvolution.has(item.id)
        && (!patientId || item.patient_id === patientId)
      ))
      .map(item => ({
        appointment_id: item.id,
        clinic_id: item.clinic_id,
        patient_id: item.patient_id,
        patient_name: item.patient_name || null,
        professional_id: item.professional_id,
        discipline: item.discipline,
        starts_at: item.starts_at,
        attendance_status: item.status,
      }))
      .sort((a, b) => new Date(b.starts_at) - new Date(a.starts_at));
  }

  let query = client.from('appointments_awaiting_evolution')
    .select('appointment_id,clinic_id,patient_id,patient_name,professional_id,discipline,starts_at,attendance_status')
    .order('starts_at', { ascending: false });
  if (patientId) query = query.eq('patient_id', patientId);

  const { data, error } = await query;

  if (error) {
    if (isMissingPendingEvolutionsViewError(error)) throw new Error(PENDING_EVOLUTIONS_VIEW_MIGRATION_HINT);
    throw new Error(error.message || 'Não foi possível carregar os atendimentos aguardando evolução.');
  }

  return data || [];
}

/**
 * Cria uma série (pacote de sessões) num grupo só.
 *
 * PARCIAL É DE PROPÓSITO: se a terceira sessão bate com um atendimento
 * já marcado, as outras nove continuam valendo. Recusar o pacote
 * inteiro por causa de uma data obrigaria a recepção a remontar tudo na
 * mão — e o conflito é resolvido remarcando aquela sessão.
 *
 * @param items [{ start: Date, end: Date, isException, reason }]
 * @returns { groupId, created: [], failed: [{ start, message }] }
 */
export async function createSeries(base, { items = [], runtime } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('A série precisa de pelo menos uma sessão.');
  }

  const groupId = runtime?.newGroupId
    ? runtime.newGroupId()
    : globalThis.crypto?.randomUUID?.();

  if (!groupId) throw new Error('Não foi possível identificar a série.');

  const created = [];
  const failed = [];
  // Serial de propósito: em paralelo, duas sessões do mesmo pacote
  // podem disputar o mesmo horário e a mensagem de erro sai trocada.
  for (const item of items) {
    try {
      const appointment = await createAppointment(
        {
          ...base,
          startsAt: item.start.toISOString(),
          endsAt: item.end.toISOString(),
          isException: item.isException === true,
          exceptionReason: item.reason,
          recurrenceGroupId: groupId,
        },
        { runtime },
      );
      created.push(appointment);
    } catch (error) {
      failed.push({ start: item.start, message: error.message || 'Falha ao criar a sessão.' });
    }
  }

  return { groupId, created, failed };
}

/**
 * Cancela as sessões de uma série a partir de uma data (inclusive).
 *
 * "Deste em diante" e não "a série toda" porque desistência no meio do
 * pacote é o caso real; apagar as sessões já atendidas destruiria o
 * histórico de que o BI depende.
 */
export async function cancelSeriesFrom(groupId, {
  fromIso,
  reason = null,
  runtime,
} = {}) {
  if (!groupId) throw new Error('Série não informada.');

  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) throw new Error('Data inicial inválida.');

  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const patch = { status: 'cancelled', cancellation_reason: reason?.trim() || null };
  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const list = getLocalAppointments();
    const alvo = list.filter(item => (
      item.recurrence_group_id === groupId
      && new Date(item.starts_at) >= from
      && !FREEING_STATUSES.includes(item.status)
    ));
    alvo.forEach(item => Object.assign(item, patch, { updated_at: new Date().toISOString() }));
    saveLocalAppointments(list);
    return alvo;
  }

  const { data, error } = await client.from('appointments')
    .update(patch)
    .eq('recurrence_group_id', groupId)
    .gte('starts_at', from.toISOString())
    // Sessão já atendida não é "cancelada" retroativamente: o que
    // aconteceu, aconteceu.
    .eq('status', 'scheduled')
    .select(APPOINTMENT_COLUMNS);

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    if (isRlsPolicyError(error)) throw new Error(rlsUpdateMessage(error));
    throw new Error(error.message || 'Não foi possível cancelar as sessões.');
  }

  return data || [];
}

/**
 * Remarca (muda horário) mantendo o mesmo agendamento e seu histórico.
 *
 * A exceção é reavaliada no destino: mover de uma quarta às 9h para um
 * sábado precisa passar a valer como exceção, e mover de volta precisa
 * deixar de valer. Sem isso o registro mentiria depois da primeira
 * remarcação.
 */
export async function rescheduleAppointment(id, {
  startsAt,
  endsAt,
  isException = false,
  exceptionReason = null,
  rescheduledFrom,
  runtime,
} = {}) {
  if (!id) throw new Error('Agendamento não informado.');

  const start = new Date(startsAt);
  const end = new Date(endsAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new Error('Horário inválido.');
  }
  if (end <= start) throw new Error('O término precisa ser depois do início.');
  if (isException === true && !String(exceptionReason || '').trim()) {
    throw new Error('Informe o motivo da exceção de horário.');
  }

  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const user = await client.getAuthenticatedUser();
  const patch = {
    starts_at: start.toISOString(),
    ends_at: end.toISOString(),
    is_exception: isException === true,
    exception_reason: isException === true ? String(exceptionReason).trim() : null,
  };
  // Horário original antes de mover (utils/agendaSettings.js →
  // nextRescheduledFrom). undefined = quem chamou não sabe: não mexe.
  if (rescheduledFrom !== undefined) patch.rescheduled_from = rescheduledFrom || null;

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const list = getLocalAppointments();
    const found = list.find(item => item.id === id);
    if (!found) throw new Error('Agendamento não encontrado.');
    Object.assign(found, patch, { updated_at: new Date().toISOString() });
    saveLocalAppointments(list);
    return found;
  }

  const { data, error } = await client.from('appointments')
    .update(patch)
    .eq('id', id)
    .select(APPOINTMENT_COLUMNS)
    .single();

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    if (isOverlapError(error)) {
      throw new Error('Esse profissional já tem atendimento nesse horário.');
    }
    if (isRlsPolicyError(error)) throw new Error(rlsUpdateMessage(error));
    throw new Error(error.message || 'Não foi possível remarcar.');
  }

  return data;
}

/**
 * Edita os dados de um atendimento (área, tipo, modalidade, duração,
 * observação) ou de um bloqueio (categoria, observação) já criado. Só
 * recebe o que for informado — cada campo é opcional para o chamador
 * poder mandar só o que mudou.
 *
 * NÃO edita paciente nem profissional de propósito: trocar o paciente
 * de um horário já marcado mistura o histórico de duas pessoas na
 * mesma linha. Quem marcou errado cancela e cria de novo — é mais
 * lento, mas o registro de cada paciente fica limpo.
 *
 * `endsAt` (não `durationMinutes`) porque quem chama já tem o
 * `starts_at` atual em mãos e calcula o novo término; a função não
 * busca a linha antes de gravar, então não tem como derivar sozinha.
 */
/**
 * Pacote do Financeiro em que este atendimento entra, sem dinheiro
 * (20261024_appointment_package_info.sql): nome, tipo, a sessão que ele
 * gastou (só depois de Atendido), previstas e feitas. A equipe toda lê;
 * valor e pagamento continuam só na tela Financeiro.
 *
 * Sem pacote devolve null. Erro também vira null: é uma linha de
 * informação no detalhe, e a falta dela não muda o que dá pra fazer.
 */
export async function getAppointmentPackageInfo(id, { runtime } = {}) {
  if (!id) return null;
  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    rpc: runtime?.rpc || ((fn, args) => supabase.rpc(fn, args)),
  };
  const user = await client.getAuthenticatedUser();
  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) return null;

  const { data, error } = await client.rpc('appointment_package_info', { p_appointment: id });
  if (error || !data?.length) return null;
  const row = data[0];
  return {
    name: row.pacote,
    kind: row.tipo,
    session: row.sessao ?? null,
    planned: row.previstas,
    done: row.feitas,
  };
}

export async function updateAppointmentDetails(id, {
  discipline,
  appointmentType,
  modality,
  blockType,
  endsAt,
  note,
  billing,
  runtime,
} = {}) {
  if (!id) throw new Error('Agendamento não informado.');

  const patch = {};

  // Como paga: { billingType, convenioId, coverageId }. Mudar num
  // atendimento já Atendido refaz a cobrança no banco (sem pagamento).
  if (billing !== undefined) {
    if (!BILLING_TYPES.includes(billing?.billingType)) {
      throw new Error(`Forma de pagamento inválida: ${billing?.billingType || '(vazia)'}.`);
    }
    if (billing.billingType === 'convenio' && !billing.convenioId) {
      throw new Error('Escolha a operadora do convênio ou marque Particular.');
    }
    Object.assign(patch, billingColumns(billing));
  }

  if (discipline !== undefined) {
    if (!DISCIPLINE_IDS.includes(discipline)) {
      throw new Error(`Disciplina inválida: ${discipline || '(vazia)'}.`);
    }
    patch.discipline = discipline;
  }

  if (blockType !== undefined) {
    if (blockType && !APPOINTMENT_BLOCK_TYPE_IDS.includes(blockType)) {
      throw new Error(`Categoria de bloqueio inválida: ${blockType}.`);
    }
    patch.block_type = blockType || 'outro';
  }

  if (appointmentType !== undefined) {
    if (appointmentType && !APPOINTMENT_TYPE_IDS.includes(appointmentType)) {
      throw new Error(`Tipo de atendimento inválido: ${appointmentType}.`);
    }
    patch.appointment_type = appointmentType || null;
  }

  if (discipline !== undefined && appointmentType && !isTypeAllowedInArea(discipline, appointmentType)) {
    throw new Error(TYPE_AREA_MESSAGE);
  }

  if (modality !== undefined) {
    if (modality && !APPOINTMENT_MODALITY_IDS.includes(modality)) {
      throw new Error(`Modalidade inválida: ${modality}.`);
    }
    patch.modality = modality;
  }

  if (endsAt !== undefined) {
    const end = new Date(endsAt);
    if (Number.isNaN(end.getTime())) throw new Error('Término inválido.');
    patch.ends_at = end.toISOString();
  }

  if (note !== undefined) patch.note = note?.trim() || null;

  if (Object.keys(patch).length === 0) throw new Error('Nada para atualizar.');

  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const list = getLocalAppointments();
    const found = list.find(item => item.id === id);
    if (!found) throw new Error('Agendamento não encontrado.');
    Object.assign(found, patch, { updated_at: new Date().toISOString() });
    saveLocalAppointments(list);
    return found;
  }

  const { data, error } = await client.from('appointments')
    .update(patch)
    .eq('id', id)
    .select(APPOINTMENT_COLUMNS)
    .single();

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    if (isOverlapError(error)) {
      throw new Error('Esse profissional já tem atendimento nesse horário.');
    }
    if (isRlsPolicyError(error)) throw new Error(rlsUpdateMessage(error));
    throw new Error(error.message || 'Não foi possível salvar as alterações.');
  }

  return data;
}

/**
 * Apaga de vez — some da agenda E do histórico/relatórios. Diferente de
 * `updateAppointmentStatus('cancelled', ...)`: cancelar é para quando o
 * ATENDIMENTO não aconteceu (paciente desmarcou, faltou) e o BI precisa
 * contar isso; excluir é para quando o registro nunca deveria ter
 * existido daquele jeito (profissional errado, paciente errado, dado de
 * teste) — não é uma métrica, é lixo.
 *
 * A política de RLS (20260809_appointments.sql, appointments_delete) já
 * restringe isso a Admin da clínica ou SuperAdm; esta função só chama e
 * traduz o erro quando a permissão falta.
 */
export async function deleteAppointment(id, { runtime } = {}) {
  if (!id) throw new Error('Agendamento não informado.');

  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const list = getLocalAppointments();
    const found = list.find(item => item.id === id);
    if (!found) throw new Error('Agendamento não encontrado.');
    saveLocalAppointments(list.filter(item => item.id !== id));
    return found;
  }

  const { data, error } = await client.from('appointments')
    .delete()
    .eq('id', id)
    .select(APPOINTMENT_COLUMNS)
    .maybeSingle();

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    if (isRlsPolicyError(error)) throw new Error(rlsDeleteMessage(error));
    // Financeiro (20261023): atendimento com pagamento não se exclui. O
    // gatilho usa o mesmo código 23503 da evolução, então vem antes.
    if (/appointment_has_payment/.test(error.message || '')) {
      throw new Error('Este atendimento tem pagamento registrado no Financeiro. Anule o pagamento lá antes de excluir.');
    }
    // patient_evolutions.appointment_id é ON DELETE RESTRICT: sessão com
    // evolução não se apaga, porque o prontuário não pode sumir junto.
    if (error.code === '23503') {
      throw new Error('Esta sessão já tem evolução registrada e não pode ser excluída — o prontuário '
        + 'não se apaga junto com a agenda.');
    }
    throw new Error(error.message || 'Não foi possível excluir o agendamento.');
  }

  // RLS que barra silenciosamente (linha fora do escopo da política) não
  // é erro pro Postgres — o DELETE roda, só não afeta nada. Sem essa
  // checagem a tela diria "excluído" e a linha continuaria lá.
  if (!data) throw new Error(rlsDeleteMessage({ message: 'nenhuma linha afetada' }));

  return data;
}

/**
 * Sessões de uma série a partir de uma data (inclusive), lidas do banco.
 *
 * Do banco e não da lista da tela: a agenda só carrega o período
 * visível, e um pacote de 10 semanas passa disso — contar pelo que está
 * na tela diria "3 sessões" e deixaria as outras 7 para trás.
 */
export async function listSeriesFrom(groupId, { fromIso, runtime } = {}) {
  if (!groupId) throw new Error('Série não informada.');

  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) throw new Error('Data inicial inválida.');

  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };

  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    return getLocalAppointments()
      .filter(item => item.recurrence_group_id === groupId && new Date(item.starts_at) >= from)
      .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  }

  const { data, error } = await client.from('appointments')
    .select(APPOINTMENT_COLUMNS)
    .eq('recurrence_group_id', groupId)
    .gte('starts_at', from.toISOString())
    .order('starts_at', { ascending: true });

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isMissingAgendaSchemaError(error)) throw new Error(AGENDA_MIGRATION_HINT);
    throw new Error(error.message || 'Não foi possível ler as sessões do pacote.');
  }

  return data || [];
}

/**
 * Todas as sessões de um pacote da Agenda, da primeira à última, lidas do
 * banco ("Ver sessões do pacote"). Mesma leitura de `listSeriesFrom`,
 * desde o começo: a tela só tem o período visível. Sem valor nem
 * pagamento (APPOINTMENT_COLUMNS não tem nenhum).
 */
export function listSeriesSessions(groupId, { runtime } = {}) {
  return listSeriesFrom(groupId, { fromIso: '1970-01-01T00:00:00.000Z', runtime });
}

// ============================================================
// ACUP-029: pacotes da Agenda para a assistente, sem varrer a clínica.
// Primeiro os pacotes com sessão não cancelada desde `since` (só o id da
// série, paginado), depois todas as sessões desses pacotes, em lotes. Teto
// estourado vira SOURCE_LIMIT, nunca lista cortada calada.
// ============================================================
export const SOURCE_LIMIT = 'source_limit';
const SERIES_PAGE_SIZE = 1000;
const SERIES_MAX_PAGES = 10;
const SERIES_CHUNK = 50;
const SERIES_ROWS_LIMIT = 2000;

function sourceLimitError() {
  const error = new Error('Dados demais para contar com segurança.');
  error.code = SOURCE_LIMIT;
  return error;
}

function seriesReadError(error) {
  const billingMessage = billingErrorMessage(error);
  if (billingMessage) return new Error(billingMessage);
  if (isMissingAgendaSchemaError(error)) return new Error(AGENDA_MIGRATION_HINT);
  return new Error(error.message || 'Não foi possível ler as sessões do pacote.');
}

export async function listActiveSeriesGroupIds({ since, runtime } = {}) {
  const start = new Date(since);
  if (Number.isNaN(start.getTime())) throw new Error('Data inicial inválida.');
  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };
  const user = await client.getAuthenticatedUser();
  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    return [...new Set(getLocalAppointments()
      .filter(item => item.recurrence_group_id && item.status !== 'cancelled' && new Date(item.starts_at) >= start)
      .map(item => item.recurrence_group_id))];
  }
  const ids = new Set();
  for (let page = 0; page < SERIES_MAX_PAGES; page += 1) {
    const { data, error } = await client.from('appointments')
      .select('recurrence_group_id')
      .not('recurrence_group_id', 'is', null)
      .neq('status', 'cancelled')
      .gte('starts_at', start.toISOString())
      .order('starts_at', { ascending: true })
      .order('id', { ascending: true })
      .range(page * SERIES_PAGE_SIZE, (page + 1) * SERIES_PAGE_SIZE - 1);
    if (error) throw seriesReadError(error);
    for (const row of data || []) ids.add(row.recurrence_group_id);
    if ((data || []).length < SERIES_PAGE_SIZE) return [...ids];
  }
  throw sourceLimitError();
}

export async function listSeriesSessionsByGroups(groupIds = [], { runtime } = {}) {
  const ids = [...new Set((groupIds || []).filter(Boolean))];
  if (!ids.length) return [];
  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };
  const user = await client.getAuthenticatedUser();
  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const wanted = new Set(ids);
    return getLocalAppointments().filter(item => wanted.has(item.recurrence_group_id));
  }
  const rows = [];
  for (let index = 0; index < ids.length; index += SERIES_CHUNK) {
    const chunk = ids.slice(index, index + SERIES_CHUNK);
    const { data, error } = await client.from('appointments')
      .select(APPOINTMENT_COLUMNS)
      .in('recurrence_group_id', chunk)
      .order('starts_at', { ascending: true })
      .limit(SERIES_ROWS_LIMIT);
    if (error) throw seriesReadError(error);
    if ((data || []).length >= SERIES_ROWS_LIMIT) throw sourceLimitError();
    rows.push(...(data || []));
  }
  return rows;
}

/**
 * Exclui várias sessões de uma vez — pacote marcado errado.
 *
 * PARCIAL É DE PROPÓSITO, como em `createSeries`: uma sessão que já tem
 * evolução o banco recusa apagar, e isso não pode segurar as outras nove.
 * Cada falha volta com a data, para a tela dizer qual ficou.
 *
 * @param items [{ id, starts_at }]
 * @returns { deleted: [], failed: [{ id, starts_at, message }] }
 */
export async function deleteAppointments(items, { runtime } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Nenhuma sessão para excluir.');
  }

  const deleted = [];
  const failed = [];
  for (const item of items) {
    try {
      deleted.push(await deleteAppointment(item.id, { runtime }));
    } catch (error) {
      failed.push({
        id: item.id,
        starts_at: item.starts_at,
        message: error.message || 'Não foi possível excluir a sessão.',
      });
    }
  }

  return { deleted, failed };
}

// ------------------------------------------------------------
// Desfecho do pacote da Agenda (20261202_agenda_pacote_desfecho.sql).
// Só um código (acabou, pausou, parou); nada clínico. "Adicionar
// sessões" não passa por aqui: abre o agendamento.
// ------------------------------------------------------------
const LOCAL_PACKAGE_OUTCOMES_KEY = 'acup_local_package_outcomes';

function readLocalPackageOutcomes() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_PACKAGE_OUTCOMES_KEY) || '[]');
  } catch {
    return [];
  }
}

/** Decisões já tomadas dos pacotes pedidos: [{ recurrence_group_id, outcome, last_session_at, decided_at }]. */
export async function listPackageOutcomes(groupIds, { runtime } = {}) {
  const ids = [...new Set((Array.isArray(groupIds) ? groupIds : []).filter(Boolean))];
  if (!ids.length) return [];
  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };
  const user = await client.getAuthenticatedUser();
  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    return readLocalPackageOutcomes().filter(item => ids.includes(item.recurrence_group_id));
  }
  const { data, error } = await client.from('agenda_package_outcomes')
    .select('recurrence_group_id,outcome,last_session_at,decided_at')
    .in('recurrence_group_id', ids)
    .order('decided_at', { ascending: false })
    .limit(2000);
  if (error) {
    if (isMissingAgendaSchemaError(error) || /agenda_package_outcomes/.test(error.message || '')) {
      throw new Error('Falta aplicar a migração 20261202_agenda_pacote_desfecho.sql no Supabase.');
    }
    throw new Error(error.message || 'Não foi possível ler os desfechos dos pacotes.');
  }
  return data || [];
}

export const PACKAGE_OUTCOME_IDS = ['completed', 'paused', 'stopped', 'resumed'];

export async function setPackageOutcome({ groupId, outcome, lastSessionAt }, { runtime } = {}) {
  if (!groupId) throw new Error('Pacote não informado.');
  if (!PACKAGE_OUTCOME_IDS.includes(outcome)) throw new Error('Desfecho inválido.');
  const last = new Date(lastSessionAt);
  if (Number.isNaN(last.getTime())) throw new Error('Data da última sessão inválida.');
  const client = {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    rpc: runtime?.rpc || ((fn, args) => supabase.rpc(fn, args)),
  };
  const user = await client.getAuthenticatedUser();
  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const rows = readLocalPackageOutcomes();
    rows.unshift({
      recurrence_group_id: groupId, outcome, last_session_at: last.toISOString(), decided_at: new Date().toISOString(),
    });
    localStorage.setItem(LOCAL_PACKAGE_OUTCOMES_KEY, JSON.stringify(rows.slice(0, 500)));
    return true;
  }
  const { error } = await client.rpc('agenda_set_package_outcome', {
    p_group_id: groupId,
    p_outcome: outcome,
    p_last_session_at: last.toISOString(),
  });
  if (error) {
    if (/agenda_set_package_outcome|agenda_package_outcomes/.test(error.message || '')) {
      throw new Error('Falta aplicar a migração 20261202_agenda_pacote_desfecho.sql no Supabase.');
    }
    throw new Error(error.message || 'Não foi possível registrar o desfecho.');
  }
  return true;
}

// ---------- Cancelados, descancelar e recesso (07/12/2026) ----------

export const CANCELLED_LIST_LIMIT = 500;
const RECESS_LIMIT = 1000;
const RECESS_CHUNK = 100;

function runtimeClient(runtime) {
  return {
    getAuthenticatedUser: runtime?.getAuthenticatedUser || getAuthenticatedUser,
    from: runtime?.from || ((table) => supabase.from(table)),
  };
}

function agendaReadError(error, fallback) {
  if (isMissingAgendaSchemaError(error)) return new Error(AGENDA_MIGRATION_HINT);
  return new Error(error.message || fallback);
}

/** Cancelados (clínica ou paciente) a partir de uma data, lidos do banco. */
export async function listCancelledFrom({ fromIso, runtime } = {}) {
  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) throw new Error('Data inicial inválida.');

  const client = runtimeClient(runtime);
  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    return getLocalAppointments()
      .filter(item => item.kind !== 'block'
        && RESTORABLE_STATUSES.includes(item.status)
        && new Date(item.starts_at) >= from)
      .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at))
      .slice(0, CANCELLED_LIST_LIMIT);
  }

  const { data, error } = await client.from('appointments')
    .select(APPOINTMENT_COLUMNS)
    .eq('kind', 'appointment')
    .in('status', RESTORABLE_STATUSES)
    .gte('starts_at', from.toISOString())
    .order('starts_at', { ascending: true })
    .limit(CANCELLED_LIST_LIMIT);

  if (error) throw agendaReadError(error, 'Não foi possível ler os cancelados.');
  return data || [];
}

/**
 * Volta um cancelado para "Agendado". A escrita é condicional ao status
 * ainda ser de cancelado. Horário ocupado devolve `error.overlap`.
 */
export async function restoreAppointment(id, { runtime } = {}) {
  if (!id) throw new Error('Agendamento não informado.');

  const client = runtimeClient(runtime);
  const patch = { status: 'scheduled', cancellation_reason: null };
  const changed = 'Este atendimento não está mais cancelado. Atualize a agenda.';
  const occupied = () => Object.assign(
    new Error('O horário já está ocupado por outro atendimento. Escolha outro horário.'),
    { overlap: true },
  );
  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const list = getLocalAppointments();
    const found = list.find(item => item.id === id);
    if (!found || !RESTORABLE_STATUSES.includes(found.status)) throw new Error(changed);
    if (findOverlap(list, found)) throw occupied();
    Object.assign(found, patch, { updated_at: new Date().toISOString() });
    saveLocalAppointments(list);
    return found;
  }

  const { data, error } = await client.from('appointments')
    .update(patch)
    .eq('id', id)
    .in('status', RESTORABLE_STATUSES)
    .select(APPOINTMENT_COLUMNS);

  if (error) {
    const billingMessage = billingErrorMessage(error);
    if (billingMessage) throw new Error(billingMessage);
    if (isEvolvedStatusError(error)) throw new Error(EVOLVED_STATUS_MESSAGE);
    if (isOverlapError(error)) throw occupied();
    if (isRlsPolicyError(error)) throw new Error(rlsUpdateMessage(error));
    throw new Error(error.message || 'Não foi possível voltar o atendimento.');
  }

  if (!data?.length) throw new Error(changed);
  return data[0];
}

/** Um por um: um horário ocupado não derruba as outras sessões. */
export async function restoreAppointments(items, { runtime } = {}) {
  const restored = [];
  const failed = [];
  for (const item of items || []) {
    try {
      restored.push(await restoreAppointment(item.id, { runtime }));
    } catch (error) {
      failed.push({ appointment: item, message: error.message, overlap: error.overlap === true });
    }
  }
  return { restored, failed };
}

/** Atendimentos ainda agendados no intervalo [fromIso, toIso). */
export async function listRecessTargets({ fromIso, toIso, runtime } = {}) {
  const client = runtimeClient(runtime);
  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    return getLocalAppointments()
      .filter(item => item.kind !== 'block'
        && RECESS_OPEN_STATUSES.includes(item.status)
        && new Date(item.starts_at) >= new Date(fromIso)
        && new Date(item.starts_at) < new Date(toIso))
      .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  }

  const { data, error } = await client.from('appointments')
    .select(APPOINTMENT_COLUMNS)
    .eq('kind', 'appointment')
    .in('status', RECESS_OPEN_STATUSES)
    .gte('starts_at', fromIso)
    .lt('starts_at', toIso)
    .order('starts_at', { ascending: true })
    .limit(RECESS_LIMIT);

  if (error) throw agendaReadError(error, 'Não foi possível ler os atendimentos do recesso.');
  // Lista cheia pode estar cortada: nunca cancelar sem mostrar tudo.
  if ((data || []).length >= RECESS_LIMIT) {
    throw new Error('Há atendimentos demais nesse intervalo. Divida o recesso em partes menores.');
  }
  return data || [];
}

/**
 * Cancela pela clínica exatamente os atendimentos conferidos na tela, e só
 * os que continuam agendados.
 */
export async function cancelForRecess(ids, { reason, runtime } = {}) {
  const list = [...new Set((ids || []).filter(Boolean))];
  if (list.length === 0) return [];

  const client = runtimeClient(runtime);
  const patch = { status: 'cancelled', cancellation_reason: reason?.trim() || null };
  const user = await client.getAuthenticatedUser();

  if (LOCAL_DEVELOPMENT_MODE && user?._isLocal) {
    const stored = getLocalAppointments();
    const target = stored.filter(item => list.includes(item.id) && RECESS_OPEN_STATUSES.includes(item.status));
    target.forEach(item => Object.assign(item, patch, { updated_at: new Date().toISOString() }));
    saveLocalAppointments(stored);
    return target;
  }

  const cancelled = [];
  for (let index = 0; index < list.length; index += RECESS_CHUNK) {
    const { data, error } = await client.from('appointments')
      .update(patch)
      .in('id', list.slice(index, index + RECESS_CHUNK))
      .in('status', RECESS_OPEN_STATUSES)
      .select(APPOINTMENT_COLUMNS);

    if (error) {
      const message = billingErrorMessage(error)
        || (isRlsPolicyError(error) ? rlsUpdateMessage(error) : error.message)
        || 'Não foi possível cancelar os atendimentos.';
      throw new Error(cancelled.length
        ? `${message} ${cancelled.length} já foram cancelados antes da falha.`
        : message);
    }
    cancelled.push(...(data || []));
  }
  return cancelled;
}
