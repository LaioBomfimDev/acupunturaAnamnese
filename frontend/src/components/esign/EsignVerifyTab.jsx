import { useRef, useState } from 'react';
import { verifyEsignChain } from '../../services/esignService';
import { findEsignFileByHash } from '../../services/esignPanelService';
import { describeFileMatches, normalizeFileHash, sha256Hex } from '../../utils/esignPanel';

// ============================================================
// Aba "Conferir provas": a trilha (cadeia de hash dos registros) e um
// arquivo qualquer (o PDF escolhido é calculado no próprio navegador e só o
// código SHA-256 vai ao banco para procurar). "Não achei" nunca é "falso".
// Só a administração: o banco confere de novo.
// ============================================================

export function EsignVerifyTab() {
  const [chain, setChain] = useState({ status: 'idle', result: null, message: '' });
  const [hashText, setHashText] = useState('');
  const [fileName, setFileName] = useState('');
  const [lookup, setLookup] = useState({ status: 'idle', view: null, message: '' });
  const fileInput = useRef(null);

  async function checkChain() {
    setChain({ status: 'busy', result: null, message: '' });
    try {
      const result = await verifyEsignChain();
      setChain({ status: 'done', result, message: '' });
    } catch (error) {
      setChain({ status: 'error', result: null, message: error.message || 'Não foi possível conferir a trilha.' });
    }
  }

  async function lookupHash(rawHash) {
    setLookup({ status: 'busy', view: null, message: '' });
    try {
      const result = await findEsignFileByHash(rawHash);
      setLookup({ status: 'done', view: describeFileMatches(result), message: '' });
    } catch (error) {
      setLookup({ status: 'error', view: null, message: error.message || 'Não foi possível conferir o arquivo.' });
    }
  }

  async function chooseFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setLookup({ status: 'busy', view: null, message: '' });
    try {
      const hash = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
      setHashText(hash);
      await lookupHash(hash);
    } catch (error) {
      setLookup({ status: 'error', view: null, message: error.message || 'Não foi possível calcular o código do arquivo.' });
    }
  }

  const events = Number(chain.result?.events) || 0;
  const hashProblem = hashText.trim() ? normalizeFileHash(hashText).error : '';

  return (
    <div className="esp-tab esp-verify">
      <section className="esp-card">
        <h3>Conferir a trilha</h3>
        <p className="esp-note">
          Cada passo (pedido criado, documento aberto, assinatura, download) é guardado em uma sequência encadeada por código. Se alguém alterasse um registro, a cadeia deixaria de fechar.
        </p>
        <button type="button" className="esp-btn esp-btn--main" onClick={checkChain} disabled={chain.status === 'busy'}>
          {chain.status === 'busy' ? 'Conferindo…' : 'Conferir agora'}
        </button>
        {chain.status === 'done' && chain.result?.ok && (
          <div className="esp-ok" role="status">
            Trilha íntegra: {events} {events === 1 ? 'evento conferido' : 'eventos conferidos'}, nenhum registro alterado.
          </div>
        )}
        {chain.status === 'done' && !chain.result?.ok && (
          <div className="esp-err" role="alert">
            A cadeia não fecha a partir do evento {chain.result?.first_broken_seq ?? '—'}. Isso indica que algum registro foi alterado. Não use esta trilha como prova e avise o suporte do sistema.
          </div>
        )}
        {chain.status === 'error' && <div className="esp-err" role="alert">{chain.message}</div>}
      </section>

      <section className="esp-card">
        <h3>Conferir um arquivo</h3>
        <p className="esp-note">
          Escolha um PDF (original, assinado ou relatório de evidências) ou cole o código SHA-256. O PDF não sai do seu computador: só o código é procurado entre os arquivos guardados da instituição.
        </p>
        <label className="esp-field">
          <span className="esp-field-label">Escolher o PDF</span>
          <input ref={fileInput} className="esp-input" type="file" accept="application/pdf,.pdf" onChange={chooseFile} />
        </label>
        {fileName && <p className="esp-note-line">Arquivo: {fileName}</p>}
        <label className="esp-field">
          <span className="esp-field-label">Ou cole o código SHA-256</span>
          <input className="esp-input esp-input--mono" value={hashText} autoComplete="off" spellCheck="false" onChange={event => setHashText(event.target.value)} />
        </label>
        {hashProblem && <small className="esp-issue">{hashProblem}</small>}
        <button
          type="button"
          className="esp-btn esp-btn--main"
          onClick={() => lookupHash(hashText)}
          disabled={lookup.status === 'busy' || !hashText.trim() || Boolean(hashProblem)}
        >
          {lookup.status === 'busy' ? 'Procurando…' : 'Procurar este código'}
        </button>
        {lookup.status === 'error' && <div className="esp-err" role="alert">{lookup.message}</div>}
        {lookup.status === 'done' && lookup.view && (
          <div className={lookup.view.found ? 'esp-ok' : 'esp-warn'} role="status">
            <b>{lookup.view.title}</b>
            {lookup.view.items.length > 0 && <ul>{lookup.view.items.map(item => <li key={item.text}>{item.text}</li>)}</ul>}
            <p>{lookup.view.note}</p>
          </div>
        )}
      </section>
    </div>
  );
}

export default EsignVerifyTab;
