import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { esignHasEnoughInk } from '../../utils/esignFlow';

// ============================================================
// Quadro para desenhar a assinatura com o dedo ou o mouse (passo 5).
//
// - Eventos de ponteiro (`touch-action: none` no CSS): o dedo desenha em vez
//   de rolar a página.
// - O traço fica na memória da página (lista de pontos) e o quadro redesenha
//   a partir dela quando a tela muda de tamanho ou a pessoa volta ao passo.
// - A imagem que vai ao servidor (PNG) sai de um quadro de tamanho fixo,
//   fundo branco, tinta escura: os limites do banco (100–1600 × 40–800 px,
//   até 150 KB) valem para ela, e o servidor confere de novo.
// ============================================================

const EXPORT_WIDTH = 900;
const EXPORT_HEIGHT = 300;
const INK = '#0b2a28';

function paint(ctx, strokes, scaleX, scaleY, lineWidth) {
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  for (const stroke of strokes) {
    if (stroke.length === 1) {
      ctx.beginPath();
      ctx.arc(stroke[0].x * scaleX, stroke[0].y * scaleY, lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    ctx.moveTo(stroke[0].x * scaleX, stroke[0].y * scaleY);
    for (let i = 1; i < stroke.length; i += 1) ctx.lineTo(stroke[i].x * scaleX, stroke[i].y * scaleY);
    ctx.stroke();
  }
}

export const SignaturePad = forwardRef(function SignaturePad({ initialStrokes = null, onChange }, ref) {
  const canvasRef = useRef(null);
  const strokesRef = useRef(Array.isArray(initialStrokes) ? initialStrokes : []);
  const drawingRef = useRef(false);
  const sizeRef = useRef({ width: 0, height: 0 });
  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);

  function redraw() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 3);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    paint(ctx, strokesRef.current, 1, 1, 2.6);
  }

  function emit() {
    onChangeRef.current?.({ strokes: strokesRef.current, hasInk: esignHasEnoughInk(strokesRef.current) });
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const fit = () => {
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const ratio = Math.min(globalThis.devicePixelRatio || 1, 3);
      canvas.width = Math.round(box.width * ratio);
      canvas.height = Math.round(box.height * ratio);
      sizeRef.current = { width: box.width, height: box.height };
      redraw();
    };
    fit();
    if (strokesRef.current.length) emit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);
    return () => observer.disconnect();
    // Monta uma vez: o quadro mede e redesenha por conta própria.
  }, []);

  function point(event) {
    const box = canvasRef.current.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function down(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    canvasRef.current.setPointerCapture?.(event.pointerId);
    drawingRef.current = true;
    strokesRef.current = [...strokesRef.current, [point(event)]];
    redraw();
    emit();
  }

  function move(event) {
    if (!drawingRef.current) return;
    event.preventDefault();
    const strokes = strokesRef.current;
    const current = strokes[strokes.length - 1];
    current.push(point(event));
    redraw();
    emit();
  }

  function up() {
    drawingRef.current = false;
  }

  useImperativeHandle(ref, () => ({
    clear() {
      strokesRef.current = [];
      redraw();
      emit();
    },
    strokes: () => strokesRef.current,
    // PNG de tamanho fixo (fundo branco): é o que o servidor recebe.
    exportPng() {
      const { width, height } = sizeRef.current;
      if (!width || !height || !strokesRef.current.length) return null;
      const out = document.createElement('canvas');
      out.width = EXPORT_WIDTH;
      out.height = EXPORT_HEIGHT;
      const ctx = out.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, EXPORT_WIDTH, EXPORT_HEIGHT);
      paint(ctx, strokesRef.current, EXPORT_WIDTH / width, EXPORT_HEIGHT / height, 5);
      return { dataUrl: out.toDataURL('image/png'), width: EXPORT_WIDTH, height: EXPORT_HEIGHT };
    },
  }));

  return (
    <canvas
      ref={canvasRef}
      className="esg-pad"
      role="img"
      aria-label="Quadro para desenhar a assinatura com o dedo ou o mouse"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
  );
});

export default SignaturePad;
