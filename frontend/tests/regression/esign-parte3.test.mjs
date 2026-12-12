// ============================================================
// Documentos e assinaturas eletrônicas, parte 3 (11/12/2026): o que o painel
// da administração precisa, antes de existir a tela. O que estes testes guardam:
// - a lista de pedidos diz se o pedido está BLOQUEADO (erros de identidade),
//   se já tem PDF final e, só para a administração, quantas recusas e dúvidas
//   tem; recepção recebe nulo nessa contagem;
// - pedido bloqueado e código de acesso do portal bloqueado são duas coisas
//   e saem separadas;
// - a conferência de arquivo por SHA-256 é só da administração, só dentro da
//   própria instituição, só leitura (não entra na trilha) e nunca devolve CPF,
//   assinatura nem IP;
// - a planilha da lista nunca leva CPF, código nem link e trava célula que
//   viraria fórmula no Excel;
// - o serviço que confere arquivo mora à parte de esignService.js (aquele
//   nunca fala em hash).
// O comportamento do banco (chamando as RPCs de verdade, com papéis e
// ROLLBACK) está em supabase/validation/20261211_assinaturas_parte3_scenarios.sql.
// ============================================================

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as panel from '../../src/utils/esignPanel.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = file => readFile(path.join(root, file), 'utf8');
const sql = await read('../supabase/migrations/20261211_assinaturas_parte3.sql');
const sql1 = await read('../supabase/migrations/20261210b_assinaturas_parte1.sql');
const scenarios = await read('../supabase/validation/20261211_assinaturas_parte3_scenarios.sql');
const panelService = await read('src/services/esignPanelService.js');
const adminService = await read('src/services/esignService.js');
const panelUtil = await read('src/utils/esignPanel.js');

const stripSqlComments = text => text.replace(/--[^\r\n]*/g, '');
const stripJsComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\r\n]*/g, '$1');
const code = stripSqlComments(sql);

function functionBody(name) {
  const start = code.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start >= 0, `${name} existe na migration`);
  const tag = /AS \$(\w+)\$/.exec(code.slice(start))[1];
  const from = code.indexOf(`$${tag}$`, start);
  const end = code.indexOf(`$${tag}$`, from + tag.length + 2);
  return code.slice(from, end);
}

test('a migration exige as anteriores e não cria tabela nem muda dado', () => {
  assert.match(code, /Esta migration exige %: aplique 20261210b e 20261210c primeiro\./);
  assert.doesNotMatch(code, /CREATE TABLE|ALTER TABLE|INSERT INTO|UPDATE public\.|DELETE FROM/i, 'parte 3 é só leitura');
});

test('a lista de pedidos mostra bloqueio, PDF final e (só para a administração) recusas e dúvidas', () => {
  const body = functionBody('esign_list_requests');
  assert.match(body, /public\.esign_require\(FALSE\)/, 'a recepção continua lendo a lista');
  assert.match(body, /v_manage BOOLEAN := public\.can_manage_patient_portal\(public\.user_clinic_id\(auth\.uid\(\)\), auth\.uid\(\)\)/);
  assert.match(body, /\(r\.locked_at IS NOT NULL AND r\.status IN \('pending', 'viewed'\)\) AS request_locked/);
  assert.match(body, /EXISTS \(SELECT 1 FROM public\.esign_final_files f WHERE f\.request_id = r\.id\) AS has_final/);
  assert.match(body, /'request_locked', g\.request_locked/);
  assert.match(body, /'has_final', g\.has_final/);
  // a contagem de respostas só sai com v_manage; sem ele vai nulo
  assert.match(body, /WHEN v_manage THEN jsonb_build_object\(\s*'refusal'[\s\S]*?'doubt'[\s\S]*?ELSE NULL END/);
  // continua isolada por instituição e com as chaves de antes
  assert.match(body, /WHERE r\.clinic_id = v_clinic/);
  for (const key of ['request_id', 'patient_name', 'status', 'signer_role', 'missing', 'portal_state', 'disciplines', 'version_superseded']) {
    assert.ok(body.includes(`'${key}'`), `a linha continua trazendo ${key}`);
  }
  // não devolve texto de recusa, CPF, token nem assinatura
  assert.doesNotMatch(body, /reason_encrypted|token|cpf|signature|ip_address|user_agent/i);
});

test('a lista nova é a da parte 1 mais três chaves: mesma assinatura, mesmas permissões, nenhuma chave perdida', () => {
  const sig = /CREATE OR REPLACE FUNCTION public\.esign_list_requests\(([^)]*)\)\s+RETURNS (\w+)/;
  const old = sig.exec(stripSqlComments(sql1));
  const now = sig.exec(code);
  assert.ok(old && now, 'as duas versões existem');
  assert.equal(now[1], old[1], 'mesma assinatura');
  assert.equal(now[2], old[2], 'mesmo tipo de retorno');
  const keys = body => [...body.matchAll(/'(\w+)', (?:g|v)\.?\w*/g)].map(item => item[1]);
  const oldKeys = new Set(keys(stripSqlComments(sql1).slice(stripSqlComments(sql1).indexOf('esign_list_requests(p_filters'))));
  const newKeys = new Set(keys(functionBody('esign_list_requests')));
  for (const key of ['request_id', 'patient_id', 'patient_name', 'status', 'portal_state', 'disciplines', 'missing', 'due_at']) {
    assert.ok(oldKeys.has(key) || key === 'missing', `${key} já existia`);
    assert.ok(newKeys.has(key) || functionBody('esign_list_requests').includes(`'${key}'`), `${key} continua`);
  }
  for (const key of ['request_locked', 'has_final', 'responses']) {
    assert.ok(functionBody('esign_list_requests').includes(`'${key}'`), `${key} é novo`);
    assert.ok(!stripSqlComments(sql1).includes(`'${key}'`), `${key} não existia na parte 1`);
  }
});

test('conferir arquivo: só a administração, só da própria instituição, só leitura, sem dado pessoal', () => {
  const body = functionBody('esign_find_by_hash');
  assert.match(body, /v_clinic UUID := public\.esign_require\(TRUE\)/, 'administração (esign_require(TRUE))');
  assert.match(body, /v\.clinic_id = v_clinic AND v\.original_sha256 = v_hash/);
  assert.match(body, /f\.clinic_id = v_clinic AND k\.sha = v_hash/);
  assert.match(body, /\^\[0-9a-f\]\{64\}\$/, 'confere 64 hexadecimais');
  assert.match(body, /regexp_replace\(COALESCE\(p_hash, ''\), '\\s\+', '', 'g'\)/, 'ignora espaço e quebra de linha colados');
  assert.doesNotMatch(body, /esign_log_event|INSERT|UPDATE|DELETE/i, 'conferir não grava nada, nem na trilha');
  assert.doesNotMatch(body, /signature|ip_address|user_agent|signer_cpf|final_pdf|evidence_pdf|content/i, 'não devolve CPF, assinatura, IP nem o arquivo');
  assert.match(body, /v_matches JSONB/);
  // o nome do parâmetro não diz "sha256": o serviço que o chama não cabe no veto do esignService
  assert.match(code, /FUNCTION public\.esign_find_by_hash\(p_hash TEXT\)/);
});

test('permissões: as duas funções são de quem está logado, nunca do anon', () => {
  const grants = /DO \$esign3_grants\$([\s\S]*?)\$esign3_grants\$/.exec(code)[1];
  assert.match(grants, /'esign_list_requests\(jsonb\)'/);
  assert.match(grants, /'esign_find_by_hash\(text\)'/);
  assert.match(grants, /REVOKE ALL ON FUNCTION public\.%s FROM PUBLIC, anon/);
  assert.match(grants, /GRANT EXECUTE ON FUNCTION public\.%s TO authenticated/);
  assert.doesNotMatch(grants, /service_role/);
});

test('o roteiro de validação da parte 3 existe e cobre os cenários combinados', () => {
  assert.match(scenarios, /^BEGIN;/m);
  assert.match(scenarios, /^ROLLBACK;\s*$/m);
  const cases = [...scenarios.matchAll(/cenario (\d) falhou/g)].map(item => Number(item[1]));
  for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) assert.ok(cases.includes(n), `cenário ${n} existe`);
  for (const part of [
    'request_locked', 'has_final', 'portal_state', 'esign_find_by_hash', 'esign_release_request',
    'recepção', 'outra instituição', 'esign_verify_chain', 'esign.events_before',
  ]) {
    assert.ok(scenarios.includes(part), `o roteiro cobre ${part}`);
  }
});

test('serviço do painel: só RPCs, sem tabela, sem fallback; e o serviço da parte 1 segue sem hash', () => {
  const service = stripJsComments(panelService);
  assert.match(service, /supabase\.rpc\('esign_find_by_hash', \{ p_hash: hash \}\)/);
  assert.match(service, /supabase\.rpc\('esign_list_requests'/);
  assert.doesNotMatch(service, /\.from\(|localStorage|sessionStorage|catch\s*\(\w*\)\s*\{\s*return/);
  assert.match(service, /isMissingEsignSchema\(error\)\) throw new Error\(ESIGN_PARTE3_HINT\)/);
  // a conferência fala em hash num arquivo à parte; esignService.js continua sem
  assert.doesNotMatch(stripJsComments(adminService), /sha256|digest\(|esign_find_by_hash/i);
});

test('a conferência usa só RPCs que existem nas migrations', () => {
  for (const rpc of ['esign_find_by_hash', 'esign_list_requests']) {
    assert.match(code, new RegExp(`CREATE OR REPLACE FUNCTION public\\.${rpc}\\(`), `${rpc} está na migration`);
    assert.ok(panelService.includes(`'${rpc}'`), `o serviço chama ${rpc}`);
  }
});

test('hash: normaliza o que se cola e recusa o que não é SHA-256', () => {
  const good = 'a'.repeat(64);
  assert.deepEqual(panel.normalizeFileHash(good), { hash: good, error: '' });
  assert.equal(panel.normalizeFileHash(`  ${good.toUpperCase()}\r\n`).hash, good, 'maiúscula, espaço e quebra de linha');
  assert.equal(panel.normalizeFileHash(`${'ab'.repeat(16)} ${'cd'.repeat(16)}`).error, '', 'copiado em dois pedaços');
  for (const bad of ['', '   ', null, undefined, 'abc', 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
    assert.notEqual(panel.normalizeFileHash(bad).error, '', `recusa ${JSON.stringify(bad)}`);
  }
});

test('hash de arquivo: calcula o mesmo SHA-256 do banco', async () => {
  // SHA-256 de "abc" (vetor padrão)
  assert.equal(
    await panel.sha256Hex(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    await panel.sha256Hex(new Uint8Array(0)),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
});

test('resultado da conferência: acha em palavras simples e "não achei" nunca vira "é falso"', () => {
  const none = panel.describeFileMatches({ found: false, matches: [] });
  assert.equal(none.found, false);
  assert.match(none.title, /Não achei/);
  assert.match(none.note, /não prova que ele seja falso/);
  assert.doesNotMatch(`${none.title} ${none.note}`, /fraud|falsific|adulter/i);

  const original = panel.describeFileMatches({ found: true, matches: [
    { kind: 'original', title: 'Política', version_label: '01/2027' },
  ] });
  assert.equal(original.found, true);
  assert.match(original.items[0].text, /^PDF original da versão: Política, versão 01\/2027\.$/);

  const signed = panel.describeFileMatches({ found: true, matches: [
    { kind: 'final', title: 'Política', version_label: '01/2027', patient_name: 'Ana Souza', signer_role: 'guardian', signed_at: '2026-12-09T14:20:00Z' },
  ] });
  assert.match(signed.items[0].text, /PDF assinado de Ana Souza \(responsável\): Política, versão 01\/2027, assinado em 09\/12\/2026\./);
  assert.match(signed.note, /trilha desta instituição/);

  const evidence = panel.describeFileMatches({ found: true, matches: [{ kind: 'evidence', title: 'T', version_label: '1', patient_name: 'Ana' }] });
  assert.match(evidence.items[0].text, /^Relatório de evidências de Ana/);
  // tipos do banco = tipos da tela
  assert.deepEqual(Object.keys(panel.ESIGN_FILE_KINDS).sort(), ['evidence', 'final', 'original']);
  for (const kind of Object.keys(panel.ESIGN_FILE_KINDS)) assert.ok(sql.includes(`'${kind}'`), `${kind} existe na migration`);
});

test('pendências do pedido: pedido bloqueado e código bloqueado saem separados', () => {
  const base = { status: 'pending', missing: [], portal_state: 'ok', request_locked: false };
  assert.deepEqual(panel.esignRequestIssues(base), []);
  assert.deepEqual(panel.esignRequestIssues({ ...base, missing: ['cpf_paciente'] }), ['Falta: CPF do paciente.']);
  const locked = panel.esignRequestIssues({ ...base, status: 'viewed', request_locked: true });
  assert.equal(locked.length, 1);
  assert.match(locked[0], /^Pedido bloqueado/);
  assert.deepEqual(panel.esignRequestIssues({ ...base, portal_state: 'locked' }), ['Código bloqueado']);
  const both = panel.esignRequestIssues({ ...base, request_locked: true, portal_state: 'none', missing: ['responsavel_cpf', 'responsavel_nome'] });
  assert.equal(both.length, 3);
  // pedido já encerrado não mostra pendência de cadastro
  for (const status of ['signed', 'refused', 'cancelled', 'superseded']) {
    assert.deepEqual(panel.esignRequestIssues({ ...base, status, request_locked: true, missing: ['cpf_paciente'] }), [], status);
  }
  // expirado ainda mostra o que impediria renovar e assinar
  assert.equal(panel.esignRequestIssues({ ...base, status: 'expired', missing: ['cpf_paciente'] }).length, 1);
  assert.deepEqual(panel.esignRequestIssues(null), []);
});

test('liberar pedido só aparece em pedido aberto e bloqueado', () => {
  assert.equal(panel.canReleaseEsignRequest({ status: 'viewed', request_locked: true }), true);
  assert.equal(panel.canReleaseEsignRequest({ status: 'pending', request_locked: false }), false);
  assert.equal(panel.canReleaseEsignRequest({ status: 'signed', request_locked: true }), false);
  assert.equal(panel.canReleaseEsignRequest(null), false);
  // assinado sem PDF final = "gerando", não perdido
  assert.equal(panel.esignFinalPending({ status: 'signed', has_final: false }), true);
  assert.equal(panel.esignFinalPending({ status: 'signed', has_final: true }), false);
  assert.equal(panel.esignFinalPending({ status: 'pending', has_final: false }), false);
});

test('contagem de recusas e dúvidas: recepção (nulo) não recebe número nenhum', () => {
  assert.deepEqual(panel.esignResponseCounts({ responses: { refusal: 1, doubt: 2 } }), { refusal: 1, doubt: 2 });
  assert.equal(panel.esignResponseCounts({ responses: null }), null);
  assert.equal(panel.esignResponseCounts({}), null);
  assert.deepEqual(panel.esignResponseCounts({ responses: { refusal: 'x' } }), { refusal: 0, doubt: 0 });
});

test('planilha: ponto e vírgula, acento certo, sem CPF, código nem link', () => {
  const csv = panel.buildEsignRequestsCsv([
    {
      patient_name: 'Ana Souza', title: 'Política de agendamentos', version_label: '01/2027', signer_role: 'guardian',
      status: 'signed', due_at: '2026-12-25T03:00:00+00:00', first_viewed_at: '2026-12-08T14:00:00+00:00',
      signed_at: '2026-12-09T14:20:00+00:00', missing: [], portal_state: 'ok', request_locked: false,
    },
    {
      patient_name: 'Bruno Lima', title: 'Política de agendamentos', version_label: '01/2027', signer_role: 'patient',
      status: 'pending', due_at: '2026-12-25T03:00:00+00:00', first_viewed_at: null, signed_at: null,
      missing: ['cpf_paciente'], portal_state: 'locked', request_locked: true,
      cpf: '52998224725', access_code: 'K7M-2PQ', token: 'segredo', link: 'https://x/documento#segredo',
    },
  ]);
  assert.ok(csv.startsWith('\uFEFFPaciente;Documento;Versão;Quem assina;Situação;Prazo;Visto em;Assinado em;Pendências\r\n'));
  const lines = csv.trim().split('\r\n');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^Ana Souza;Política de agendamentos;01\/2027;Responsável;Assinado;25\/12\/2026;08\/12\/2026;09\/12\/2026;$/);
  assert.match(lines[2], /^Bruno Lima;.*;Paciente;Pendente;25\/12\/2026;;;"?Falta: CPF do paciente\. Pedido bloqueado/);
  assert.doesNotMatch(csv, /52998224725|K7M-2PQ|segredo|documento#/, 'nada de CPF, código, token nem link');
  assert.equal(panel.buildEsignRequestsCsv([]).trim().split('\r\n').length, 1, 'lista vazia: só o cabeçalho');
  assert.equal(panel.buildEsignRequestsCsv(null).trim().split('\r\n').length, 1);
});

test('planilha: célula que viraria fórmula no Excel é travada; aspas e quebras ficam corretas', () => {
  assert.equal(panel.csvCell('=1+1'), "'=1+1");
  assert.equal(panel.csvCell('+55 71 9'), "'+55 71 9");
  assert.equal(panel.csvCell('-cmd'), "'-cmd");
  assert.equal(panel.csvCell('@SOMA(A1)'), "'@SOMA(A1)");
  assert.equal(panel.csvCell('\tx'), "'\tx");
  assert.equal(panel.csvCell('João'), 'João');
  assert.equal(panel.csvCell('a;b'), '"a;b"');
  assert.equal(panel.csvCell('disse "oi"'), '"disse ""oi"""');
  assert.equal(panel.csvCell('linha1\r\nlinha2'), 'linha1 linha2');
  assert.equal(panel.csvCell(null), '');
  assert.equal(panel.csvCell(0), '0');
  // um paciente com nome de fórmula não vira fórmula na lista
  const csv = panel.buildEsignRequestsCsv([{ patient_name: '=HYPERLINK("http://x")', title: 'T', status: 'pending' }]);
  assert.match(csv, /\r\n"'=HYPERLINK\(""http:\/\/x""\)";T;/);
});

test('nome do arquivo e teto da planilha', () => {
  assert.equal(panel.esignExportFileName('2026-12-11'), 'assinaturas-2026-12-11.csv');
  assert.equal(panel.esignExportFileName('2026-12-11T10:00:00Z'), 'assinaturas-2026-12-11.csv');
  assert.equal(panel.esignExportFileName(''), 'assinaturas-lista.csv');
  assert.equal(panel.ESIGN_EXPORT_PAGE, 200, 'o banco limita a página a 200');
  assert.equal(panel.ESIGN_EXPORT_MAX_ROWS % panel.ESIGN_EXPORT_PAGE, 0);
  // o serviço avisa que cortou, nunca entrega lista cortada calada
  assert.match(panelService, /truncated: rows\.length < total/);
});

test('o util do painel não depende de rede nem de tela', () => {
  const source = stripJsComments(panelUtil);
  assert.doesNotMatch(source, /supabase|fetch\(|document\.|window\.|localStorage/);
});
