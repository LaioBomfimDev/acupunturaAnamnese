import { useState } from 'react';
import { readEsignOriginal } from '../../services/esignService';
import {
  base64ToBytes,
  esignCategoryLabel,
  esignVersionStatusLabel,
  formatEsignDate,
} from '../../utils/esign';
import { downloadEsignFile, safeEsignFileName } from '../../utils/esignDownload';
import { esignCanSend, esignVersionProgress } from '../../utils/esignPanelView';

// ============================================================
// Aba "Documentos" do painel de assinaturas: cada versão cadastrada, com o
// andamento (quantos assinaram) e o que dá para fazer — revisar e publicar o
// rascunho, ver os pedidos, enviar, criar uma versão nova. Versão publicada
// não muda; para corrigir, nasce outra.
// ============================================================

export function EsignDocumentsTab({ versions, canManage, notify, onEdit, onPublish, onDiscard, onSend, onNewVersion, onViewRequests }) {
  const [busy, setBusy] = useState('');

  async function openOriginal(version) {
    setBusy(version.version_id);
    try {
      const file = await readEsignOriginal(version.version_id);
      downloadEsignFile(base64ToBytes(file.pdf_base64), safeEsignFileName(file.file_name || version.original_name), 'application/pdf');
    } catch (error) {
      notify(error.message || 'Não foi possível abrir o PDF.', 'err');
    } finally {
      setBusy('');
    }
  }

  if (versions.length === 0) {
    return (
      <div className="esp-tab">
        <p className="esp-empty">
          Nenhum documento ainda.{canManage ? ' Use “+ Novo documento” para cadastrar o primeiro: título, vigência e o PDF.' : ''}
        </p>
      </div>
    );
  }

  return (
    <div className="esp-tab">
      <ul className="esp-doc-list">
        {versions.map(version => {
          const draft = version.status === 'draft';
          const replaced = Boolean(version.superseded_at);
          return (
            <li key={version.version_id} className="esp-doc">
              <div className="esp-doc-main">
                <h3>{version.title}</h3>
                <p>
                  {esignCategoryLabel(version.category)} · versão {version.version_label} ·{' '}
                  <span className={`esp-pill esp-pill--${draft ? 'wait' : replaced ? 'off' : 'ok'}`}>
                    {replaced ? 'Substituída' : esignVersionStatusLabel(version.status)}
                  </span>
                </p>
                <p className="esp-note-line">
                  {version.effective_from ? `Vale a partir de ${formatEsignDate(version.effective_from)} · ` : ''}
                  {draft ? (version.has_pdf ? `PDF anexado (${version.original_name})` : 'PDF ainda não anexado') : esignVersionProgress(version)}
                </p>
              </div>
              <div className="esp-doc-actions">
                {draft && canManage && (
                  <>
                    <button type="button" className="esp-btn esp-btn--main esp-btn--small" onClick={() => onPublish(version)}>Revisar e publicar</button>
                    <button type="button" className="esp-btn esp-btn--small" onClick={() => onEdit(version)}>Editar</button>
                    <button type="button" className="esp-btn esp-btn--small esp-btn--ghost-danger" onClick={() => onDiscard(version)}>Descartar rascunho</button>
                  </>
                )}
                {!draft && (
                  <>
                    <button type="button" className="esp-btn esp-btn--small" onClick={() => onViewRequests(version.version_id)}>Ver pedidos</button>
                    {canManage && esignCanSend(version) && (
                      <button type="button" className="esp-btn esp-btn--main esp-btn--small" onClick={() => onSend(version.version_id)}>Enviar</button>
                    )}
                    {canManage && !replaced && (
                      <button type="button" className="esp-btn esp-btn--small" onClick={() => onNewVersion(version)}>Nova versão</button>
                    )}
                    {canManage && (
                      <button type="button" className="esp-link" onClick={() => openOriginal(version)} disabled={busy === version.version_id}>
                        {busy === version.version_id ? 'Abrindo…' : 'Baixar o PDF'}
                      </button>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default EsignDocumentsTab;
