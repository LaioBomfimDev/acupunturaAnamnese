import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useDismiss } from '../../hooks/useDismiss';
import { DismissPrompt } from '../ui/DismissPrompt';
import { DISCIPLINES } from '../../data/disciplines';
import { listClinicPatients } from '../../services/clinicPatientsService';
import {
  cancelEsignRequest,
  discardEsignDraft,
  dispatchEsign,
  listEsignResponses,
  publishEsignVersion,
  readEsignOriginal,
  releaseEsignRequest,
  renewEsignRequest,
  saveEsignDraft,
  uploadEsignDraftPdf,
} from '../../services/esignService';
import {
  ESIGN_CATEGORIES,
  ESIGN_MAX_DISPATCH,
  ESIGN_SIGNER_MODES,
  ESIGN_SIGNER_ROLES,
  ESIGN_DISPATCH_MODES,
  base64ToBytes,
  esignPdfProblem,
  formatEsignDate,
  formatEsignSize,
  isPdfBytes,
} from '../../utils/esign';
import { downloadEsignFile, safeEsignFileName } from '../../utils/esignDownload';
import {
  esignCancelReasonProblem,
  esignCanSend,
  esignDispatchSummary,
  esignPublishIssues,
  esignTodayIso,
} from '../../utils/esignPanelView';

// ============================================================
// Janelas do painel Documentos e assinaturas (Gestão).
// Toda janela fecha por Esc, clique fora e × (hooks/useDismiss, AGENTS.md §7);
// formulário com algo digitado pergunta antes de descartar. Nada daqui grava
// sozinho: cada botão chama uma função esign_* do banco, que confere tudo de novo.
// ============================================================

export function EspDialog({ title, onClose, busy = false, guardUnsaved = false, wide = false, children }) {
  const titleId = useId();
  const dismiss = useDismiss({ onClose, busy, guardUnsaved });
  return (
    <div className="esp-overlay" {...dismiss.backdropProps}>
      <div
        className={`esp-dialog${wide ? ' esp-dialog--wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        {...dismiss.panelProps}
      >
        <header className="esp-dialog-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="esp-x" aria-label="Fechar" onClick={onClose} disabled={busy}>×</button>
        </header>
        <div className="esp-dialog-body">
          <DismissPrompt dismiss={dismiss} />
          {children}
        </div>
      </div>
    </div>
  );
}

function Field({ label, hint, children }) {
  return (
    <label className="esp-field">
      <span className="esp-field-label">{label}</span>
      {hint && <small className="esp-field-hint">{hint}</small>}
      {children}
    </label>
  );
}

const norm = text => String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// ---------- enviar para assinar ----------

export function SendDialog({ versions, initialVersionId = '', onClose, onDone, onViewRequests }) {
  const sendable = useMemo(() => versions.filter(esignCanSend), [versions]);
  const [versionId, setVersionId] = useState(() => (
    sendable.some(item => item.version_id === initialVersionId) ? initialVersionId : (sendable[0]?.version_id || '')
  ));
  const [mode, setMode] = useState('patients');
  const [signerRole, setSignerRole] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [discipline, setDiscipline] = useState('');
  const [fromVersion, setFromVersion] = useState('');
  const [selected, setSelected] = useState([]);
  const [query, setQuery] = useState('');
  const [patients, setPatients] = useState(null);
  const [patientsError, setPatientsError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (mode !== 'patients' || patients !== null) return undefined;
    let cancelled = false;
    listClinicPatients()
      .then(list => { if (!cancelled) setPatients(Array.isArray(list) ? list : []); })
      .catch(err => { if (!cancelled) setPatientsError(err.message || 'Não foi possível carregar os pacientes.'); });
    return () => { cancelled = true; };
  }, [mode, patients]);

  const matches = useMemo(() => {
    if (!patients) return [];
    const needle = norm(query).trim();
    const taken = new Set(selected.map(item => item.id));
    return patients
      .filter(item => !taken.has(item.id) && (!needle || norm(item.name).includes(needle)))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR'))
      .slice(0, 30);
  }, [patients, query, selected]);

  const olderWithSigners = versions.filter(item => item.version_id !== versionId && (Number(item.counts?.signed) || 0) > 0);
  const guarded = !result && (selected.length > 0 || Boolean(dueOn) || Boolean(query));

  async function send() {
    setError('');
    if (!versionId) return setError('Escolha o documento publicado que será enviado.');
    let scope;
    if (mode === 'patients') {
      if (selected.length === 0) return setError('Escolha pelo menos um paciente.');
      if (selected.length > ESIGN_MAX_DISPATCH) return setError(`Escolha no máximo ${ESIGN_MAX_DISPATCH} pacientes por vez.`);
      scope = { mode, patient_ids: selected.map(item => item.id) };
    } else if (mode === 'discipline') {
      if (!discipline) return setError('Escolha a especialidade.');
      scope = { mode, discipline };
    } else if (mode === 'signed_version') {
      if (!fromVersion) return setError('Escolha a versão anterior.');
      scope = { mode, version_id: fromVersion };
    } else {
      scope = { mode: 'all_active' };
    }
    const options = {};
    if (signerRole) options.signer_role = signerRole;
    if (dueOn) options.due_on = dueOn;
    setBusy(true);
    try {
      const done = await dispatchEsign({ versionId, scope, options });
      setResult(done);
      onDone?.(done);
    } catch (err) {
      setError(err.message || 'Não foi possível criar os pedidos.');
    } finally {
      setBusy(false);
    }
  }

  if (sendable.length === 0) {
    return (
      <EspDialog title="Enviar para assinar" onClose={onClose}>
        <p className="esp-note">Ainda não há documento publicado. Crie o documento, anexe o PDF e publique para poder enviar.</p>
        <div className="esp-actions"><button type="button" className="esp-btn" onClick={onClose}>Fechar</button></div>
      </EspDialog>
    );
  }

  if (result) {
    return (
      <EspDialog title="Pedidos criados" onClose={onClose}>
        <ul className="esp-summary">{esignDispatchSummary(result).map(line => <li key={line}>{line}</li>)}</ul>
        <p className="esp-note">Nada foi enviado ao paciente. Em “Pedidos sem resposta”, copie a mensagem de cada pedido e mande você mesmo pelo WhatsApp.</p>
        <div className="esp-actions"><button type="button" className="esp-btn esp-btn--main" onClick={() => { onViewRequests?.(); onClose(); }}>Ver os pedidos</button></div>
      </EspDialog>
    );
  }

  return (
    <EspDialog title="Enviar para assinar" onClose={onClose} busy={busy} guardUnsaved={guarded}>
      <Field label="Documento">
        <select className="esp-input" value={versionId} onChange={event => setVersionId(event.target.value)}>
          {sendable.map(item => (
            <option key={item.version_id} value={item.version_id}>{item.title} · versão {item.version_label}</option>
          ))}
        </select>
      </Field>
      <Field label="Para quem">
        <select className="esp-input" value={mode} onChange={event => { setMode(event.target.value); setError(''); }}>
          {ESIGN_DISPATCH_MODES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </Field>

      {mode === 'patients' && (
        <div className="esp-picker">
          <Field label="Buscar paciente">
            <input className="esp-input" value={query} placeholder="Digite parte do nome" onChange={event => setQuery(event.target.value)} />
          </Field>
          {selected.length > 0 && (
            <ul className="esp-chips" aria-label="Pacientes escolhidos">
              {selected.map(item => (
                <li key={item.id}>
                  <span>{item.name}</span>
                  <button type="button" aria-label={`Tirar ${item.name}`} onClick={() => setSelected(list => list.filter(entry => entry.id !== item.id))}>×</button>
                </li>
              ))}
            </ul>
          )}
          {patientsError && <div className="esp-err" role="alert">{patientsError}</div>}
          {!patients && !patientsError && <p className="esp-note" role="status">Carregando pacientes…</p>}
          {patients && (
            <ul className="esp-results" aria-label="Pacientes encontrados">
              {matches.length === 0 && <li className="esp-note">{query ? 'Nenhum paciente com esse nome.' : 'Digite o nome para buscar.'}</li>}
              {matches.map(item => (
                <li key={item.id}>
                  <button type="button" onClick={() => { setSelected(list => [...list, { id: item.id, name: item.name }]); setQuery(''); }}>
                    {item.name}{item.suspended_at ? ' · inativo' : ''}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {mode === 'discipline' && (
        <Field label="Especialidade" hint="Pacientes com matrícula ativa nela.">
          <select className="esp-input" value={discipline} onChange={event => setDiscipline(event.target.value)}>
            <option value="">Escolha…</option>
            {DISCIPLINES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </Field>
      )}

      {mode === 'signed_version' && (
        <Field label="Versão anterior" hint="Quem assinou essa versão recebe um pedido da versão escolhida acima.">
          <select className="esp-input" value={fromVersion} onChange={event => setFromVersion(event.target.value)}>
            <option value="">Escolha…</option>
            {olderWithSigners.map(item => (
              <option key={item.version_id} value={item.version_id}>{item.title} · versão {item.version_label} ({item.counts.signed} {Number(item.counts.signed) === 1 ? 'assinatura' : 'assinaturas'})</option>
            ))}
          </select>
        </Field>
      )}

      {mode === 'all_active' && (
        <p className="esp-note">Cria um pedido para cada paciente ativo. Quem já tem pedido valendo deste documento é pulado, nunca duplicado.</p>
      )}

      <div className="esp-row">
        <Field label="Quem assina" hint="Em branco: como o documento define (pela idade).">
          <select className="esp-input" value={signerRole} onChange={event => setSignerRole(event.target.value)}>
            <option value="">Como o documento define</option>
            {ESIGN_SIGNER_ROLES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </Field>
        <Field label="Prazo sugerido" hint="Em branco: o prazo padrão do documento.">
          <input className="esp-input" type="date" min={esignTodayIso()} value={dueOn} onChange={event => setDueOn(event.target.value)} />
        </Field>
      </div>

      <p className="esp-note">Nada é enviado sozinho: o sistema só cria os pedidos. O link vai pelo WhatsApp, mandado por uma pessoa da clínica.</p>
      {error && <div className="esp-err" role="alert">{error}</div>}
      <div className="esp-actions">
        <button type="button" className="esp-btn" onClick={onClose} disabled={busy}>Cancelar</button>
        <button type="button" className="esp-btn esp-btn--main" onClick={send} disabled={busy}>{busy ? 'Criando…' : 'Criar pedidos'}</button>
      </div>
    </EspDialog>
  );
}

// ---------- novo documento / nova versão / editar rascunho ----------

/**
 * `draft`: rascunho que está sendo editado. `baseVersion`: versão publicada
 * da qual nasce uma versão nova (mesmo documento). Nenhum dos dois: documento novo.
 */
export function DocumentDialog({ draft = null, baseVersion = null, onClose, onSaved }) {
  const seed = draft || baseVersion;
  const [fields, setFields] = useState(() => ({
    title: seed?.title || '',
    category: seed?.category || 'politica',
    versionLabel: draft ? (draft.version_label || '') : '',
    effectiveFrom: draft?.effective_from || '',
    signerMode: seed?.signer_mode || 'by_age',
    dueDays: seed?.due_days == null ? '' : String(seed.due_days),
    description: seed?.description || '',
    declarationRead: seed?.declaration_read || '',
    declarationMeans: seed?.declaration_means || '',
  }));
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = useRef({ versionId: draft?.version_id || '', revision: draft?.revision ?? null });
  const fileInput = useRef(null);
  const set = (key, value) => { setFields(old => ({ ...old, [key]: value })); setError(''); };

  async function choose(event) {
    const picked = event.target.files?.[0] || null;
    if (!picked) return setFile(null);
    const problem = esignPdfProblem(picked);
    if (problem) {
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      return setError(problem);
    }
    const head = new Uint8Array(await picked.slice(0, 5).arrayBuffer());
    if (!isPdfBytes(head)) {
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      return setError('Este arquivo não é um PDF.');
    }
    setError('');
    setFile(picked);
  }

  async function save() {
    if (fields.title.trim().length < 3) return setError('Informe o título do documento (de 3 a 120 letras).');
    if (!fields.versionLabel.trim()) return setError('Informe a versão do documento (por exemplo 01/2027).');
    setBusy(true);
    setError('');
    try {
      const saved = await saveEsignDraft({
        versionId: current.current.versionId || undefined,
        documentId: !current.current.versionId && baseVersion ? baseVersion.document_id : undefined,
        expectedRevision: current.current.versionId ? current.current.revision : undefined,
        category: fields.category,
        title: fields.title.trim(),
        versionLabel: fields.versionLabel.trim(),
        description: fields.description.trim(),
        signerMode: fields.signerMode,
        effectiveFrom: fields.effectiveFrom || null,
        dueDays: fields.dueDays === '' ? null : Number(fields.dueDays),
        declarationRead: fields.declarationRead.trim(),
        declarationMeans: fields.declarationMeans.trim(),
      });
      // Daqui em diante é o MESMO rascunho: um novo salvar nunca cria outro.
      current.current = { versionId: saved.version_id, revision: saved.revision };
      if (file) {
        try {
          const uploaded = await uploadEsignDraftPdf({ versionId: saved.version_id, file, expectedRevision: saved.revision });
          current.current = { versionId: saved.version_id, revision: uploaded.revision };
        } catch (err) {
          setError(`O rascunho foi salvo, mas o PDF não foi enviado: ${err.message}`);
          onSaved?.();
          return;
        }
      }
      onSaved?.();
      onClose();
    } catch (err) {
      setError(err.message || 'Não foi possível salvar o rascunho.');
    } finally {
      setBusy(false);
    }
  }

  const title = draft ? 'Editar rascunho' : baseVersion ? 'Nova versão do documento' : 'Novo documento';
  return (
    <EspDialog title={title} onClose={onClose} busy={busy} guardUnsaved wide>
      <Field label="Título do documento">
        <input className="esp-input" value={fields.title} maxLength={120} placeholder="Ex.: Termo de ciência da política de agendamentos" onChange={event => set('title', event.target.value)} />
      </Field>
      <div className="esp-row">
        <Field label="Categoria">
          <select className="esp-input" value={fields.category} onChange={event => set('category', event.target.value)}>
            {ESIGN_CATEGORIES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </Field>
        <Field label="Versão" hint="Por exemplo 01/2027.">
          <input className="esp-input" value={fields.versionLabel} maxLength={30} onChange={event => set('versionLabel', event.target.value)} />
        </Field>
      </div>
      <div className="esp-row">
        <Field label="Vale a partir de">
          <input className="esp-input" type="date" value={fields.effectiveFrom || ''} onChange={event => set('effectiveFrom', event.target.value)} />
        </Field>
        <Field label="Prazo sugerido (dias)" hint="De 1 a 365. Em branco: sem prazo.">
          <input className="esp-input" type="number" min="1" max="365" inputMode="numeric" value={fields.dueDays} onChange={event => set('dueDays', event.target.value)} />
        </Field>
      </div>
      <Field label="Quem assina">
        <select className="esp-input" value={fields.signerMode} onChange={event => set('signerMode', event.target.value)}>
          {ESIGN_SIGNER_MODES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </Field>
      <Field label="Descrição (aparece na página do paciente)">
        <textarea className="esp-input esp-textarea" value={fields.description} maxLength={600} onChange={event => set('description', event.target.value)} />
      </Field>
      <Field label="Declaração de leitura" hint="Em branco: vale o texto padrão da clínica, que você confere antes de publicar.">
        <textarea className="esp-input esp-textarea" value={fields.declarationRead} maxLength={600} onChange={event => set('declarationRead', event.target.value)} />
      </Field>
      <Field label="Declaração do meio eletrônico" hint="Em branco: vale o texto padrão.">
        <textarea className="esp-input esp-textarea" value={fields.declarationMeans} maxLength={600} onChange={event => set('declarationMeans', event.target.value)} />
      </Field>
      <Field label="PDF do documento" hint={draft?.has_pdf ? `Atual: ${draft.original_name} (${formatEsignSize(draft.original_size)}). Escolha outro arquivo só para trocar.` : 'Até 5 MB. O PDF não muda depois de publicado.'}>
        <input ref={fileInput} className="esp-input" type="file" accept="application/pdf,.pdf" onChange={choose} />
      </Field>
      {error && <div className="esp-err" role="alert">{error}</div>}
      <div className="esp-actions">
        <button type="button" className="esp-btn" onClick={onClose} disabled={busy}>Cancelar</button>
        <button type="button" className="esp-btn esp-btn--main" onClick={save} disabled={busy}>{busy ? 'Salvando…' : 'Salvar rascunho'}</button>
      </div>
    </EspDialog>
  );
}

// ---------- publicar ----------

export function PublishDialog({ version, onClose, onPublished }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const issues = esignPublishIssues(version);

  async function openPdf() {
    setError('');
    try {
      const file = await readEsignOriginal(version.version_id);
      downloadEsignFile(base64ToBytes(file.pdf_base64), safeEsignFileName(file.file_name || version.original_name), 'application/pdf');
    } catch (err) {
      setError(err.message || 'Não foi possível abrir o PDF.');
    }
  }

  async function publish() {
    setBusy(true);
    setError('');
    try {
      const result = await publishEsignVersion({ versionId: version.version_id, expectedRevision: version.revision });
      setDone(result);
      onPublished?.(result);
    } catch (err) {
      setError(err.message || 'Não foi possível publicar a versão.');
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    const closed = Number(done.requests_closed) || 0;
    return (
      <EspDialog title="Versão publicada" onClose={onClose}>
        <p>“{version.title}”, versão {version.version_label}, foi publicada e não muda mais.</p>
        <p className="esp-note">Código SHA-256 do PDF (guarde para conferir o arquivo depois):</p>
        <code className="esp-hash">{done.sha256}</code>
        {closed > 0 && (
          <p className="esp-note">{closed} {closed === 1 ? 'pedido da versão anterior foi encerrado' : 'pedidos da versão anterior foram encerrados'} (substituídos por esta versão).</p>
        )}
        <div className="esp-actions"><button type="button" className="esp-btn esp-btn--main" onClick={onClose}>Fechar</button></div>
      </EspDialog>
    );
  }

  return (
    <EspDialog title="Revisar e publicar" onClose={onClose} busy={busy}>
      <dl className="esp-facts">
        <dt>Documento</dt><dd>{version.title}</dd>
        <dt>Versão</dt><dd>{version.version_label}</dd>
        <dt>Vale a partir de</dt><dd>{version.effective_from ? formatEsignDate(version.effective_from) : '—'}</dd>
        <dt>PDF</dt><dd>{version.has_pdf ? `${version.original_name} (${formatEsignSize(version.original_size)})` : 'não anexado'}</dd>
      </dl>
      {version.has_pdf && <button type="button" className="esp-link" onClick={openPdf}>Abrir o PDF para conferir</button>}
      <p className="esp-note"><b>Declaração de leitura:</b> {version.declaration_read}</p>
      <p className="esp-note"><b>Declaração do meio eletrônico:</b> {version.declaration_means}</p>
      {issues.length > 0 && <div className="esp-err" role="alert">{issues.join(' ')}</div>}
      <div className="esp-warn">
        Depois de publicada, a versão não muda mais, nem o PDF. Para corrigir, crie uma nova versão. Publicar uma versão nova encerra os pedidos abertos da anterior.
      </div>
      <Field label="Para confirmar, digite publicar">
        <input className="esp-input" value={typed} autoComplete="off" onChange={event => setTyped(event.target.value)} />
      </Field>
      {error && <div className="esp-err" role="alert">{error}</div>}
      <div className="esp-actions">
        <button type="button" className="esp-btn" onClick={onClose} disabled={busy}>Voltar</button>
        <button type="button" className="esp-btn esp-btn--main" onClick={publish} disabled={busy || issues.length > 0 || typed.trim().toLowerCase() !== 'publicar'}>
          {busy ? 'Publicando…' : 'Publicar'}
        </button>
      </div>
    </EspDialog>
  );
}

// ---------- descartar rascunho ----------

export function DiscardDialog({ version, onClose, onDone }) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function discard() {
    setBusy(true);
    setError('');
    try {
      await discardEsignDraft(version.version_id);
      onDone?.();
      onClose();
    } catch (err) {
      setError(err.message || 'Não foi possível descartar o rascunho.');
      setBusy(false);
    }
  }

  return (
    <EspDialog title="Descartar rascunho" onClose={onClose} busy={busy}>
      <p>O rascunho “{version.title}”, versão {version.version_label}, e o PDF anexado serão apagados. Não dá para desfazer.</p>
      <Field label="Para confirmar, digite excluir">
        <input className="esp-input" value={typed} autoComplete="off" onChange={event => setTyped(event.target.value)} />
      </Field>
      {error && <div className="esp-err" role="alert">{error}</div>}
      <div className="esp-actions">
        <button type="button" className="esp-btn" onClick={onClose} disabled={busy}>Voltar</button>
        <button type="button" className="esp-btn esp-btn--danger" onClick={discard} disabled={busy || typed.trim().toLowerCase() !== 'excluir'}>
          {busy ? 'Descartando…' : 'Descartar rascunho'}
        </button>
      </div>
    </EspDialog>
  );
}

// ---------- ações sobre um pedido ----------

export function CancelRequestDialog({ row, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function cancel() {
    const problem = esignCancelReasonProblem(reason);
    if (problem) return setError(problem);
    setBusy(true);
    setError('');
    try {
      await cancelEsignRequest({ requestId: row.request_id, reason: reason.trim() });
      onDone?.();
      onClose();
    } catch (err) {
      setError(err.message || 'Não foi possível cancelar o pedido.');
      setBusy(false);
    }
  }

  return (
    <EspDialog title="Cancelar pedido" onClose={onClose} busy={busy} guardUnsaved>
      <p>O pedido de {row.patient_name} para “{row.title}” será encerrado e o link deixa de abrir. O motivo fica na trilha.</p>
      <Field label="Motivo do cancelamento">
        <textarea className="esp-input esp-textarea" maxLength={200} value={reason} onChange={event => { setReason(event.target.value); setError(''); }} />
      </Field>
      {error && <div className="esp-err" role="alert">{error}</div>}
      <div className="esp-actions">
        <button type="button" className="esp-btn" onClick={onClose} disabled={busy}>Voltar</button>
        <button type="button" className="esp-btn esp-btn--danger" onClick={cancel} disabled={busy}>{busy ? 'Cancelando…' : 'Cancelar pedido'}</button>
      </div>
    </EspDialog>
  );
}

export function ReleaseRequestDialog({ row, onClose, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function release() {
    setBusy(true);
    setError('');
    try {
      await releaseEsignRequest({ requestId: row.request_id });
      onDone?.();
      onClose();
    } catch (err) {
      setError(err.message || 'Não foi possível liberar o pedido.');
      setBusy(false);
    }
  }

  return (
    <EspDialog title="Liberar pedido" onClose={onClose} busy={busy}>
      <p>O pedido de {row.patient_name} foi bloqueado depois de 5 erros de código ou CPF. Liberar dá mais 5 tentativas no mesmo link.</p>
      <p className="esp-note">Isto não destrava o código de acesso da Área do Paciente: se ele estiver bloqueado, libere em Pacientes → Área do Paciente.</p>
      {error && <div className="esp-err" role="alert">{error}</div>}
      <div className="esp-actions">
        <button type="button" className="esp-btn" onClick={onClose} disabled={busy}>Voltar</button>
        <button type="button" className="esp-btn esp-btn--main" onClick={release} disabled={busy}>{busy ? 'Liberando…' : 'Liberar pedido'}</button>
      </div>
    </EspDialog>
  );
}

export function RenewRequestDialog({ row, onClose, onDone }) {
  const [dueOn, setDueOn] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function renew() {
    setBusy(true);
    setError('');
    try {
      await renewEsignRequest({ requestId: row.request_id, dueOn: dueOn || null });
      onDone?.();
      onClose();
    } catch (err) {
      setError(err.message || 'Não foi possível renovar o pedido.');
      setBusy(false);
    }
  }

  return (
    <EspDialog title="Renovar prazo" onClose={onClose} busy={busy}>
      <p>O pedido de {row.patient_name} ganha prazo novo e um link novo (o anterior deixa de abrir). Depois, copie a mensagem de novo e mande ao paciente.</p>
      <Field label="Novo prazo" hint="Em branco: o prazo padrão do documento.">
        <input className="esp-input" type="date" min={esignTodayIso()} value={dueOn} onChange={event => setDueOn(event.target.value)} />
      </Field>
      {error && <div className="esp-err" role="alert">{error}</div>}
      <div className="esp-actions">
        <button type="button" className="esp-btn" onClick={onClose} disabled={busy}>Voltar</button>
        <button type="button" className="esp-btn esp-btn--main" onClick={renew} disabled={busy}>{busy ? 'Renovando…' : 'Renovar prazo'}</button>
      </div>
    </EspDialog>
  );
}

export function ResendDialog({ row, onClose, onDone }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function resend() {
    setBusy(true);
    setError('');
    try {
      const result = await dispatchEsign({
        versionId: row.version_id,
        scope: { mode: 'patients', patient_ids: [row.patient_id] },
        options: { signer_role: row.signer_role },
      });
      onDone?.(result);
      onClose();
    } catch (err) {
      setError(err.message || 'Não foi possível criar o pedido.');
      setBusy(false);
    }
  }

  return (
    <EspDialog title="Enviar de novo" onClose={onClose} busy={busy}>
      <p>Cria um pedido novo de “{row.title}” para {row.patient_name}, com um link novo. O pedido anterior continua no histórico.</p>
      {error && <div className="esp-err" role="alert">{error}</div>}
      <div className="esp-actions">
        <button type="button" className="esp-btn" onClick={onClose} disabled={busy}>Voltar</button>
        <button type="button" className="esp-btn esp-btn--main" onClick={resend} disabled={busy}>{busy ? 'Criando…' : 'Criar pedido novo'}</button>
      </div>
    </EspDialog>
  );
}

export function ResponsesDialog({ row, onClose }) {
  const [state, setState] = useState({ status: 'loading', items: [], message: '' });

  useEffect(() => {
    let cancelled = false;
    listEsignResponses({ requestId: row.request_id })
      .then(items => { if (!cancelled) setState({ status: 'ok', items, message: '' }); })
      .catch(err => { if (!cancelled) setState({ status: 'error', items: [], message: err.message || 'Não foi possível abrir as respostas.' }); });
    return () => { cancelled = true; };
  }, [row.request_id]);

  return (
    <EspDialog title="Motivo e dúvidas" onClose={onClose}>
      <p className="esp-note">{row.patient_name} · {row.title}</p>
      {state.status === 'loading' && <p className="esp-note" role="status">Abrindo…</p>}
      {state.status === 'error' && <div className="esp-err" role="alert">{state.message}</div>}
      {state.status === 'ok' && state.items.length === 0 && <p className="esp-note">Nenhuma dúvida nem recusa neste pedido.</p>}
      {state.items.map((item, index) => (
        <div key={`${item.created_at}-${index}`} className="esp-response">
          <b>{item.kind === 'refusal' ? 'Não concordou' : 'Dúvida'}</b>
          <span>{formatEsignDate(item.created_at)}</span>
          <p>{item.reason || 'Sem texto escrito.'}</p>
        </div>
      ))}
      <div className="esp-actions"><button type="button" className="esp-btn" onClick={onClose}>Fechar</button></div>
    </EspDialog>
  );
}

// Quando o navegador não deixa copiar sozinho: o texto aparece para copiar à mão.
export function CopyMessageDialog({ text, onClose }) {
  const area = useRef(null);
  useEffect(() => { area.current?.select(); }, []);
  return (
    <EspDialog title="Copie a mensagem" onClose={onClose}>
      <p className="esp-note">O navegador não deixou copiar sozinho. Selecione o texto abaixo, copie e cole no WhatsApp.</p>
      <textarea ref={area} className="esp-input esp-textarea esp-textarea--tall" readOnly value={text} />
      <div className="esp-actions"><button type="button" className="esp-btn esp-btn--main" onClick={onClose}>Fechar</button></div>
    </EspDialog>
  );
}
