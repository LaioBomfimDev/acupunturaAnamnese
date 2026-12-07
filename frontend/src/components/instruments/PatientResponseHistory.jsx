import { useEffect, useState } from 'react';
import { getInstrument } from '../../data/clinicalInstruments';
import { getInterview } from '../../data/clinicalInterviews';
import { getHomeAnamnese } from '../../data/homeAnamneses';
import { listInstrumentApplications, listInstrumentRequests } from '../../services/patientInstrumentService';
import { listPatientInterviews } from '../../services/patientInterviewService';
import { listHomeAnamneseRequests } from '../../services/homeAnamneseService';
import { markClinicalResponseSeen } from '../../services/clinicalResponseService';
import { buildResponseHistory, groupHistoryByMonth, RESPONSE_KIND_LABELS } from '../../utils/clinicalResponses';
import { respondentLine } from '../../utils/clinicalInterviews';
import { formatInstrumentDate, formatScore, scoreViews } from './instrumentFormat';
import { InstrumentApplicationDialog } from './InstrumentApplicationDialog';
import { InterviewResponseDialog } from '../interviews/InterviewResponseDialog';
import { FormResponseDialog } from '../patientForms/FormResponseDialog';
import '../../styles/gestao.css';
import '../../styles/patientForms.css';
import '../../styles/interviews.css';

// ============================================================
// Histórico único de um paciente: escalas, entrevistas e anamnese em
// casa na mesma lista, por mês, com "Ver respostas" direto. Abrir uma
// resposta a marca como vista (para esta pessoa); o "Vi o alerta" de
// risco continua separado, na aba Escalas e no topo da tela.
// ============================================================

const FILTERS = [
  { id: '', label: 'Tudo' },
  { id: 'scale', label: 'Escalas' },
  { id: 'interview', label: 'Entrevistas' },
  { id: 'anamnese', label: 'Anamnese em casa' },
];

const SOURCES = ['as escalas', 'os envios de escala', 'as entrevistas', 'as anamneses em casa'];

function itemTitle(item) {
  if (item.kind === 'scale') return getInstrument(item.refId)?.shortName || item.refId;
  if (item.kind === 'interview') return getInterview(item.refId)?.shortName || item.source.title;
  return getHomeAnamnese(item.refId)?.name || item.source.title;
}

function itemLine(item) {
  const date = formatInstrumentDate(item.at);
  if (item.state === 'waiting') {
    return item.kind === 'interview'
      ? `Link para ${item.source.recipientLabel}, enviado em ${date}`
      : `Enviada para casa em ${date}`;
  }
  if (item.kind === 'interview') return `${date} · ${respondentLine(item.source)}`;
  return `${date} · ${item.home ? 'respondida em casa' : `no consultório, por ${item.source.appliedByName}`}`;
}

function scaleResult(application) {
  const instrument = getInstrument(application.instrumentId, application.instrumentVersion);
  if (!instrument) return '';
  const views = scoreViews(instrument);
  const shown = instrument.scoring?.method === 'subscale_means' ? views.slice(0, 1) : views;
  return shown.map(view => {
    const { score, bandLabel } = view.read(application.result);
    return [shown.length > 1 ? view.label : '', formatScore(score), bandLabel].filter(Boolean).join(' ');
  }).join(' · ');
}

function asAssignment(request) {
  return {
    id: request.id,
    form_title: request.title,
    form_questions: request.questions,
    created_at: request.sentAt,
    submitted_at: request.submittedAt,
    due_date: request.dueDate,
    status: request.status,
  };
}

export function PatientResponseHistory({ patient, discipline, profile, initialOpen = null, newKeys, onSeen, onGoTo }) {
  const [state, setState] = useState({ loading: true, history: [], failed: [] });
  const [filter, setFilter] = useState('');
  const [opened, setOpened] = useState(null);
  const [markError, setMarkError] = useState('');
  const [reloadToken, setReloadToken] = useState(0);
  const patientId = patient.id;

  function open(item) {
    setOpened(item);
    if (item.state !== 'answered' || !newKeys?.has(`${item.kind}:${item.id}`)) return;
    markClinicalResponseSeen(item.kind, item.id)
      .then(() => { setMarkError(''); onSeen?.(); })
      .catch(err => setMarkError(err.message));
  }

  useEffect(() => {
    let cancelled = false;
    const args = { patientId, discipline };
    Promise.allSettled([
      listInstrumentApplications(args),
      listInstrumentRequests(args),
      listPatientInterviews(args),
      listHomeAnamneseRequests(args),
    ]).then(results => {
      if (cancelled) return;
      const [applications, requests, interviews, anamneses] = results.map(r => (r.status === 'fulfilled' ? r.value : []));
      const history = buildResponseHistory({ applications, requests, interviews, anamneses });
      const failed = results
        .map((result, index) => (result.status === 'rejected' ? { what: SOURCES[index], message: result.reason?.message } : null))
        .filter(Boolean);
      setState({ loading: false, history, failed });
      // Veio do aviso "chegou": já abre a resposta.
      const wanted = initialOpen && history.find(item => item.kind === initialOpen.kind && item.id === initialOpen.id);
      if (wanted && reloadToken === 0) open(wanted);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientId, discipline, reloadToken]);

  function closeAndReload() {
    setOpened(null);
    setReloadToken(token => token + 1);
  }

  if (state.loading) return <p className="small" role="status">Carregando o histórico…</p>;

  const shown = state.history.filter(item => !filter || item.kind === filter);
  const instrument = opened?.kind === 'scale' ? getInstrument(opened.source.instrumentId, opened.source.instrumentVersion) : null;

  return (
    <div className="scales-history">
      {state.failed.length > 0 && (
        <div className="alert" role="alert">
          Não deu para carregar {state.failed.map(item => item.what).join(', ')}: o histórico abaixo está incompleto. {state.failed[0].message}
        </div>
      )}
      {markError && <div className="alert" role="alert">{markError}</div>}

      <div className="scales-areas" role="group" aria-label="Filtrar o histórico">
        {FILTERS.map(item => (
          <button key={item.id || 'tudo'} type="button" aria-pressed={filter === item.id} onClick={() => setFilter(item.id)}>
            {item.label} · {state.history.filter(entry => !item.id || entry.kind === item.id).length}
          </button>
        ))}
      </div>

      {shown.length === 0 && (
        <p className="small area-empty">
          {state.failed.length ? 'Nada para mostrar do que foi carregado.' : 'Nada enviado nem respondido ainda. Use as abas acima para aplicar ou enviar.'}
        </p>
      )}

      {groupHistoryByMonth(shown).map(group => (
        <section key={group.label} className="scales-history-month">
          <h4>{group.label}</h4>
          <ul>
            {group.items.map(item => {
              const fresh = newKeys?.has(`${item.kind}:${item.id}`);
              const risk = item.kind === 'scale' && item.state === 'answered' && item.source.hasRisk && !item.source.riskAcknowledgedAt;
              return (
                <li key={`${item.kind}:${item.id}`} className={item.state === 'voided' ? 'is-voided' : ''}>
                  <div className="scales-history-text">
                    <p>
                      <b>{itemTitle(item)}</b>
                      <span className="scales-tag is-gray">{RESPONSE_KIND_LABELS[item.kind]}</span>
                      {fresh && <span className="scales-tag">Nova</span>}
                      {risk && <span className="scales-tag is-risk">Alerta de risco</span>}
                      {item.state === 'waiting' && <span className="scales-tag is-wait">Esperando resposta</span>}
                      {item.state === 'voided' && <span className="scales-tag is-gray">Anulada</span>}
                    </p>
                    <span className="small">{itemLine(item)}</span>
                    {item.kind === 'scale' && item.state !== 'waiting' && <span className="scales-history-score">{scaleResult(item.source)}</span>}
                  </div>
                  {item.state === 'waiting' ? (
                    <button type="button" className="quiet-button" onClick={() => onGoTo(item.kind)}>
                      Gerenciar envio
                    </button>
                  ) : (
                    <button type="button" className={fresh ? 'primary-button' : 'quiet-button'} onClick={() => open(item)}>
                      Ver respostas
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {instrument && (
        <InstrumentApplicationDialog
          application={opened.source}
          instrument={instrument}
          canVoid={Boolean(profile?.id) && opened.source.appliedById === profile.id}
          onClose={() => setOpened(null)}
          onVoided={closeAndReload}
        />
      )}
      {opened?.kind === 'interview' && (
        <InterviewResponseDialog
          response={opened.source}
          patient={patient}
          profile={profile}
          canVoid={opened.source.createdById === profile?.id || profile?.role === 'clinic_admin'}
          onClose={() => setOpened(null)}
          onVoided={closeAndReload}
        />
      )}
      {opened?.kind === 'anamnese' && (
        <FormResponseDialog
          assignment={asAssignment(opened.source)}
          answers={opened.source.answers || {}}
          patient={patient}
          profile={profile}
          onClose={() => setOpened(null)}
        />
      )}
    </div>
  );
}

export default PatientResponseHistory;
