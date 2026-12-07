/* eslint-disable react-hooks/set-state-in-effect */
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { DISCIPLINES, getDiscipline } from '../data/disciplines';
import {
  getPatient, updatePatient, deletePatient, formatCpf, isValidCpf, isValidEmail, isMinor,
} from '../services/patientService';
import { formatAge, formatBirthDate, formatInactiveSince, getInitials, isDeleteConfirmationValid, isPatientInactive } from '../utils/patientUi';
import { listAppointments, listAppointmentsAwaitingEvolution } from '../services/appointmentService';
import { listPatientEvolutions } from '../services/patientEvolutionService';
import { listActiveSharesForPatients } from '../services/recordSharesService';
import { listClinicMembers, shortName } from '../services/clinicMembersService';
import {
  enrollPatient, enrollmentStatusLabel, setPatientSuspended, listPatientEnrollments, decidePatientDeletion,
} from '../services/clinicPatientsService';
import { SharePatientDialog } from './SharePatientDialog';
import { EnrollmentResponsible } from './EnrollmentResponsible';
import {
  listPatientAttachments, uploadPatientAttachment, getPatientAttachmentUrl, deletePatientAttachment,
} from '../services/patientAttachmentsService';
import { buscarEnderecoPorCep, formatCep, isValidCepFormat } from '../services/cepService';
import { PrintFooter, PrintLetterhead } from './report/reportPrint';
import { paginateReportBody } from './report/reportPagination';
import { buildReportAccentPalette, buildReportContactItems, getClinicLetterheadColor } from '../utils/reportUtils';
import { PatientEvolutionTimeline } from './PatientEvolutionTimeline';
import { HubBackButton } from './HubNav';
import { TOOL_GLYPHS } from './ui/hubGlyphs';
import { getStatusLabel } from '../utils/agenda';
import { buildProfileTabSummaries } from '../utils/patientProfileTabs';
import { scaleDisciplinesFor } from '../utils/instrumentAccess';
import { PatientCoverages } from './PatientCoverages';
import { PatientPrices } from './PatientPrices';
import { PatientNotesField } from './PatientNotesField';
import { PATIENT_NOTES_LABEL } from '../utils/patientNotes';

// Área do Paciente (acesso + formulários): só a administração abre, então
// carrega à parte e não pesa na ficha de quem não vê a aba.
const PatientPortalTab = lazy(() => import('./patientForms/PatientPortalTab')
  .then(module => ({ default: module.PatientPortalTab })));

// Escalas (13/10/2026): a mesma peça da tela Escalas do menu principal.
// Só a administração e quem atende numa área com escala veem a aba, então
// também carrega à parte.
const PatientInstrumentsPanel = lazy(() => import('./instruments/PatientInstrumentsPanel')
  .then(module => ({ default: module.PatientInstrumentsPanel })));

// ============================================================
// Ficha do paciente (Fase 5) — página própria, aberta ao clicar num
// paciente na aba "Pacientes da instituição". Leitura de cadastro,
// matrículas, compartilhamentos, agendamentos e evolução; edição do
// cadastro (aberta a qualquer profissional da clínica, mesma regra da
// listagem); upload de anexos restrito a clinic_admin/super_admin —
// ação administrativa, feita fora do atendimento.
//
// Navegação por abas (2026-09-11): a tela empilhava seis seções com
// scroll longo. Cada aba agora mostra só a sua parte. "Matrículas"
// lista TODAS as disciplinas da clínica, não só as ativas — o objetivo
// é deixar claro pra qualquer um quem enxerga este paciente e quem não
// enxerga, não só quem já está matriculado. "Evolução" deixou de listar
// os registros ali dentro: agora é um resumo + atalho pra
// PatientEvolutionTimeline, que mostra o texto integral (é isso que
// serve de prova pra fiscalização) com opção de corrigir/imprimir.
//
// Abas com resumo (09/10/2026, escolha da administradora entre três
// prévias): cada aba leva ícone, número e uma linha com o que importa
// (utils/patientProfileTabs.js). No computador é uma faixa só (opção A);
// no celular e no tablet a ficha abre como índice e cada parte ocupa a
// tela, com "Voltar à ficha" (opção C). O estado `sectionOpen` vale em
// qualquer largura; quem decide o que aparece é o CSS.
// ============================================================

function Field({ label, value, wide = false, multiline = false }) {
  if (value === undefined || value === null || value === '') return null;
  return (
    <div className={`pf-field${wide ? ' pf-field--wide' : ''}${multiline ? ' pf-field--multiline' : ''}`}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function SectionLabel({ show, children }) {
  if (!show) return null;
  return <div className="pf-section-label">{children}</div>;
}

function formatDateTime(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function formatFileSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const UF_OPTIONS = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG',
  'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
];

const TABS = [
  { id: 'cadastro', label: 'Cadastro' },
  // Só clinic_admin (12/11/2026): o valor que este paciente paga, fora do Cadastro.
  { id: 'valores', label: 'Valor combinado' },
  { id: 'matriculas', label: 'Matrículas & compartilhamento' },
  { id: 'agenda', label: 'Agendamentos' },
  { id: 'evolucao', label: 'Evolução' },
  { id: 'anexos', label: 'Anexos' },
  // Só aparece para clinic_admin (filtro no tablist): acesso do paciente e formulários.
  { id: 'portal', label: 'Área do Paciente' },
  // Administração e quem atende numa área com escala (utils/instrumentAccess.js).
  { id: 'escalas', label: 'Escalas' },
];

// Ícone de cada aba (traço de 24px, herda currentColor). Agendamentos e
// Evolução usam o mesmo desenho da tela inicial e da barra de baixo.
const TAB_GLYPHS = {
  cadastro: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <circle cx="9" cy="11" r="2.2" />
      <path d="M5.8 16.5a3.4 3.4 0 0 1 6.4 0" />
      <path d="M14.5 10h4M14.5 13.5h3" />
    </>
  ),
  matriculas: (
    <>
      <circle cx="6" cy="12" r="2.6" />
      <circle cx="18" cy="6" r="2.6" />
      <circle cx="18" cy="18" r="2.6" />
      <path d="m8.4 10.8 7.2-3.6M8.4 13.2l7.2 3.6" />
    </>
  ),
  agenda: TOOL_GLYPHS.agenda,
  evolucao: TOOL_GLYPHS.evolucao,
  anexos: <path d="M20 11.5 12.2 19.3a5 5 0 0 1-7.1-7.1l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.2 8.2a1.7 1.7 0 0 1-2.4-2.4l7.4-7.4" />,
  portal: (
    <>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.4" />
      <path d="M10.5 18.5h3" />
    </>
  ),
  escalas: TOOL_GLYPHS.escalas,
  valores: (
    <>
      <path d="M3.5 12.6V5a1.5 1.5 0 0 1 1.5-1.5h7.6l8.4 8.4a1.5 1.5 0 0 1 0 2.1l-7.5 7.5a1.5 1.5 0 0 1-2.1 0Z" />
      <circle cx="8" cy="8" r="1.6" />
    </>
  ),
};

function buildEditForm(p) {
  return {
    name: p?.name || '', nomeSocial: p?.nome_social || '', birthDate: p?.birth_date || '',
    sexoBiologico: p?.sexo_biologico || '', genero: p?.genero || '', cpf: p?.cpf || '',
    phone: p?.phone || '', email: p?.email || '', nomeMae: p?.nome_mae || '', nomePai: p?.nome_pai || '', nomeConjuge: p?.nome_conjuge || '',
    responsavelNome: p?.responsavel_nome || '', responsavelTelefone: p?.responsavel_telefone || '', responsavelCpf: p?.responsavel_cpf || '',
    convenioNome: p?.convenio_nome || '', convenioCarteirinha: p?.convenio_carteirinha || '',
    enderecoCep: p?.endereco_cep || '', enderecoLogradouro: p?.endereco_logradouro || '', enderecoNumero: p?.endereco_numero || '',
    enderecoComplemento: p?.endereco_complemento || '', enderecoBairro: p?.endereco_bairro || '', enderecoCidade: p?.endereco_cidade || '', enderecoUf: p?.endereco_uf || '',
    observacoes: p?.observacoes || '',
  };
}

// Estatística da aba Evolução mostra só dia/mês (cabe no tile); o
// cabeçalho impresso usa shortDate(), com o ano — são usos diferentes.
function shortMonthDay(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

function shortDate() {
  return new Date().toLocaleDateString('pt-BR');
}

const DEFAULT_ACCENT = '#0E2A4A';

function PrintRow({ label, value }) {
  if (value === undefined || value === null || value === '') return null;
  return <p style={{ margin: '8px 0', lineHeight: 1.6, fontSize: 15 }}><b>{label}:</b> {value}</p>;
}

export function ClinicPatientProfile({ patient, therapistProfile, isClinicAdmin = false, onBack, onPatientUpdated, onOpenPatientResponses }) {
  const [full, setFull] = useState(patient);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [appointments, setAppointments] = useState([]);
  const [evolutions, setEvolutions] = useState([]);
  const [pendingEvolutions, setPendingEvolutions] = useState([]);
  const [attachments, setAttachments] = useState([]);
  const [shares, setShares] = useState([]);
  const [members, setMembers] = useState([]);
  const [enrollments, setEnrollments] = useState(patient.enrollments || []);
  const [enrollingDiscipline, setEnrollingDiscipline] = useState(null);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editForm, setEditForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState(null);
  const [statusSaving, setStatusSaving] = useState(false);
  const [printDoc, setPrintDoc] = useState({ pages: [''], bodyHeightPx: null });
  const [activeTab, setActiveTab] = useState('cadastro');
  const [sectionOpen, setSectionOpen] = useState(false);
  const [portalStatus, setPortalStatus] = useState(null);
  const [pricesState, setPricesState] = useState(null);
  // Resumo da aba Escalas: { status: 'loading' | 'ready' | 'denied' | 'error', applications }.
  const [scalesState, setScalesState] = useState({ status: 'loading', applications: [] });
  const scaleDisciplines = scaleDisciplinesFor(therapistProfile);
  const scaleDisciplinesKey = scaleDisciplines.join(',');
  const [showTimeline, setShowTimeline] = useState(false);
  const [deleteRequestOpen, setDeleteRequestOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [requestingDeletion, setRequestingDeletion] = useState(false);
  const printSourceRef = useRef(null);
  const printMeasureRef = useRef(null);
  const printHeaderMeasureRef = useRef(null);
  const printFooterMeasureRef = useRef(null);
  const screenRef = useRef(null);
  const tabsRef = useRef(null);
  const pendingScrollRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setEnrollments(patient.enrollments || []);
    Promise.all([
      getPatient(patient.id),
      listAppointments({ patientId: patient.id }).catch(() => []),
      listPatientEvolutions(patient.id).catch(() => []),
      listAppointmentsAwaitingEvolution({ patientId: patient.id }).catch(() => []),
      listPatientAttachments(patient.id).catch(() => []),
      listActiveSharesForPatients([patient.id]).catch(() => ({})),
      listClinicMembers().catch(() => []),
    ]).then(([p, appts, evos, awaiting, files, sharesByPatient, memberList]) => {
      if (cancelled) return;
      setFull(p);
      setAppointments(appts);
      setEvolutions(evos);
      setPendingEvolutions(awaiting);
      setAttachments(files);
      setShares(sharesByPatient?.[patient.id] || []);
      setMembers(memberList);
    }).catch(err => { if (!cancelled) setError(err.message || 'Não foi possível carregar a ficha.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // Só reseta ao trocar de paciente — enrollments locais (handleEnroll)
    // não podem ser sobrescritos por uma nova referência do mesmo prop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patient.id]);

  // Resumo da aba "Área do Paciente": o estado do acesso vem à parte e só
  // para a administração (a única que vê a aba). Import tardio, como a
  // própria aba: o serviço do portal não pesa na ficha de quem não a vê.
  useEffect(() => {
    if (!isClinicAdmin) return undefined;
    let cancelled = false;
    setPortalStatus(null);
    Promise.all([import('../services/patientPortalService'), import('../utils/patientForms')])
      .then(([portal, forms]) => portal.getPatientAccess(patient.id).then(access => forms.accessStatus(access)))
      .then(status => { if (!cancelled) setPortalStatus(status); })
      .catch(() => {
        // Sem o estado, a aba diz só "Código e formulários"; a aba aberta
        // mostra o erro de verdade.
      });
    return () => { cancelled = true; };
  }, [patient.id, isClinicAdmin]);

  // Resumo da aba Escalas: as aplicações das áreas com escala, lidas com a
  // mesma RPC da aba (o banco decide quem lê). Import tardio, como a aba.
  useEffect(() => {
    if (!scaleDisciplinesKey) return undefined;
    let cancelled = false;
    setScalesState({ status: 'loading', applications: [] });
    const disciplines = scaleDisciplinesKey.split(',');
    import('../services/patientInstrumentService')
      .then(service => Promise.all(disciplines.map(discipline => (
        service.listInstrumentApplications({ patientId: patient.id, discipline })
          .then(rows => rows.map(row => ({ ...row, discipline })))
      ))))
      .then(lists => { if (!cancelled) setScalesState({ status: 'ready', applications: lists.flat() }); })
      .catch(err => {
        if (cancelled) return;
        const denied = /não está em atendimento nesta área/.test(String(err?.message || ''));
        setScalesState({ status: denied ? 'denied' : 'error', applications: [] });
      });
    return () => { cancelled = true; };
  }, [patient.id, scaleDisciplinesKey]);

  // Celular e tablet: entrar numa parte ou voltar ao índice troca a tela
  // inteira, então a página volta ao topo. No computador a faixa de abas
  // continua à vista (o CSS decide) e a página não pula.
  useEffect(() => {
    const move = pendingScrollRef.current;
    pendingScrollRef.current = null;
    if (!move) return;
    if (move === 'open' && tabsRef.current?.getClientRects().length) return;
    screenRef.current?.scrollIntoView({ block: 'start' });
  });

  function openSection(tabId) {
    setActiveTab(tabId);
    setSectionOpen(true);
    pendingScrollRef.current = 'open';
  }

  function closeSection() {
    setSectionOpen(false);
    pendingScrollRef.current = 'close';
  }

  function shareLabel(share) {
    const person = members.find(m => m.id === share.to_user_id);
    return person ? shortName(person.full_name) : getDiscipline(share.to_discipline)?.label;
  }

  function startEdit() {
    setEditForm(buildEditForm(full));
    setNotice(null);
    setEditing(true);
  }

  function setEditField(field, value) {
    setEditForm(f => ({ ...f, [field]: value }));
  }

  async function handleEditCepBlur() {
    if (!editForm.enderecoCep || !isValidCepFormat(editForm.enderecoCep)) return;
    try {
      const endereco = await buscarEnderecoPorCep(editForm.enderecoCep);
      if (!endereco) return;
      setEditForm(f => ({
        ...f,
        enderecoLogradouro: endereco.logradouro || f.enderecoLogradouro,
        enderecoBairro: endereco.bairro || f.enderecoBairro,
        enderecoCidade: endereco.localidade || f.enderecoCidade,
        enderecoUf: endereco.uf || f.enderecoUf,
      }));
    } catch {
      // CEP é só sugestão — falha na consulta não deve travar a edição.
    }
  }

  async function handleSaveEdit(event) {
    event.preventDefault();
    if (!editForm.name.trim()) return;
    // CPF é opcional — só recusa quando algo foi digitado e está errado
    // (mesma regra do cadastro; ver ClinicPatientsPanel.handleCreate).
    if (editForm.cpf.trim() && !isValidCpf(editForm.cpf)) {
      setNotice({ type: 'error', text: 'CPF inválido. Confira os números digitados ou deixe o campo em branco.' });
      return;
    }
    if (editForm.email.trim() && !isValidEmail(editForm.email)) {
      setNotice({ type: 'error', text: 'E-mail inválido. Confira o endereço digitado ou deixe o campo em branco.' });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const updated = await updatePatient(full.id, {
        name: editForm.name.trim(),
        nomeSocial: editForm.nomeSocial.trim() || null,
        birthDate: editForm.birthDate || null,
        sexoBiologico: editForm.sexoBiologico || null,
        genero: editForm.genero.trim() || null,
        cpf: editForm.cpf,
        phone: editForm.phone.trim() || null,
        email: editForm.email.trim() || null,
        nomeMae: editForm.nomeMae.trim() || null,
        nomePai: editForm.nomePai.trim() || null,
        nomeConjuge: editForm.nomeConjuge.trim() || null,
        responsavelNome: editForm.responsavelNome.trim() || null,
        responsavelTelefone: editForm.responsavelTelefone.trim() || null,
        responsavelCpf: editForm.responsavelCpf.trim() || null,
        convenioNome: editForm.convenioNome.trim() || null,
        convenioCarteirinha: editForm.convenioCarteirinha.trim() || null,
        enderecoCep: editForm.enderecoCep || null,
        enderecoLogradouro: editForm.enderecoLogradouro.trim() || null,
        enderecoNumero: editForm.enderecoNumero.trim() || null,
        enderecoComplemento: editForm.enderecoComplemento.trim() || null,
        enderecoBairro: editForm.enderecoBairro.trim() || null,
        enderecoCidade: editForm.enderecoCidade.trim() || null,
        enderecoUf: editForm.enderecoUf || null,
        observacoes: editForm.observacoes,
      });
      setFull(updated);
      setEditing(false);
      onPatientUpdated?.(updated);
      setNotice({ type: 'success', text: 'Cadastro atualizado.' });
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Não foi possível salvar o cadastro.' });
    } finally {
      setSaving(false);
    }
  }

  /**
   * Pendência é um toggle manual — cobrança em aberto, documento
   * faltante etc. Não é calculada de nenhuma outra tabela, então liga/
   * desliga direto daqui, sem passar pelo formulário de edição do
   * cadastro. Reflete na lista de pacientes (selo) e na agenda (barra
   * lateral amarela no card do atendimento).
   */
  async function handleTogglePending() {
    const next = !full?.has_pending;
    setNotice(null);
    try {
      const updated = await updatePatient(full.id, { hasPending: next });
      setFull(updated);
      onPatientUpdated?.(updated);
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Não foi possível salvar a pendência.' });
    }
  }

  /**
   * Situação Ativo/Inativo (antes "Suspender paciente"): pausa reversível
   * e sem revisão. O paciente continua na clínica, com tudo o que foi
   * gravado; só sai da lista de Ativos. Diferente de "solicitar exclusão"
   * (arquiva e entra numa fila que a administração decide).
   */
  async function handleStatusChange(value) {
    const inactive = value === 'inactive';
    if (inactive === isPatientInactive(full) || statusSaving) return;
    setNotice(null);
    setStatusSaving(true);
    try {
      await setPatientSuspended(full.id, inactive);
      const updated = { ...full, suspended_at: inactive ? new Date().toISOString() : null };
      setFull(updated);
      onPatientUpdated?.(updated);
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Não foi possível alterar a situação do paciente.' });
    } finally {
      setStatusSaving(false);
    }
  }

  function renderStatusSelect(id) {
    return (
      <label className="pf-status-select" htmlFor={id} title="Inativo sai da lista de Ativos, mas nada é apagado: dá para voltar a Ativo quando quiser">
        <span>Situação</span>
        <select
          id={id}
          value={isPatientInactive(full) ? 'inactive' : 'active'}
          onChange={event => handleStatusChange(event.target.value)}
          disabled={statusSaving || !full?.id}
          data-status={isPatientInactive(full) ? 'inactive' : 'active'}
        >
          <option value="active">Ativo</option>
          <option value="inactive">Inativo</option>
        </select>
      </label>
    );
  }

  /**
   * Quem NÃO é admin só "solicita": arquiva e entra na fila que a
   * administração decide depois (ver ClinicPatientsPanel) — trava
   * necessária pra um profissional comum não apagar prontuário de
   * ninguém sozinho.
   *
   * Quem É clinic_admin/super_admin executa na hora: a confirmação por
   * digitação ("excluir") JÁ É a decisão — pedir pra essa mesma pessoa
   * "aprovar" a própria solicitação numa tela separada depois não
   * adiciona segurança nenhuma, só duplica trabalho. `request_patient_
   * deletion` + `admin_decide_patient_deletion('approved')` em sequência
   * preserva o mesmo rastro de auditoria (linha "requested_by" seguida
   * de "decided_by"/"executed") e o snapshot antes de apagar — só deixa
   * de existir a ida e volta manual.
   */
  async function handleRequestDeletion() {
    if (!isDeleteConfirmationValid(deleteConfirmText)) return;
    setRequestingDeletion(true);
    setNotice(null);
    try {
      const request = await deletePatient(full.id);

      if (isClinicAdmin) {
        try {
          await decidePatientDeletion(request.request_id, 'approved');
          setNotice({ type: 'success', text: `${full.name} foi excluído: prontuário, evoluções e cadastro foram apagados de vez.` });
        } catch (decideErr) {
          // O arquivamento (passo 1) já aconteceu; só a execução final
          // falhou. Em vez de mentir "excluído" ou perder o rastro, cai
          // pra fila de pendentes — a administração completa depois em
          // Clínicas → solicitações de exclusão.
          setNotice({
            type: 'error',
            text: `${full.name} foi arquivado, mas a exclusão definitiva falhou (${decideErr.message || 'erro desconhecido'}). `
              + 'A solicitação ficou pendente na fila de exclusões para tentar de novo.',
          });
          setDeleteRequestOpen(false);
          setDeleteConfirmText('');
          onPatientUpdated?.({ ...full, archived_at: new Date().toISOString() });
          onBack?.();
          return;
        }
      } else {
        setNotice({ type: 'success', text: `${full.name} foi arquivado e a exclusão ficou pendente para decisão da administração.` });
      }

      setDeleteRequestOpen(false);
      setDeleteConfirmText('');
      onPatientUpdated?.({ ...full, archived_at: new Date().toISOString() });
      onBack?.();
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Não foi possível excluir o paciente.' });
    } finally {
      setRequestingDeletion(false);
    }
  }

  async function handleUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setUploading(true);
    setNotice(null);
    try {
      await uploadPatientAttachment({ patientId: full.id, clinicId: full.clinic_id, file });
      setAttachments(await listPatientAttachments(full.id));
      setNotice({ type: 'success', text: `${file.name} anexado.` });
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Não foi possível enviar o arquivo.' });
    } finally {
      setUploading(false);
    }
  }

  async function handleOpenAttachment(attachment) {
    const url = await getPatientAttachmentUrl(attachment.file_path);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
    else setNotice({ type: 'error', text: 'Não foi possível abrir o anexo agora.' });
  }

  async function handleDeleteAttachment(attachment) {
    if (!window.confirm(`Remover o anexo "${attachment.file_name}"?`)) return;
    try {
      await deletePatientAttachment(attachment);
      setAttachments(prev => prev.filter(a => a.id !== attachment.id));
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Não foi possível remover o anexo.' });
    }
  }

  /**
   * Matricular direto pela ficha ("enviar para outra área") — a lacuna
   * apontada no comentário de ClinicPatientsPanel ("até alguém entrar e
   * matricular pela ficha"). Só cria o vínculo; nunca duplica o paciente.
   *
   * Isso só vale pra MATRÍCULA INICIAL (paciente ainda sem nenhuma área):
   * a migração 20260723 travou a escrita direta em patient_enrollments
   * pra essa única matrícula — qualquer disciplina além da primeira exige
   * o fluxo de "Enviar" (reautenticação + profissional de destino
   * específico, mesmo diálogo da lista de pacientes), senão o banco
   * rejeita com "matrícula inicial já criada".
   */
  async function handleEnroll(disciplineId) {
    if (enrollingDiscipline || enrollmentByDiscipline.has(disciplineId)) return;
    if (enrollments.length > 0) {
      setShareDialogOpen(true);
      return;
    }
    setEnrollingDiscipline(disciplineId);
    setNotice(null);
    try {
      const enrollment = await enrollPatient(full.id, disciplineId);
      const nextEnrollments = [...enrollments, enrollment];
      setEnrollments(nextEnrollments);
      onPatientUpdated?.({ ...full, enrollments: nextEnrollments });
      setNotice({ type: 'success', text: `Paciente enviado para ${getDiscipline(disciplineId)?.label || disciplineId}.` });
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Não foi possível matricular o paciente nessa área.' });
    } finally {
      setEnrollingDiscipline(null);
    }
  }

  // Responsável trocado na aba Matrículas: a lista de pacientes também
  // passa a mostrar o novo (mesmo caminho do envio para outra área).
  function handleResponsibleSaved(updated, responsibleName) {
    const nextEnrollments = enrollments.map(item => (item.id === updated.id ? { ...item, ...updated } : item));
    setEnrollments(nextEnrollments);
    onPatientUpdated?.({ ...full, enrollments: nextEnrollments });
    const label = getDiscipline(updated.discipline)?.label || updated.discipline;
    setNotice({
      type: 'success',
      text: responsibleName ? `Responsável na ${label}: ${responsibleName}.` : `${label} ficou sem responsável.`,
    });
  }

  // Envio de escala com responsável escolhido (aba Área do Paciente): o
  // banco gravou na matrícula; a aba Matrículas relê para mostrar o mesmo.
  async function refreshEnrollments() {
    try {
      const nextEnrollments = await listPatientEnrollments(full.id);
      setEnrollments(nextEnrollments);
      onPatientUpdated?.({ ...full, enrollments: nextEnrollments });
    } catch {
      // O envio já foi feito; a aba só fica desatualizada até reabrir a ficha.
    }
  }

  async function handleShareDone({ toLabel } = {}) {
    setShareDialogOpen(false);
    setNotice({ type: 'success', text: toLabel ? `Paciente enviado para ${toLabel}.` : 'Paciente enviado.' });
    try {
      const [nextEnrollments, sharesByPatient] = await Promise.all([
        listPatientEnrollments(full.id),
        listActiveSharesForPatients([full.id]),
      ]);
      setEnrollments(nextEnrollments);
      setShares(sharesByPatient?.[full.id] || []);
      onPatientUpdated?.({ ...full, enrollments: nextEnrollments });
    } catch {
      // A matrícula/compartilhamento já foi criado no servidor; só a tela
      // fica desatualizada até reabrir a ficha — não interrompe o fluxo.
    }
  }

  if (showTimeline) {
    return (
      <PatientEvolutionTimeline
        patient={full}
        therapistProfile={therapistProfile}
        onBack={() => setShowTimeline(false)}
      />
    );
  }

  const enderecoLinha = [full?.endereco_logradouro, full?.endereco_numero].filter(Boolean).join(', ')
    || null;
  const enderecoComplementoLinha = [full?.endereco_bairro, full?.endereco_cidade, full?.endereco_uf].filter(Boolean).join(' — ')
    || null;

  // Cadastro impresso no papel timbrado da clínica logada — mesma infra
  // de impressão dos relatórios (reportPrint + reportPagination), então
  // cada clínica sai com a própria logo/cor/contato, nunca uma marca
  // genérica do sistema.
  const terapeuta = therapistProfile?.full_name || 'Profissional';
  const clinic = therapistProfile?.clinic || null;
  const clinicName = clinic?.name || therapistProfile?.clinic_name || 'Reability';
  const clinicLogo = clinic?.logo_url || '';
  const clinicMonogram = clinicName.trim().charAt(0).toUpperCase() || 'R';
  const accentPalette = buildReportAccentPalette(getClinicLetterheadColor(clinic) || DEFAULT_ACCENT, DEFAULT_ACCENT);
  const clinicDetails = [
    clinic?.legal_name,
    clinic?.cnpj ? `CNPJ ${clinic.cnpj}` : null,
  ].filter(Boolean).join(' • ');
  const contactItems = buildReportContactItems({ clinic, therapistProfile });
  const watermarkEnabled = Boolean(clinicLogo) && clinic?.logo_watermark !== false;
  const accentStyle = {
    '--clinic-accent': accentPalette.accent,
    '--clinic-accent-shade': accentPalette.shade,
    '--clinic-accent-soft': accentPalette.soft,
  };

  const patientMinor = isMinor(full?.birth_date);
  const hasAgeInfo = Boolean(full?.birth_date) || (full?.age !== undefined && full?.age !== null && full?.age !== '');
  const hasFiliacao = Boolean(full?.nome_mae || full?.nome_pai || full?.nome_conjuge);
  const hasConvenio = Boolean(full?.convenio_nome || full?.convenio_carteirinha);
  const hasEndereco = Boolean(enderecoLinha || full?.endereco_complemento || enderecoComplementoLinha || full?.endereco_cep);
  const enrollmentByDiscipline = new Map(enrollments.map(e => [e.discipline, e]));

  const lastEvolutionAt = evolutions.reduce((latest, evo) => {
    const at = evo.atendimento_em ? new Date(evo.atendimento_em) : null;
    return at && (!latest || at > latest) ? at : latest;
  }, null);
  const cycleRemaining = evolutions.length >= 10 ? 0 : 10 - evolutions.length;
  const hasPending = pendingEvolutions.length > 0;
  const tabSummaries = buildProfileTabSummaries({
    enrollments,
    shares,
    appointments,
    evolutions,
    pendingEvolutionsCount: pendingEvolutions.length,
    attachments,
    portalStatus,
    scales: scalesState,
    prices: pricesState,
  });
  const visibleTabs = TABS.filter(tab => (tab.id !== 'portal' && tab.id !== 'valores') || isClinicAdmin)
    .filter(tab => tab.id !== 'escalas' || scaleDisciplines.length > 0);
  const activeTabLabel = TABS.find(tab => tab.id === activeTab)?.label;

  function handlePrintCadastro() {
    const html = printSourceRef.current?.innerHTML || '';
    const doc = paginateReportBody(html, {
      stage: printMeasureRef.current,
      header: printHeaderMeasureRef.current,
      footer: printFooterMeasureRef.current,
    });
    flushSync(() => setPrintDoc(doc));
    window.print();
  }

  // Corpo impresso: as mesmas "perguntas" (rótulos) do cadastro em tela,
  // já respondidas — só entra pergunta com resposta preenchida.
  const printBody = (
    <>
      <h2 style={{ margin: '0 0 4px', textTransform: 'uppercase', color: 'var(--navy)' }}>Ficha cadastral do paciente</h2>
      <p style={{ textAlign: 'center', margin: '0 0 20px', color: '#64748b', fontSize: 13 }}>{clinicName}</p>

      <h3 style={{ margin: '18px 0 4px', color: 'var(--navy)', fontSize: 16 }}>Identificação</h3>
      <PrintRow label="Nome completo (civil)" value={full?.name} />
      <PrintRow label="Nome social" value={full?.nome_social} />
      <PrintRow label="Data de nascimento" value={formatBirthDate(full?.birth_date)} />
      <PrintRow label="Idade" value={formatAge(full)} />
      <PrintRow label="Sexo biológico" value={full?.sexo_biologico === 'masculino' ? 'Masculino' : full?.sexo_biologico === 'feminino' ? 'Feminino' : null} />
      <PrintRow label="Gênero" value={full?.genero} />
      <PrintRow label="CPF" value={full?.cpf ? formatCpf(full.cpf) : null} />
      <PrintRow label="Telefone" value={full?.phone} />
      <PrintRow label="E-mail" value={full?.email} />
      <PrintRow label={PATIENT_NOTES_LABEL} value={full?.observacoes} />

      {hasFiliacao && (
        <>
          <h3 style={{ margin: '18px 0 4px', color: 'var(--navy)', fontSize: 16 }}>Filiação</h3>
          <PrintRow label="Mãe" value={full?.nome_mae} />
          <PrintRow label="Pai" value={full?.nome_pai} />
          <PrintRow label="Cônjuge" value={full?.nome_conjuge} />
        </>
      )}

      {patientMinor && (
        <>
          <h3 style={{ margin: '18px 0 4px', color: 'var(--navy)', fontSize: 16 }}>Responsável</h3>
          <PrintRow label="Nome do responsável" value={full?.responsavel_nome} />
          <PrintRow label="Telefone do responsável" value={full?.responsavel_telefone} />
          <PrintRow label="CPF do responsável" value={full?.responsavel_cpf ? formatCpf(full.responsavel_cpf) : null} />
        </>
      )}

      {hasConvenio && (
        <>
          <h3 style={{ margin: '18px 0 4px', color: 'var(--navy)', fontSize: 16 }}>Convênio</h3>
          <PrintRow label="Nome do convênio" value={full?.convenio_nome} />
          <PrintRow label="Carteirinha" value={full?.convenio_carteirinha} />
        </>
      )}

      {hasEndereco && (
        <>
          <h3 style={{ margin: '18px 0 4px', color: 'var(--navy)', fontSize: 16 }}>Endereço</h3>
          <PrintRow label="Endereço" value={enderecoLinha} />
          <PrintRow label="Complemento/bairro/cidade" value={[full?.endereco_complemento, enderecoComplementoLinha].filter(Boolean).join(' — ')} />
          <PrintRow label="CEP" value={full?.endereco_cep ? formatCep(full.endereco_cep) : null} />
        </>
      )}

      {enrollments.length > 0 && (
        <>
          <h3 style={{ margin: '18px 0 4px', color: 'var(--navy)', fontSize: 16 }}>Matrículas</h3>
          <PrintRow
            label="Áreas de atendimento"
            value={enrollments.map(e => `${getDiscipline(e.discipline)?.label || e.discipline} (${enrollmentStatusLabel(e.status)})`).join(', ')}
          />
        </>
      )}
    </>
  );

  return (
    <div ref={screenRef} className={`hub-screen pf-screen${sectionOpen ? ' is-section-open' : ''}`}>
      <header className="hub-topbar no-print">
        <div className="hub-brand">
          <h1>{full?.name || patient.name}</h1>
          {/* Celular com uma parte aberta: o título diz qual (o topo só diz onde a pessoa está). */}
          <p>
            <span className="pf-topbar-ficha">Ficha do paciente</span>
            {sectionOpen && <span className="pf-topbar-section">{activeTabLabel}</span>}
          </p>
        </div>
        <HubBackButton nested label="Voltar à lista" onClick={onBack} className="topbar-button pf-back-list" />
        {/* Só no celular e no tablet, com uma parte aberta: volta ao índice da ficha. */}
        {sectionOpen && (
          <HubBackButton nested label="Voltar à ficha" onClick={closeSection} className="topbar-button pf-back-section" />
        )}
      </header>

      <main className="hub-body clinic-patients no-print">
        {notice && <div className={`cp-notice cp-notice-${notice.type}`}>{notice.text}</div>}
        {error && <div className="cp-notice cp-notice-error">{error}</div>}
        {loading && <p className="small">Carregando ficha…</p>}

        {!loading && !error && (
          <>
            <div className="pf-identity">
              <div className="pf-identity-main">
                <span className="pf-avatar">{getInitials(full?.name || patient.name)}</span>
                <div className="pf-identity-text">
                  <h2>{full?.name || patient.name}</h2>
                  <div className="pf-meta-row">
                    {hasAgeInfo && <span className="pf-meta-chip">{formatAge(full)}</span>}
                    {full?.birth_date && <span className="pf-meta-chip">Nasc. {formatBirthDate(full.birth_date)}</span>}
                    {full?.phone && <span className="pf-meta-chip">{full.phone}</span>}
                    {full?.cpf && <span className="pf-meta-chip">CPF {formatCpf(full.cpf)}</span>}
                    {full?.has_pending && <span className="pf-meta-chip pf-meta-chip--pending">Pendência</span>}
                    {isPatientInactive(full) && <span className="pf-meta-chip pf-meta-chip--suspended">{formatInactiveSince(full)}</span>}
                  </div>
                </div>
              </div>
              {!editing && (
                <div className="pf-identity-actions">
                  <button
                    type="button"
                    className={`cp-btn cp-btn--sm${full?.has_pending ? ' cp-btn--pending-on' : ''}`}
                    onClick={handleTogglePending}
                    title="Cobrança em aberto, documento faltante etc. — marcação manual, some quando você desmarcar"
                  >
                    {full?.has_pending ? '✓ Pendência marcada' : 'Marcar pendência'}
                  </button>
                  {renderStatusSelect('pf-status-top')}
                  <button type="button" className="cp-btn cp-btn--sm" onClick={handlePrintCadastro}>🖨 Imprimir</button>
                  <button type="button" className="cp-btn cp-btn--sm" onClick={() => { openSection('cadastro'); startEdit(); }}>Editar cadastro</button>
                  <button
                    type="button"
                    className="cp-btn cp-btn--sm cp-btn--danger"
                    onClick={() => { setDeleteRequestOpen(true); setDeleteConfirmText(''); }}
                  >
                    {isClinicAdmin ? 'Excluir paciente' : 'Solicitar exclusão'}
                  </button>
                </div>
              )}
            </div>

            {deleteRequestOpen && (
              <form
                className="patient-delete-panel"
                onSubmit={e => { e.preventDefault(); handleRequestDeletion(); }}
                role="alertdialog"
                aria-labelledby="patient-profile-delete-title"
              >
                <div>
                  <p className="small">{isClinicAdmin ? 'Exclusão definitiva' : 'Solicitação administrativa'}</p>
                  <h3 id="patient-profile-delete-title">
                    {isClinicAdmin ? 'Excluir' : 'Solicitar exclusão de'} {full?.name || patient.name}?
                  </h3>
                  <p>
                    {isClinicAdmin ? (
                      <>Prontuário, evoluções, agendamentos e cadastro são apagados de vez, sem revisão
                      posterior — a confirmação abaixo já é a decisão. Confirme digitando <b>excluir</b>.</>
                    ) : (
                      <>O paciente será arquivado agora. A administração da clínica decide depois: se aprovar,
                      prontuário, evoluções e cadastro são apagados de vez. Confirme digitando <b>excluir</b>.</>
                    )}
                  </p>
                </div>
                <label>
                  Confirmação
                  <input
                    value={deleteConfirmText}
                    onChange={e => setDeleteConfirmText(e.target.value)}
                    placeholder="Digite excluir"
                    autoFocus
                  />
                </label>
                <div className="patient-delete-confirm-actions">
                  <button className="tag" type="button" onClick={() => setDeleteRequestOpen(false)} disabled={requestingDeletion}>
                    Cancelar
                  </button>
                  <button className="danger-button" type="submit" disabled={!isDeleteConfirmationValid(deleteConfirmText) || requestingDeletion}>
                    {requestingDeletion
                      ? (isClinicAdmin ? 'Excluindo…' : 'Solicitando…')
                      : (isClinicAdmin ? 'Excluir definitivamente' : 'Arquivar e solicitar exclusão')}
                  </button>
                </div>
              </form>
            )}

            {/* Computador: faixa (opção A). Celular e tablet: índice em lista,
                com o número à direita e a seta (opção C). Mesmos botões. */}
            <div className="pf-tabs-frame">
              <div className="pf-tabs" role="tablist" aria-label="Partes da ficha" ref={tabsRef}>
                {visibleTabs.map(tab => {
                  const info = tabSummaries[tab.id];
                  const hasCount = info.count !== null;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      className="pf-tab"
                      aria-selected={activeTab === tab.id}
                      onClick={() => openSection(tab.id)}
                    >
                      <span className="pf-tab-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          {TAB_GLYPHS[tab.id]}
                        </svg>
                      </span>
                      <span className="pf-tab-text">
                        <span className="pf-tab-label">
                          {tab.label}
                          {hasCount && <span className="pf-tab-count">{info.count}</span>}
                        </span>
                        <span className={`pf-tab-summary${info.tone ? ` pf-tab-summary--${info.tone}` : ''}`}>
                          {info.tone === 'alert' && <span className="pf-pulse-dot" />}
                          {info.tone && info.tone !== 'alert' && <span className="pf-tab-dot" />}
                          {info.dots.map((color, index) => (
                            <span key={index} className="pf-tab-dot" style={{ background: color }} />
                          ))}
                          {info.summary}
                        </span>
                      </span>
                      {hasCount && <span className="pf-tab-count pf-tab-count--end">{info.count}</span>}
                      <svg className="pf-tab-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m9 6 6 6-6 6" />
                      </svg>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* ================= CADASTRO ================= */}
            <section className="pf-panel" hidden={activeTab !== 'cadastro'}>
              <section className="pf-card">
                <h4>Dados cadastrais</h4>

                {!editing ? (
                  <dl className="pf-field-grid">
                    <Field label="Nome completo (civil)" value={full?.name} />
                    <Field label="Nome social" value={full?.nome_social} />
                    <Field label="Data de nascimento" value={formatBirthDate(full?.birth_date)} />
                    <Field label="Idade" value={formatAge(full)} />
                    <Field label="Sexo biológico" value={full?.sexo_biologico === 'masculino' ? 'Masculino' : full?.sexo_biologico === 'feminino' ? 'Feminino' : null} />
                    <Field label="Gênero" value={full?.genero} />
                    <Field label="CPF" value={full?.cpf ? formatCpf(full.cpf) : null} />
                    <Field label="Telefone" value={full?.phone} />
                    <Field label="E-mail" value={full?.email} />

                    <SectionLabel show={hasFiliacao}>Filiação</SectionLabel>
                    <Field label="Mãe" value={full?.nome_mae} />
                    <Field label="Pai" value={full?.nome_pai} />
                    <Field label="Cônjuge" value={full?.nome_conjuge} />

                    <SectionLabel show={patientMinor}>Responsável</SectionLabel>
                    {patientMinor && (
                      <>
                        <Field label="Responsável" value={full?.responsavel_nome} />
                        <Field label="Telefone do responsável" value={full?.responsavel_telefone} />
                        <Field label="CPF do responsável" value={full?.responsavel_cpf ? formatCpf(full.responsavel_cpf) : null} />
                      </>
                    )}

                    <SectionLabel show={hasEndereco}>Endereço</SectionLabel>
                    <Field wide label="Endereço" value={enderecoLinha} />
                    <Field wide label="Complemento/bairro/cidade" value={[full?.endereco_complemento, enderecoComplementoLinha].filter(Boolean).join(' — ')} />
                    <Field label="CEP" value={full?.endereco_cep ? formatCep(full.endereco_cep) : null} />

                    <SectionLabel show={Boolean(full?.observacoes)}>{PATIENT_NOTES_LABEL}</SectionLabel>
                    <Field wide multiline label={PATIENT_NOTES_LABEL} value={full?.observacoes} />
                  </dl>
                ) : (
                    <form className="cp-form" onSubmit={handleSaveEdit} style={{ boxShadow: 'none', border: 'none', padding: 0 }}>
                      <div className="cps-actions cps-actions--split cp-edit-topbar">
                        <p className="cp-form-footer-hint">Alterar dados cadastrais</p>
                        <div className="cps-actions-save">
                          <button type="button" className="cp-btn" onClick={() => setEditing(false)} disabled={saving}>Cancelar</button>
                          <button type="submit" className="cp-btn cp-btn--primary" disabled={saving}>{saving ? 'Salvando…' : 'Salvar cadastro'}</button>
                        </div>
                      </div>

                      <div className="cp-section">
                        <p className="cp-form-group-title">Identificação</p>
                        <div className="cp-form-grid">
                          <label className="cp-field">Nome completo (civil)
                            <input className="cp-input" value={editForm.name} onChange={e => setEditField('name', e.target.value)} required />
                          </label>
                          <label className="cp-field">Nome social
                            <input className="cp-input" value={editForm.nomeSocial} onChange={e => setEditField('nomeSocial', e.target.value)} />
                          </label>
                          <label className="cp-field">Data de nascimento
                            <input className="cp-input" type="date" value={editForm.birthDate} onChange={e => setEditField('birthDate', e.target.value)} />
                          </label>
                          <label className="cp-field">Sexo biológico
                            <select className="cp-select" value={editForm.sexoBiologico} onChange={e => setEditField('sexoBiologico', e.target.value)}>
                              <option value="">Selecione</option>
                              <option value="masculino">Masculino</option>
                              <option value="feminino">Feminino</option>
                            </select>
                          </label>
                          <label className="cp-field">Gênero
                            <input className="cp-input" value={editForm.genero} onChange={e => setEditField('genero', e.target.value)} />
                          </label>
                          <label className="cp-field">CPF
                            <input className="cp-input" value={editForm.cpf} onChange={e => setEditField('cpf', e.target.value)} inputMode="numeric" />
                          </label>
                          <label className="cp-field">Telefone
                            <input className="cp-input" value={editForm.phone} onChange={e => setEditField('phone', e.target.value)} />
                          </label>
                          <label className="cp-field">E-mail
                            <input className="cp-input" type="email" value={editForm.email} onChange={e => setEditField('email', e.target.value)} placeholder="paciente@exemplo.com" />
                          </label>
                        </div>
                      </div>

                      <div className="cp-section">
                        <p className="cp-form-group-title">Filiação</p>
                        <div className="cp-form-grid">
                          <label className="cp-field">Mãe
                            <input className="cp-input" value={editForm.nomeMae} onChange={e => setEditField('nomeMae', e.target.value)} />
                          </label>
                          <label className="cp-field">Pai
                            <input className="cp-input" value={editForm.nomePai} onChange={e => setEditField('nomePai', e.target.value)} />
                          </label>
                          <label className="cp-field">Cônjuge
                            <input className="cp-input" value={editForm.nomeConjuge} onChange={e => setEditField('nomeConjuge', e.target.value)} />
                          </label>
                        </div>
                      </div>

                      <div className="cp-section">
                        <p className="cp-form-group-title">
                          Responsável {isMinor(editForm.birthDate) && <span className="cp-form-required-hint">(obrigatório — paciente menor de idade)</span>}
                        </p>
                        <div className="cp-form-grid">
                          <label className="cp-field">Nome do responsável
                            <input className="cp-input" value={editForm.responsavelNome} onChange={e => setEditField('responsavelNome', e.target.value)} required={isMinor(editForm.birthDate)} />
                          </label>
                          <label className="cp-field">Telefone do responsável
                            <input className="cp-input" value={editForm.responsavelTelefone} onChange={e => setEditField('responsavelTelefone', e.target.value)} required={isMinor(editForm.birthDate)} />
                          </label>
                          <label className="cp-field">CPF do responsável
                            <input className="cp-input" value={editForm.responsavelCpf} onChange={e => setEditField('responsavelCpf', e.target.value)} inputMode="numeric" required={isMinor(editForm.birthDate)} />
                          </label>
                        </div>
                      </div>

                      <div className="cp-section">
                        <p className="cp-form-group-title">Endereço</p>
                        <div className="cp-form-grid">
                          <label className="cp-field">CEP
                            <input
                              className="cp-input"
                              value={editForm.enderecoCep}
                              onChange={e => setEditField('enderecoCep', formatCep(e.target.value))}
                              onBlur={handleEditCepBlur}
                              placeholder="00000-000"
                              inputMode="numeric"
                            />
                          </label>
                          <label className="cp-field">Logradouro
                            <input className="cp-input" value={editForm.enderecoLogradouro} onChange={e => setEditField('enderecoLogradouro', e.target.value)} />
                          </label>
                          <label className="cp-field">Número
                            <input className="cp-input" value={editForm.enderecoNumero} onChange={e => setEditField('enderecoNumero', e.target.value)} />
                          </label>
                          <label className="cp-field">Complemento
                            <input className="cp-input" value={editForm.enderecoComplemento} onChange={e => setEditField('enderecoComplemento', e.target.value)} />
                          </label>
                          <label className="cp-field">Bairro
                            <input className="cp-input" value={editForm.enderecoBairro} onChange={e => setEditField('enderecoBairro', e.target.value)} />
                          </label>
                          <label className="cp-field">Cidade
                            <input className="cp-input" value={editForm.enderecoCidade} onChange={e => setEditField('enderecoCidade', e.target.value)} />
                          </label>
                          <label className="cp-field">UF
                            <select className="cp-select" value={editForm.enderecoUf} onChange={e => setEditField('enderecoUf', e.target.value)}>
                              <option value="">Selecione</option>
                              {UF_OPTIONS.map(uf => <option key={uf} value={uf}>{uf}</option>)}
                            </select>
                          </label>
                        </div>
                      </div>

                      <div className="cp-section">
                        <p className="cp-form-group-title">{PATIENT_NOTES_LABEL}</p>
                        <PatientNotesField
                          id="edit-patient-notes"
                          value={editForm.observacoes}
                          onChange={value => setEditField('observacoes', value)}
                        />
                      </div>

                      <div className="cps-actions cps-actions--split">
                        <div className="cps-actions-danger">
                          {renderStatusSelect('pf-status-edit')}
                          <button
                            type="button"
                            className="cp-btn cp-btn--sm cp-btn--danger"
                            onClick={() => { setDeleteRequestOpen(true); setDeleteConfirmText(''); }}
                          >
                            {isClinicAdmin ? 'Excluir paciente' : 'Solicitar exclusão'}
                          </button>
                        </div>
                        <div className="cps-actions-save">
                          <button type="button" className="cp-btn" onClick={() => setEditing(false)} disabled={saving}>Cancelar</button>
                          <button type="submit" className="cp-btn cp-btn--primary" disabled={saving}>{saving ? 'Salvando…' : 'Salvar cadastro'}</button>
                        </div>
                      </div>
                    </form>
                )}
              </section>
              {/* Convênio grava sozinho, fora do "Alterar dados cadastrais". */}
              <PatientCoverages patientId={patient.id} legacyName={full?.convenio_nome || ''} legacyCard={full?.convenio_carteirinha || ''} />
            </section>

            {/* ================= VALOR COMBINADO (só administração) =================
                Preço é da administração, como o do convênio. Aba própria desde
                12/11/2026; fica montada (escondida) para a aba ter número e resumo. */}
            {isClinicAdmin && (
              <section className="pf-panel" hidden={activeTab !== 'valores'}>
                <PatientPrices patientId={patient.id} onStatusChange={setPricesState} />
              </section>
            )}

            {/* ================= MATRÍCULAS & COMPARTILHAMENTO ================= */}
            <section className="pf-panel" hidden={activeTab !== 'matriculas'}>
              <section className="pf-card">
                  <h4>Quem enxerga este paciente</h4>
                  <p className="small" style={{ marginTop: -4, marginBottom: 12 }}>
                    Todas as disciplinas da clínica — não só as matriculadas — para o entendimento ficar completo.
                    Clique numa área sem matrícula pra compartilhar o paciente com quem atende lá. Em cada área
                    matriculada aparece o responsável: quem atende o paciente ali e recebe as escalas e o alerta de risco.
                  </p>
                  <div className="pf-discipline-list">
                    {DISCIPLINES.map(discipline => {
                      const enrollment = enrollmentByDiscipline.get(discipline.id);
                      const isEnrolling = enrollingDiscipline === discipline.id;
                      const rowContent = (
                        <>
                          <span className="pf-discipline-check">{isEnrolling ? '…' : (enrollment ? '✓' : '')}</span>
                          <span className="pf-discipline-dot" style={{ background: discipline.color }} />
                          <span className="pf-discipline-name">{discipline.label}</span>
                          <span className="pf-discipline-sub">
                            {isEnrolling
                              ? 'Matriculando…'
                              : enrollment
                                ? `Matriculado em ${new Date(enrollment.created_at).toLocaleDateString('pt-BR')}`
                                : 'Sem matrícula — clique pra compartilhar com essa área'}
                          </span>
                          <span className={`cp-badge${enrollment ? (enrollment.status === 'active' ? '' : ` cp-badge-${enrollment.status}`) : ' cp-badge-off'}`}>
                            {enrollment ? enrollmentStatusLabel(enrollment.status) : 'Matricular'}
                          </span>
                        </>
                      );
                      return enrollment ? (
                        <div key={discipline.id} className="pf-discipline-row is-active pf-discipline-row--enrolled">
                          <div className="pf-discipline-main">{rowContent}</div>
                          <EnrollmentResponsible
                            enrollment={enrollment}
                            disciplineLabel={discipline.label}
                            members={members}
                            canEdit={isClinicAdmin}
                            onSaved={handleResponsibleSaved}
                          />
                        </div>
                      ) : (
                        <button
                          key={discipline.id}
                          type="button"
                          className="pf-discipline-row"
                          onClick={() => handleEnroll(discipline.id)}
                          disabled={Boolean(enrollingDiscipline)}
                        >
                          {rowContent}
                        </button>
                      );
                    })}
                  </div>
              </section>

              <section className="pf-card">
                  <h4>Compartilhamentos ativos</h4>
                  {shares.length === 0 && <p className="small">Nenhum compartilhamento clínico ativo com outro profissional.</p>}
                  <div className="cp-card-chips">
                    {shares.map(share => (
                      <span key={share.id} className="cp-share-chip">
                        {getDiscipline(share.from_discipline)?.label} → {shareLabel(share)}
                      </span>
                    ))}
                  </div>
              </section>
            </section>

            {/* ================= AGENDAMENTOS ================= */}
            <section className="pf-panel" hidden={activeTab !== 'agenda'}>
              <section className="pf-card">
                  <h4>Agendamentos</h4>
                  {appointments.length === 0 && <p className="small">Nenhum agendamento registrado.</p>}
                  {appointments.length > 0 && (
                    <div className="pf-appt-list">
                      {appointments.map(appt => (
                        <div className="pf-appt-row" key={appt.id}>
                          <div className="pf-appt-date">
                            {new Date(appt.starts_at).toLocaleDateString('pt-BR')}
                            <span>{new Date(appt.starts_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</span>
                          </div>
                          {appt.discipline
                            ? <span className="pf-disc-chip" style={{ background: getDiscipline(appt.discipline)?.color }}>{getDiscipline(appt.discipline)?.label || appt.discipline}</span>
                            : <span className="pf-disc-chip" style={{ background: 'var(--r1-text-muted)' }}>Bloqueio</span>}
                          <span className={`pf-appt-status pf-appt-status--${appt.status}`}>{getStatusLabel(appt.status)}</span>
                        </div>
                      ))}
                    </div>
                  )}
              </section>
            </section>

            {/* ================= EVOLUÇÃO ================= */}
            <section className="pf-panel" hidden={activeTab !== 'evolucao'}>
              <section className="pf-card">
                  {hasPending && (
                    <div className="cp-notice cp-notice-error" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span className="pf-pulse-dot" />
                      <span>
                        {pendingEvolutions.length === 1 ? '1 atendimento aguardando evolução' : `${pendingEvolutions.length} atendimentos aguardando evolução`}
                        {' — '}
                        {getDiscipline(pendingEvolutions[0].discipline)?.label || pendingEvolutions[0].discipline}, {formatDateTime(pendingEvolutions[0].starts_at)}
                        {pendingEvolutions.length > 1 ? ' e outros.' : '.'}
                      </span>
                    </div>
                  )}

                  <div className="pf-evo-summary">
                    <div className="pf-evo-stat"><b>{evolutions.length}</b><span>{evolutions.length === 1 ? 'sessão registrada' : 'sessões registradas'}</span></div>
                    <div className="pf-evo-stat"><b>{lastEvolutionAt ? shortMonthDay(lastEvolutionAt) : '—'}</b><span>Última sessão</span></div>
                    <div className="pf-evo-stat"><b>{cycleRemaining}</b><span>Faltam p/ reavaliação de ciclo</span></div>
                  </div>

                  <div className="pf-evo-cta">
                    <div>
                      <h3>Ver evolução completa</h3>
                      <p>Abre o registro integral do que a profissional escreveu em cada sessão deste paciente — o texto que serve de prova pra fiscalização. Dá pra corrigir, imprimir ou baixar em PDF.</p>
                    </div>
                    <button type="button" className="cp-btn" onClick={() => setShowTimeline(true)}>Ver evolução →</button>
                  </div>

                  <p className="pf-cycle-note">Reavaliação de ciclo sugerida a cada 10 sessões (língua, pulso, hipótese energética e protocolo).</p>
              </section>
            </section>

            {/* ================= ANEXOS ================= */}
            <section className="pf-panel" hidden={activeTab !== 'anexos'}>
              <section className="pf-card">
                  <div className="pf-section-head">
                    <h4>Anexos</h4>
                    {isClinicAdmin && (
                      <label className="cp-btn cp-btn--sm pf-upload-btn">
                        {uploading ? 'Enviando…' : 'Enviar arquivo'}
                        <input type="file" accept=".pdf,image/jpeg,image/png,image/webp" onChange={handleUpload} disabled={uploading} hidden />
                      </label>
                    )}
                  </div>
                  {attachments.length === 0 && <p className="small">Nenhum anexo enviado ainda.</p>}
                  {attachments.length > 0 && (
                    <div className="pf-file-list">
                      {attachments.map(att => (
                        <div className="pf-file-row" key={att.id}>
                          <span className="pf-file-icon">{att.mime_type?.startsWith('image/') ? '🖼️' : '📄'}</span>
                          <button type="button" className="pf-attachment-link pf-file-name" onClick={() => handleOpenAttachment(att)}>
                            {att.file_name}
                          </button>
                          <span className="pf-file-meta">{formatFileSize(att.size_bytes)} · {formatDateTime(att.created_at)}</span>
                          {isClinicAdmin && (
                            <button type="button" className="pf-attachment-remove" onClick={() => handleDeleteAttachment(att)} aria-label={`Remover ${att.file_name}`}>×</button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
              </section>
            </section>

            {/* ================= ÁREA DO PACIENTE (só administração) ================= */}
            {isClinicAdmin && activeTab === 'portal' && (
              <section className="pf-panel">
                <Suspense fallback={<p className="small">Carregando…</p>}>
                  <PatientPortalTab
                    patient={full}
                    profile={therapistProfile}
                    onEditCadastro={() => { openSection('cadastro'); startEdit(); }}
                    onStatusChange={setPortalStatus}
                    onEnrollmentsChanged={refreshEnrollments}
                  />
                </Suspense>
              </section>
            )}

            {/* ================= ESCALAS ================= */}
            {scaleDisciplines.length > 0 && activeTab === 'escalas' && (
              <section className="pf-panel forms-scope pf-scales">
                {onOpenPatientResponses && (
                  <button type="button" className="quiet-button" onClick={() => onOpenPatientResponses(full)}>
                    Ver o histórico em Escalas e entrevistas →
                  </button>
                )}
                <Suspense fallback={<p className="small">Carregando escalas…</p>}>
                  {scaleDisciplines.map(discipline => (
                    <PatientInstrumentsPanel
                      key={discipline}
                      patient={full}
                      discipline={discipline}
                      currentUserId={therapistProfile?.id}
                      clinicName={clinicName}
                      title={scaleDisciplines.length > 1 ? `Escalas · ${getDiscipline(discipline)?.label || discipline}` : 'Escalas'}
                      onApplicationsLoaded={rows => setScalesState(current => ({
                        status: 'ready',
                        applications: [
                          ...current.applications.filter(app => app.discipline !== discipline),
                          ...rows.map(row => ({ ...row, discipline })),
                        ],
                      }))}
                    />
                  ))}
                </Suspense>
              </section>
            )}
          </>
        )}
      </main>

      {shareDialogOpen && (
        <SharePatientDialog
          patient={{ ...full, enrollments }}
          onClose={() => setShareDialogOpen(false)}
          onDone={handleShareDone}
        />
      )}

      {/* Folhas de impressão do cadastro: papel timbrado da clínica logada,
          mesma infra de paginação dos relatórios (ver reportPagination.js).
          Fica fora da tela (.report-print-pages) até o momento de imprimir. */}
      <div className="report-print-pages" style={accentStyle} aria-hidden="true">
        <div className="rpage-measure-stage">
          <div ref={printHeaderMeasureRef}>
            <PrintLetterhead
              clinicLogo={clinicLogo}
              clinicMonogram={clinicMonogram}
              clinicName={clinicName}
              clinicDetails={clinicDetails}
              dateLabel={shortDate()}
              sessaoLabel="Ficha cadastral"
              terapeuta={terapeuta}
            />
          </div>
          <div ref={printFooterMeasureRef}>
            <PrintFooter items={contactItems} clinicName={clinicName} />
          </div>
          <div ref={printMeasureRef} className="rpage-body" />
          {/* Fonte do corpo — só existe pra fornecer o innerHTML já escapado
              pelo React antes da paginação. Fica no palco invisível: fora
              dele, sairia sozinha no papel antes das folhas timbradas. */}
          <div ref={printSourceRef}>{printBody}</div>
        </div>

        {printDoc.pages.map((html, index) => (
          <section className="rpage" key={index}>
            {watermarkEnabled && (
              <div className="rpage-watermark" aria-hidden="true">
                <img src={clinicLogo} alt="" />
              </div>
            )}
            <PrintLetterhead
              clinicLogo={clinicLogo}
              clinicMonogram={clinicMonogram}
              clinicName={clinicName}
              clinicDetails={clinicDetails}
              dateLabel={shortDate()}
              sessaoLabel="Ficha cadastral"
              terapeuta={terapeuta}
            />
            <div
              className="rpage-body"
              style={printDoc.bodyHeightPx ? { height: printDoc.bodyHeightPx } : undefined}
              dangerouslySetInnerHTML={{ __html: html }}
            />
            <div className="rpage-footer">
              <PrintFooter items={contactItems} clinicName={clinicName} />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
