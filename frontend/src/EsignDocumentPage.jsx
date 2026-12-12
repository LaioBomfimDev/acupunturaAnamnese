import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { clinicAccentStyle } from './utils/appointmentConfirmation';
import {
  EsignPortalError,
  checkEsignSigner,
  downloadSignedEsign,
  newEsignIdempotencyKey,
  openEsignDocument,
  readEsignTokenFromHash,
  refuseEsignDocument,
  sendEsignDoubt,
  signEsignDocument,
} from './services/esignPortalService';
import {
  ESIGN_DOUBT_MAX,
  ESIGN_METHOD_TEXT,
  ESIGN_STEPS,
  esignIdentityOutcome,
  esignInvalidInputText,
  esignPortalView,
  esignPortalViewText,
  esignStepForField,
  esignStepProblem,
  formatEsignMoment,
  signatureProblem,
} from './utils/esignFlow';
import {
  ESIGN_PORTAL_STATE_MESSAGES,
  base64ToBytes,
  esignRelationsFor,
  esignSignerHeading,
  formatAccessCodeInput,
  formatCpfInput,
  formatEsignDate,
} from './utils/esign';
import { downloadEsignFile, safeEsignFileName } from './utils/esignDownload';
import { useDismiss } from './hooks/useDismiss';
import { SignaturePad } from './components/esign/SignaturePad';
import {
  IconBuilding,
  IconCheckBold,
  IconLinkOff,
  PublicLoading,
  PublicStateMessage,
} from './components/public/PublicPageParts';
import './styles/tokens.css';
import './styles/esignDocument.css';

// pdf.js só pesa para quem abre um link de assinatura.
const EsignPdfReader = lazy(() => import('./components/esign/EsignPdfReader.jsx'));

// ============================================================
// Documento para assinar — página pública (/documento#token)
//
// Opção B de 11/12/2026 (a administradora escolheu): um passo por tela,
// cinco no total. Montada direto por main.jsx, fora do AuthProvider: quem
// abre o link (o paciente ou o responsável) não tem conta. Toda regra mora
// na Edge Function esign-portal e no banco; aqui só a tela.
//
// Nada daqui vai para o aparelho: o código de acesso, o CPF e o desenho da
// assinatura ficam só na memória desta página e somem ao fechá-la.
// ============================================================

const EMPTY_VALUES = { code: '', cpf: '', name: '', relation: '', agreeRead: false, agreeMeans: false };

function networkText(error) {
  if (error instanceof EsignPortalError) {
    if (error.retryAfterSeconds) {
      const minutes = Math.max(1, Math.ceil(error.retryAfterSeconds / 60));
      return `Muitas tentativas em pouco tempo. Tente de novo em ${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}.`;
    }
    return error.message;
  }
  return 'Sem conexão com a clínica agora. Confira a internet e tente de novo.';
}

function ClinicLine({ name }) {
  if (!name) return null;
  return <p className="esg-clinic"><IconBuilding size={14} />{name}</p>;
}

function Field({ label, hint, children }) {
  return (
    <label className="esg-field">
      <span className="esg-field-label">{label}</span>
      {hint && <small className="esg-field-hint">{hint}</small>}
      {children}
    </label>
  );
}

// Janela de baixo (celular) / central (computador): dúvida e recusa.
function Sheet({ title, onClose, busy = false, children }) {
  const dismiss = useDismiss({ onClose, busy });
  return (
    <div className="esg-sheet-overlay" {...dismiss.backdropProps}>
      <div className="esg-sheet" role="dialog" aria-modal="true" aria-label={title} {...dismiss.panelProps}>
        <div className="esg-sheet-head">
          <h2>{title}</h2>
          <button type="button" className="esg-x" aria-label="Fechar" onClick={onClose} disabled={busy}>×</button>
        </div>
        <div className="esg-sheet-body">{children}</div>
      </div>
    </div>
  );
}

function DoubtSheet({ token, onClose }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ tone: '', text: '' });

  async function send() {
    if (!text.trim()) {
      setMessage({ tone: 'err', text: 'Escreva a sua dúvida para poder enviar.' });
      return;
    }
    setBusy(true);
    try {
      const result = await sendEsignDoubt({ token, reason: text.trim() });
      if (result?.status === 'ok') {
        setText('');
        setMessage({ tone: 'ok', text: 'Dúvida enviada. A clínica vai ler e entrar em contato.' });
      } else if (result?.status === 'too_many') {
        setMessage({ tone: 'err', text: 'Você já mandou 3 dúvidas sobre este documento. Fale com a clínica.' });
      } else {
        setMessage({ tone: 'err', text: ESIGN_PORTAL_STATE_MESSAGES[result?.status] || 'Não foi possível enviar agora. Tente de novo.' });
      }
    } catch (error) {
      setMessage({ tone: 'err', text: networkText(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Tenho uma dúvida" onClose={onClose} busy={busy}>
      <Field label="Escreva a sua dúvida" hint="A clínica vai ler. Você pode mandar até 3 dúvidas por documento.">
        <textarea
          className="esg-input esg-textarea"
          maxLength={ESIGN_DOUBT_MAX}
          value={text}
          onChange={event => { setText(event.target.value); setMessage({ tone: '', text: '' }); }}
        />
      </Field>
      {message.text && <div className={message.tone === 'ok' ? 'esg-ok' : 'esg-err'} role="status">{message.text}</div>}
      <button type="button" className="esg-btn esg-btn--main esg-btn--block" onClick={send} disabled={busy}>
        {busy ? 'Enviando…' : 'Enviar dúvida'}
      </button>
    </Sheet>
  );
}

function RefuseSheet({ token, onClose, onRefused, onLocked, onState }) {
  const [code, setCode] = useState('');
  const [cpf, setCpf] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function send() {
    const problem = esignStepProblem('who', { code, cpf });
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await refuseEsignDocument({ token, code, cpf, reason: reason.trim() });
      if (result?.status === 'ok') {
        onRefused();
        return;
      }
      const outcome = esignIdentityOutcome(result);
      if (outcome.kind === 'locked') onLocked();
      else if (outcome.kind === 'state') onState(outcome.text);
      else setError(outcome.text);
    } catch (err) {
      setError(networkText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Não concordo com o documento" onClose={onClose} busy={busy}>
      <p className="esg-note">Isso fecha este pedido. Se mudar de ideia, fale com a clínica. Para registrar, confirme quem você é.</p>
      <Field label="Código de acesso" hint="O mesmo da Área do Paciente: a clínica mandou junto com o link.">
        <input className="esg-input esg-input--code" value={code} autoComplete="off" autoCapitalize="characters" maxLength={7} placeholder="ABC-234" onChange={event => { setCode(formatAccessCodeInput(event.target.value)); setError(''); }} />
      </Field>
      <Field label="CPF de quem assina">
        <input className="esg-input" value={cpf} inputMode="numeric" autoComplete="off" maxLength={14} placeholder="000.000.000-00" onChange={event => { setCpf(formatCpfInput(event.target.value)); setError(''); }} />
      </Field>
      <Field label="Motivo (se quiser contar)">
        <textarea className="esg-input esg-textarea" maxLength={ESIGN_DOUBT_MAX} value={reason} onChange={event => setReason(event.target.value)} />
      </Field>
      {error && <div className="esg-err" role="alert">{error}</div>}
      <button type="button" className="esg-btn esg-btn--danger esg-btn--block" onClick={send} disabled={busy}>
        {busy ? 'Registrando…' : 'Registrar que não concordo'}
      </button>
    </Sheet>
  );
}

function MethodDetails() {
  return (
    <details className="esg-details">
      <summary>Como esta assinatura funciona</summary>
      <ul>{ESIGN_METHOD_TEXT.map(line => <li key={line}>{line}</li>)}</ul>
    </details>
  );
}

// Baixar o PDF assinado de novo (link já assinado): pede o código e o CPF.
function SignedDownload({ token, clinicName, title, signedAt, heading }) {
  const [code, setCode] = useState('');
  const [cpf, setCpf] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [locked, setLocked] = useState(false);

  async function download() {
    const problem = esignStepProblem('who', { code, cpf });
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await downloadSignedEsign({ token, code, cpf });
      if (result?.status === 'ok' && result.pdf_base64) {
        downloadEsignFile(base64ToBytes(result.pdf_base64), safeEsignFileName(result.file_name || 'documento-assinado.pdf'), 'application/pdf');
      } else if (result?.status === 'not_signed') {
        setError('O PDF assinado ainda está sendo preparado. Tente de novo em alguns minutos.');
      } else {
        const outcome = esignIdentityOutcome(result);
        if (outcome.kind === 'locked') setLocked(true);
        else setError(outcome.text);
      }
    } catch (err) {
      setError(networkText(err));
    } finally {
      setBusy(false);
    }
  }

  if (locked) {
    return (
      <PublicStateMessage tone="neutral" icon={<IconLinkOff />} title="Acesso bloqueado">
        {ESIGN_PORTAL_STATE_MESSAGES.locked}
      </PublicStateMessage>
    );
  }
  return (
    <>
      <ClinicLine name={clinicName} />
      <PublicStateMessage tone="success" icon={<IconCheckBold />} title="Documento já assinado">
        {heading ? `${heading}. ` : ''}{title ? `${title}. ` : ''}
        {signedAt ? `Assinado em ${formatEsignMoment(signedAt)}.` : ESIGN_PORTAL_STATE_MESSAGES.signed}
      </PublicStateMessage>
      <div className="esg-block">
        <p className="esg-note">Para baixar o PDF assinado, confirme quem você é.</p>
        <Field label="Código de acesso">
          <input className="esg-input esg-input--code" value={code} autoComplete="off" autoCapitalize="characters" maxLength={7} placeholder="ABC-234" onChange={event => { setCode(formatAccessCodeInput(event.target.value)); setError(''); }} />
        </Field>
        <Field label="CPF de quem assinou">
          <input className="esg-input" value={cpf} inputMode="numeric" autoComplete="off" maxLength={14} placeholder="000.000.000-00" onChange={event => { setCpf(formatCpfInput(event.target.value)); setError(''); }} />
        </Field>
        {error && <div className="esg-err" role="alert">{error}</div>}
        <button type="button" className="esg-btn esg-btn--main esg-btn--block" onClick={download} disabled={busy}>
          {busy ? 'Conferindo…' : 'Baixar PDF assinado'}
        </button>
      </div>
    </>
  );
}

function readTokenNow() {
  try {
    return readEsignTokenFromHash(window.location.hash);
  } catch {
    return '';
  }
}

/**
 * Quem tem dois filhos recebe dois links e pode colar o segundo na MESMA aba:
 * só o "#" muda, o navegador não recarrega e a página ficaria mostrando o
 * documento do primeiro. Por isso o token é seguido (hashchange) e cada link
 * monta a página do zero, com a própria chave de assinatura e sem nada
 * herdado do anterior.
 */
export function EsignDocumentPage() {
  const [token, setToken] = useState(readTokenNow);
  useEffect(() => {
    const onChange = () => setToken(readTokenNow());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return <EsignDocumentView key={token || 'sem-link'} token={token} />;
}

function EsignDocumentView({ token }) {
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState(token ? 'loading' : 'invalid');
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState('');

  const [stepIndex, setStepIndex] = useState(0);
  const [values, setValues] = useState(EMPTY_VALUES);
  const [documentReady, setDocumentReady] = useState(false);
  const [signature, setSignature] = useState({ strokes: [], hasInk: false });
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [sheet, setSheet] = useState('');
  const padRef = useRef(null);
  const idempotencyKey = useRef(newEsignIdempotencyKey());
  const topRef = useRef(null);

  useEffect(() => {
    document.title = 'Documento para assinar';
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  useEffect(() => {
    if (!token) return undefined;
    let cancelled = false;
    openEsignDocument(token)
      .then(result => {
        if (cancelled) return;
        setInfo(result);
        setPhase('ready');
      })
      .catch(error => {
        if (cancelled) return;
        setLoadError(networkText(error));
        setPhase('error');
      });
    return () => { cancelled = true; };
  }, [token, attempt]);

  const role = info?.signer_role === 'guardian' ? 'guardian' : 'patient';
  // O próprio paciente só tem um vínculo possível: não precisa escolher.
  const merged = {
    ...values,
    role,
    relation: role === 'patient' ? 'proprio_paciente' : values.relation,
    documentReady,
    hasInk: signature.hasInk,
  };
  const step = ESIGN_STEPS[stepIndex];

  function patch(change) {
    setValues(current => ({ ...current, ...change }));
    setProblem('');
  }

  function goTo(index) {
    setStepIndex(index);
    setProblem('');
    topRef.current?.scrollIntoView?.({ block: 'start' });
  }

  function showIdentityFailure(result) {
    const out = esignIdentityOutcome(result);
    if (out.kind === 'locked') {
      setOutcome({ kind: 'locked' });
    } else if (out.kind === 'state') {
      setOutcome({ kind: 'state', text: out.text });
    } else {
      goTo(ESIGN_STEPS.findIndex(item => item.id === 'who'));
      setProblem(out.text);
    }
  }

  async function next() {
    const issue = esignStepProblem(step.id, merged);
    if (issue) {
      setProblem(issue);
      return;
    }
    setProblem('');
    if (step.id === 'who') {
      setBusy(true);
      try {
        const result = await checkEsignSigner({ token, code: values.code, cpf: values.cpf });
        if (result?.status === 'ok') goTo(stepIndex + 1);
        else showIdentityFailure(result);
      } catch (error) {
        setProblem(networkText(error));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (step.id === 'sign') {
      await sign();
      return;
    }
    goTo(stepIndex + 1);
  }

  async function sign() {
    const png = padRef.current?.exportPng();
    const imageProblem = png ? signatureProblem(png.dataUrl, png.width, png.height) : 'Desenhe a assinatura no quadro.';
    if (imageProblem) {
      setProblem(imageProblem);
      return;
    }
    setBusy(true);
    try {
      const result = await signEsignDocument({
        token,
        code: values.code,
        cpf: values.cpf,
        name: values.name.replace(/\s+/g, ' ').trim(),
        relation: merged.relation,
        agreeRead: values.agreeRead,
        agreeMeans: values.agreeMeans,
        signature: png.dataUrl,
        idempotencyKey: idempotencyKey.current,
      });
      if (result?.status === 'ok') {
        setOutcome({ kind: 'done', signedAt: result.signed_at, final: result.final || null, finalPending: Boolean(result.final_pending) });
      } else if (result?.status === 'invalid_input') {
        goTo(ESIGN_STEPS.findIndex(item => item.id === esignStepForField(result.field)));
        setProblem(esignInvalidInputText(result.field));
      } else if (result?.status === 'already_signed') {
        setInfo(current => ({ ...current, status: 'signed' }));
        setOutcome(null);
      } else {
        showIdentityFailure(result);
      }
    } catch (error) {
      setProblem(`${networkText(error)} Sua assinatura ainda não foi enviada: toque em "Assinar documento" de novo.`);
    } finally {
      setBusy(false);
    }
  }

  async function downloadAfterSign() {
    if (outcome?.final?.pdf_base64) {
      downloadEsignFile(base64ToBytes(outcome.final.pdf_base64), safeEsignFileName(outcome.final.file_name || 'documento-assinado.pdf'), 'application/pdf');
      return;
    }
    setBusy(true);
    try {
      const result = await downloadSignedEsign({ token, code: values.code, cpf: values.cpf });
      if (result?.status === 'ok' && result.pdf_base64) {
        setOutcome(current => ({ ...current, final: result, finalPending: false }));
        downloadEsignFile(base64ToBytes(result.pdf_base64), safeEsignFileName(result.file_name || 'documento-assinado.pdf'), 'application/pdf');
      } else {
        setProblem('O PDF assinado ainda está sendo preparado. Tente de novo em alguns minutos.');
      }
    } catch (error) {
      setProblem(networkText(error));
    } finally {
      setBusy(false);
    }
  }

  const clinicName = info?.clinic_name || '';
  const accent = clinicAccentStyle(info?.clinic_color) || undefined;
  const view = info ? esignPortalView(info) : 'invalid';

  let body;
  if (phase === 'invalid') {
    body = (
      <PublicStateMessage tone="neutral" icon={<IconLinkOff />} title="Não foi possível abrir">
        {ESIGN_PORTAL_STATE_MESSAGES.not_found}
      </PublicStateMessage>
    );
  } else if (phase === 'loading') {
    body = <PublicLoading>Abrindo o documento…</PublicLoading>;
  } else if (phase === 'error') {
    body = (
      <>
        <PublicStateMessage tone="neutral" icon={<IconLinkOff />} title="Não foi possível abrir">{loadError}</PublicStateMessage>
        <button type="button" className="esg-btn esg-btn--main esg-btn--block" onClick={() => { setPhase('loading'); setAttempt(count => count + 1); }}>Tentar de novo</button>
      </>
    );
  } else if (outcome?.kind === 'done') {
    body = (
      <>
        <ClinicLine name={clinicName} />
        <PublicStateMessage tone="success" icon={<IconCheckBold />} title="Assinatura registrada">
          {values.name.trim() ? `Obrigado, ${values.name.trim().split(' ')[0]}. ` : ''}
          Sua assinatura neste documento foi registrada em {formatEsignMoment(outcome.signedAt)}.
        </PublicStateMessage>
        <div className="esg-block">
          {outcome.finalPending && (
            <p className="esg-note">O PDF assinado ainda está sendo preparado. Toque no botão em alguns instantes.</p>
          )}
          {problem && <div className="esg-err" role="alert">{problem}</div>}
          <button type="button" className="esg-btn esg-btn--main esg-btn--block" onClick={downloadAfterSign} disabled={busy}>
            {busy ? 'Preparando…' : outcome.finalPending ? 'Tentar baixar o PDF assinado' : 'Baixar PDF assinado'}
          </button>
          <p className="esg-note">Guarde este arquivo. Para baixar de novo depois, abra este link e informe o código de acesso e o CPF.</p>
        </div>
        <MethodDetails />
      </>
    );
  } else if (outcome?.kind === 'locked') {
    body = (
      <>
        <ClinicLine name={clinicName} />
        <PublicStateMessage tone="neutral" icon={<IconLinkOff />} title="Acesso bloqueado">{ESIGN_PORTAL_STATE_MESSAGES.locked}</PublicStateMessage>
      </>
    );
  } else if (outcome?.kind === 'refused') {
    body = (
      <>
        <ClinicLine name={clinicName} />
        <PublicStateMessage tone="neutral" icon={<IconLinkOff />} title="Documento recusado">{ESIGN_PORTAL_STATE_MESSAGES.refused}</PublicStateMessage>
      </>
    );
  } else if (outcome?.kind === 'state') {
    body = (
      <>
        <ClinicLine name={clinicName} />
        <PublicStateMessage tone="neutral" icon={<IconLinkOff />} title="Não foi possível continuar">{outcome.text}</PublicStateMessage>
      </>
    );
  } else if (view === 'signed') {
    body = (
      <SignedDownload
        token={token}
        clinicName={clinicName}
        title={info.title}
        signedAt={info.signed_at}
        heading={esignSignerHeading(role, info.patient_first_name)}
      />
    );
  } else if (view !== 'steps') {
    body = (
      <>
        <ClinicLine name={clinicName} />
        <PublicStateMessage tone="neutral" icon={<IconLinkOff />} title="Não foi possível abrir">{esignPortalViewText(info)}</PublicStateMessage>
      </>
    );
  } else {
    const relations = esignRelationsFor('guardian');
    body = (
      <>
        <div>
          <ClinicLine name={clinicName} />
          <div className="esg-progress-label">
            <span>Passo {stepIndex + 1} de {ESIGN_STEPS.length}</span>
            <span>{step.label}</span>
          </div>
          <div className="esg-progress" aria-hidden="true">
            {ESIGN_STEPS.map((item, index) => <i key={item.id} className={index <= stepIndex ? 'on' : ''} />)}
          </div>
        </div>

        {step.id === 'read' && (
          <section className="esg-card esg-card--band">
            <h1>{esignSignerHeading(role, info.patient_first_name)}</h1>
            <p className="esg-doc-title">{info.title}</p>
            <ul className="esg-meta">
              <li>Versão <b>{info.version_label}</b></li>
              {info.effective_from && <li>Vale a partir de <b>{formatEsignDate(info.effective_from)}</b></li>}
              {info.due_at && <li>Prazo sugerido: até <b>{formatEsignDate(info.due_at)}</b></li>}
            </ul>
            {info.description && <p className="esg-note">{info.description}</p>}
            <Suspense fallback={<p className="esg-note" role="status">Abrindo o documento…</p>}>
              <EsignPdfReader token={token} onReady={() => setDocumentReady(true)} />
            </Suspense>
            <p className="esg-note">Role as páginas até o fim. Quando terminar, toque em continuar.</p>
          </section>
        )}

        {step.id === 'who' && (
          <section className="esg-card esg-card--band">
            <h2>Quem assina</h2>
            <p className="esg-note">Para a sua segurança, a clínica confere o código de acesso e o CPF com o cadastro.</p>
            <Field label="Código de acesso" hint="O mesmo da Área do Paciente: a clínica mandou junto com o link.">
              <input className="esg-input esg-input--code" value={values.code} autoComplete="off" autoCapitalize="characters" maxLength={7} placeholder="ABC-234" onChange={event => patch({ code: formatAccessCodeInput(event.target.value) })} />
            </Field>
            <Field label="CPF de quem assina" hint={role === 'guardian' ? 'Como o documento é do responsável, digite o CPF do responsável.' : 'Digite o seu CPF.'}>
              <input className="esg-input" value={values.cpf} inputMode="numeric" autoComplete="off" maxLength={14} placeholder="000.000.000-00" onChange={event => patch({ cpf: formatCpfInput(event.target.value) })} />
            </Field>
          </section>
        )}

        {step.id === 'data' && (
          <section className="esg-card esg-card--band">
            <h2>Seus dados</h2>
            <Field label="Nome completo de quem assina">
              <input className="esg-input" value={values.name} autoComplete="off" placeholder="Nome e sobrenome" onChange={event => patch({ name: event.target.value })} />
            </Field>
            {role === 'guardian' ? (
              <Field label="Vínculo com o paciente">
                <select className="esg-input" value={values.relation} onChange={event => patch({ relation: event.target.value })}>
                  <option value="">Escolha…</option>
                  {relations.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
              </Field>
            ) : (
              <p className="esg-note">Você assina como o próprio paciente.</p>
            )}
          </section>
        )}

        {step.id === 'agree' && (
          <section className="esg-card esg-card--band">
            <h2>Concordância</h2>
            <p className="esg-note">Leia e marque as duas declarações para poder assinar.</p>
            <label className="esg-check">
              <input type="checkbox" checked={values.agreeRead} onChange={event => patch({ agreeRead: event.target.checked })} />
              <span>{info.declaration_read}</span>
            </label>
            <label className="esg-check">
              <input type="checkbox" checked={values.agreeMeans} onChange={event => patch({ agreeMeans: event.target.checked })} />
              <span>{info.declaration_means}</span>
            </label>
          </section>
        )}

        {step.id === 'sign' && (
          <>
            <section className="esg-card esg-card--band">
              <h2>Sua assinatura</h2>
              <div className={`esg-pad-wrap${signature.hasInk ? ' has-ink' : ''}`}>
                <SignaturePad
                  ref={padRef}
                  initialStrokes={signature.strokes}
                  onChange={next => { setSignature(next); setProblem(''); }}
                />
                <span className="esg-pad-base" aria-hidden="true" />
                <span className="esg-pad-hint" aria-hidden="true">Assine aqui com o dedo</span>
              </div>
              <div className="esg-pad-actions">
                <span>Desenhe a assinatura dentro do quadro.</span>
                <button type="button" className="esg-link" onClick={() => padRef.current?.clear()}>Limpar e refazer</button>
              </div>
            </section>
            <MethodDetails />
          </>
        )}

        {problem && <div className="esg-err" role="alert">{problem}</div>}

        <div className="esg-links">
          <button type="button" className="esg-btn esg-btn--quiet" onClick={() => setSheet('doubt')}>Tenho uma dúvida</button>
          <button type="button" className="esg-btn esg-btn--quiet" onClick={() => setSheet('refuse')}>Não concordo</button>
        </div>

        <div className="esg-sticky">
          {stepIndex > 0 && (
            <button type="button" className="esg-btn" onClick={() => goTo(stepIndex - 1)} disabled={busy}>Voltar</button>
          )}
          <button type="button" className="esg-btn esg-btn--main esg-btn--grow" onClick={next} disabled={busy}>
            {busy
              ? (step.id === 'sign' ? 'Assinando…' : 'Conferindo…')
              : step.id === 'read' ? 'Li o documento, continuar'
                : step.id === 'who' ? 'Conferir e continuar'
                  : step.id === 'sign' ? 'Assinar documento' : 'Continuar'}
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="esg-page" style={accent}>
      <main className="esg-main" aria-busy={phase === 'loading'}>
        <span ref={topRef} />
        {body}
      </main>
      {sheet === 'doubt' && <DoubtSheet token={token} onClose={() => setSheet('')} />}
      {sheet === 'refuse' && (
        <RefuseSheet
          token={token}
          onClose={() => setSheet('')}
          onRefused={() => { setSheet(''); setOutcome({ kind: 'refused' }); }}
          onLocked={() => { setSheet(''); setOutcome({ kind: 'locked' }); }}
          onState={text => { setSheet(''); setOutcome({ kind: 'state', text }); }}
        />
      )}
    </div>
  );
}

export default EsignDocumentPage;
