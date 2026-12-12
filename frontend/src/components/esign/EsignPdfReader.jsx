import { useEffect, useRef, useState } from 'react';
import { readEsignOriginal } from '../../services/esignPortalService';
import { base64ToBytes } from '../../utils/esign';
import { downloadEsignFile, safeEsignFileName } from '../../utils/esignDownload';
import { sha256Hex } from '../../utils/esignPanel';

// ============================================================
// Leitura do PDF na própria página do link (passo 1 de /documento).
//
// Carrega o PDF original pela Edge Function (só o token), confere o SHA-256
// do que chegou contra o que o banco guardou (arquivo corrompido no caminho
// nunca é mostrado como o documento) e desenha página por página com pdf.js
// (o PDF embutido do navegador não rola no iPhone nem abre no Android).
// Este módulo é carregado à parte (lazy): pdf.js só pesa para quem abre o link.
//
// Se o pdf.js não abrir (navegador muito antigo), o botão "Baixar PDF" leva
// o arquivo para o leitor do aparelho: ler continua possível.
// ============================================================

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist/legacy/build/pdf.min.mjs'),
      import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
    ]).then(([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    });
    // Falha de carga não fica gravada: a próxima tentativa recarrega.
    pdfjsPromise.catch(() => { pdfjsPromise = null; });
  }
  return pdfjsPromise;
}

function PdfPage({ pdf, number, total, width }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !width) return undefined;
    let cancelled = false;
    let task = null;
    (async () => {
      const page = await pdf.getPage(number);
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: (width / base.width) * ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.aspectRatio = `${base.width} / ${base.height}`;
      task = page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport });
      await task.promise;
    })().catch(error => {
      // Cancelar a desenhada anterior (a tela mudou de largura) não é erro.
      if (error?.name !== 'RenderingCancelledException') canvas.dataset.failed = 'true';
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, number, width]);

  return (
    <canvas
      ref={canvasRef}
      className="esg-doc-page"
      role="img"
      aria-label={`Página ${number} de ${total} do documento`}
    />
  );
}

export default function EsignPdfReader({ token, onReady }) {
  const [state, setState] = useState({ status: 'loading', message: '' });
  const [width, setWidth] = useState(0);
  const [full, setFull] = useState(false);
  const pagesRef = useRef(null);
  const onReadyRef = useRef(onReady);
  useEffect(() => { onReadyRef.current = onReady; }, [onReady]);

  useEffect(() => {
    let cancelled = false;
    // No pdf.js o destroy() é da tarefa de carregamento (libera o documento e o
    // worker), não do documento: chamar no documento derruba a página.
    let loadingTask = null;
    (async () => {
      const result = await readEsignOriginal(token);
      if (cancelled) return;
      if (result?.status !== 'ok' || !result.pdf_base64) {
        setState({ status: 'error', message: 'Não foi possível abrir o documento agora. Tente de novo em instantes.' });
        return;
      }
      const bytes = base64ToBytes(result.pdf_base64);
      const hash = await sha256Hex(bytes);
      if (cancelled) return;
      if (result.sha256 && hash !== result.sha256) {
        setState({ status: 'error', message: 'O arquivo chegou diferente do original guardado pela clínica. Tente de novo; se continuar, fale com a clínica.' });
        return;
      }
      const file = { bytes, fileName: safeEsignFileName(result.file_name || 'documento.pdf'), sha256: hash };
      try {
        const pdfjs = await loadPdfjs();
        loadingTask = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false });
        const pdfDoc = await loadingTask.promise;
        if (cancelled) return;
        setState({ status: 'ready', pdf: pdfDoc, pages: pdfDoc.numPages, file });
      } catch {
        // pdf.js não abriu: o arquivo está íntegro e pode ser lido no leitor do aparelho.
        setState({ status: 'fallback', file, message: 'Este aparelho não consegue mostrar o documento aqui. Baixe o PDF para ler no leitor do seu aparelho.' });
      }
      onReadyRef.current?.(file);
    })().catch(() => {
      if (!cancelled) setState({ status: 'error', message: 'Sem conexão com a clínica agora. Confira a internet e tente de novo.' });
    });
    return () => {
      cancelled = true;
      loadingTask?.destroy();
    };
  }, [token]);

  // Largura das páginas = largura do quadro (muda ao girar o celular).
  useEffect(() => {
    const node = pagesRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    let timer = null;
    const observer = new ResizeObserver(entries => {
      const next = Math.floor(entries[0].contentRect.width);
      clearTimeout(timer);
      timer = setTimeout(() => setWidth(prev => (Math.abs(prev - next) > 4 ? next : prev)), 150);
    });
    observer.observe(node);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [state.status, full]);

  const file = state.file;
  const download = () => file && downloadEsignFile(file.bytes, file.fileName, 'application/pdf');

  if (state.status === 'loading') return <p className="esg-note" role="status">Abrindo o documento…</p>;
  if (state.status === 'error') return <div className="esg-err" role="alert">{state.message}</div>;

  const pages = state.pages || 0;
  return (
    <div className={`esg-reader${full ? ' esg-reader--full' : ''}`}>
      <div className="esg-reader-bar">
        <span>{state.status === 'ready' ? `Documento · ${pages} ${pages === 1 ? 'página' : 'páginas'}` : 'Documento'}</span>
        <span className="esg-reader-tools">
          {state.status === 'ready' && (
            <button type="button" className="esg-link" onClick={() => setFull(value => !value)}>
              {full ? 'Sair da tela cheia' : 'Tela cheia'}
            </button>
          )}
          <button type="button" className="esg-link" onClick={download}>Baixar PDF</button>
        </span>
      </div>
      {state.status === 'fallback' && <p className="esg-note esg-reader-note">{state.message}</p>}
      {state.status === 'ready' && (
        <div className="esg-reader-pages" ref={pagesRef} tabIndex={0} aria-label="Páginas do documento">
          {Array.from({ length: pages }, (_, index) => (
            <PdfPage key={index + 1} pdf={state.pdf} number={index + 1} total={pages} width={width} />
          ))}
        </div>
      )}
    </div>
  );
}
