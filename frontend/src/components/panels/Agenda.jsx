import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CLINIC_CANCEL_STATUS,
  MONTH_LABELS,
  OUTCOME_STATUSES,
  SELECTABLE_STATUSES,
  WEEKDAY_LABELS,
  appointmentsByDay,
  birthdaysByDay,
  buildMonthGrid,
  deleteBlockReason,
  findOverlap,
  getStatusLabel,
  toDayKey,
} from '../../utils/agenda';
import { evaluateSlot, minutesToLabel } from '../../utils/agendaExceptions';
import { buildDayTimeline, buildWeekStrip } from '../../utils/agendaTimeline';
import { buildFreeSlotsCopy, freeSlotsNotice } from '../../utils/agendaFreeSlots';
import {
  buildRecurrenceDates,
  describeSeries,
  summarizeSeries,
} from '../../utils/agendaRecurrence';
import { buildTodayQueue } from '../../utils/agendaToday';
import {
  APPOINTMENT_BLOCK_TYPES,
  APPOINTMENT_MODALITIES,
  cancelSeriesFrom,
  confirmAppointment,
  createAppointment,
  createSeries,
  deleteAppointment,
  deleteAppointments,
  getAppointmentPackageInfo,
  listAppointments,
  listPackageOutcomes,
  listSeriesFrom,
  rescheduleAppointment,
  restoreAppointments,
  updateAppointmentDetails,
  updateAppointmentStatus,
} from '../../services/appointmentService';
import { listClinicMembers, shortName, sortWithSelfFirst } from '../../services/clinicMembersService';
import { listHolidays, listProfessionalSchedules } from '../../services/agendaScheduleService';
import { loadAgendaSettings } from '../../services/agendaSettingsService';
import {
  appointmentCardStyle,
  appointmentLookAttrs,
  disciplineColorFor,
  fallbackGridOf,
  hidesAppointment,
  nextRescheduledFrom,
  normalizeAgendaSettings,
  rescheduledLabel,
  seriesKindOf,
  seriesLabelOf,
  seriesMarkOf,
} from '../../utils/agendaSettings';
import { AgendaSettingsContext } from '../../hooks/AgendaSettingsContext';
import { listClinicPatients } from '../../services/clinicPatientsService';
import { DISCIPLINES, getDiscipline } from '../../data/disciplines';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useDismiss } from '../../hooks/useDismiss';
import { getInitials, isDeleteConfirmationValid } from '../../utils/patientUi';
import { SearchSelect } from '../ui/SearchSelect';
import {
  IconToday, IconCalendarDay, IconCalendarWeek, IconCalendarMonth, IconHourglass, IconPencilNote,
  IconShare, IconClockCalendar, IconFlagCalendar, IconFilterTag, IconCheckCircle, IconToggle,
  IconCake, IconCheck, IconCalendarCheck, IconSliders, IconCopy, IconVideo,
} from './agenda/AgendaIcons';
import { canEnterOnlineRoom, onlineRoomHref } from '../../utils/onlineConsultation';
import { packageSessionLabel } from '../../utils/finance';
import { PARTICULAR, billingBadgeLabel } from '../../utils/agendaBilling';
import { listConvenioChoicesCached } from '../../services/convenioService';
import { BillingChoice } from './agenda/BillingChoice';
import { ScreenHelp } from '../ui/ScreenHelp';
import { AGENDA_HELP } from '../../data/screenHelp';
import { AgendaToolsMenu } from './agenda/AgendaToolsMenu';
import AgendaDayView from './agenda/AgendaDayView';
import AgendaSettingsEditor from './agenda/AgendaSettingsEditor';
import AgendaWeekView from './agenda/AgendaWeekView';
import AgendaWeekMobileView from './agenda/AgendaWeekMobileView';
import BirthdaysPanel from './agenda/BirthdaysPanel';
import EditAppointmentPanel from './agenda/EditAppointmentPanel';
import HolidaysEditor from './agenda/HolidaysEditor';
import PendingConfirmationView from './agenda/PendingConfirmationView';
import RegisterCompletedDialog from './agenda/RegisterCompletedDialog';
import AppointmentTypeOptions from './agenda/AppointmentTypeOptions';
import { appointmentTypeLabel, typeAfterAreaChange } from '../../utils/appointmentTypes.js';
import PackageSessionsDialog from './agenda/PackageSessionsDialog';
import SessionScopeDialog from './agenda/SessionScopeDialog';
import CancelledDialog from './agenda/CancelledDialog';
import RecessDialog from './agenda/RecessDialog';
import {
  CANCELLED_TOOL_LABEL,
  RESTORE_LABEL,
  canRestore,
  seriesRestoreTargets,
} from '../../utils/agendaRestore';
import { RECESS_TOOL_LABEL } from '../../utils/agendaRecess';
import ScheduleEditor from './agenda/ScheduleEditor';
import SeriesPreview from './agenda/SeriesPreview';
import ShareAgendaPanel from './agenda/ShareAgendaPanel';
import TodayPanel from './agenda/TodayPanel';
import { usePatient } from '../../hooks/PatientContext';
import { COMPLETED_APPOINTMENT_LABEL, lateEntryLabel } from '../../utils/completedAppointment';
import { EVOLUTION_DISCIPLINES } from '../../utils/evolutionQueue';
import { OPEN_PACKAGE_SESSIONS_LABEL } from '../../utils/agendaPackageSessions';
import {
  PACKAGE_ADD_SESSIONS_LABEL,
  PACKAGE_ENDING_NOTE,
  PACKAGE_SITUATION_TITLE,
  findEndingPackages,
  isPackageEndingDecided,
  packageEndingRange,
  packageEndingText,
  packageEndingTitle,
} from '../../utils/agendaPackageEnding';
import { PATIENT_NOTES_LABEL } from '../../utils/patientNotes';
import '../../styles/agenda.css';

// Resultado do atendimento no card aberto: Atendido, Não compareceu e
// Cancelado pelo paciente. "Confirmado" mora ao lado, mas não é status
// — é a confirmação de presença (confirmed_at), a mesma do link do
// WhatsApp. A agenda não sinaliza chegada (ver utils/agenda.js).
const QUICK_STATUSES = OUTCOME_STATUSES;

const ALL_PROFESSIONALS = 'all';

const VIEWS = [
  { id: 'hoje', label: 'Hoje' },
  { id: 'dia', label: 'Dia' },
  { id: 'semana', label: 'Semana' },
  { id: 'mes', label: 'Mês' },
  { id: 'pendentes', label: 'Pendentes' },
  // Não é uma visão da Agenda: o botão só encaminha pra tela Evoluções.
  { id: 'evolucoes-pendentes', label: 'Evoluções' },
];

// Ícone por visão — separado de VIEWS porque VIEWS também governa lógica
// (ordem, id) e um componente React ali dentro tornaria isso mais difícil
// de ler. Mesmo mapeamento de significado usado no preview aprovado.
const VIEW_ICONS = {
  hoje: IconToday,
  dia: IconCalendarDay,
  semana: IconCalendarWeek,
  mes: IconCalendarMonth,
  pendentes: IconHourglass,
  'evolucoes-pendentes': IconPencilNote,
};

// Paleta de avatar da equipe: cicla por posição, não por hash do id — só
// precisa ser estável dentro de uma sessão (a ordem de teamOptions já é
// estável via sortWithSelfFirst), não sobreviver a reordenação.
const TEAM_AVATAR_COLORS = ['#33403f', '#2e5578', '#5c3d63', '#7a5a2e', '#46426b', '#7d9291'];

// Pendentes/Evoluções têm escopo e filtro próprios (fila de
// trabalho, não navegação de calendário) — o filtro por disciplina/
// status/modalidade e o campo "pular pra data" só fazem sentido aqui.
const CALENDAR_VIEWS = new Set(['hoje', 'dia', 'semana', 'mes']);

// Semana do celular também no tablet (≤ 1024px, desde 06/10/2026:
// tablet é celular grande, mesmo corte da barra de baixo e do topo da
// Agenda). Até então começava em 900px e o tablet via a grade de sete
// colunas do computador.
const AGENDA_WEEK_MOBILE_QUERY = '(max-width: 1024px)';

// Celular e tablet (mesma faixa da barra de baixo, HubNav, ≤ 1024px): o
// painel lateral (detalhe do atendimento e "Novo agendamento") vira um
// painel que sobe de baixo. Sem isso, tocar num atendimento abria o
// detalhe no fim da página, fora da tela, e o formulário só aparecia
// rolando tudo.
const AGENDA_PHONE_QUERY = '(max-width: 1024px)';

/**
 * Janela de busca da agenda: os mesmos 42 dias (6 semanas) que
 * buildMonthGrid exibe, não o mês "puro".
 *
 * A visão Mês mostra dias do mês vizinho para completar a grade, e a
 * visão Semana pode ter uma semana que começa num mês e termina no
 * outro. Buscar só firstOfMonth–lastOfMonth deixava esses dias sem
 * agendamento carregado — e como pacote de sessões (2x/semana,
 * quinzenal) atravessa semanas o tempo todo, bastava a seta cair numa
 * virada de mês para uma sessão real "sumir" ou parecer trocada de
 * lugar. A busca agora cobre exatamente o que a tela pode mostrar.
 */
function monthGridRange(year, month) {
  const first = new Date(year, month - 1, 1);
  const start = new Date(year, month - 1, 1 - first.getDay(), 0, 0, 0, 0);
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 41, 23, 59, 59, 999);
  return { start, end };
}

function formatTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--';
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/** 'YYYY-MM-DD' + 'HH:MM' -> Date local, sem passar pelo parser de ISO. */
function combineLocal(dayKey, time) {
  const [year, month, day] = String(dayKey || '').split('-').map(Number);
  const [hour, minute] = String(time || '').split(':').map(Number);
  if (!Number.isFinite(year) || !Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60000);
}

// A agenda abre em "Hoje": a primeira pergunta de qualquer clínica é o
// que está acontecendo agora, não como está o mês. Marcar continua a um
// toque, porque o formulário fica no painel lateral em qualquer visão.
const DEFAULT_VIEW = 'hoje';

export function Agenda({ profile, onStartAppointment = null, onOpenEvolutions = null, initialView = null, initialAgendaOf = null, initialShowBirthdays = false, initialDraft = null, onInitialDraftUsed = null }) {
  const today = useMemo(() => new Date(), []);
  const [cursor, setCursor] = useState(() => ({
    year: today.getFullYear(),
    month: today.getMonth() + 1,
  }));
  const [selectedKey, setSelectedKey] = useState(() => toDayKey(today));
  const hasInitialView = VIEWS.some(item => item.id === initialView && item.id !== 'evolucoes-pendentes');
  const [view, setView] = useState(() => (hasInitialView ? initialView : DEFAULT_VIEW));
  // A visão inicial da Configurar agenda chega depois da primeira
  // pintura; só vale se ninguém já escolheu outra (link direto ou toque).
  const viewTouchedRef = useRef(hasInitialView);
  const durationTouchedRef = useRef(false);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [agendaSettings, setAgendaSettings] = useState(() => normalizeAgendaSettings(null));
  const [agendaSettingsAvailable, setAgendaSettingsAvailable] = useState(true);
  const [settingsNotice, setSettingsNotice] = useState('');
  const [showHolidays, setShowHolidays] = useState(false);
  const [showCancelled, setShowCancelled] = useState(false);
  const [showRecess, setShowRecess] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [showBirthdays, setShowBirthdays] = useState(initialShowBirthdays);
  const [showEdit, setShowEdit] = useState(false);
  // "Registrar atendimento realizado": a recepção não entra em
  // Evoluções, então o mesmo formulário também abre daqui.
  const [showRegisterCompleted, setShowRegisterCompleted] = useState(false);
  // Recado de sucesso próprio: `notice` é zerado a cada recarga do mês.
  const [completedNote, setCompletedNote] = useState('');
  // Ferramentas → "Copiar horários vagos": o recado diz o que foi copiado.
  const [freeSlotsNote, setFreeSlotsNote] = useState('');

  const [appointments, setAppointments] = useState([]);
  const [patients, setPatients] = useState([]);
  const [members, setMembers] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [holidays, setHolidays] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  // "Pacote acabando": lido em janela própria (30 dias atrás a 180 à
  // frente), nunca do mês visível, para a conta de sessões ficar inteira.
  // O desfecho (acabou, pausou, parou) fica no banco, valendo para aquele fim.
  const [endingRows, setEndingRows] = useState(null);
  const [endingFailed, setEndingFailed] = useState(false);
  const [endingOutcomes, setEndingOutcomes] = useState([]);
  const [endingOutcomesFailed, setEndingOutcomesFailed] = useState('');

  // Quem a agenda está mostrando. 'all' é a visão de recepção.
  const [agendaOf, setAgendaOf] = useState(() => initialAgendaOf || profile?.id || ALL_PROFESSIONALS);

  // Filtros do calendário (Hoje/Dia/Semana/Mês) — '' é "todos". Pendentes
  // e Evoluções ficam de fora: já têm escopo/filtro próprio.
  const [disciplineFilter, setDisciplineFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [modalityFilter, setModalityFilter] = useState('');
  // No celular os três filtros ficam recolhidos atrás de um botão — abertos
  // eles ocupavam meia tela antes do calendário. No desktop ficam sempre à
  // mostra (o botão some via CSS).
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = [disciplineFilter, statusFilter, modalityFilter].filter(Boolean).length;

  // Agendamento aberto no painel lateral (detalhe/ações).
  const [selectedAppointment, setSelectedAppointment] = useState(null);
  // Pacote do Financeiro do atendimento aberto ("sessão 3 de 10"), sem
  // dinheiro. Relido quando o status muda: virar Atendido gasta a sessão.
  const packageKey = selectedAppointment && selectedAppointment.kind !== 'block' && selectedAppointment.patient_id
    ? `${selectedAppointment.id}|${selectedAppointment.status}`
    : '';
  const [packageInfo, setPackageInfo] = useState(null);
  useEffect(() => {
    if (!packageKey) return undefined;
    let cancelled = false;
    getAppointmentPackageInfo(packageKey.split('|')[0])
      .then(info => { if (!cancelled) setPackageInfo({ key: packageKey, info }); })
      .catch(() => { if (!cancelled) setPackageInfo({ key: packageKey, info: null }); });
    return () => { cancelled = true; };
  }, [packageKey]);
  const selectedPackage = packageInfo?.key === packageKey ? packageInfo.info : null;
  // "Ver sessões do pacote": o atendimento de onde a janela abriu. A
  // lista em si vem do banco dentro da janela (listSeriesSessions).
  const [packageOf, setPackageOf] = useState(null);
  // Alcance de cancelar/excluir numa sessão de pacote: { kind, appointment }.
  const [scopeAsk, setScopeAsk] = useState(null);
  // Agendamento em modo "mover": o próximo toque num horário remarca.
  const [moving, setMoving] = useState(null);

  // O painel da recepção mostra "esperando há 12 min"; sem um relógio
  // que anda, esse número congela no instante em que a tela abriu e
  // passa a mentir logo na primeira meia hora de expediente.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);

  // A ponte agenda → prontuário e o cadastro rápido de paciente passam
  // pelo contexto: é ele que o resto do sistema lê.
  const { selectPatientForAppointment, createPatient: createPatientInContext } = usePatient();

  const availableDisciplines = useMemo(() => {
    const allowed = Array.isArray(profile?.disciplines) ? profile.disciplines : [];
    const list = DISCIPLINES.filter(item => item.available && allowed.includes(item.id));
    return list.length ? list : DISCIPLINES.filter(item => item.available);
  }, [profile]);

  // Espelha appointments_delete (20260809_appointments.sql): só Admin da
  // clínica ou SuperAdm apaga de vez. Cancelar (mudar status) continua
  // liberado pra qualquer um com acesso à agenda — a diferença é que
  // excluir some do histórico/BI, então o corte é mais estrito.
  // A recepção também (20/11/2026): é ela quem digita errado; a RLS acompanha
  // (20261119_agenda_recepcao_exclui.sql).
  const canDeleteAppointment = profile?.role === 'clinic_admin'
    || profile?.role === 'super_admin'
    || profile?.role === 'receptionist';
  // Espelha clinic_admin_update_agenda_settings (20260928): a regra vale
  // para a equipe toda, então só o Admin da clínica altera.
  const canConfigureAgenda = profile?.role === 'clinic_admin';
  // Valor e código TUSS da operadora: só a administração (o banco também
  // só devolve o valor para can_manage_finance).
  const canSeeConvenioPrice = profile?.role === 'clinic_admin' || profile?.role === 'super_admin';
  // Nome da operadora no selo do detalhe. Falha não esconde o selo: ele
  // fica só "Convênio".
  const [convenioNames, setConvenioNames] = useState(() => new Map());
  useEffect(() => {
    let cancelled = false;
    listConvenioChoicesCached()
      .then(({ convenios }) => { if (!cancelled) setConvenioNames(new Map(convenios.map(row => [row.id, row.name]))); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const [form, setForm] = useState(() => ({
    kind: 'appointment',
    patientId: '',
    discipline: '',
    professionalId: profile?.id || '',
    appointmentType: '',
    modality: 'presencial',
    // Como paga (02/11/2026): escolher o paciente marca o convênio ativo
    // da ficha; o pacote de sessões herda a mesma escolha.
    billing: PARTICULAR,
    blockType: 'outro',
    time: '09:00',
    durationMinutes: 60,
    note: '',
    // Pacote de sessões. Vazio em weekdays significa "o mesmo dia da
    // semana da data escolhida", que é o caso "toda terça".
    repeat: false,
    repeatWeekdays: [],
    repeatCount: 10,
    // 'weekly' | 'biweekly'. Fixado na criação — como a série já nasce
    // materializada (uma linha por sessão), não existe "base" para
    // reeditar depois, então não existe ciclo para desalinhar.
    repeatFrequency: 'weekly',
  }));

  // Conferência do pacote antes de gravar: dez agendamentos de uma vez
  // é a ação mais cara de desfazer na agenda.
  const [seriesPreview, setSeriesPreview] = useState(null);

  // Cadastro rápido de paciente, dentro do próprio formulário.
  const [quickPatient, setQuickPatient] = useState({
    open: false, name: '', phone: '', birthDate: '',
  });

  // Campo de paciente digitável: a lista de pacientes cresceu demais para
  // um <select> simples, então o campo funciona como busca — texto livre
  // que filtra as opções, e só form.patientId conta de verdade.
  const [patientSearch, setPatientSearch] = useState('');
  // ACUP-027 (AG-10): "Novo agendamento" aberto pela assistente, já preenchido. Nada
  // é salvo aqui: a pessoa confere e salva pelo botão de sempre, com todas as
  // validações. "Como paga" e valor nunca vêm do rascunho; o que não casou fica vazio.
  const [draftBanner, setDraftBanner] = useState(false);
  useEffect(() => {
    if (!initialDraft) return;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(initialDraft.date || '') ? initialDraft.date : '';
    if (date) {
      const [year, month] = date.split('-').map(Number);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- só ao montar com o rascunho da assistente
      setCursor({ year, month });
      setSelectedKey(date);
    }
    setForm(prev => ({
      ...prev,
      kind: 'appointment',
      patientId: initialDraft.patientId || '',
      discipline: initialDraft.discipline || '',
      professionalId: initialDraft.professionalId || '',
      appointmentType: initialDraft.appointmentType || '',
      time: /^\d{2}:\d{2}$/.test(initialDraft.time || '') ? initialDraft.time : prev.time,
      repeat: false,
    }));
    setPatientSearch(initialDraft.patientId ? (initialDraft.patientName || '') : '');
    setSelectedAppointment(null);
    setSheetOpen(true);
    setDraftBanner(true);
    onInitialDraftUsed?.();
    // Só ao montar com um rascunho novo (a App troca a key a cada pedido).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [patientMenuOpen, setPatientMenuOpen] = useState(false);
  const patientFieldRef = useRef(null);

  // Confirmação dupla de horário atípico: enquanto isto tiver conteúdo,
  // nada é gravado — a tela mostra o que foge do normal e espera um
  // segundo "sim" explícito.
  const [pendingException, setPendingException] = useState(null);

  const disciplineValue = form.discipline || availableDisciplines[0]?.id || '';

  // Configuração da agenda da instituição. Se falhar, a agenda segue no
  // padrão — mas avisa, em vez de parecer que a configuração sumiu.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const { settings, available } = await loadAgendaSettings(profile?.clinic_id);
        if (cancelled) return;
        applyAgendaSettings(settings);
        setAgendaSettingsAvailable(available);
        setSettingsNotice('');
      } catch (err) {
        if (cancelled) return;
        setSettingsNotice(`${err.message || 'Configuração da agenda indisponível.'} A agenda segue no visual padrão.`);
      }
    })();

    return () => { cancelled = true; };
  }, [profile?.clinic_id]);

  function applyAgendaSettings(settings) {
    setAgendaSettings(settings);
    if (!viewTouchedRef.current) setView(settings.defaultView);
    if (!durationTouchedRef.current) {
      setForm(prev => ({ ...prev, durationMinutes: settings.defaultDurationMinutes }));
    }
  }

  // O flag de cancelamento evita que a resposta de um mês antigo
  // sobrescreva a do mês atual quando se troca de mês rápido.
  useEffect(() => {
    let cancelled = false;

    (async () => {
      const { start: from, end: to } = monthGridRange(cursor.year, cursor.month);

      try {
        const [monthAppointments, clinicPatients] = await Promise.all([
          listAppointments({ from: from.toISOString(), to: to.toISOString() }),
          listClinicPatients(),
        ]);
        if (cancelled) return;
        setAppointments(monthAppointments);
        setPatients(clinicPatients);
        setError('');
      } catch (err) {
        if (cancelled) return;
        setError(err.message || 'Não foi possível carregar a agenda.');
        setAppointments([]);
      } finally {
        if (!cancelled) setLoading(false);
      }

      // Equipe, jornada e feriados são configuração: se faltarem, a
      // agenda continua funcionando sem os avisos de horário atípico.
      // Quebrar a tela inteira por causa de um aviso seria pior — mas o
      // silêncio precisa aparecer em algum lugar, então vira recado.
      try {
        const [team, jornada, feriados] = await Promise.all([
          listClinicMembers(),
          listProfessionalSchedules(),
          listHolidays({ from: toDayKey(from), to: toDayKey(to) }),
        ]);
        if (cancelled) return;
        setMembers(team);
        setSchedules(jornada);
        setHolidays(feriados);
        setNotice('');
      } catch (err) {
        if (cancelled) return;
        setMembers([]);
        setSchedules([]);
        setHolidays([]);
        setNotice(err.message || 'Equipe e jornada indisponíveis: os avisos de horário atípico ficam desligados.');
      }
    })();

    return () => { cancelled = true; };
  }, [cursor.year, cursor.month, reloadToken]);

  // Relê a janela do aviso quando muda quem é mostrado ou o que foi salvo
  // (cada gravação mexe em `appointments`). Falha vira recado, nunca zero.
  useEffect(() => {
    let cancelled = false;
    const professionalId = agendaOf === ALL_PROFESSIONALS ? null : agendaOf;
    const { from, to } = packageEndingRange(new Date());
    listAppointments({ from, to, professionalId })
      .then(rows => {
        if (cancelled) return;
        setEndingRows(rows);
        setEndingFailed(false);
      })
      .catch(() => {
        if (cancelled) return;
        setEndingRows(null);
        setEndingFailed(true);
      });
    return () => { cancelled = true; };
  }, [agendaOf, appointments, reloadToken]);

  const endingCandidates = useMemo(() => {
    if (!endingRows || endingRows.length >= 2000) return [];
    return findEndingPackages(endingRows, { now: new Date() });
  }, [endingRows]);
  const endingTooBig = Boolean(endingRows && endingRows.length >= 2000);

  const endingGroupsKey = endingCandidates.map(entry => entry.groupId).join(',');
  useEffect(() => {
    if (!endingGroupsKey) return undefined;
    let cancelled = false;
    listPackageOutcomes(endingGroupsKey.split(','))
      .then(rows => {
        if (cancelled) return;
        setEndingOutcomes(rows);
        setEndingOutcomesFailed('');
      })
      .catch(err => {
        if (cancelled) return;
        setEndingOutcomesFailed(err.message || 'Não foi possível conferir os desfechos dos pacotes.');
      });
    return () => { cancelled = true; };
  }, [endingGroupsKey]);

  const endingPackages = useMemo(
    () => endingCandidates.filter(entry => !isPackageEndingDecided(entry, endingOutcomes, endingRows)),
    [endingCandidates, endingOutcomes, endingRows],
  );

  // "Adicionar sessões": abre o agendamento já com paciente, área, profissional
  // e tipo do pacote. Nada é salvo; a pessoa confere e salva pelo botão de sempre.
  function addSessionsTo(entry) {
    setForm(prev => ({
      ...prev,
      kind: 'appointment',
      patientId: entry.patientId,
      discipline: entry.discipline || '',
      professionalId: entry.professionalId || '',
      appointmentType: entry.lastAppointment.appointment_type || '',
      repeat: false,
    }));
    setPatientSearch(patientName(entry.patientId));
    setSelectedAppointment(null);
    setPendingException(null);
    setSheetOpen(true);
  }

  const grid = useMemo(
    () => buildMonthGrid(cursor.year, cursor.month, { today }),
    [cursor.year, cursor.month, today],
  );

  // A agenda exibida respeita o profissional escolhido; a de recepção
  // ('all') mostra a casa inteira. Disciplina/status/modalidade são uma
  // segunda camada por cima, só sobre ATENDIMENTO — bloqueio (reunião/
  // entrevista/outro) nunca tem disciplina/modalidade (constraint do
  // banco) e continua aparecendo sempre: escondê-lo faria o horário
  // parecer livre quando na verdade está bloqueado (buildDayTimeline
  // decide ROW_STATES.BLOCKED pela presença do bloqueio na lista).
  const visibleAppointments = useMemo(() => {
    const byProfessional = (agendaOf === ALL_PROFESSIONALS
      ? appointments
      : appointments.filter(item => item.professional_id === agendaOf))
      // "Esconder cancelados" (Configurar agenda): some da tela, não do
      // banco nem dos relatórios; o filtro de status traz de volta.
      .filter(item => !hidesAppointment(item, agendaSettings, statusFilter));

    if (!disciplineFilter && !statusFilter && !modalityFilter) return byProfessional;

    return byProfessional.filter(item => {
      if (item.kind === 'block') return true;
      if (disciplineFilter && item.discipline !== disciplineFilter) return false;
      // 'ready' (chegou) é legado e aparece como Agendado.
      if (statusFilter && (item.status === 'ready' ? 'scheduled' : item.status) !== statusFilter) return false;
      if (modalityFilter && item.modality !== modalityFilter) return false;
      return true;
    });
  }, [appointments, agendaOf, disciplineFilter, statusFilter, modalityFilter, agendaSettings]);

  const byDay = useMemo(() => appointmentsByDay(visibleAppointments), [visibleAppointments]);
  const birthdays = useMemo(
    () => birthdaysByDay(patients, cursor.year, cursor.month),
    [patients, cursor.year, cursor.month],
  );

  const teamOptions = useMemo(
    () => sortWithSelfFirst(members, profile?.id),
    [members, profile?.id],
  );
  // Quem realmente atende paciente — administrativo puro (has_agenda
  // false, ex.: um clinic_admin que só gerencia) não entra como opção de
  // profissional em lugar nenhum: nem chip de agenda pessoal, nem
  // seletor do formulário de agendamento.
  const agendaProfessionals = useMemo(
    () => teamOptions.filter(member => member.has_agenda !== false),
    [teamOptions],
  );
  const showProfessional = agendaOf === ALL_PROFESSIONALS && teamOptions.length > 1;

  // Profissional efetivo do formulário. Cai pro próprio usuário (ou
  // pra quem a tela está filtrando) como qualquer campo com valor
  // padrão — mas se essa pessoa não atende (has_agenda false, ex.: um
  // admin puro), esse padrão nunca serve pra agendar: cai pro primeiro
  // profissional que realmente atende. Só um cálculo de leitura — quem
  // troca no seletor grava a escolha real em form.professionalId, que
  // sempre vem de agendaProfessionals e por isso nunca cai aqui.
  const formProfessionalId = (() => {
    const raw = form.professionalId
      || (agendaOf !== ALL_PROFESSIONALS ? agendaOf : profile?.id)
      || '';
    if (raw && teamOptions.length && !agendaProfessionals.some(member => member.id === raw)) {
      return agendaProfessionals[0]?.id || '';
    }
    return raw;
  })();

  const professionalOptions = useMemo(
    () => agendaProfessionals.map(member => ({
      id: member.id,
      label: member.id === profile?.id ? `${member.full_name || 'Você'} (você)` : member.full_name,
    })),
    [agendaProfessionals, profile?.id],
  );

  const selectedDate = useMemo(() => combineLocal(selectedKey, '12:00'), [selectedKey]);

  // Na visão de recepção não há uma jornada só; a linha do tempo usa a
  // do profissional do formulário, que é para quem o horário vai.
  const timelineSchedules = useMemo(
    () => schedules.filter(item => item.professional_id === (
      agendaOf === ALL_PROFESSIONALS ? formProfessionalId : agendaOf
    )),
    [schedules, agendaOf, formProfessionalId],
  );

  const week = useMemo(
    () => buildWeekStrip(selectedDate || today, { today, counts: byDay }),
    [selectedDate, today, byDay],
  );

  const isMobileWeek = useMediaQuery(AGENDA_WEEK_MOBILE_QUERY);
  const isPhone = useMediaQuery(AGENDA_PHONE_QUERY);
  // Painel de baixo (celular): abre ao tocar num atendimento, num horário
  // livre ou no "+ Novo agendamento"; fecha ao salvar, ao começar a mover
  // ou ao trocar de dia. Quem decide se ele aparece por cima é o CSS
  // (≤768px, .ag-side--sheet); no computador o painel lateral fica sempre
  // à vista e o estado não muda nada na tela. Assim, girar o aparelho ou
  // estreitar a janela não deixa o detalhe escondido. isPhone só serve
  // para dizer ao leitor de tela que o painel virou janela.
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetDismiss = useDismiss({ open: sheetOpen, onClose: () => setSheetOpen(false), busy: saving });

  const todayQueue = useMemo(
    () => buildTodayQueue({ appointments: visibleAppointments, now, dayKey: selectedKey }),
    [visibleAppointments, now, selectedKey],
  );

  const timeline = useMemo(() => buildDayTimeline({
    date: selectedDate || today,
    schedules: timelineSchedules,
    appointments: visibleAppointments,
    holidays,
    fallback: fallbackGridOf(agendaSettings),
  }), [selectedDate, today, timelineSchedules, visibleAppointments, holidays, agendaSettings]);

  function patientName(id) {
    return patients.find(item => item.id === id)?.name || 'Paciente';
  }

  /** Observações do cadastro do paciente (texto livre; a equipe toda lê). */
  function patientNotes(id) {
    return patients.find(item => item.id === id)?.observacoes || '';
  }

  function patientPhone(id) {
    return patients.find(item => item.id === id)?.phone || '';
  }

  // Pendência (item 9): toggle manual na ficha do paciente
  // (cobrança/documento em aberto). A agenda só lê e destaca — quem
  // liga/desliga é a ficha (ClinicPatientProfile).
  function patientPending(id) {
    return patients.find(item => item.id === id)?.has_pending === true;
  }

  // Sem acento e minúsculo, pra "joao" achar "João".
  function normalizeSearchText(value) {
    return String(value || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase();
  }

  const filteredPatients = useMemo(() => {
    const query = normalizeSearchText(patientSearch).trim();
    const selectedName = patients.find(item => item.id === form.patientId)?.name;
    // Campo mostrando o nome já escolhido (acabou de selecionar, só
    // reabriu o menu): não filtra pelo próprio nome, mostra a lista toda.
    const matches = !query || query === normalizeSearchText(selectedName)
      ? patients
      : patients.filter(item => normalizeSearchText(item.name).includes(query));
    return matches.slice(0, 8);
  }, [patients, patientSearch, form.patientId]);

  useEffect(() => {
    if (!patientMenuOpen) return undefined;
    function handleClickOutside(event) {
      if (patientFieldRef.current && !patientFieldRef.current.contains(event.target)) {
        setPatientMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [patientMenuOpen]);

  function professionalName(id) {
    if (id === profile?.id) return 'você';
    const found = members.find(item => item.id === id);
    return found ? shortName(found.full_name) : 'profissional';
  }

  const dayAppointments = byDay.get(selectedKey) || [];
  const dayBirthdays = birthdays.get(selectedKey) || [];

  // O compartilhar ignora o filtro de "qual agenda estou vendo"
  // (agendaOf): é a visão de clínica inteira, com filtro próprio de
  // área e profissional dentro do próprio painel.
  const shareAppointments = appointments.filter(item => toDayKey(new Date(item.starts_at)) === selectedKey);

  /** Avalia um horário candidato contra jornada, feriados e bloqueios. */
  function evaluate({ dayKey, time, durationMinutes, professionalId, ignoreId = null }) {
    const start = combineLocal(dayKey, time);
    if (!start) return { isException: false, reason: '', exceptions: [] };

    return evaluateSlot({
      start,
      end: addMinutes(start, Number(durationMinutes) || 60),
      schedules: schedules.filter(item => item.professional_id === professionalId),
      holidays,
      blocks: appointments.filter(item => (
        item.kind === 'block'
        && item.professional_id === professionalId
        && item.id !== ignoreId
      )),
    });
  }

  const slotEvaluation = useMemo(
    () => evaluate({
      dayKey: selectedKey,
      time: form.time,
      durationMinutes: form.durationMinutes,
      professionalId: formProfessionalId,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedKey, form.time, form.durationMinutes, formProfessionalId, schedules, holidays, appointments],
  );

  function resetTransient() {
    setPendingException(null);
    setSelectedAppointment(null);
    setSeriesPreview(null);
    setCompletedNote('');
    setFreeSlotsNote('');
    setSheetOpen(false);
  }

  // Ferramentas → "Copiar horários vagos" (06/10/2026): um toque copia os
  // horários vagos do dia escolhido, um por linha, para a recepção colar
  // no WhatsApp e escrever a mensagem lá. A conta (utils/agendaFreeSlots)
  // usa todos os atendimentos do profissional, não os filtrados na tela.
  async function copyFreeSlots() {
    // Mês carregando ou agenda sem carregar: a lista de atendimentos não
    // é a do dia, e tudo pareceria vago.
    if (loading) {
      setFreeSlotsNote('A agenda ainda está carregando. Tente de novo em instantes.');
      return;
    }
    if (error) {
      setFreeSlotsNote('A agenda não carregou: não dá para saber os horários vagos agora.');
      return;
    }

    const date = selectedDate || today;
    const clock = new Date();
    const allProfessionals = agendaOf === ALL_PROFESSIONALS;
    const result = buildFreeSlotsCopy({
      date,
      professionals: allProfessionals
        ? agendaProfessionals.map(member => ({ id: member.id, name: shortName(member.full_name) }))
        : [{ id: agendaOf, name: null }],
      allProfessionals,
      schedules,
      appointments,
      holidays,
      fallback: fallbackGridOf(agendaSettings),
      now: clock,
    });

    let copied = false;
    if (result.total > 0) {
      try {
        await navigator.clipboard.writeText(result.text);
        copied = true;
      } catch {
        copied = false;
      }
    }
    setFreeSlotsNote(freeSlotsNotice({ result, date, now: clock, copied }));
  }

  /** Mover precisa da agenda à vista: no celular o painel de baixo fecha. */
  function startMoving(appointment) {
    setMoving(appointment);
    setSelectedAppointment(null);
    setSheetOpen(false);
  }

  /** "+ Novo agendamento" do celular: o formulário, não o último detalhe aberto. */
  function openNewAppointment() {
    setSelectedAppointment(null);
    setPendingException(null);
    setSheetOpen(true);
  }

  function shiftMonth(delta) {
    setLoading(true);
    resetTransient();
    setCursor(prev => {
      const date = new Date(prev.year, prev.month - 1 + delta, 1);
      return { year: date.getFullYear(), month: date.getMonth() + 1 };
    });
  }

  /** Anda um dia (visão Dia) ou sete (visão Semana), trocando de mês se precisar. */
  function shiftDay(delta) {
    const base = selectedDate || today;
    const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + delta);
    resetTransient();
    setSelectedKey(toDayKey(next));

    if (next.getFullYear() !== cursor.year || next.getMonth() + 1 !== cursor.month) {
      setLoading(true);
      setCursor({ year: next.getFullYear(), month: next.getMonth() + 1 });
    }
  }

  function goToday() {
    resetTransient();
    setSelectedKey(toDayKey(today));
    if (today.getFullYear() !== cursor.year || today.getMonth() + 1 !== cursor.month) {
      setLoading(true);
      setCursor({ year: today.getFullYear(), month: today.getMonth() + 1 });
    }
  }

  /** Pula direto pra uma data qualquer (campo de data do cabeçalho). */
  function goToDate(dayKey) {
    const target = combineLocal(dayKey, '12:00');
    if (!target) return;
    resetTransient();
    setSelectedKey(dayKey);
    if (target.getFullYear() !== cursor.year || target.getMonth() + 1 !== cursor.month) {
      setLoading(true);
      setCursor({ year: target.getFullYear(), month: target.getMonth() + 1 });
    }
  }

  function selectDay(dayKey) {
    resetTransient();
    setSelectedKey(dayKey);
  }

  // ---------- criar ----------

  async function persist(evaluation) {
    const start = combineLocal(selectedKey, form.time);
    if (!start) {
      setError('Informe um horário válido.');
      return;
    }

    setSaving(true);
    try {
      const created = await createAppointment(
        {
          kind: form.kind,
          patientId: form.kind === 'block' ? null : form.patientId,
          professionalId: formProfessionalId,
          discipline: form.kind === 'block' ? null : disciplineValue,
          appointmentType: form.kind === 'block' ? null : (form.appointmentType || null),
          modality: form.kind === 'block' ? null : form.modality,
          blockType: form.kind === 'block' ? form.blockType : null,
          ...(form.kind === 'block' ? PARTICULAR : form.billing),
          startsAt: start.toISOString(),
          endsAt: addMinutes(start, Number(form.durationMinutes) || 60).toISOString(),
          note: form.note,
          isException: evaluation.isException,
          exceptionReason: evaluation.reason,
        },
        { knownAppointments: appointments },
      );
      setAppointments(prev => [...prev, created]);
      setForm(prev => ({ ...prev, patientId: '', note: '', billing: PARTICULAR }));
      setPatientSearch('');
      setDraftBanner(false);
      setPendingException(null);
      setError('');
      setSheetOpen(false);
    } catch (err) {
      setError(err.message || 'Não foi possível criar o agendamento.');
      setPendingException(null);
    } finally {
      setSaving(false);
    }
  }

  /** Monta a conferência do pacote a partir do que está no formulário. */
  function buildSeries() {
    const start = combineLocal(selectedKey, form.time);
    if (!start) return null;

    const dates = buildRecurrenceDates({
      start,
      weekdays: form.repeatWeekdays,
      count: Number(form.repeatCount) || 1,
      intervalWeeks: form.repeatFrequency === 'biweekly' ? 2 : 1,
    });

    const items = describeSeries({
      dates,
      time: form.time,
      durationMinutes: form.durationMinutes,
      professionalId: formProfessionalId,
      appointments,
      // Cada sessão é avaliada sozinha: uma cair em feriado não torna
      // as outras exceção.
      evaluate: (sessionStart, sessionEnd) => evaluateSlot({
        start: sessionStart,
        end: sessionEnd,
        schedules: schedules.filter(item => item.professional_id === formProfessionalId),
        holidays,
        blocks: appointments.filter(item => (
          item.kind === 'block' && item.professional_id === formProfessionalId
        )),
      }),
    });

    return { items, summary: summarizeSeries(items) };
  }

  async function confirmSeries() {
    const criaveis = seriesPreview.items.filter(item => !item.conflict);
    if (criaveis.length === 0) {
      setError('Todas as datas do pacote estão ocupadas. Ajuste o horário ou os dias.');
      return;
    }

    setSaving(true);
    try {
      const { created, failed } = await createSeries(
        {
          kind: 'appointment',
          patientId: form.patientId,
          professionalId: formProfessionalId,
          discipline: disciplineValue,
          appointmentType: form.appointmentType || null,
          modality: form.modality,
          // Cada sessão do pacote herda quem paga.
          ...form.billing,
          note: form.note,
        },
        { items: criaveis },
      );

      setAppointments(prev => [...prev, ...created]);
      setSeriesPreview(null);
      setForm(prev => ({ ...prev, patientId: '', note: '', repeat: false, billing: PARTICULAR }));
      setPatientSearch('');
      setDraftBanner(false);
      setSheetOpen(false);

      // Falha parcial precisa aparecer nomeada: "criei 8 de 10" sem
      // dizer quais duas faltaram (e por quê) obriga a conferir a agenda
      // inteira. Agrupado por motivo porque, quando todas as datas caem
      // pelo mesmo motivo (ex.: paciente de outra instituição, conflito
      // de horário), repetir a mesma frase dez vezes só esconde a causa.
      if (failed.length) {
        const porMotivo = new Map();
        for (const item of failed) {
          const motivo = item.message || 'motivo não informado';
          const lista = porMotivo.get(motivo) || [];
          lista.push(item.start.toLocaleDateString('pt-BR'));
          porMotivo.set(motivo, lista);
        }
        const detalhes = Array.from(porMotivo.entries())
          .map(([motivo, datas]) => `${datas.join(', ')} (${motivo})`)
          .join('; ');

        setError(
          `${created.length} sessão(ões) criada(s). Não deu para criar em: `
          + detalhes
          + '. Marque essas manualmente em outro horário.',
        );
      } else {
        setError('');
      }
    } catch (err) {
      setError(err.message || 'Não foi possível criar o pacote.');
    } finally {
      setSaving(false);
    }
  }

  function handleSubmit(event) {
    event.preventDefault();
    setError('');

    // Sem isto, faltar o paciente só aparece DEPOIS de conferir o pacote
    // inteiro (dez datas) e tentar gravar — e a mensagem de erro, hoje,
    // não some sozinha: ela é a mesma para as dez, então "0 sessões
    // criadas" sem dizer o motivo. Barrar aqui, antes da conferência,
    // evita a viagem inteira por nada. `quickPatient.open` sem conclusão
    // deixa form.patientId vazio (o select fica desabilitado e sem
    // `required` enquanto o cadastro rápido está aberto), então conta
    // como "sem paciente" também.
    if (form.kind === 'appointment' && (!form.patientId || quickPatient.open)) {
      setError(
        quickPatient.open
          ? 'Finalize o cadastro rápido do paciente (ou cancele) antes de continuar.'
          : 'Selecione o paciente.',
      );
      return;
    }

    // Pacote: a conferência substitui a confirmação dupla. Ver dez datas
    // antes de gravar vale mais do que um "tem certeza?".
    if (form.repeat && form.kind === 'appointment') {
      const preview = buildSeries();
      if (!preview || preview.items.length === 0) {
        setError('Informe um horário e um número de sessões válidos.');
        return;
      }
      setSeriesPreview(preview);
      return;
    }

    // Horário atípico não é proibido — é atípico. O primeiro clique
    // apresenta o que foge do padrão; só o segundo grava.
    if (slotEvaluation.isException && !pendingException) {
      setPendingException(slotEvaluation);
      return;
    }

    persist(pendingException || slotEvaluation);
  }

  /**
   * Cancelado pela clínica / Excluir numa sessão de pacote: pergunta o
   * alcance antes (só esta × esta e as próximas). Fora de pacote não há o
   * que perguntar e a ação vai direto.
   */
  function askScope(kind, appointment) {
    if (!appointment.recurrence_group_id) {
      if (kind === 'cancel') handleStatus(appointment, CLINIC_CANCEL_STATUS.id);
      else handleDelete(appointment);
      return;
    }
    setScopeAsk({ kind, appointment });
  }

  async function chooseScope(scope) {
    const { kind, appointment } = scopeAsk;
    setScopeAsk(null);
    if (kind === 'restore') {
      if (scope === 'one') await restoreOne(appointment);
      else await restoreSeries(appointment);
    } else if (kind === 'cancel') {
      if (scope === 'one') await handleStatus(appointment, CLINIC_CANCEL_STATUS.id);
      else await handleCancelSeries(appointment);
    } else if (scope === 'one') {
      await handleDelete(appointment);
    } else {
      await handleDeleteSeries(appointment);
    }
  }

  /**
   * A contagem do aviso vem do banco (`listSeriesFrom`), não de
   * `appointments`: a tela só carrega o período visível, e o aviso dizia
   * "e as 2 seguintes" enquanto `cancelSeriesFrom` cancelava as 9 do
   * pacote. O filtro de status é o mesmo que `cancelSeriesFrom` aplica.
   * Cancelar não pede motivo nem digitação — não é exclusão definitiva.
   */
  async function handleCancelSeries(appointment) {
    setError('');
    setSaving(true);
    let sessions;
    try {
      const series = await listSeriesFrom(appointment.recurrence_group_id, {
        fromIso: appointment.starts_at,
      });
      sessions = series.filter(item => item.status === 'scheduled');
    } catch (err) {
      setError(err.message || 'Não foi possível ler as sessões do pacote.');
      return;
    } finally {
      setSaving(false);
    }

    if (sessions.length === 0) {
      setError('Nenhuma sessão agendada deste pacote a partir desta data.');
      return;
    }

    const dateOf = item => new Date(item.starts_at).toLocaleDateString('pt-BR');
    const count = sessions.length;
    const scope = count === 1
      ? `Cancelar 1 sessão deste pacote (${dateOf(sessions[0])})? Não há outras agendadas depois dela.`
      : `Cancelar ${count} sessões deste pacote (de ${dateOf(sessions[0])} a ${dateOf(sessions[count - 1])})?`;

    if (!window.confirm(`${scope}\n\nAs sessões já atendidas não são afetadas.`)) return;

    setSaving(true);
    try {
      const cancelled = await cancelSeriesFrom(appointment.recurrence_group_id, {
        fromIso: appointment.starts_at,
      });
      const byId = new Map(cancelled.map(item => [item.id, item]));
      setAppointments(prev => prev.map(item => byId.get(item.id) || item));
      setSelectedAppointment(null);
    } catch (err) {
      setError(err.message || 'Não foi possível cancelar as sessões.');
    } finally {
      setSaving(false);
    }
  }

  // ---------- descancelar (07/12/2026) ----------

  function applyChanged(rows) {
    if (rows.length === 0) return;
    const byId = new Map(rows.map(item => [item.id, item]));
    setAppointments(prev => prev.map(item => byId.get(item.id) || item));
    setSelectedAppointment(prev => (prev ? byId.get(prev.id) || prev : prev));
  }

  async function restoreList(list) {
    setError('');
    setSaving(true);
    try {
      const result = await restoreAppointments(list);
      applyChanged(result.restored);
      return result;
    } finally {
      setSaving(false);
    }
  }

  /** Detalhe e janela "Cancelados": o erro volta para quem chamou mostrar. */
  async function restoreOne(appointment) {
    const result = await restoreList([appointment]);
    if (result.failed.length) setError(result.failed[0].message);
    return result;
  }

  /** Quantidade e datas vêm do banco, como em "Cancelar esta e as próximas". */
  async function restoreSeries(appointment) {
    let sessions;
    try {
      const series = await listSeriesFrom(appointment.recurrence_group_id, {
        fromIso: appointment.starts_at,
      });
      sessions = seriesRestoreTargets(series, appointment);
    } catch (err) {
      setError(err.message || 'Não foi possível ler as sessões do pacote.');
      return null;
    }

    if (sessions.length === 0) {
      setError('Nenhuma sessão cancelada pela clínica neste pacote a partir desta data.');
      return null;
    }

    const dateOf = item => new Date(item.starts_at).toLocaleDateString('pt-BR');
    const count = sessions.length;
    const question = count === 1
      ? `Voltar para a agenda 1 sessão deste pacote (${dateOf(sessions[0])})?`
      : `Voltar para a agenda ${count} sessões deste pacote (de ${dateOf(sessions[0])} a ${dateOf(sessions[count - 1])})?`;
    if (!window.confirm(question)) return null;

    const result = await restoreList(sessions);
    if (result.failed.length) {
      setError(result.failed.map(item => `${dateOf(item.appointment)}: ${item.message}`).join(' '));
    }
    return result;
  }

  function askRestore(appointment) {
    if (appointment.recurrence_group_id && appointment.status === 'cancelled') {
      setScopeAsk({ kind: 'restore', appointment });
      return;
    }
    restoreOne(appointment);
  }

  /** Horário ocupado: leva ao dia, entra em "mover" e volta ao tocar no destino. */
  function pickTimeToRestore(appointment) {
    const date = new Date(appointment.starts_at);
    setShowCancelled(false);
    setCursor({ year: date.getFullYear(), month: date.getMonth() + 1 });
    setSelectedKey(toDayKey(date));
    viewTouchedRef.current = true;
    setView('dia');
    startMoving({ ...appointment, restoreAfterMove: true });
  }

  function toggleRepeatWeekday(weekday) {
    setForm(prev => ({
      ...prev,
      repeatWeekdays: prev.repeatWeekdays.includes(weekday)
        ? prev.repeatWeekdays.filter(item => item !== weekday)
        : [...prev.repeatWeekdays, weekday].sort(),
    }));
  }

  // ---------- tocar num horário ----------

  async function moveTo(dayKey, startMinutes, endMinutes) {
    const appointment = moving;
    const time = minutesToLabel(startMinutes);
    const duration = endMinutes - startMinutes;

    const evaluation = evaluate({
      dayKey,
      time,
      durationMinutes: duration,
      professionalId: appointment.professional_id,
      ignoreId: appointment.id,
    });

    // Mover para um sábado também é exceção: a confirmação dupla vale
    // para remarcar, não só para criar.
    if (evaluation.isException && !window.confirm(
      `${evaluation.reason}\n\nMarcar aqui é permitido, e fica registrado como exceção. Confirmar?`,
    )) {
      return;
    }

    const start = combineLocal(dayKey, time);
    // Cancelado não disputa horário no banco: quem vai voltar confere antes.
    if (appointment.restoreAfterMove) {
      const length = new Date(appointment.ends_at) - new Date(appointment.starts_at);
      const busyWith = findOverlap(appointments, {
        id: appointment.id,
        professional_id: appointment.professional_id,
        starts_at: start.toISOString(),
        ends_at: new Date(start.getTime() + length).toISOString(),
      });
      if (busyWith || toDayKey(start) < toDayKey(new Date())) {
        setError(busyWith
          ? 'Esse horário também está ocupado. Toque em outro.'
          : 'Escolha um horário de hoje em diante.');
        return;
      }
    }
    setSaving(true);
    try {
      const updated = await rescheduleAppointment(appointment.id, {
        startsAt: start.toISOString(),
        // Remarcar mantém a duração original do atendimento, não a da
        // faixa de destino: mover uma sessão de 90 min para um slot de
        // 60 não pode encurtar o atendimento sem ninguém pedir.
        endsAt: addMinutes(
          start,
          Math.round((new Date(appointment.ends_at) - new Date(appointment.starts_at)) / 60000) || duration,
        ).toISOString(),
        isException: evaluation.isException,
        exceptionReason: evaluation.reason,
        // Sessão de pacote movida deixa de parecer fixa (Configurar agenda).
        rescheduledFrom: nextRescheduledFrom(appointment, start.toISOString()),
      });
      setAppointments(prev => prev.map(item => (item.id === updated.id ? updated : item)));
      setMoving(null);
      setSelectedAppointment(null);
      setError('');
      if (appointment.restoreAfterMove) await restoreOne(updated);
    } catch (err) {
      setError(err.message || 'Não foi possível remarcar.');
    } finally {
      setSaving(false);
    }
  }

  function pickSlot(row, dayKey = selectedKey) {
    if (moving) {
      moveTo(dayKey, row.startMinutes, row.endMinutes);
      return;
    }

    if (dayKey !== selectedKey) setSelectedKey(dayKey);
    setSelectedAppointment(null);
    setPendingException(null);
    durationTouchedRef.current = true;
    setForm(prev => ({
      ...prev,
      time: minutesToLabel(row.startMinutes),
      // A faixa manda na duração — foi ela que a pessoa tocou. Só não
      // deixa passar faixa degenerada.
      durationMinutes: Math.max(row.endMinutes - row.startMinutes, 5),
    }));
    // Celular: tocou em "Livre" e o formulário já sobe com a hora.
    setSheetOpen(true);
  }

  function pickCell(day, startMinutes, endMinutes) {
    pickSlot({ startMinutes, endMinutes }, day.key);
  }

  // ---------- ações no agendamento ----------

  // Cancelar é só status, sem pedir justificativa: quem está na agenda
  // não precisa se explicar pra marcar que o paciente faltou/desmarcou.
  // "Marquei errado" não passa por aqui — isso é Excluir (handleDelete),
  // que some de tudo. A diferença entre os dois fica inteira em QUAL
  // botão a pessoa aperta, não num campo de motivo.
  async function handleStatus(appointment, status) {
    setError('');
    try {
      const updated = await updateAppointmentStatus(appointment.id, status);
      setAppointments(prev => prev.map(item => (item.id === updated.id ? updated : item)));
      setSelectedAppointment(prev => (prev?.id === updated.id ? updated : prev));
    } catch (err) {
      setError(err.message || 'Não foi possível atualizar o agendamento.');
    }
  }

  /**
   * Apaga de vez — some da agenda e do histórico/relatórios. Só pra
   * consertar erro de marcação (profissional/paciente errado); se o
   * atendimento foi marcado certo e o paciente que cancelou/faltou, o
   * caminho é "Cancelado pelo paciente" ou "Não compareceu" (handleStatus),
   * que preserva o registro pro BI.
   *
   * Confirmação é por digitação (`isDeleteConfirmationValid`, mesma regra
   * de "Excluir paciente"), não window.confirm: uma única pessoa decide
   * e confirma — não existe segundo Admin aprovando depois — mas digitar
   * a palavra é mais difícil de disparar sem querer do que um clique.
   */
  async function handleDelete(appointment) {
    const blocked = deleteBlockReason(appointment);
    if (blocked) {
      setError(blocked);
      return;
    }
    const confirmText = window.prompt(
      'Isso apaga o agendamento PRA SEMPRE — some da agenda e do histórico/relatórios, sem volta.\n\n'
      + 'Use só quando foi marcado errado (profissional ou paciente errado). Se o paciente cancelou '
      + 'ou faltou, ou se a clínica não pôde atender, feche esta janela e use "Cancelado pelo paciente", '
      + '"Cancelado pela clínica" ou "Não compareceu" em vez de excluir.\n\n'
      + 'Para confirmar, digite excluir:',
    );
    if (confirmText === null) return;
    if (!isDeleteConfirmationValid(confirmText)) {
      setError('Exclusão não confirmada: digite exatamente "excluir" para apagar.');
      return;
    }

    setError('');
    setSaving(true);
    try {
      await deleteAppointment(appointment.id);
      setAppointments(prev => prev.filter(item => item.id !== appointment.id));
      setSelectedAppointment(prev => (prev?.id === appointment.id ? null : prev));
      setSheetOpen(false);
    } catch (err) {
      setError(err.message || 'Não foi possível excluir o agendamento.');
    } finally {
      setSaving(false);
    }
  }

  /**
   * Pacote marcado errado: apaga esta sessão e as seguintes com UMA
   * confirmação por digitação, em vez de abrir e excluir uma a uma. A
   * lista vem do banco (`listSeriesFrom`), não da tela — o pacote passa
   * do período carregado.
   */
  async function handleDeleteSeries(appointment) {
    setError('');
    setSaving(true);
    let sessions;
    try {
      sessions = await listSeriesFrom(appointment.recurrence_group_id, {
        fromIso: appointment.starts_at,
      });
    } catch (err) {
      setError(err.message || 'Não foi possível ler as sessões do pacote.');
      return;
    } finally {
      setSaving(false);
    }

    // Sessão já atendida fica: excluir é para erro de cadastro, não para
    // apagar o que aconteceu.
    const keptCount = sessions.filter(item => deleteBlockReason(item)).length;
    sessions = sessions.filter(item => !deleteBlockReason(item));

    if (sessions.length === 0) {
      setError(keptCount > 0
        ? 'As sessões deste pacote a partir desta data já foram atendidas e não podem ser excluídas.'
        : 'Nenhuma sessão deste pacote encontrada a partir desta data.');
      return;
    }

    const dateOf = item => new Date(item.starts_at).toLocaleDateString('pt-BR');
    const count = sessions.length;
    const scope = count === 1
      ? `1 sessão deste pacote (${dateOf(sessions[0])})`
      : `${count} sessões deste pacote (de ${dateOf(sessions[0])} a ${dateOf(sessions[count - 1])})`;

    const confirmText = window.prompt(
      `Isso apaga ${scope} PRA SEMPRE — somem da agenda e do histórico/relatórios, sem volta.\n\n`
      + (keptCount > 0
        ? `${keptCount === 1 ? '1 sessão já atendida fica' : `${keptCount} sessões já atendidas ficam`} no pacote.\n\n`
        : '')
      + 'Use só quando o pacote foi marcado errado. Se o paciente desistiu ou a clínica não pôde atender, '
      + 'feche esta janela e use o cancelamento.\n\n'
      + 'Para confirmar, digite excluir:',
    );
    if (confirmText === null) return;
    if (!isDeleteConfirmationValid(confirmText)) {
      setError('Exclusão não confirmada: digite exatamente "excluir" para apagar.');
      return;
    }

    setSaving(true);
    try {
      const { deleted, failed } = await deleteAppointments(sessions);
      const gone = new Set(deleted.map(item => item.id));
      setAppointments(prev => prev.filter(item => !gone.has(item.id)));
      setSelectedAppointment(prev => (prev && gone.has(prev.id) ? null : prev));
      if (failed.length > 0) {
        const done = deleted.length === 1 ? 'Foi excluída 1' : `Foram excluídas ${deleted.length}`;
        setError(
          `${done} de ${count} sessões. Ficaram: ${failed.map(dateOf).join(', ')} — ${failed[0].message}`,
        );
      } else {
        setSheetOpen(false);
      }
    } catch (err) {
      setError(err.message || 'Não foi possível excluir as sessões.');
    } finally {
      setSaving(false);
    }
  }

  /**
   * Toque numa sessão da janela "Sessões do pacote": vai para o dia dela
   * e abre o detalhe. "Hoje" e as visões sem calendário mostram outro
   * dia como Dia; agenda de outra pessoa troca para a de quem atende.
   */
  function openPackageSession(row) {
    const start = new Date(row?.starts_at);
    if (Number.isNaN(start.getTime())) return;
    const dayKey = toDayKey(start);
    setPackageOf(null);
    if (!CALENDAR_VIEWS.has(view) || (view === 'hoje' && dayKey !== toDayKey(today))) {
      viewTouchedRef.current = true;
      setView('dia');
    }
    if (agendaOf !== ALL_PROFESSIONALS && row.professional_id && agendaOf !== row.professional_id) {
      setAgendaOf(row.professional_id);
    }
    goToDate(dayKey);
    setMoving(null);
    setSelectedAppointment(row);
    setSheetOpen(true);
  }

  function openAppointment(appointment) {
    if (moving) return;
    setPendingException(null);
    setSelectedAppointment(appointment);
    setSheetOpen(true);
  }

  /** Aplica um patch vindo do service ao agendamento na lista e no detalhe. */
  function applyUpdate(updated) {
    setAppointments(prev => prev.map(item => (item.id === updated.id ? updated : item)));
    setSelectedAppointment(prev => (prev?.id === updated.id ? updated : prev));
  }

  async function handleSaveEdit(patch) {
    if (!selectedAppointment) return;
    setError('');
    setSaving(true);
    try {
      applyUpdate(await updateAppointmentDetails(selectedAppointment.id, patch));
      setShowEdit(false);
    } catch (err) {
      setError(err.message || 'Não foi possível salvar as alterações.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirm(appointment, undo = false) {
    setError('');
    setSaving(true);
    try {
      applyUpdate(await confirmAppointment(appointment.id, { undo }));
    } catch (err) {
      setError(err.message || 'Não foi possível registrar a confirmação.');
    } finally {
      setSaving(false);
    }
  }

  /**
   * Quem pode abrir o prontuário a partir da agenda.
   *
   * O corte é duplo de propósito: precisa ser a agenda da própria pessoa
   * E uma disciplina que o perfil dela libera. A recepcionista marca
   * para todo mundo, mas não entra no prontuário de ninguém — e a RLS
   * recusaria de qualquer forma; barrar aqui evita oferecer um botão
   * que só daria erro.
   */
  function canStart(appointment) {
    if (!onStartAppointment || appointment.kind === 'block') return false;
    if (appointment.professional_id !== profile?.id) return false;

    const liberadas = Array.isArray(profile?.disciplines) ? profile.disciplines : [];
    if (!liberadas.includes(appointment.discipline)) return false;

    return patients.some(item => item.id === appointment.patient_id);
  }

  // Sala online do sistema (Psicologia, 20/10/2026): abre em aba própria,
  // a única onde o navegador libera câmera e microfone. Nome fixo por
  // atendimento: clicar de novo volta para a mesma aba.
  function canEnterRoom(appointment) {
    return canEnterOnlineRoom(appointment, profile, agendaSettings);
  }

  function enterOnlineRoom(appointment) {
    window.open(onlineRoomHref(appointment.id), `sala-online-${appointment.id}`);
  }

  function startAppointment(appointment) {
    const patient = patients.find(item => item.id === appointment.patient_id);
    if (!patient) {
      setError('Paciente não encontrado na instituição.');
      return;
    }
    // A seleção mora aqui porque é aqui que o objeto do paciente existe;
    // ao App cabe só trocar de tela. Leva o agendamento junto — é dele
    // que a Evolução tira a data/hora real do atendimento (nunca a hora
    // em que o profissional efetivamente digitar o texto).
    selectPatientForAppointment(patient, appointment);
    onStartAppointment({ patient, discipline: appointment.discipline });
  }

  /**
   * Cadastro rápido no ato de agendar. Paciente novo chega por telefone
   * o tempo todo; sem isso a recepção precisa sair da agenda, cadastrar
   * e voltar — e no meio do caminho perde o horário que estava segurando.
   *
   * A matrícula inicial usa a disciplina DO AGENDAMENTO, não um valor
   * fixo: é ela que decide se o profissional vai enxergar o paciente
   * (política patients_select_clinic_discipline).
   */
  async function handleQuickCreatePatient(event) {
    event.preventDefault();
    setError('');

    const nome = quickPatient.name.trim();
    if (!nome) {
      setError('Informe o nome do paciente.');
      return;
    }

    setSaving(true);
    try {
      const created = await createPatientInContext(
        { name: nome, phone: quickPatient.phone.trim() || null, birthDate: quickPatient.birthDate || null },
        disciplineValue,
      );
      setPatients(prev => [{ ...created, enrollments: [] }, ...prev]);
      setForm(prev => ({ ...prev, patientId: created.id }));
      setPatientSearch(created.name || nome);
      setQuickPatient({ open: false, name: '', phone: '', birthDate: '' });
    } catch (err) {
      setError(err.message || 'Não foi possível cadastrar o paciente.');
    } finally {
      setSaving(false);
    }
  }

  /**
   * Atendimento realizado registrado: a agenda vai para o dia dele e
   * abre o card, para quem registrou conferir o que entrou. Ele já está
   * na fila de Evoluções de quem atendeu.
   */
  function handleCompletedRegistered(created) {
    setShowRegisterCompleted(false);
    goToDate(toDayKey(new Date(created.starts_at)));
    setAppointments(prev => [...prev.filter(item => item.id !== created.id), created]);
    setSelectedAppointment(created);
    setError('');
    const fila = !EVOLUTION_DISCIPLINES.includes(created.discipline)
      ? 'Esta área não tem evolução: o atendimento fica só na Agenda.'
      : `Ele já está na fila de Evoluções${
        created.professional_id === profile?.id ? '' : ` de ${professionalName(created.professional_id)}`
      }.`;
    setCompletedNote(`Atendimento de ${patientName(created.patient_id)} registrado como Atendido. ${fila}`);
  }

  const isBlock = form.kind === 'block';

  // ---------- jornada ----------

  if (showSchedule) {
    return (
      <ScheduleEditor
        professionalId={formProfessionalId}
        professionalLabel={
          formProfessionalId === profile?.id
            ? (profile?.full_name || 'Você')
            : (members.find(item => item.id === formProfessionalId)?.full_name || 'Profissional')
        }
        onBack={() => {
          setShowSchedule(false);
          // A jornada acabou de mudar: recarrega para a linha do tempo
          // refletir o que foi cadastrado.
          setReloadToken(token => token + 1);
        }}
      />
    );
  }

  if (showSettings && canConfigureAgenda) {
    return (
      <AgendaSettingsEditor
        settings={agendaSettings}
        available={agendaSettingsAvailable}
        onSaved={saved => { applyAgendaSettings(saved); setAgendaSettingsAvailable(true); setSettingsNotice(''); }}
        onBack={() => setShowSettings(false)}
      />
    );
  }

  if (showHolidays) {
    return (
      <HolidaysEditor
        onBack={() => {
          setShowHolidays(false);
          // Feriado novo entra direto na checagem de exceção; recarrega
          // para a agenda já considerar o que acabou de mudar.
          setReloadToken(token => token + 1);
        }}
      />
    );
  }

  const headerLabel = view === 'mes'
    ? `${MONTH_LABELS[cursor.month - 1]} ${cursor.year}`
    : view === 'hoje' && selectedKey === toDayKey(today)
    ? 'Hoje na clínica'
    : selectedDate?.toLocaleDateString('pt-BR', {
      weekday: 'long', day: '2-digit', month: 'long',
    }) || '';

  // As sete ferramentas, guardadas atrás de "Ferramentas" (AgendaToolsMenu).
  // O mesmo conteúdo aparece em dois lugares e o CSS mostra um por vez: no
  // computador ao lado de ← Hoje → (os seis botões de visão ocupam a linha
  // de baixo inteira); no celular ao lado de "Filtros".
  const toolItems = (
    <>
      <button
        type="button"
        className="agt-item"
        onClick={copyFreeSlots}
        title="Copia os horários vagos do dia escolhido, um por linha, para colar no WhatsApp"
      >
        <IconCopy />
        Copiar horários vagos
        <span className="agt-item-note">
          {(selectedDate || today).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })}
        </span>
      </button>
      <button
        type="button"
        className="agt-item"
        onClick={() => setShowRegisterCompleted(true)}
        title="Paciente atendido sem estar na Agenda: entra como Atendido e vai para a fila de Evoluções"
      >
        <IconCalendarCheck />
        {COMPLETED_APPOINTMENT_LABEL}
      </button>
      <button
        type="button"
        className="agt-item"
        onClick={() => setShowCancelled(true)}
        title="Cancelados de hoje em diante, para voltar à agenda"
      >
        <IconCalendarCheck />
        {CANCELLED_TOOL_LABEL}
      </button>
      <button type="button" className="agt-item" onClick={() => setShowShare(true)}>
        <IconShare />
        Compartilhar agenda do dia
      </button>
      <button type="button" className="agt-item" onClick={() => setShowBirthdays(true)}>
        <IconCake />
        Aniversários
      </button>
      <button type="button" className="agt-item" onClick={() => setShowSchedule(true)}>
        <IconClockCalendar />
        Configurar horários de atendimento
      </button>
      <button type="button" className="agt-item" onClick={() => setShowHolidays(true)}>
        <IconFlagCalendar />
        Configurar feriados
      </button>
      {canConfigureAgenda && (
        <button type="button" className="agt-item" onClick={() => setShowRecess(true)}>
          <IconFlagCalendar />
          {RECESS_TOOL_LABEL}
        </button>
      )}
      {canConfigureAgenda && (
        <button
          type="button"
          className="agt-item"
          onClick={() => setShowSettings(true)}
          title={`Visual do cancelado, ${seriesLabelOf('fixed', agendaSettings)} × ${seriesLabelOf('one-off', agendaSettings)}, cores e padrões da agenda — vale para a equipe toda`}
        >
          <IconSliders />
          Configurar agenda
        </button>
      )}
    </>
  );

  return (
    <AgendaSettingsContext.Provider value={agendaSettings}>
    <div className={`ag${view === 'dia' ? ' ag--day' : ''}`}>
      <section className="ag-main">
        <header className="ag-head">
          <h2 className="ag-month">{headerLabel}</h2>
          <div className="ag-nav">
            <button
              type="button"
              className="ag-btn"
              onClick={() => (view === 'mes' ? shiftMonth(-1) : shiftDay(view === 'semana' ? -7 : -1))}
              disabled={saving}
              aria-label={view === 'mes' ? 'Mês anterior' : 'Anterior'}
            >←</button>
            <button type="button" className="ag-btn" onClick={goToday}>Hoje</button>
            <button
              type="button"
              className="ag-btn"
              onClick={() => (view === 'mes' ? shiftMonth(1) : shiftDay(view === 'semana' ? 7 : 1))}
              aria-label={view === 'mes' ? 'Próximo mês' : 'Próximo'}
            >→</button>
            {view !== 'hoje' && CALENDAR_VIEWS.has(view) && (
              <input
                type="date"
                className="ag-input ag-date-jump"
                value={selectedKey}
                onChange={e => e.target.value && goToDate(e.target.value)}
                aria-label="Pular para uma data"
              />
            )}
            <AgendaToolsMenu placement="head">{toolItems}</AgendaToolsMenu>
          </div>
        </header>

        <div className="ag-toolbar">
          <div className="ag-seg ag-seg--views" role="group" aria-label="Visão da agenda">
            {VIEWS.map(item => {
              const ViewIcon = VIEW_ICONS[item.id];
              const isEvolutionsLink = item.id === 'evolucoes-pendentes';
              if (isEvolutionsLink && !onOpenEvolutions) return null;
              return (
                <button
                  key={item.id}
                  type="button"
                  className="ag-seg-btn"
                  data-view={item.id}
                  aria-pressed={isEvolutionsLink ? undefined : view === item.id}
                  onClick={() => {
                    if (isEvolutionsLink) {
                      onOpenEvolutions();
                      return;
                    }
                    viewTouchedRef.current = true;
                    setView(item.id);
                    resetTransient();
                  }}
                >
                  {ViewIcon && <ViewIcon />}
                  {item.label}
                </button>
              );
            })}
          </div>

          {/* No celular o "Filtros" divide a linha com "Ferramentas"; no
              computador ele some e os filtros ficam sempre à vista. */}
          {CALENDAR_VIEWS.has(view) && (
            <button
              type="button"
              className="ag-filters-toggle"
              aria-expanded={filtersOpen}
              aria-controls="ag-filters"
              onClick={() => setFiltersOpen(open => !open)}
            >
              <IconFilterTag />
              Filtros
              {activeFilters > 0 && (
                <span className="ag-filters-count">
                  {activeFilters === 1 ? '1 ativo' : `${activeFilters} ativos`}
                </span>
              )}
              <span className="ag-filters-chevron" aria-hidden="true">▾</span>
            </button>
          )}

          <AgendaToolsMenu placement="bar">{toolItems}</AgendaToolsMenu>
        </div>

        {CALENDAR_VIEWS.has(view) && (
          <div
            id="ag-filters"
            className={`ag-filters${filtersOpen ? ' is-open' : ''}`}
            role="group"
            aria-label="Filtrar a agenda"
          >
            <label className="ag-filter-wrap">
              <IconFilterTag />
              <select
                className="ag-select"
                value={disciplineFilter}
                onChange={e => setDisciplineFilter(e.target.value)}
                aria-label="Filtrar por disciplina"
              >
                <option value="">Toda disciplina</option>
                {DISCIPLINES.map(item => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
            <label className="ag-filter-wrap">
              <IconCheckCircle />
              <select
                className="ag-select"
                value={statusFilter}
                onChange={e => setStatusFilter(e.target.value)}
                aria-label="Filtrar por status"
              >
                <option value="">Todo status</option>
                {SELECTABLE_STATUSES.map(item => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
            <label className="ag-filter-wrap">
              <IconToggle />
              <select
                className="ag-select"
                value={modalityFilter}
                onChange={e => setModalityFilter(e.target.value)}
                aria-label="Filtrar por modalidade"
              >
                <option value="">Toda modalidade</option>
                {APPOINTMENT_MODALITIES.map(item => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
          </div>
        )}

        {teamOptions.length > 1 && (
          <div className="ag-team" role="group" aria-label="Agenda de qual profissional">
            <button
              type="button"
              className="ag-chip-btn ag-chip-btn--lg"
              aria-pressed={agendaOf === ALL_PROFESSIONALS}
              onClick={() => { setAgendaOf(ALL_PROFESSIONALS); resetTransient(); }}
            >
              <span className="ag-avatar" style={{ background: 'var(--r1-accent)' }}>EQ</span>
              Toda a equipe
            </button>
            {agendaProfessionals.map((member, index) => (
              <button
                key={member.id}
                type="button"
                className="ag-chip-btn ag-chip-btn--lg"
                aria-pressed={agendaOf === member.id}
                onClick={() => { setAgendaOf(member.id); resetTransient(); }}
              >
                <span
                  className="ag-avatar"
                  style={{ background: TEAM_AVATAR_COLORS[index % TEAM_AVATAR_COLORS.length] }}
                >
                  {getInitials(member.full_name)}
                </span>
                {member.id === profile?.id ? 'Minha agenda' : shortName(member.full_name)}
              </button>
            ))}
          </div>
        )}

        {error && <div className="ag-alert" role="alert">{error}</div>}
        {notice && <div className="ag-notice">{notice}</div>}
        {settingsNotice && <div className="ag-notice">{settingsNotice}</div>}
        {completedNote && <div className="ag-notice" role="status">{completedNote}</div>}
        {freeSlotsNote && <div className="ag-notice" role="status">{freeSlotsNote}</div>}
        {(endingFailed || endingTooBig || endingOutcomesFailed) && (
          <div className="ag-notice" role="status">
            {endingOutcomesFailed || 'Não foi possível conferir os pacotes que estão acabando agora.'}
          </div>
        )}
        {endingPackages.length > 0 && (
          <section className="ag-warn ag-ending" aria-label="Pacotes acabando">
            <p className="ag-warn-title">{packageEndingTitle(endingPackages)}</p>
            <ul className="ag-ending-list">
              {endingPackages.map(entry => (
                <li key={entry.groupId} className="ag-ending-item">
                  <span className="ag-ending-text">
                    <strong>{patientName(entry.patientId)}</strong>
                    {' '}
                    {packageEndingText(entry)}
                  </span>
                  <span className="ag-ending-actions">
                    <button type="button" className="ag-btn" onClick={() => setPackageOf(entry.lastAppointment)}>
                      {OPEN_PACKAGE_SESSIONS_LABEL}
                    </button>
                    <button type="button" className="ag-btn" onClick={() => setPackageOf(entry.lastAppointment)}>
                      {PACKAGE_SITUATION_TITLE}
                    </button>
                    <button type="button" className="ag-btn ag-btn--primary" onClick={() => addSessionsTo(entry)}>
                      {PACKAGE_ADD_SESSIONS_LABEL}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
            <p className="ag-warn-note">{PACKAGE_ENDING_NOTE}</p>
          </section>
        )}

        {moving && (
          <div className="ag-warn ag-warn--confirm">
            <p className="ag-warn-title">
              Movendo: {moving.kind === 'block'
                ? (moving.note?.trim() || 'bloqueio')
                : patientName(moving.patient_id)}
            </p>
            <p className="ag-warn-note">
              Toque no horário de destino. A duração do atendimento é
              mantida.
            </p>
            <div className="ag-warn-actions">
              <button type="button" className="ag-btn" onClick={() => setMoving(null)}>
                Cancelar
              </button>
            </div>
          </div>
        )}

        {view === 'hoje' && (
          <TodayPanel
            queue={todayQueue}
            patientName={patientName}
            patientPending={patientPending}
            professionalName={professionalName}
            showProfessional={showProfessional}
            saving={saving}
            onOpen={openAppointment}
            onStatus={handleStatus}
            onStart={startAppointment}
            canStart={canStart}
            onEnterRoom={enterOnlineRoom}
            canEnterRoom={canEnterRoom}
          />
        )}

        {view === 'pendentes' && (
          <PendingConfirmationView
            members={members}
            patientName={patientName}
            patientPhone={patientPhone}
            professionalName={professionalName}
            showProfessional={showProfessional}
            clinicName={profile?.clinic?.name || profile?.clinic_name}
            clinicAddress={profile?.clinic?.address}
            professionalId={agendaOf === ALL_PROFESSIONALS ? '' : agendaOf}
            agendaSettings={agendaSettings}
          />
        )}

        {view === 'dia' && (
          <AgendaDayView
            week={week}
            timeline={timeline}
            selectedKey={selectedKey}
            onSelectDay={selectDay}
            onPickSlot={row => pickSlot(row)}
            onSelectAppointment={openAppointment}
            patientName={patientName}
            patientPending={patientPending}
            professionalName={professionalName}
            showProfessional={showProfessional}
            movingId={moving?.id || null}
            onOpenSchedule={() => setShowSchedule(true)}
            now={now}
            selectedAppointmentId={selectedAppointment?.id || null}
            onQuickStatus={handleStatus}
            onQuickConfirm={appointment => handleConfirm(appointment, Boolean(appointment.confirmed_at))}
            onQuickMove={startMoving}
          />
        )}

        {view === 'semana' && (isMobileWeek ? (
          <AgendaWeekMobileView
            week={week}
            schedules={timelineSchedules}
            appointments={visibleAppointments}
            holidays={holidays}
            selectedKey={selectedKey}
            onPickSlot={pickSlot}
            onSelectAppointment={openAppointment}
            patientName={patientName}
            patientPending={patientPending}
            professionalName={professionalName}
            showProfessional={showProfessional}
            movingId={moving?.id || null}
            now={now}
            selectedAppointmentId={selectedAppointment?.id || null}
            onQuickStatus={handleStatus}
            onQuickConfirm={appointment => handleConfirm(appointment, Boolean(appointment.confirmed_at))}
            onQuickMove={startMoving}
          />
        ) : (
          <AgendaWeekView
            week={week}
            schedules={timelineSchedules}
            appointments={visibleAppointments}
            holidays={holidays}
            selectedKey={selectedKey}
            onPickCell={pickCell}
            onSelectAppointment={openAppointment}
            patientPending={patientPending}
            patientName={patientName}
            movingId={moving?.id || null}
            now={now}
          />
        ))}

        {view === 'mes' && (
          <div className="ag-cal">
            <div className="ag-weekdays">
              {WEEKDAY_LABELS.map(label => (
                <div key={label} className="ag-weekday">{label}</div>
              ))}
            </div>

            {grid.map((weekRow, index) => (
              <div className="ag-week" key={index}>
                {weekRow.map(cell => {
                  const dayItems = byDay.get(cell.key) || [];
                  const count = dayItems.filter(item => item.kind !== 'block').length;
                  const blocked = dayItems.some(item => item.kind === 'block');
                  // Um pontinho por disciplina presente no dia — não é
                  // preciso mais que isso na grade, o preenchimento cheio
                  // fica pra lista/card (a célula é pequena demais pra
                  // outra coisa).
                  const disciplinesToday = [...new Set(
                    dayItems.filter(item => item.kind !== 'block' && item.discipline).map(item => item.discipline),
                  )];
                  const cellBirthdays = birthdays.get(cell.key) || [];
                  const holiday = holidays.find(item => item.day === cell.key);
                  const classes = [
                    'ag-day',
                    cell.inMonth ? '' : 'ag-day--outside',
                    cell.isToday ? 'ag-day--today' : '',
                    cell.key === selectedKey ? 'ag-day--selected' : '',
                    holiday && !holiday.is_working_day ? 'ag-day--holiday' : '',
                  ].filter(Boolean).join(' ');

                  return (
                    <button
                      type="button"
                      key={cell.key}
                      className={classes}
                      // Clicar num dia na visão Mês precisa levar pro dia —
                      // só selecionar a célula (sem trocar de visão) parece
                      // não ter feito nada, porque a grade do mês inteiro
                      // continua na tela.
                      onClick={() => { selectDay(cell.key); viewTouchedRef.current = true; setView('dia'); }}
                      aria-pressed={cell.key === selectedKey}
                      title={holiday ? holiday.name : undefined}
                    >
                      <span className="ag-day-num">{cell.day}</span>
                      <span className="ag-day-marks">
                        {count > 0 && (
                          <span className="ag-pill ag-pill--count">
                            {count} {count === 1 ? 'atend.' : 'atends.'}
                          </span>
                        )}
                        {blocked && (
                          <span className="ag-pill ag-pill--block" title="Há bloqueio de horário neste dia">
                            bloqueio
                          </span>
                        )}
                        {holiday && (
                          <span className="ag-pill ag-pill--holiday" title={holiday.name}>
                            {holiday.name}
                          </span>
                        )}
                        {cellBirthdays.length > 0 && (
                          <span className="ag-pill ag-pill--birthday" title={cellBirthdays.map(b => b.name).join(', ')}>
                            🎂 {cellBirthdays.length}
                          </span>
                        )}
                      </span>
                      {disciplinesToday.length > 0 && (
                        <span className="ag-day-dots" aria-hidden="true">
                          {disciplinesToday.map(id => (
                            <span
                              key={id}
                              className="ag-day-dot"
                              style={{ background: getDiscipline(id)?.color }}
                              title={getDiscipline(id)?.label}
                            />
                          ))}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </section>

      {sheetOpen && <div className="ag-sheet-scrim" {...sheetDismiss.backdropProps} />}
      {!sheetOpen && !moving && (
        <button type="button" className="ag-fab" onClick={openNewAppointment}>
          <span aria-hidden="true">+</span> Novo agendamento
        </button>
      )}

      <aside
        className={`ag-side${sheetOpen ? ' ag-side--sheet' : ''}`}
        id="ag-side-panel"
        role={isPhone && sheetOpen ? 'dialog' : undefined}
        aria-modal={isPhone && sheetOpen ? 'true' : undefined}
        aria-label={isPhone && sheetOpen ? 'Agendamento' : undefined}
      >
        {sheetOpen && (
          <button type="button" className="ag-sheet-close" onClick={() => setSheetOpen(false)}>Fechar</button>
        )}
        {sheetOpen && error && <div className="ag-alert ag-sheet-alert" role="alert">{error}</div>}
        <div className="ag-side-head">
          <h3 className="ag-side-title">
            {selectedDate
              ? selectedDate.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })
              : 'Selecione um dia'}
          </h3>
          <p className="ag-side-sub">
            {loading
              ? 'Carregando…'
              : `${dayAppointments.filter(item => item.kind !== 'block').length} atendimento(s)`}
            {showProfessional ? ' · equipe inteira' : ''}
          </p>
        </div>

        <div className="ag-side-body">
          {dayBirthdays.length > 0 && (
            <div className="ag-birthday-note">
              <span aria-hidden="true">🎂</span>
              <span>
                {dayBirthdays.map(item => `${item.name} (${item.age})`).join(', ')}
                {dayBirthdays.length === 1 ? ' faz aniversário hoje.' : ' fazem aniversário.'}
              </span>
            </div>
          )}

          {/* Um painel, uma coisa por vez: conferência do pacote, detalhe
              do agendamento ou formulário. Duas delas juntas confundem
              quem está no meio de uma ação. */}
          {seriesPreview ? (
            <SeriesPreview
              items={seriesPreview.items}
              summary={seriesPreview.summary}
              saving={saving}
              patientName={patientName}
              onConfirm={confirmSeries}
              onCancel={() => setSeriesPreview(null)}
            />
          ) : selectedAppointment ? (
            <div
              className="ag-detail"
              style={selectedAppointment.kind !== 'block' && disciplineColorFor(selectedAppointment.discipline, agendaSettings)
                ? { '--card-color': disciplineColorFor(selectedAppointment.discipline, agendaSettings) }
                : undefined}
            >
              <div className="ag-item-top">
                <span className="ag-item-time">
                  {formatTime(selectedAppointment.starts_at)}–{formatTime(selectedAppointment.ends_at)}
                  {selectedAppointment.kind !== 'block' && selectedAppointment.confirmed_at && (
                    <span className="ag-confirmed-badge" title="Paciente confirmou presença">
                      <IconCheck /> Confirmado
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className="ag-chip-btn"
                  onClick={() => setSelectedAppointment(null)}
                >
                  Fechar
                </button>
              </div>

              <p className="ag-detail-name">
                {selectedAppointment.kind === 'block'
                  ? (selectedAppointment.note?.trim() || 'Horário reservado')
                  : patientName(selectedAppointment.patient_id)}
              </p>
              <p className="ag-item-meta">
                {[
                  selectedAppointment.kind === 'block' ? 'bloqueio' : selectedAppointment.discipline,
                  selectedAppointment.kind === 'block' ? null : (
                    selectedAppointment.modality === 'online' ? 'online' : 'presencial'
                  ),
                  selectedAppointment.kind === 'block' ? null : (
                    (selectedAppointment.appointment_type ? appointmentTypeLabel(selectedAppointment.appointment_type, selectedAppointment.discipline) : null)
                  ),
                  professionalName(selectedAppointment.professional_id),
                ].filter(Boolean).join(' · ')}
              </p>

              {selectedAppointment.kind !== 'block' && selectedAppointment.billing_type === 'convenio' && (
                <p className="ag-detail-billing">
                  <span className="ag-billing-badge">
                    {billingBadgeLabel(selectedAppointment, convenioNames.get(selectedAppointment.convenio_id))}
                  </span>
                </p>
              )}

              {selectedPackage && (
                <p className="ag-detail-package">{packageSessionLabel(selectedPackage)}</p>
              )}

              {selectedAppointment.kind !== 'block' && patientNotes(selectedAppointment.patient_id) && (
                <div className="ag-detail-notes">
                  <p className="ag-detail-notes-title">{PATIENT_NOTES_LABEL} do paciente</p>
                  <p className="ag-detail-notes-text">{patientNotes(selectedAppointment.patient_id)}</p>
                </div>
              )}

              {selectedAppointment.is_exception && (
                <p className="ag-item-exception">
                  Fora do padrão: {selectedAppointment.exception_reason}
                </p>
              )}

              {lateEntryLabel(selectedAppointment) && (
                <p className="ag-item-late">{lateEntryLabel(selectedAppointment)}</p>
              )}

              {canRestore(selectedAppointment) && (
                <button
                  type="button"
                  className="ag-btn ag-btn--primary"
                  disabled={saving}
                  title="Cancelado sem querer? Volta para Agendado, sem criar evolução."
                  onClick={() => askRestore(selectedAppointment)}
                >
                  {RESTORE_LABEL}
                </button>
              )}

              {selectedAppointment.kind !== 'block' && (
                <div className="ag-item-actions">
                  {QUICK_STATUSES.map(status => (
                    <button
                      key={status.id}
                      type="button"
                      className="ag-chip-btn"
                      aria-pressed={selectedAppointment.status === status.id}
                      onClick={() => handleStatus(selectedAppointment, status.id)}
                    >
                      {status.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`ag-chip-btn ag-chip-btn--confirm${selectedAppointment.confirmed_at ? ' is-on' : ''}`}
                    aria-pressed={Boolean(selectedAppointment.confirmed_at)}
                    disabled={saving}
                    title={selectedAppointment.confirmed_at ? 'Toque para desfazer a confirmação' : 'Marcar que o paciente confirmou'}
                    onClick={() => handleConfirm(selectedAppointment, Boolean(selectedAppointment.confirmed_at))}
                  >
                    {selectedAppointment.confirmed_at && <IconCheck />}
                    Confirmado
                  </button>
                  {(['scheduled', 'ready'].includes(selectedAppointment.status)
                    || selectedAppointment.status === CLINIC_CANCEL_STATUS.id) && (
                    <button
                      type="button"
                      className="ag-chip-btn"
                      aria-pressed={selectedAppointment.status === CLINIC_CANCEL_STATUS.id}
                      disabled={saving || selectedAppointment.status === CLINIC_CANCEL_STATUS.id}
                      title="A clínica não pôde atender. Não entra na evolução, não cobra e não cria sessão nova."
                      onClick={() => askScope('cancel', selectedAppointment)}
                    >
                      {CLINIC_CANCEL_STATUS.label}
                    </button>
                  )}
                </div>
              )}

              {canEnterRoom(selectedAppointment) && (
                <button
                  type="button"
                  className="ag-btn ag-btn--primary ag-online-enter"
                  onClick={() => enterOnlineRoom(selectedAppointment)}
                >
                  <IconVideo />
                  Entrar na sala online
                </button>
              )}

              {seriesKindOf(selectedAppointment) && (
                <p className="ag-detail-series">
                  {seriesKindOf(selectedAppointment) === 'fixed'
                    ? `${seriesLabelOf('fixed', agendaSettings)}: faz parte de um pacote de sessões.`
                    : selectedAppointment.recurrence_group_id
                    ? `${seriesLabelOf('one-off', agendaSettings)}: sessão do pacote remarcada só desta vez.`
                    : `${seriesLabelOf('one-off', agendaSettings)}: marcado só para este dia, não se repete.`}
                  {rescheduledLabel(selectedAppointment) && ` ${rescheduledLabel(selectedAppointment)}.`}
                </p>
              )}

              {selectedAppointment.kind !== 'block' && selectedAppointment.recurrence_group_id && (
                <button
                  type="button"
                  className="ag-btn ag-detail-package-open"
                  onClick={() => setPackageOf(selectedAppointment)}
                >
                  {OPEN_PACKAGE_SESSIONS_LABEL}
                </button>
              )}

              <div className="ag-row">
                <button
                  type="button"
                  className="ag-btn"
                  onClick={() => setShowEdit(true)}
                  disabled={saving}
                >
                  Editar
                </button>
                <button
                  type="button"
                  className="ag-btn"
                  onClick={() => startMoving(selectedAppointment)}
                  disabled={saving}
                >
                  Mover para outro horário
                </button>
              </div>

              {canDeleteAppointment && (
                <details className="ag-detail-fix">
                  <summary>Corrigir cadastro</summary>
                  {deleteBlockReason(selectedAppointment) ? (
                    <p className="ag-note">{deleteBlockReason(selectedAppointment)}</p>
                  ) : (
                    <>
                      <p className="ag-note">
                        Só para erro de cadastro (paciente ou profissional errado). Se o paciente
                        cancelou ou a clínica não pôde atender, use o cancelamento acima.
                      </p>
                      <button
                        type="button"
                        className="ag-btn ag-btn--danger"
                        onClick={() => askScope('delete', selectedAppointment)}
                        disabled={saving}
                        title="Some da agenda e do histórico pra sempre — use só se foi marcado errado"
                      >
                        {selectedAppointment.recurrence_group_id ? 'Excluir sessão do pacote…' : 'Excluir agendamento'}
                      </button>
                    </>
                  )}
                </details>
              )}
            </div>
          ) : (
            <>
              {/* A lista do dia só faz sentido na visão Mês: na visão Dia
                  a própria linha do tempo já é a lista, e repetir seria
                  duas fontes da mesma verdade. */}
              {view === 'mes' && (
                dayAppointments.length === 0 ? (
                  <p className="ag-empty">Nenhum atendimento marcado neste dia.</p>
                ) : (
                  <ul className="ag-list">
                    {dayAppointments.map(item => {
                      const isBlock = item.kind === 'block';
                      const disciplineColor = !isBlock ? disciplineColorFor(item.discipline, agendaSettings) : null;
                      const seriesMark = seriesMarkOf(item, agendaSettings);
                      return (
                      <li
                        key={item.id}
                        className={[
                          'ag-item',
                          isBlock ? 'ag-item--block' : 'ag-item--filled',
                          isBlock ? '' : `ag-item--${item.status}`,
                          !isBlock && patientPending(item.patient_id) ? 'ag-item--pending' : '',
                        ].filter(Boolean).join(' ')}
                        style={appointmentCardStyle(disciplineColor, seriesMark)}
                        {...appointmentLookAttrs(item, agendaSettings)}
                      >
                        <button
                          type="button"
                          className="ag-item-open"
                          onClick={() => openAppointment(item)}
                        >
                          <span className="ag-item-top">
                            <span className="ag-item-time">
                              {formatTime(item.starts_at)}–{formatTime(item.ends_at)}
                            </span>
                            <span className="ag-item-status">
                              {item.kind === 'block' ? 'Bloqueio' : getStatusLabel(item.status)}
                            </span>
                          </span>
                          <span className="ag-item-name">
                            {item.kind === 'block'
                              ? (item.note?.trim() || 'Horário reservado')
                              : patientName(item.patient_id)}
                          </span>
                          <span className="ag-item-meta">
                            {[
                              seriesMark?.label,
                              item.kind === 'block' ? null : item.discipline,
                              item.kind !== 'block' && item.billing_type === 'convenio' ? 'Convênio' : null,
                              showProfessional ? professionalName(item.professional_id) : null,
                            ].filter(Boolean).join(' · ')}
                          </span>
                        </button>
                      </li>
                      );
                    })}
                  </ul>
                )
              )}

              <form className="ag-form" onSubmit={handleSubmit}>
                <div className="ag-form-head">
                  <p className="ag-form-title">{isBlock ? 'Novo bloqueio' : 'Novo agendamento'}</p>
                  {!isBlock && <ScreenHelp topic={AGENDA_HELP.agendamento} />}
                </div>
                {draftBanner && !isBlock && (
                  <p className="ag-draft-banner" role="status">Preenchido pela assistente: confira antes de salvar.</p>
                )}

                <div className="ag-seg" role="group" aria-label="O que está sendo marcado">
                  <button
                    type="button"
                    className="ag-seg-btn"
                    aria-pressed={!isBlock}
                    onClick={() => { setForm(prev => ({ ...prev, kind: 'appointment' })); setPendingException(null); }}
                  >
                    Atendimento
                  </button>
                  <button
                    type="button"
                    className="ag-seg-btn"
                    aria-pressed={isBlock}
                    onClick={() => { setForm(prev => ({ ...prev, kind: 'block', patientId: '' })); setPatientSearch(''); setPatientMenuOpen(false); setPendingException(null); }}
                  >
                    Bloquear horário
                  </button>
                </div>

                {isBlock && (
                  <div className="ag-field">
                    <span className="agj-label">Categoria</span>
                    <div className="ag-seg" role="group" aria-label="Categoria do bloqueio">
                      {APPOINTMENT_BLOCK_TYPES.map(item => (
                        <button
                          key={item.id}
                          type="button"
                          className="ag-seg-btn"
                          aria-pressed={form.blockType === item.id}
                          onClick={() => setForm(prev => ({ ...prev, blockType: item.id }))}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {agendaProfessionals.length > 0 && (
                  <div className="ag-field">
                    <label htmlFor="ag-professional">Profissional</label>
                    <SearchSelect
                      id="ag-professional"
                      value={formProfessionalId}
                      onChange={id => { setForm(prev => ({ ...prev, professionalId: id })); setPendingException(null); }}
                      options={professionalOptions}
                      placeholder="Digite o nome…"
                      allowEmpty={false}
                      disabled={saving}
                    />
                  </div>
                )}

                {!isBlock && (
                  <>
                    <div className="ag-field">
                      <label htmlFor="ag-patient">Paciente</label>
                      <div className="ag-combo" ref={patientFieldRef}>
                        <input
                          id="ag-patient"
                          className="ag-input"
                          type="text"
                          autoComplete="off"
                          placeholder="Digite o nome…"
                          value={patientSearch}
                          onChange={e => {
                            setPatientSearch(e.target.value);
                            setPatientMenuOpen(true);
                            setForm(prev => (prev.patientId ? { ...prev, patientId: '' } : prev));
                          }}
                          onFocus={() => setPatientMenuOpen(true)}
                          onKeyDown={e => {
                            if (e.key === 'Enter' && patientMenuOpen && filteredPatients.length > 0) {
                              e.preventDefault();
                              const first = filteredPatients[0];
                              setForm(prev => ({ ...prev, patientId: first.id }));
                              setPatientSearch(first.name);
                              setPatientMenuOpen(false);
                            } else if (e.key === 'Escape') {
                              setPatientMenuOpen(false);
                            }
                          }}
                          disabled={saving || loading || quickPatient.open}
                          required={!quickPatient.open}
                        />

                        {patientMenuOpen && !quickPatient.open && (
                          filteredPatients.length > 0 ? (
                            <ul className="ag-combo-list">
                              {filteredPatients.map(patient => (
                                <li key={patient.id}>
                                  <button
                                    type="button"
                                    className="ag-combo-option"
                                    aria-pressed={patient.id === form.patientId}
                                    onClick={() => {
                                      setForm(prev => ({ ...prev, patientId: patient.id }));
                                      setPatientSearch(patient.name);
                                      setPatientMenuOpen(false);
                                    }}
                                  >
                                    {patient.name}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          ) : patientSearch.trim() && (
                            <p className="ag-combo-empty">Nenhum paciente encontrado.</p>
                          )
                        )}
                      </div>

                      {!quickPatient.open && (
                        <button
                          type="button"
                          className="agd-linkbtn"
                          onClick={() => setQuickPatient(prev => ({ ...prev, open: true }))}
                        >
                          Paciente novo? Cadastrar aqui
                        </button>
                      )}
                    </div>

                    {/* Cadastro rápido. Paciente novo chega por telefone o
                        tempo todo; sair da agenda para cadastrar faz perder
                        o horário que estava sendo segurado. */}
                    {quickPatient.open && (
                      <div className="ag-quick">
                        <p className="ag-form-title">Cadastrar paciente</p>

                        <div className="ag-field">
                          <label htmlFor="ag-qp-name">Nome</label>
                          <input
                            id="ag-qp-name"
                            className="ag-input"
                            type="text"
                            value={quickPatient.name}
                            onChange={e => setQuickPatient(prev => ({ ...prev, name: e.target.value }))}
                            disabled={saving}
                          />
                        </div>

                        <div className="ag-row">
                          <div className="ag-field">
                            <label htmlFor="ag-qp-phone">Telefone</label>
                            <input
                              id="ag-qp-phone"
                              className="ag-input"
                              type="tel"
                              value={quickPatient.phone}
                              onChange={e => setQuickPatient(prev => ({ ...prev, phone: e.target.value }))}
                              disabled={saving}
                            />
                          </div>
                          <div className="ag-field">
                            <label htmlFor="ag-qp-birth">Nascimento</label>
                            <input
                              id="ag-qp-birth"
                              className="ag-input"
                              type="date"
                              value={quickPatient.birthDate}
                              onChange={e => setQuickPatient(prev => ({ ...prev, birthDate: e.target.value }))}
                              disabled={saving}
                            />
                          </div>
                        </div>

                        <p className="ag-note">
                          O cadastro entra na área <b>{availableDisciplines.find(item => item.id === disciplineValue)?.label || disciplineValue}</b>,
                          que é a do agendamento — é ela que decide quem enxerga
                          o paciente. O restante da ficha se completa na anamnese.
                        </p>

                        <div className="ag-warn-actions">
                          <button
                            type="button"
                            className="ag-btn"
                            onClick={() => setQuickPatient({ open: false, name: '', phone: '', birthDate: '' })}
                            disabled={saving}
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            className="ag-btn ag-btn--primary"
                            onClick={handleQuickCreatePatient}
                            disabled={saving}
                          >
                            {saving ? 'Cadastrando…' : 'Cadastrar e selecionar'}
                          </button>
                        </div>
                      </div>
                    )}

                    {!quickPatient.open && (
                      <BillingChoice
                        patientId={form.patientId}
                        discipline={disciplineValue}
                        disciplineLabel={availableDisciplines.find(item => item.id === disciplineValue)?.label || disciplineValue}
                        appointmentType={form.appointmentType || null}
                        value={form.billing}
                        onChange={billing => setForm(prev => ({ ...prev, billing }))}
                        canSeePrice={canSeeConvenioPrice}
                        disabled={saving}
                      />
                    )}

                    <div className="ag-row">
                      <div className="ag-field">
                        <label htmlFor="ag-discipline">Área</label>
                        <select
                          id="ag-discipline"
                          className="ag-select"
                          value={disciplineValue}
                          onChange={e => setForm(prev => ({ ...prev, discipline: e.target.value, appointmentType: typeAfterAreaChange(prev.appointmentType, e.target.value) }))}
                          disabled={saving}
                          required
                        >
                          {availableDisciplines.map(item => (
                            <option key={item.id} value={item.id}>{item.label}</option>
                          ))}
                        </select>
                      </div>

                      <div className="ag-field">
                        <label htmlFor="ag-type">Tipo</label>
                        <select
                          id="ag-type"
                          className="ag-select"
                          value={form.appointmentType}
                          onChange={e => setForm(prev => ({ ...prev, appointmentType: e.target.value }))}
                          disabled={saving}
                        >
                          <AppointmentTypeOptions discipline={disciplineValue} current={form.appointmentType} />
                        </select>
                      </div>
                    </div>

                    <div className="ag-field">
                      <span className="agj-label">Modalidade</span>
                      <div className="ag-seg" role="group" aria-label="Modalidade do atendimento">
                        {APPOINTMENT_MODALITIES.map(item => (
                          <button
                            key={item.id}
                            type="button"
                            className="ag-seg-btn"
                            aria-pressed={form.modality === item.id}
                            onClick={() => setForm(prev => ({ ...prev, modality: item.id }))}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                <div className="ag-row">
                  <div className="ag-field">
                    <label htmlFor="ag-time">Início</label>
                    <input
                      id="ag-time"
                      className="ag-input"
                      type="time"
                      value={form.time}
                      onChange={e => { setForm(prev => ({ ...prev, time: e.target.value })); setPendingException(null); }}
                      disabled={saving}
                      required
                    />
                  </div>
                  <div className="ag-field">
                    <label htmlFor="ag-duration">Duração</label>
                    <select
                      id="ag-duration"
                      className="ag-select"
                      value={form.durationMinutes}
                      onChange={e => { durationTouchedRef.current = true; setForm(prev => ({ ...prev, durationMinutes: Number(e.target.value) })); setPendingException(null); }}
                      disabled={saving}
                    >
                      {[...new Set([Number(form.durationMinutes) || 60, 20, 30, 45, 60, 90, 120, 180, 240])]
                        .sort((a, b) => a - b)
                        .map(minutes => (
                          <option key={minutes} value={minutes}>{minutes} min</option>
                        ))}
                    </select>
                  </div>
                </div>

                <div className="ag-field">
                  <label htmlFor="ag-note">
                    {isBlock ? 'Motivo do bloqueio' : 'Observação da recepção'}
                  </label>
                  <input
                    id="ag-note"
                    className="ag-input"
                    type="text"
                    placeholder={isBlock ? 'Almoço, reunião, curso…' : 'Sala, encaixe, retorno…'}
                    value={form.note}
                    onChange={e => setForm(prev => ({ ...prev, note: e.target.value }))}
                    disabled={saving}
                    required={isBlock}
                  />
                </div>

                {/* Pacote de sessões. Só para atendimento: bloqueio
                    recorrente é outro problema (jornada), e misturar os
                    dois faria a tela prometer o que não entrega. */}
                {!isBlock && (
                  <div className="ag-repeat">
                    <label className="agj-check">
                      <input
                        type="checkbox"
                        checked={form.repeat}
                        onChange={e => setForm(prev => ({ ...prev, repeat: e.target.checked }))}
                        disabled={saving}
                      />
                      Repetir (pacote de sessões)
                    </label>

                    {form.repeat && (
                      <>
                        <div className="ag-field">
                          <span className="agj-label">Frequência</span>
                          <div className="ag-seg" role="group" aria-label="Frequência da repetição">
                            <button
                              type="button"
                              className="ag-seg-btn"
                              aria-pressed={form.repeatFrequency === 'weekly'}
                              onClick={() => setForm(prev => ({ ...prev, repeatFrequency: 'weekly' }))}
                              disabled={saving}
                            >
                              Semanal
                            </button>
                            <button
                              type="button"
                              className="ag-seg-btn"
                              aria-pressed={form.repeatFrequency === 'biweekly'}
                              onClick={() => setForm(prev => ({ ...prev, repeatFrequency: 'biweekly' }))}
                              disabled={saving}
                            >
                              Quinzenal
                            </button>
                          </div>
                        </div>

                        <div className="ag-field">
                          <span className="agj-label">
                            Dias da semana
                            {form.repeatWeekdays.length === 0 && selectedDate && (
                              <> — sem escolher, repete toda {WEEKDAY_LABELS[selectedDate.getDay()].toLowerCase()}.</>
                            )}
                          </span>
                          <div className="agj-days">
                            {WEEKDAY_LABELS.map((label, weekday) => (
                              <button
                                key={label}
                                type="button"
                                className="ag-chip-btn ag-chip-btn--lg"
                                aria-pressed={form.repeatWeekdays.includes(weekday)}
                                onClick={() => toggleRepeatWeekday(weekday)}
                                disabled={saving}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="ag-field">
                          <label htmlFor="ag-count">Número de sessões</label>
                          <input
                            id="ag-count"
                            className="ag-input"
                            type="number"
                            min="2"
                            max="60"
                            value={form.repeatCount}
                            onChange={e => setForm(prev => ({ ...prev, repeatCount: e.target.value }))}
                            disabled={saving}
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Aviso de horário atípico. Aparece já na digitação — a
                    pessoa vê antes de tentar salvar, não como punição. */}
                {slotEvaluation.isException && !pendingException && !form.repeat && (
                  <div className="ag-warn">
                    <p className="ag-warn-title">Horário fora do padrão</p>
                    <ul className="ag-warn-list">
                      {slotEvaluation.exceptions.map(item => (
                        <li key={item.kind}><b>{item.label}</b> — {item.detail}</li>
                      ))}
                    </ul>
                    <p className="ag-warn-note">
                      Marcar aqui é permitido. Ao continuar, o sistema pede
                      uma confirmação e registra a exceção.
                    </p>
                  </div>
                )}

                {pendingException && (
                  <div className="ag-warn ag-warn--confirm" role="alertdialog" aria-label="Confirmar horário fora do padrão">
                    <p className="ag-warn-title">Confirmar mesmo assim?</p>
                    <ul className="ag-warn-list">
                      {pendingException.exceptions.map(item => (
                        <li key={item.kind}><b>{item.label}</b></li>
                      ))}
                    </ul>
                    <p className="ag-warn-note">
                      Fica registrado como exceção, com este motivo, para a
                      clínica saber depois por que este horário saiu do comum.
                    </p>
                    <div className="ag-warn-actions">
                      <button
                        type="button"
                        className="ag-btn"
                        onClick={() => setPendingException(null)}
                        disabled={saving}
                      >
                        Escolher outro horário
                      </button>
                      <button type="submit" className="ag-btn ag-btn--warn" disabled={saving}>
                        {saving ? 'Salvando…' : 'Sim, marcar assim'}
                      </button>
                    </div>
                  </div>
                )}

                {!pendingException && (
                  <button type="submit" className="ag-btn ag-btn--primary" disabled={saving || loading}>
                    {saving
                      ? 'Salvando…'
                      : form.repeat && !isBlock
                        ? `Conferir ${form.repeatCount || 0} sessões`
                        : isBlock ? 'Bloquear' : 'Agendar'}
                  </button>
                )}

                <p className="ag-note">
                  Toque num horário livre da agenda para preencher a hora
                  daqui. O único horário que o sistema recusa é dois
                  pacientes ao mesmo tempo com o mesmo profissional.
                </p>
              </form>
            </>
          )}
        </div>
      </aside>

      <ShareAgendaPanel
        open={showShare}
        onClose={() => setShowShare(false)}
        dateLabel={selectedDate?.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' }) || ''}
        dayKey={selectedKey}
        clinicId={profile?.clinic_id}
        appointments={shareAppointments}
        teamOptions={teamOptions}
        patientName={patientName}
        professionalName={professionalName}
        clinicName={profile?.clinic?.name || profile?.clinic_name}
      />

      <BirthdaysPanel
        open={showBirthdays}
        onClose={() => setShowBirthdays(false)}
        patients={patients}
        today={today}
        clinicName={profile?.clinic?.name || profile?.clinic_name}
      />

      {showRegisterCompleted && (
        <RegisterCompletedDialog
          profile={profile}
          patients={patients}
          members={teamOptions}
          disciplines={availableDisciplines}
          knownAppointments={appointments}
          afterNote="Nas áreas com evolução, ele vai direto para a fila de quem atendeu."
          onClose={() => setShowRegisterCompleted(false)}
          onPatientCreated={created => setPatients(prev => [{ ...created, enrollments: [] }, ...prev])}
          onCreated={handleCompletedRegistered}
        />
      )}

      {showCancelled && (
        <CancelledDialog
          patientName={patientName}
          professionalName={professionalName}
          onRestore={appointment => restoreList([appointment])}
          onRestoreSeries={restoreSeries}
          onPickTime={pickTimeToRestore}
          onClose={() => setShowCancelled(false)}
        />
      )}

      {showRecess && (
        <RecessDialog
          patientName={patientName}
          professionalName={professionalName}
          onDone={() => {
            setSelectedAppointment(null);
            setReloadToken(value => value + 1);
          }}
          onClose={() => setShowRecess(false)}
        />
      )}

      {scopeAsk && (
        <SessionScopeDialog
          title={scopeAsk.kind === 'restore' ? RESTORE_LABEL : scopeAsk.kind === 'cancel' ? 'Cancelar pela clínica' : 'Excluir do pacote'}
          text={scopeAsk.kind === 'restore'
            ? 'Esta sessão faz parte de um pacote. Voltar só esta ou também as próximas canceladas pela clínica?'
            : scopeAsk.kind === 'cancel'
            ? 'Esta sessão faz parte de um pacote. A clínica cancela só esta ou também as próximas? As sessões já atendidas não mudam e nenhuma sessão nova é criada.'
            : 'Esta sessão faz parte de um pacote. Excluir apaga de vez, só para erro de cadastro. Sessões já atendidas ficam.'}
          options={[
            {
              id: 'one',
              label: 'Só esta sessão',
              description: 'As outras do pacote continuam como estão.',
              danger: scopeAsk.kind === 'delete',
            },
            {
              id: 'from',
              label: 'Esta e as próximas',
              description: 'Você ainda confere a quantidade antes de confirmar.',
              danger: scopeAsk.kind === 'delete',
            },
          ]}
          busy={saving}
          onChoose={chooseScope}
          onClose={() => setScopeAsk(null)}
        />
      )}

      {packageOf && (
        <PackageSessionsDialog
          appointment={packageOf}
          subtitle={[
            patientName(packageOf.patient_id),
            getDiscipline(packageOf.discipline)?.label || packageOf.discipline,
            professionalName(packageOf.professional_id),
          ].filter(Boolean).join(' · ')}
          agendaSettings={agendaSettings}
          onClose={() => setPackageOf(null)}
          onOpenSession={openPackageSession}
          onSituationChange={row => setEndingOutcomes(prev => [row, ...prev])}
          schedules={schedules}
          canDelete={canDeleteAppointment}
          onSessionsEdited={({ changed, deleted }) => {
            const gone = new Set(deleted.map(item => item.id));
            const byId = new Map(changed.map(item => [item.id, item]));
            // Quem mudou de dia pode ter entrado no mês que está na tela.
            const merge = prev => {
              const known = new Set(prev.map(item => item.id));
              return [
                ...prev.filter(item => !gone.has(item.id)).map(item => byId.get(item.id) || item),
                ...changed.filter(item => !known.has(item.id)),
              ];
            };
            setAppointments(merge);
            setEndingRows(prev => (prev ? merge(prev) : prev));
            setSelectedAppointment(null);
          }}
          onSessionsCancelled={cancelled => {
            const byId = new Map(cancelled.map(item => [item.id, item]));
            setAppointments(prev => prev.map(item => byId.get(item.id) || item));
          }}
          onAddSessions={source => {
            setPackageOf(null);
            addSessionsTo({
              patientId: source.patient_id,
              discipline: source.discipline,
              professionalId: source.professional_id,
              lastAppointment: source,
            });
          }}
        />
      )}

      <EditAppointmentPanel
        key={selectedAppointment?.id || 'none'}
        open={showEdit}
        appointment={selectedAppointment}
        availableDisciplines={availableDisciplines}
        canSeeConvenioPrice={canSeeConvenioPrice}
        saving={saving}
        onClose={() => setShowEdit(false)}
        onSave={handleSaveEdit}
      />
    </div>
    </AgendaSettingsContext.Provider>
  );
}

export default Agenda;
