import { useEffect, useMemo, useState } from 'react';
import { DISCIPLINES } from '../../data/disciplines';
import { getEsignRequestLink, listEsignRequests, readEsignFinal } from '../../services/esignService';
import { listEsignRequestsForExport } from '../../services/esignPanelService';
import {
  base64ToBytes,
  buildEsignLinkMessage,
  esignRequestStatusLabel,
  esignSignerRoleLabel,
  formatEsignDate,
} from '../../utils/esign';
import { buildEsignRequestsCsv, esignExportFileName, esignFinalPending, esignRequestIssues } from '../../utils/esignPanel';
import {
  ESIGN_ACTION_LABELS,
  esignResponsesLine,
  esignRowActions,
  esignStatusChips,
  esignTodayIso,
} from '../../utils/esignPanelView';
import { downloadEsignFile, safeEsignFileName } from '../../utils/esignDownload';

// ============================================================
// Aba "Pedidos sem resposta" do painel de assinaturas (opção C).
// Lista os pedidos com filtro por documento, situação, especialidade e
// nome, planilha da lista, e o menu de ações de cada linha. Tabela no
// computador; cartão no celular e no tablet (a página nunca rola de lado).
// ============================================================

const PAGE = 50;
const MAX_LIMIT = 200; // limite do banco por leitura

const STATUS_TONE = {
  pending: 'wait', viewed: 'wait', signed: 'ok', refused: 'bad', expired: 'bad', cancelled: 'off', superseded: 'off',
};

function buildFilters({ versionId, status, discipline, search }) {
  const filters = {};
  if (versionId) filters.version_id = versionId;
  if (status) filters.status = status;
  if (discipline) filters.discipline = discipline;
  if (search) filters.search = search;
  return filters;
}

function RowMenu({ row, actions, onAction }) {
  if (actions.length === 0) return null;
  return (
    <details className="esp-menu">
      <summary aria-label={`Ações do pedido de ${row.patient_name}`}>⋯</summary>
      <ul>
        {actions.map(action => (
          <li key={action}>
            <button
              type="button"
              className={action === 'cancel' ? 'esp-menu-danger' : ''}
              onClick={event => {
                event.currentTarget.closest('details')?.removeAttribute('open');
                onAction(action, row);
              }}
            >
              {ESIGN_ACTION_LABELS[action]}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function EsignRequestsTab({ versions, canManage, clinicName, initialVersionId = '', reloadKey = 0, notify, onRowDialog, onOpenCopy }) {
  const [versionId, setVersionId] = useState(initialVersionId);
  const [status, setStatus] = useState('');
  const [discipline, setDiscipline] = useState('');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [data, setData] = useState({ key: '', rows: [], total: 0, counts: null, error: '' });
  const [exporting, setExporting] = useState(false);
  const [busyRow, setBusyRow] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setAppliedSearch(search.trim()), 350);
    return () => clearTimeout(timer);
  }, [search]);

  const key = JSON.stringify([versionId, status, discipline, appliedSearch, limit, reloadKey]);
  const loading = data.key !== key;

  useEffect(() => {
    let cancelled = false;
    listEsignRequests({ ...buildFilters({ versionId, status, discipline, search: appliedSearch }), limit })
      .then(result => { if (!cancelled) setData({ key, rows: result.rows, total: result.total, counts: result.counts, error: '' }); })
      .catch(error => { if (!cancelled) setData({ key, rows: [], total: 0, counts: null, error: error.message || 'Não foi possível carregar os pedidos.' }); });
    return () => { cancelled = true; };
  }, [key, versionId, status, discipline, appliedSearch, limit]);

  const chips = useMemo(() => esignStatusChips(data.counts), [data.counts]);
  const versionOptions = useMemo(() => versions.filter(item => item.status === 'published'), [versions]);

  function changeFilter(setter) {
    return value => { setter(value); setLimit(PAGE); };
  }

  async function copyLink(row) {
    setBusyRow(row.request_id);
    try {
      const link = await getEsignRequestLink({ requestId: row.request_id, origin: window.location.origin });
      const text = buildEsignLinkMessage({ clinicName, documentTitle: row.title, link, dueAt: row.due_at });
      try {
        await navigator.clipboard.writeText(text);
        notify('Mensagem copiada. Cole no WhatsApp e envie você mesmo.');
      } catch {
        onOpenCopy(text);
      }
    } catch (error) {
      notify(error.message || 'Não foi possível gerar o link.', 'err');
    } finally {
      setBusyRow('');
    }
  }

  async function downloadFinal(row, kind) {
    setBusyRow(row.request_id);
    try {
      const file = await readEsignFinal({ requestId: row.request_id, kind });
      downloadEsignFile(base64ToBytes(file.pdf_base64), safeEsignFileName(file.file_name || `${kind}.pdf`), 'application/pdf');
    } catch (error) {
      notify(error.message || 'Não foi possível abrir o arquivo.', 'err');
    } finally {
      setBusyRow('');
    }
  }

  function handleAction(action, row) {
    if (action === 'copy') copyLink(row);
    else if (action === 'final') downloadFinal(row, 'final');
    else if (action === 'evidence') downloadFinal(row, 'evidence');
    else onRowDialog(action, row);
  }

  async function exportCsv() {
    setExporting(true);
    try {
      const result = await listEsignRequestsForExport(buildFilters({ versionId, status, discipline, search: appliedSearch }));
      downloadEsignFile(buildEsignRequestsCsv(result.rows), esignExportFileName(esignTodayIso()), 'text/csv;charset=utf-8');
      notify(result.truncated
        ? `Planilha com as primeiras ${result.rows.length} linhas de ${result.total}. Refine os filtros para baixar o resto.`
        : 'Planilha baixada.');
    } catch (error) {
      notify(error.message || 'Não foi possível baixar a planilha.', 'err');
    } finally {
      setExporting(false);
    }
  }

  const shown = data.rows.length;
  return (
    <div className="esp-tab">
      <div className="esp-filters">
        <label className="esp-field esp-field--grow">
          <span className="esp-field-label">Documento</span>
          <select className="esp-input" value={versionId} onChange={event => changeFilter(setVersionId)(event.target.value)}>
            <option value="">Todos os documentos</option>
            {versionOptions.map(item => <option key={item.version_id} value={item.version_id}>{item.title} · versão {item.version_label}</option>)}
          </select>
        </label>
        <label className="esp-field esp-field--grow">
          <span className="esp-field-label">Buscar paciente</span>
          <input className="esp-input" value={search} placeholder="Nome do paciente" onChange={event => changeFilter(setSearch)(event.target.value)} />
        </label>
        <label className="esp-field">
          <span className="esp-field-label">Especialidade</span>
          <select className="esp-input" value={discipline} onChange={event => changeFilter(setDiscipline)(event.target.value)}>
            <option value="">Todas</option>
            {DISCIPLINES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
      </div>

      <div className="esp-chip-row" role="group" aria-label="Filtrar por situação">
        {chips.map(chip => (
          <button
            key={chip.value || 'all'}
            type="button"
            className="esp-chip"
            aria-pressed={status === chip.value}
            onClick={() => changeFilter(setStatus)(chip.value)}
          >
            {chip.label}<b>{chip.count ?? '–'}</b>
          </button>
        ))}
        <button type="button" className="esp-btn esp-btn--small esp-chip-export" onClick={exportCsv} disabled={exporting || loading || data.total === 0}>
          {exporting ? 'Preparando…' : 'Baixar lista (planilha)'}
        </button>
      </div>

      {data.error && <div className="esp-err" role="alert">{data.error}</div>}
      {loading && !data.error && <p className="esp-note" role="status">Carregando os pedidos…</p>}

      {!loading && !data.error && shown === 0 && (
        <p className="esp-empty">Nenhum pedido com estes filtros. Para criar pedidos, use “Enviar para assinar”.</p>
      )}

      {shown > 0 && (
        <table className="esp-table">
          <thead>
            <tr>
              <th scope="col">Paciente</th>
              <th scope="col">Documento</th>
              <th scope="col">Assina</th>
              <th scope="col">Situação</th>
              <th scope="col">Prazo</th>
              <th scope="col">Visto em</th>
              <th scope="col">Assinado em</th>
              <th scope="col"><span className="esp-sr">Ações</span></th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map(row => {
              const issues = esignRequestIssues(row);
              const responses = esignResponsesLine(row);
              const actions = esignRowActions(row, { canManage });
              const finalPending = esignFinalPending(row);
              return (
                <tr key={row.request_id} aria-busy={busyRow === row.request_id}>
                  <td data-label="Paciente">
                    <b>{row.patient_name}</b>
                    {issues.map(text => <small key={text} className="esp-issue">{text}</small>)}
                    {responses && <small className="esp-note-line">{responses}</small>}
                  </td>
                  <td data-label="Documento">{row.title}<small className="esp-note-line">versão {row.version_label}{row.version_superseded ? ' (substituída)' : ''}</small></td>
                  <td data-label="Assina">{esignSignerRoleLabel(row.signer_role)}</td>
                  <td data-label="Situação">
                    <span className={`esp-pill esp-pill--${STATUS_TONE[row.status] || 'off'}`}>{esignRequestStatusLabel(row.status)}</span>
                    {finalPending && <small className="esp-note-line">PDF final sendo gerado</small>}
                  </td>
                  <td data-label="Prazo">{row.due_at ? formatEsignDate(row.due_at) : '—'}</td>
                  <td data-label="Visto em">{row.first_viewed_at ? formatEsignDate(row.first_viewed_at) : '—'}</td>
                  <td data-label="Assinado em">{row.signed_at ? formatEsignDate(row.signed_at) : '—'}</td>
                  <td className="esp-cell-actions">
                    <RowMenu row={row} actions={actions} onAction={handleAction} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {shown > 0 && (
        <div className="esp-more">
          <span>Mostrando {shown} de {data.total}.</span>
          {shown < data.total && limit < MAX_LIMIT && (
            <button type="button" className="esp-btn esp-btn--small" onClick={() => setLimit(value => Math.min(value + PAGE, MAX_LIMIT))}>Mostrar mais</button>
          )}
          {shown < data.total && limit >= MAX_LIMIT && <span> Refine a busca ou baixe a planilha para ver o resto.</span>}
        </div>
      )}
    </div>
  );
}

export default EsignRequestsTab;
