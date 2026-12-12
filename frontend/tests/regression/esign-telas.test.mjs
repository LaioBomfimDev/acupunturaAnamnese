// ============================================================
// Documentos e assinaturas, parte 4 (11/12/2026): as telas. A página do
// link (/documento, opção B: um passo por tela) e o painel da administração
// (Gestão → Documentos e assinaturas, opção C: abas de pasta). O que estes
// testes guardam:
// - o passo a passo e as frases da página (o que falta em cada passo, as
//   tentativas restantes com o plural certo, o que dizer de cada resposta);
// - o texto do método da página é o MESMO do PDF final;
// - código, CPF e desenho da assinatura nunca vão para o aparelho
//   (localStorage/sessionStorage), e a página não é indexada;
// - o PDF é conferido pelo SHA-256 antes de ser mostrado, sem eval (a CSP
//   de produção não libera);
// - a rota /documento existe no app e no vercel.json, sem afrouxar a CSP;
// - o painel: números das abas (traço, nunca zero), ações por situação e
//   perfil, resumo do envio, janelas que fecham pelo hook único;
// - a aba entra no menu da Gestão, no Resumo, no "Como funciona" e na lista
//   de atalhos da assistente (nos dois espelhos).
// Comportamento no navegador: verificado à mão (ver docs/regressao-log.md).
// ============================================================

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esign from '../../src/utils/esign.js';
import * as flow from '../../src/utils/esignFlow.js';
import * as view from '../../src/utils/esignPanelView.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = file => readFile(path.join(root, file), 'utf8');
const pdf = await import(pathToFileURL(path.join(root, '../supabase/functions/_shared/esignPdf.ts')).href);

const page = await read('src/EsignDocumentPage.jsx');
const reader = await read('src/components/esign/EsignPdfReader.jsx');
const pad = await read('src/components/esign/SignaturePad.jsx');
const pageCss = await read('src/styles/esignDocument.css');
const panelCss = await read('src/styles/esignPanel.css');
const dialogs = await read('src/components/esign/EsignDialogs.jsx');
const panel = await read('src/components/esign/EsignPanel.jsx');
const gestao = await read('src/components/panels/RelatoriosGestao.jsx');
const flowSource = await read('src/utils/esignFlow.js');
const requestsTab = await read('src/components/esign/EsignRequestsTab.jsx');
const summaryService = await read('src/services/gestaoSummaryService.js');

const GOOD_CODE = 'ABC-234';
const GOOD_CPF = '529.982.247-25';

// ---------- passo a passo da página ----------

test('página do link: cinco passos, um por tela, na ordem da prévia B', () => {
  assert.deepEqual(flow.ESIGN_STEPS.map(step => step.id), ['read', 'who', 'data', 'agree', 'sign']);
  assert.deepEqual(flow.ESIGN_STEPS.map(step => step.label), [
    'Ler o documento', 'Quem assina', 'Seus dados', 'Concordância', 'Assinatura',
  ]);
});

test('texto do método na página é o mesmo do PDF final (mudou um, muda o outro)', () => {
  assert.deepEqual(flow.ESIGN_METHOD_TEXT, pdf.ESIGN_METHOD_TEXT);
});

test('cada passo diz o que falta antes de seguir', () => {
  assert.match(flow.esignStepProblem('read', { documentReady: false }), /Aguarde o documento/);
  assert.equal(flow.esignStepProblem('read', { documentReady: true }), '');

  assert.match(flow.esignStepProblem('who', { code: 'AB', cpf: GOOD_CPF }), /código de acesso completo/);
  assert.match(flow.esignStepProblem('who', { code: GOOD_CODE, cpf: '123.456.789-00' }), /Confira o CPF/);
  assert.match(flow.esignStepProblem('who', { code: GOOD_CODE, cpf: '529.982' }), /Confira o CPF/);
  assert.equal(flow.esignStepProblem('who', { code: GOOD_CODE, cpf: GOOD_CPF }), '');

  assert.match(flow.esignStepProblem('data', { role: 'guardian', name: 'Maria', relation: 'mae' }), /nome completo/);
  assert.match(flow.esignStepProblem('data', { role: 'guardian', name: 'Maria Souza', relation: '' }), /vínculo/);
  assert.match(flow.esignStepProblem('data', { role: 'guardian', name: 'Maria Souza', relation: 'proprio_paciente' }), /vínculo/,
    'responsável não pode assinar como "o próprio paciente"');
  assert.equal(flow.esignStepProblem('data', { role: 'guardian', name: 'Maria Souza', relation: 'mae' }), '');
  assert.equal(flow.esignStepProblem('data', { role: 'patient', name: 'Ana Lima', relation: 'proprio_paciente' }), '');
  assert.match(flow.esignStepProblem('data', { role: 'patient', name: 'Ana Lima', relation: 'mae' }), /próprio paciente/,
    'paciente não assina com vínculo de responsável');

  assert.match(flow.esignStepProblem('agree', { agreeRead: true, agreeMeans: false }), /duas declarações/);
  assert.equal(flow.esignStepProblem('agree', { agreeRead: true, agreeMeans: true }), '');
  assert.match(flow.esignStepProblem('sign', { hasInk: false }), /Desenhe a assinatura/);
  assert.equal(flow.esignStepProblem('sign', { hasInk: true }), '');
});

test('tentativas restantes: plural certo e nunca "culpa" por qual dado errou', () => {
  assert.equal(flow.esignAttemptsText(1), 'Ainda resta 1 tentativa.');
  assert.equal(flow.esignAttemptsText(2), 'Ainda restam 2 tentativas.');
  assert.equal(flow.esignAttemptsText(0), 'Ainda restam 0 tentativas.');

  assert.deepEqual(flow.esignIdentityOutcome({ status: 'failed', attempts_left: 3 }), {
    kind: 'failed', text: 'Código ou CPF não conferem. Ainda restam 3 tentativas.',
  });
  assert.equal(flow.esignIdentityOutcome({ status: 'failed', attempts_left: 1 }).text, 'Código ou CPF não conferem. Ainda resta 1 tentativa.');
  assert.equal(flow.esignIdentityOutcome({ status: 'failed' }).text, 'Código ou CPF não conferem.');
  assert.equal(flow.esignIdentityOutcome({ status: 'locked' }).kind, 'locked');
  assert.equal(flow.esignIdentityOutcome({ status: 'expired' }).text, esign.ESIGN_PORTAL_STATE_MESSAGES.expired);
  assert.equal(flow.esignIdentityOutcome({ status: 'inesperado' }).text, esign.ESIGN_PORTAL_STATE_MESSAGES.unavailable);
  // A frase nunca diz qual dos dois estava errado (o servidor também não diz).
  assert.doesNotMatch(flow.esignIdentityOutcome({ status: 'failed', attempts_left: 2 }).text, /CPF (está|incorreto|errado)|código (está|incorreto|errado)/i);
});

test('cada resposta do servidor leva a uma tela', () => {
  assert.equal(flow.esignPortalView({ status: 'ok', blocked: [] }), 'steps');
  assert.equal(flow.esignPortalView({ status: 'ok', blocked: ['cpf_paciente'] }), 'blocked');
  assert.equal(flow.esignPortalView({ status: 'signed' }), 'signed');
  assert.equal(flow.esignPortalView({ status: 'not_found' }), 'invalid');
  assert.equal(flow.esignPortalView(null), 'invalid');
  for (const status of ['expired', 'not_yet', 'locked', 'refused', 'cancelled', 'superseded', 'unavailable']) {
    assert.equal(flow.esignPortalView({ status }), 'state', status);
    assert.equal(flow.esignPortalViewText({ status }), esign.ESIGN_PORTAL_STATE_MESSAGES[status], status);
  }
  assert.equal(flow.esignPortalViewText({ status: 'ok', blocked: ['codigo_acesso'] }), esign.ESIGN_PORTAL_BLOCKED_MESSAGE);
  assert.equal(flow.esignStepForField('agreements'), 'agree');
  assert.equal(flow.esignStepForField('name'), 'data');
  assert.equal(flow.esignStepForField('relation'), 'data');
  assert.equal(flow.esignStepForField('signature'), 'sign');
});

test('data da assinatura: a hora do servidor, mostrada em Brasília', () => {
  assert.equal(flow.formatEsignMoment('2026-12-10T17:32:00Z'), '10/12/2026 às 14:32 (horário de Brasília)');
  assert.equal(flow.formatEsignMoment(''), '');
  assert.equal(flow.formatEsignMoment('isto não é data'), '');
});

test('assinatura desenhada: medidas conferidas antes de mandar, no mesmo limite do banco', () => {
  assert.equal(flow.signatureBase64('data:image/png;base64,QUJD'), 'QUJD');
  assert.equal(flow.signatureBase64('data:image/jpeg;base64,QUJD'), '');
  assert.equal(flow.signatureBase64(''), '');
  assert.equal(flow.base64ByteLength('QUJD'), 3);
  assert.equal(flow.base64ByteLength('QUI='), 2);

  const limits = esign.ESIGN_SIGNATURE_LIMITS;
  const sized = bytes => `data:image/png;base64,${'A'.repeat(Math.ceil(bytes / 3) * 4)}`;
  assert.match(flow.signatureProblem('', 900, 300), /Desenhe a assinatura/);
  assert.match(flow.signatureProblem(sized(limits.minBytes - 300), 900, 300), /não foi aceita/);
  assert.match(flow.signatureProblem(sized(limits.maxBytes + 300), 900, 300), /pesada demais/);
  assert.equal(flow.signatureProblem(sized(5000), 900, 300), '');
  assert.match(flow.signatureProblem(sized(5000), limits.maxWidth + 1, 300), /não foi aceita/);

  // O quadro exporta numa medida fixa, dentro do que o banco aceita.
  const [, w, h] = pad.match(/const EXPORT_WIDTH = (\d+);\r?\nconst EXPORT_HEIGHT = (\d+);/);
  assert.ok(Number(w) >= limits.minWidth && Number(w) <= limits.maxWidth);
  assert.ok(Number(h) >= limits.minHeight && Number(h) <= limits.maxHeight);
});

test('um toque sem querer não é assinatura: precisa de traço de verdade', () => {
  assert.equal(flow.strokeLength([]), 0);
  assert.equal(flow.esignHasEnoughInk([[{ x: 5, y: 5 }]]), false);
  assert.equal(flow.esignHasEnoughInk([[{ x: 0, y: 0 }, { x: 10, y: 0 }]]), false);
  assert.equal(flow.esignHasEnoughInk([[{ x: 0, y: 0 }, { x: 100, y: 0 }]]), true);
  assert.equal(flow.strokeLength([[{ x: 0, y: 0 }, { x: 3, y: 4 }], [{ x: 0, y: 0 }, { x: 0, y: 10 }]]), 15);
});

// ---------- página do link: o que ela nunca faz ----------

test('código, CPF e assinatura ficam só na memória da página', () => {
  for (const [name, source] of [['página', page], ['leitor', reader], ['quadro', pad], ['passo a passo', flowSource]]) {
    assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB|document\.cookie/, `${name} guarda dado no aparelho`);
  }
  assert.match(page, /name = 'robots';\s*\r?\n\s*meta\.content = 'noindex, nofollow'/, 'página do link precisa de noindex');
});

test('página: a identidade é conferida antes de pedir os dados, e a chave de idempotência é uma só', () => {
  assert.match(page, /step\.id === 'who'[\s\S]{0,200}checkEsignSigner\(\{ token, code: values\.code, cpf: values\.cpf \}\)/);
  // A chave nasce uma vez (useRef): repetir "Assinar" depois de uma queda de rede nunca assina duas vezes.
  assert.match(page, /const idempotencyKey = useRef\(newEsignIdempotencyKey\(\)\)/);
  assert.match(page, /idempotencyKey: idempotencyKey\.current/);
  // Falha de rede ao assinar diz que NADA foi enviado e deixa tentar de novo.
  assert.match(page, /Sua assinatura ainda não foi enviada/);
  // Quem já assinou só baixa o PDF com código e CPF.
  assert.match(page, /downloadSignedEsign\(\{ token, code, cpf \}\)/);
  // O nome e o vínculo do paciente são fixos; o do responsável é escolhido.
  assert.match(page, /relation: role === 'patient' \? 'proprio_paciente' : values\.relation/);
});

test('leitor do PDF: confere o SHA-256 antes de mostrar e não usa eval', () => {
  assert.match(reader, /sha256Hex\(bytes\)/);
  assert.match(reader, /hash !== result\.sha256/);
  assert.match(reader, /isEvalSupported: false/);
  assert.match(reader, /pdfjs-dist\/legacy\/build\/pdf\.min\.mjs/);
  assert.match(reader, /pdf\.worker\.min\.mjs\?url/);
  // Incidente de 11/12/2026: pdfDoc.destroy() não existe no pdf.js 6 (o destroy é da tarefa
  // de carregamento) e a limpeza do efeito derrubava a página inteira ao trocar de passo.
  assert.match(reader, /loadingTask = pdfjs\.getDocument\(/);
  assert.match(reader, /loadingTask\?\.destroy\(\)/);
  assert.doesNotMatch(reader, /pdfDoc\??\.destroy/, 'destroy é da tarefa de carregamento, não do documento');
  // Se o pdf.js não abrir, o arquivo íntegro continua baixável.
  assert.match(reader, /status: 'fallback'/);
  assert.match(reader, /Baixar PDF/);
});

test('quadro de assinatura: o dedo desenha em vez de rolar a página', () => {
  assert.match(pageCss, /canvas\.esg-pad \{[^}]*touch-action: none/);
  assert.match(pad, /onPointerDown=\{down\}/);
  assert.match(pad, /setPointerCapture/);
  // Fundo branco e tinta escura na imagem enviada (legível no PDF final).
  assert.match(pad, /ctx\.fillStyle = '#ffffff'/);
});

test('página: campo com 16px (o iPhone não dá zoom) e nada mais largo que a tela', () => {
  assert.match(pageCss, /\.esg-input \{[^}]*font-size: 16px/);
  assert.match(pageCss, /\.esg-page \*, \.esg-page \*::before, \.esg-page \*::after \{ box-sizing: border-box; \}/);
  assert.match(pageCss, /\.esg-sticky \{[^}]*env\(safe-area-inset-bottom\)/);
});

test('segundo link na mesma aba: a página segue o "#" e monta do zero (incidente de 11/12/2026)', () => {
  // Dois filhos = dois links. Colar o segundo na MESMA aba só muda o "#": o navegador não recarrega e a
  // página seguia mostrando o documento (e a chave de assinatura) do primeiro. Visto no navegador.
  assert.match(page, /addEventListener\('hashchange'/);
  assert.match(page, /removeEventListener\('hashchange'/);
  assert.match(page, /<EsignDocumentView key=\{token \|\| 'sem-link'\} token=\{token\} \/>/);
  assert.doesNotMatch(page, /function EsignDocumentView\(\{ token \}\) \{\s*const \[token\]/);
});

test('rota /documento: montada antes do login e liberada no vercel.json sem afrouxar a CSP', async () => {
  const main = await read('src/main.jsx');
  assert.match(main, /const EsignDocumentPage = lazy\(\(\) => import\('\.\/EsignDocumentPage\.jsx'\)\)/);
  assert.match(main, /const isPublicEsignRoute = path === '\/documento'/);
  assert.match(main, /isPublicEsignRoute \? \(\s*<Suspense fallback=\{null\}>\s*<EsignDocumentPage \/>/);
  // O app com login é o ÚLTIMO ramo da cadeia: a rota pública tem de vir antes dele.
  assert.ok(main.indexOf('<EsignDocumentPage />') < main.lastIndexOf('<AuthProvider>'), 'rota pública tem de vir antes do AuthProvider do app');

  const config = JSON.parse(await read('vercel.json'));
  assert.ok(config.rewrites.some(rule => rule.source === '/documento' && rule.destination === '/index.html'));
  const csp = JSON.stringify(config.headers);
  assert.doesNotMatch(csp, /unsafe-eval/, 'pdf.js roda sem eval: a CSP não pode liberar');
  assert.match(csp, /worker-src 'self' blob:/);
  assert.match(csp, /frame-ancestors 'none'/);
  // Câmera e microfone seguem fechados em /documento: ele cai na regra geral, só as duas salas de consulta ficam de fora.
  const general = config.headers.find(item => item.source.includes('consulta-online|sala-online'));
  assert.match(JSON.stringify(general.headers), /camera=\(\)/);
  assert.ok(!config.headers.some(item => item.source.includes('documento')), '/documento não tem regra própria de cabeçalho');
});

// ---------- painel da administração ----------

test('painel: número da aba nunca vira zero quando não carregou', () => {
  const none = view.esignTabSummary({ counts: null, versions: null });
  assert.equal(none.requests.number, null);
  assert.equal(none.documents.number, null);
  assert.equal(none.verify.number, null);

  const ok = view.esignTabSummary({
    counts: { total: 9, pending: 3, viewed: 2, signed: 3, refused: 0, expired: 1, cancelled: 0, superseded: 0 },
    versions: [
      { document_id: 'd1', status: 'published' },
      { document_id: 'd1', status: 'draft' },
      { document_id: 'd2', status: 'published' },
    ],
  });
  assert.equal(ok.requests.number, 5, 'sem resposta = pendentes + visualizados');
  assert.equal(ok.requests.hint, '1 com prazo vencido');
  assert.equal(ok.requests.alert, true);
  assert.equal(ok.documents.number, 2, 'documentos, não versões');
  assert.equal(ok.documents.hint, '1 rascunho');
  const quiet = view.esignTabSummary({ counts: { total: 1, pending: 1 }, versions: [] });
  assert.equal(quiet.requests.hint, 'sem resposta');
  assert.equal(quiet.requests.alert, false);
});

test('painel: fichas por situação com a contagem de cada uma', () => {
  assert.deepEqual(view.esignStatusChips(null).map(chip => [chip.value, chip.count]).slice(0, 2), [['', null], ['pending', null]]);
  const chips = view.esignStatusChips({ total: 6, pending: 1, viewed: 1, signed: 2, refused: 1, expired: 1, cancelled: 0, superseded: 0 });
  assert.deepEqual(chips.map(chip => chip.label), ['Todos', 'Pendentes', 'Visualizados', 'Assinados', 'Recusados', 'Expirados', 'Cancelados']);
  assert.equal(chips.find(chip => chip.value === 'signed').count, 2);
  assert.ok(!chips.some(chip => chip.value === 'superseded'), 'Substituídos só aparece quando existe');
  assert.ok(view.esignStatusChips({ total: 2, superseded: 2 }).some(chip => chip.value === 'superseded'));
});

test('painel: o que cada linha pode fazer, por situação e por perfil', () => {
  const open = { status: 'pending', request_locked: false, responses: { refusal: 0, doubt: 0 } };
  assert.deepEqual(view.esignRowActions(open, { canManage: true }), ['copy', 'renew', 'cancel']);
  assert.deepEqual(view.esignRowActions(open, { canManage: false }), ['copy'], 'recepção só copia a mensagem');
  assert.deepEqual(view.esignRowActions({ ...open, request_locked: true }, { canManage: true }), ['copy', 'renew', 'release', 'cancel']);
  assert.deepEqual(view.esignRowActions({ ...open, status: 'expired' }, { canManage: true }), ['renew']);

  const signed = { status: 'signed', has_final: true, responses: { refusal: 0, doubt: 1 } };
  assert.deepEqual(view.esignRowActions(signed, { canManage: true }), ['final', 'evidence', 'responses']);
  assert.deepEqual(view.esignRowActions(signed, { canManage: false }), [], 'recepção não baixa PDF assinado');
  assert.deepEqual(view.esignRowActions({ ...signed, has_final: false }, { canManage: true }), ['responses'], 'PDF final ainda gerando');

  const refused = { status: 'refused', version_superseded: false, responses: { refusal: 1, doubt: 0 } };
  assert.deepEqual(view.esignRowActions(refused, { canManage: true }), ['responses', 'resend']);
  assert.deepEqual(view.esignRowActions({ ...refused, version_superseded: true }, { canManage: true }), ['responses'], 'versão substituída não recebe pedido novo');
  assert.deepEqual(view.esignRowActions({ status: 'cancelled', version_superseded: false }, { canManage: true }), ['resend']);
  assert.deepEqual(view.esignRowActions(null, { canManage: true }), []);

  assert.equal(view.esignResponsesLine({ responses: { refusal: 1, doubt: 2 } }), '1 recusa e 2 dúvidas');
  assert.equal(view.esignResponsesLine({ responses: { refusal: 0, doubt: 1 } }), '1 dúvida');
  assert.equal(view.esignResponsesLine({ responses: null }), '');
  for (const action of ['copy', 'renew', 'release', 'final', 'evidence', 'responses', 'resend', 'cancel']) {
    assert.ok(view.ESIGN_ACTION_LABELS[action], `ação ${action} sem rótulo`);
  }
});

test('painel: resumo do envio com o plural certo e sem esconder quem ficou de fora', () => {
  assert.deepEqual(view.esignDispatchSummary({ created: 1 }), ['1 pedido criado.']);
  assert.deepEqual(view.esignDispatchSummary({ created: 3, skipped_existing: 2, skipped_inactive: 1, skipped_unavailable: 1, not_found: 2 }), [
    '3 pedidos criados.',
    '2 pacientes já tinham um pedido valendo deste documento (não foi duplicado).',
    '1 paciente inativo ficou de fora.',
    '1 paciente arquivado ou excluído ficou de fora.',
    '2 pacientes escolhidos não foram encontrados.',
  ]);
  assert.deepEqual(view.esignDispatchSummary({ created: 0, skipped_existing: 1 }), [
    'Nenhum pedido novo foi criado.',
    '1 paciente já tinha um pedido valendo deste documento (não foi duplicado).',
  ]);
});

test('painel: rascunho e versão', () => {
  assert.deepEqual(view.esignPublishIssues({ has_pdf: false, effective_from: null }), ['Anexe o PDF do documento.', 'Informe a data de início da vigência.']);
  assert.deepEqual(view.esignPublishIssues({ has_pdf: true, effective_from: '2027-01-11' }), []);
  assert.equal(view.esignCanSend({ status: 'published', superseded_at: null }), true);
  assert.equal(view.esignCanSend({ status: 'published', superseded_at: '2026-12-10T00:00:00Z' }), false);
  assert.equal(view.esignCanSend({ status: 'draft' }), false);
  assert.equal(view.esignVersionProgress({ counts: { total: 0 } }), 'nenhum pedido ainda');
  assert.equal(view.esignVersionProgress({ counts: { total: 1, signed: 1 } }), '1 de 1 assinou');
  assert.equal(view.esignVersionProgress({ counts: { total: 12, signed: 5 } }), '5 de 12 assinaram');
  assert.equal(view.esignTodayIso(new Date('2026-12-11T01:00:00Z')), '2026-12-10', 'dia da clínica (Brasília), não o do aparelho');
  assert.match(view.esignCancelReasonProblem('ab'), /motivo/);
  assert.match(view.esignCancelReasonProblem('x'.repeat(201)), /200 letras/);
  assert.equal(view.esignCancelReasonProblem('Paciente mudou de cidade'), '');
});

test('painel: janelas fecham pelo hook único e as ações perigosas pedem digitação', () => {
  assert.match(dialogs, /useDismiss\(\{ onClose, busy, guardUnsaved \}\)/);
  assert.match(dialogs, /<DismissPrompt dismiss=\{dismiss\} \/>/);
  assert.doesNotMatch(dialogs + panel, /window\.confirm|[^.\w]confirm\(/, 'nunca confirm() do navegador');
  assert.match(dialogs, /typed\.trim\(\)\.toLowerCase\(\) !== 'publicar'/);
  assert.match(dialogs, /typed\.trim\(\)\.toLowerCase\(\) !== 'excluir'/);
  // A janela de publicar diz que depois não muda e mostra as duas declarações.
  assert.match(dialogs, /a versão não muda mais, nem o PDF/);
  assert.match(dialogs, /version\.declaration_read/);
  assert.match(dialogs, /version\.declaration_means/);
  // Salvar o rascunho de novo nunca cria outro: guarda a versão e a revisão devolvidas.
  assert.match(dialogs, /current\.current = \{ versionId: saved\.version_id, revision: saved\.revision \}/);
  // Nada é enviado sozinho.
  assert.match(dialogs, /Nada é enviado sozinho/);
});

test('painel: abas de pasta, perfis e sem leitura de CPF ou token na lista', () => {
  assert.match(panel, /<FolderTabs/);
  assert.match(panel, /\.\.\.\(canManage \? \[\{ id: ESIGN_TABS\.verify/, 'Conferir provas só para a administração');
  assert.match(panel, /\{tab === ESIGN_TABS\.verify && canManage && <EsignVerifyTab \/>\}/);
  assert.match(panel, /canManage && \(\s*<div className="esp-head-actions">/);
  const requests = requestsTab;
  assert.match(requests, /getEsignRequestLink\(\{ requestId: row\.request_id, origin: window\.location\.origin \}\)/);
  assert.doesNotMatch(requests, /cpf|link_token|access_code/i, 'a lista nunca mostra CPF, token nem código de acesso');
  assert.match(requests, /navigator\.clipboard\.writeText/);
  assert.match(requests, /onOpenCopy\(text\)/, 'sem permissão de copiar, o texto aparece para copiar à mão');
});

test('painel: no celular a tabela vira cartão e a janela sobe de baixo', () => {
  assert.match(panelCss, /@media \(max-width: 1024px\)/);
  assert.match(panelCss, /\.esp-table td::before \{ content: attr\(data-label\)/);
  assert.match(panelCss, /\.esp-overlay \{ align-items: flex-end/);
  assert.match(panelCss, /\.esp-verify \{ grid-template-columns: minmax\(0, 1fr\)/);
  assert.doesNotMatch(panelCss, /grid-template-columns: [^;]*\b1fr\b(?!\))/, 'coluna de grid usa minmax(0, 1fr), nunca 1fr solto');
  assert.doesNotMatch(panelCss, /calc\(\d+ ?\* ?\d*vh\)|\b\d+(?:svh|dvh|vh)\b/, 'altura presa à janela usa var(--vh), nunca vh cru');
  assert.match(panelCss, /var\(--r1-accent\)/);
  assert.doesNotMatch(panelCss, /--r1-navy|--r1-gold|--r1-surface-inverse/, 'ação segue a cor da clínica, não o petróleo fixo');
});

// ---------- Gestão, Resumo, ajuda e assistente ----------

test('Gestão: a aba entra no menu (grupo Documentos), no ícone e só carrega ao abrir', () => {
  assert.match(gestao, /\{ id: 'assinaturas', label: 'Documentos e assinaturas' \}/);
  assert.match(gestao, /ids: \['documentos', 'assinaturas'\]/);
  assert.match(gestao, /^  assinaturas: \(/m, 'aba nova precisa de ícone');
  assert.match(gestao, /const EsignPanel = lazy\(\(\) => import\('\.\.\/esign\/EsignPanel'\)/);
  assert.match(gestao, /section === 'assinaturas' && \(\s*<Suspense[^\n]*\n\s*<EsignPanel canManage=\{isClinicAdmin\} clinicName=\{clinicName\} \/>/);
});

test('Resumo da Gestão: o quadro lê os números dos pedidos junto das outras abas', () => {
  // A conta do quadro mora em utils/gestaoSummary.js e é testada em gestao-resumo.test.mjs.
  assert.match(summaryService, /listEsignRequests\(\{ limit: 1 \}\)/);
  assert.match(summaryService, /esignCounts: esign\?\.counts \?\? null/);
});

test('"Como funciona" e assistente: a aba tem ajuda completa e atalho nos dois espelhos', async () => {
  const { GESTAO_HELP } = await import('../../src/data/screenHelp.js');
  const help = GESTAO_HELP.assinaturas;
  assert.ok(help, 'aba nova precisa de ajuda');
  for (const key of ['title', 'summary', 'actions', 'reading', 'access', 'notes']) assert.ok(help[key]?.length, `ajuda sem ${key}`);
  assert.match(help.notes.join(' '), /Nada é enviado pelo sistema/);

  const front = await read('src/utils/clinicAssistant.js');
  const edge = await read('../supabase/functions/_shared/clinicAssistant.ts');
  const line = /assinaturas: \{ screen: 'gestao', label: 'Documentos e assinaturas' \},/;
  assert.match(front, line);
  assert.match(edge, line);
  assert.doesNotMatch(front.match(line)[0], /everyone/, 'só a administração abre a aba');

  const corpus = await read('../supabase/functions/_shared/assistantHelpCorpus.ts');
  assert.match(corpus, /"id": "GESTAO_HELP\.assinaturas"/, 'rode scripts/sync-assistant-help.mjs depois de mudar screenHelp.js');
});

test('dependência do leitor: pdfjs-dist declarada e só o build "legacy" (celulares antigos) é usado', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.ok(pkg.dependencies['pdfjs-dist'], 'pdfjs-dist fora do package.json');
  assert.doesNotMatch(reader, /pdfjs-dist\/build\//, 'build moderno não roda nos celulares mais antigos');
});
