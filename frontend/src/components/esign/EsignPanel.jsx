import { useCallback, useEffect, useMemo, useState } from 'react';
import { FolderTabs } from '../ui/FolderTabs';
import { listEsignRequests, listEsignVersions } from '../../services/esignService';
import { ESIGN_TABS, esignDispatchSummary, esignTabSummary } from '../../utils/esignPanelView';
import {
  CancelRequestDialog,
  CopyMessageDialog,
  DiscardDialog,
  DocumentDialog,
  PublishDialog,
  ReleaseRequestDialog,
  RenewRequestDialog,
  ResendDialog,
  ResponsesDialog,
  SendDialog,
} from './EsignDialogs';
import { EsignDocumentsTab } from './EsignDocumentsTab';
import { EsignRequestsTab } from './EsignRequestsTab';
import { EsignVerifyTab } from './EsignVerifyTab';
import '../../styles/esignPanel.css';

// ============================================================
// Documentos e assinaturas — painel da administração (Gestão), opção C de
// 11/12/2026: abas de pasta "Pedidos sem resposta", "Documentos" e
// "Conferir provas", cada uma com o número na frente.
//
// A administração cadastra e publica o PDF, cria os pedidos e confere as
// provas; a recepção só olha a lista e copia a mensagem com o link. Nada é
// enviado pelo sistema: o link vai pelo WhatsApp, mandado por uma pessoa.
// O banco confere cada ação (esign_*); `canManage` só decide o que aparece.
// ============================================================

export function EsignPanel({ canManage = false, clinicName = '' }) {
  const [tab, setTab] = useState(ESIGN_TABS.requests);
  const [overview, setOverview] = useState({ key: -1, versions: null, counts: null, error: '' });
  const [overviewKey, setOverviewKey] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const [requestsSeed, setRequestsSeed] = useState({ n: 0, versionId: '' });
  const [dialog, setDialog] = useState(null);
  const [toast, setToast] = useState({ text: '', tone: '' });

  const loading = overview.key !== overviewKey;

  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([listEsignVersions(), listEsignRequests({ limit: 1 })]).then(([versions, requests]) => {
      if (cancelled) return;
      const failed = versions.status === 'rejected' ? versions.reason : requests.status === 'rejected' ? requests.reason : null;
      setOverview({
        key: overviewKey,
        versions: versions.status === 'fulfilled' ? versions.value : null,
        counts: requests.status === 'fulfilled' ? requests.value.counts : null,
        error: failed ? (failed.message || 'Não foi possível carregar os documentos e assinaturas.') : '',
      });
    });
    return () => { cancelled = true; };
  }, [overviewKey]);

  useEffect(() => {
    if (!toast.text) return undefined;
    const timer = setTimeout(() => setToast({ text: '', tone: '' }), 6000);
    return () => clearTimeout(timer);
  }, [toast]);

  const notify = useCallback((text, tone = 'ok') => setToast({ text, tone }), []);
  const refresh = useCallback(() => {
    setOverviewKey(value => value + 1);
    setReloadKey(value => value + 1);
  }, []);

  const versions = useMemo(() => overview.versions || [], [overview.versions]);
  const summary = esignTabSummary({ counts: overview.counts, versions: overview.versions });
  const close = () => setDialog(null);

  function viewRequests(versionId = '') {
    setRequestsSeed(seed => ({ n: seed.n + 1, versionId }));
    setTab(ESIGN_TABS.requests);
  }

  function handleRowDialog(action, row) {
    setDialog({ kind: action, row });
  }

  return (
    <div className="esp-panel">
      <div className="esp-head">
        <p className="esp-note">
          Documentos que a clínica manda para o paciente ou o responsável ler e assinar. O link vai por WhatsApp, enviado por uma pessoa da clínica.
        </p>
        {canManage && (
          <div className="esp-head-actions">
            <button type="button" className="esp-btn" onClick={() => setDialog({ kind: 'document' })}>+ Novo documento</button>
            <button type="button" className="esp-btn esp-btn--main" onClick={() => setDialog({ kind: 'send' })}>Enviar para assinar</button>
          </div>
        )}
      </div>

      <FolderTabs
        label="Partes de Documentos e assinaturas"
        value={tab}
        onChange={setTab}
        options={[
          { id: ESIGN_TABS.requests, label: 'Pedidos sem resposta', number: summary.requests.number, hint: summary.requests.hint, alert: summary.requests.alert },
          { id: ESIGN_TABS.documents, label: 'Documentos', number: summary.documents.number, hint: summary.documents.hint },
          ...(canManage ? [{ id: ESIGN_TABS.verify, label: 'Conferir provas', number: null, hint: summary.verify.hint }] : []),
        ]}
      />

      <div className="esp-toast" role="status" aria-live="polite">
        {toast.text && <span className={toast.tone === 'err' ? 'esp-toast--err' : ''}>{toast.text}</span>}
      </div>

      {overview.error && <div className="esp-err" role="alert">{overview.error}</div>}
      {loading && !overview.error && <p className="esp-note" role="status">Carregando…</p>}

      {tab === ESIGN_TABS.requests && (
        <EsignRequestsTab
          key={requestsSeed.n}
          versions={versions}
          canManage={canManage}
          clinicName={clinicName}
          initialVersionId={requestsSeed.versionId}
          reloadKey={reloadKey}
          notify={notify}
          onRowDialog={handleRowDialog}
          onOpenCopy={text => setDialog({ kind: 'copy', text })}
        />
      )}
      {tab === ESIGN_TABS.documents && (
        <EsignDocumentsTab
          versions={versions}
          canManage={canManage}
          notify={notify}
          onEdit={version => setDialog({ kind: 'document', draft: version })}
          onPublish={version => setDialog({ kind: 'publish', version })}
          onDiscard={version => setDialog({ kind: 'discard', version })}
          onSend={versionId => setDialog({ kind: 'send', versionId })}
          onNewVersion={version => setDialog({ kind: 'document', baseVersion: version })}
          onViewRequests={viewRequests}
        />
      )}
      {tab === ESIGN_TABS.verify && canManage && <EsignVerifyTab />}

      {dialog?.kind === 'document' && (
        <DocumentDialog draft={dialog.draft || null} baseVersion={dialog.baseVersion || null} onClose={close} onSaved={refresh} />
      )}
      {dialog?.kind === 'publish' && (
        <PublishDialog version={dialog.version} onClose={close} onPublished={refresh} />
      )}
      {dialog?.kind === 'discard' && (
        <DiscardDialog version={dialog.version} onClose={close} onDone={() => { refresh(); notify('Rascunho descartado.'); }} />
      )}
      {dialog?.kind === 'send' && (
        <SendDialog
          versions={versions}
          initialVersionId={dialog.versionId || ''}
          onClose={close}
          onDone={refresh}
          onViewRequests={() => viewRequests('')}
        />
      )}
      {dialog?.kind === 'cancel' && (
        <CancelRequestDialog row={dialog.row} onClose={close} onDone={() => { refresh(); notify('Pedido cancelado.'); }} />
      )}
      {dialog?.kind === 'release' && (
        <ReleaseRequestDialog row={dialog.row} onClose={close} onDone={() => { refresh(); notify('Pedido liberado: o paciente tem mais 5 tentativas.'); }} />
      )}
      {dialog?.kind === 'renew' && (
        <RenewRequestDialog row={dialog.row} onClose={close} onDone={() => { refresh(); notify('Prazo renovado. Copie a mensagem de novo e envie ao paciente.'); }} />
      )}
      {dialog?.kind === 'resend' && (
        <ResendDialog
          row={dialog.row}
          onClose={close}
          onDone={result => { refresh(); notify(esignDispatchSummary(result)[0]); }}
        />
      )}
      {dialog?.kind === 'responses' && <ResponsesDialog row={dialog.row} onClose={close} />}
      {dialog?.kind === 'copy' && <CopyMessageDialog text={dialog.text} onClose={close} />}
    </div>
  );
}

export default EsignPanel;
