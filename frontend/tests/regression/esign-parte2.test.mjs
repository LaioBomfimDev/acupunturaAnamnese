// ============================================================
// Documentos e assinaturas eletrônicas, parte 2 (11/12/2026): o que o
// paciente ou responsável faz pelo link (ler, confirmar identidade, assinar,
// recusar, tirar dúvida), o PDF final com a folha de formalização e o
// relatório de evidências. O que estes testes guardam:
// - as três tabelas novas (assinatura, PDF final, respostas) nascem fechadas
//   e só crescem (nada de UPDATE/DELETE/TRUNCATE);
// - o que identifica a pessoa (nome, CPF, imagem da assinatura, IP) fica
//   cifrado no banco e nunca entra na trilha;
// - a hora da assinatura e o SHA-256 do PDF final são do banco, nunca do
//   aparelho nem da Edge Function;
// - a identidade (código de acesso + CPF) é conferida no banco, com a MESMA
//   resposta para código errado e CPF errado e travando no 5º erro;
// - as RPCs do portal são só do service_role; as da administração, só de
//   quem passa em esign_require(TRUE);
// - a Edge Function esign-portal só devolve campos da lista pública, limita
//   o uso e nunca põe CPF, código ou token em log;
// - o PDF entregue a quem assinou mostra o CPF mascarado; o inteiro só vai
//   no relatório de evidências (que só a administração baixa);
// - as listas da tela e do PDF são as mesmas do banco.
// O comportamento do banco (chamando as RPCs de verdade, com papéis e
// ROLLBACK) está em supabase/validation/20261210c_assinaturas_parte2_scenarios.sql.
// ============================================================

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esign from '../../src/utils/esign.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = file => readFile(path.join(root, file), 'utf8');
const sql = await read('../supabase/migrations/20261210c_assinaturas_parte2.sql');
const sql1 = await read('../supabase/migrations/20261210b_assinaturas_parte1.sql');
const edge = await read('../supabase/functions/esign-portal/index.ts');
const pdfSource = await read('../supabase/functions/_shared/esignPdf.ts');
const portalService = await read('src/services/esignPortalService.js');
const adminService = await read('src/services/esignService.js');
const pdf = await import(pathToFileURL(path.join(root, '../supabase/functions/_shared/esignPdf.ts')).href);

const stripSqlComments = text => text.replace(/--[^\r\n]*/g, '');
const stripJsComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\r\n]*/g, '$1');

const NEW_TABLES = ['esign_signatures', 'esign_final_files', 'esign_responses'];
const PORTAL_RPCS = [
  'esign_portal_open', 'esign_portal_original', 'esign_portal_authorize', 'esign_portal_sign',
  'esign_portal_respond', 'esign_portal_final_input', 'esign_portal_store_final', 'esign_portal_read_final',
];
const ADMIN_RPCS = ['esign_read_final', 'esign_release_request', 'esign_read_responses'];

function functionBody(name, source = sql) {
  const start = source.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start >= 0, `${name} existe na migration`);
  const tag = /AS \$(\w+)\$/.exec(source.slice(start))[1];
  const from = source.indexOf(`$${tag}$`, start);
  const end = source.indexOf(`$${tag}$`, from + tag.length + 2);
  return source.slice(from, end);
}

function definition(name) {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start >= 0, `${name} existe na migration`);
  return sql.slice(start, sql.indexOf('AS $', start));
}

function header(name) {
  const match = new RegExp(`FUNCTION public\\.${name}\\(([^)]*)\\)`).exec(sql);
  assert.ok(match, `${name} tem assinatura`);
  return match[1];
}

function checkList(constraint) {
  const match = new RegExp(`CONSTRAINT ${constraint}[\\s\\S]*?IN \\(([^)]*)\\)`).exec(stripSqlComments(sql));
  assert.ok(match, `${constraint} existe`);
  return [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]);
}

test('as três tabelas novas nascem fechadas: RLS ligada, sem policy, sem acesso direto', () => {
  const lock = /DO \$esign2_lock_tables\$[\s\S]*?\$esign2_lock_tables\$;/.exec(sql);
  assert.ok(lock, 'bloco que tranca as tabelas');
  for (const table of NEW_TABLES) {
    assert.match(lock[0], new RegExp(`'${table}'`), `${table} entra no bloco que tranca`);
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table} \\(`), `${table} existe`);
  }
  assert.match(lock[0], /ENABLE ROW LEVEL SECURITY/);
  assert.match(lock[0], /REVOKE ALL ON TABLE public\.%I FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(stripSqlComments(sql), /CREATE POLICY/i, 'sem policy: só RPC chega às tabelas');
  assert.doesNotMatch(stripSqlComments(sql), /GRANT (SELECT|INSERT|UPDATE|DELETE|ALL)[^;]*ON TABLE/i, 'nenhum GRANT direto em tabela');
  // Sem chave estrangeira para patients: a exclusão de paciente não passa a depender destas tabelas.
  for (const table of NEW_TABLES) {
    const block = new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table} \\(([\\s\\S]*?)\\n\\);`).exec(sql)[1];
    assert.doesNotMatch(block, /REFERENCES public\.patients/, `${table} sem FK para patients`);
    assert.doesNotMatch(block, /\bpatient_id\b/, `${table} não guarda patient_id (o vínculo é pelo pedido)`);
  }
});

test('assinatura, PDF final e respostas só crescem: UPDATE, DELETE e TRUNCATE são barrados', () => {
  const guard = functionBody('esign_guard_append_only');
  assert.match(guard, /RAISE EXCEPTION[\s\S]*ERRCODE = '42501'/, 'o gatilho recusa com 42501');
  const creation = /FOREACH v_table IN ARRAY ARRAY\[([^\]]*)\][\s\S]*?trg_%s_append_only BEFORE UPDATE OR DELETE[\s\S]*?trg_%s_truncate BEFORE TRUNCATE/.exec(sql);
  assert.ok(creation, 'cria os dois gatilhos por tabela');
  for (const table of NEW_TABLES) assert.match(creation[1], new RegExp(`'${table}'`), `${table} tem os gatilhos`);
});

test('tamanho e SHA-256 do PDF final são do banco: o gatilho preenche e nada recebe hash de fora', () => {
  const fill = functionBody('esign_final_files_fill');
  assert.match(fill, /NEW\.final_size := octet_length\(NEW\.final_pdf\)/);
  assert.match(fill, /NEW\.final_sha256 := encode\(extensions\.digest\(NEW\.final_pdf, 'sha256'\), 'hex'\)/);
  assert.match(fill, /NEW\.evidence_sha256 := encode\(extensions\.digest\(NEW\.evidence_pdf, 'sha256'\), 'hex'\)/);
  assert.doesNotMatch(header('esign_portal_store_final'), /sha|size/i, 'quem guarda o PDF não manda hash nem tamanho');
  assert.match(sql, /BEFORE INSERT ON public\.esign_final_files/);
  // Só PDF de verdade (%PDF-) e de tamanho razoável.
  assert.match(sql, /substring\(final_pdf FROM 1 FOR 5\) = '\\x255044462d'::bytea/);
  assert.match(sql, /final_size BETWEEN 100 AND 10485760/);
  // Duas montagens ao mesmo tempo: vale a primeira que o banco guardou.
  assert.match(functionBody('esign_portal_store_final'), /ON CONFLICT ON CONSTRAINT esign_final_files_pkey DO NOTHING/);
  assert.match(edge, /Mesmo que outra montagem tenha guardado primeiro, vale o que está no banco\.\s*\r?\n\s*return await readStored/);
});

test('o que identifica a pessoa fica cifrado e nunca entra na trilha', () => {
  const sign = functionBody('esign_portal_sign');
  assert.match(sign, /extensions\.pgp_sym_encrypt\(v_name/, 'nome digitado cifrado');
  assert.match(sign, /extensions\.pgp_sym_encrypt\(public\.esign_digits\(v_cpf\), v_key\)/, 'CPF cifrado');
  assert.match(sign, /extensions\.pgp_sym_encrypt_bytea\(v_png/, 'imagem da assinatura cifrada');
  assert.match(sign, /extensions\.pgp_sym_encrypt\(\s*jsonb_build_object\(\s*'ip'[\s\S]*?'user_agent'[\s\S]*?\)::text, v_key\)/, 'IP e aparelho cifrados');
  for (const column of ['signer_name_encrypted', 'registered_name_encrypted', 'signer_cpf_encrypted', 'signature_png_encrypted']) {
    assert.match(sql, new RegExp(`${column} BYTEA NOT NULL`), `${column} é bytea`);
  }
  // Nenhum esign_log_event leva nome, CPF, IP ou a imagem.
  for (const name of [...PORTAL_RPCS, ...ADMIN_RPCS, 'esign_portal_check_signer', 'esign_portal_gate']) {
    const body = stripSqlComments(functionBody(name));
    for (const call of body.matchAll(/esign_log_event\(([\s\S]*?)\);/g)) {
      assert.doesNotMatch(call[1], /p_name|p_cpf|v_cpf|v_name|v_png|v_client|p_client|signer_name|registered|signature_png|signature_b64|signature_sha/i, `${name}: a trilha não leva dado pessoal`);
    }
  }
});

test('a hora da assinatura é a do servidor: não existe parâmetro de data na RPC', () => {
  const params = header('esign_portal_sign');
  assert.doesNotMatch(params, /signed_at|_at\b|date|time/i, 'quem assina não manda hora');
  const sign = functionBody('esign_portal_sign');
  assert.match(sign, /v_now TIMESTAMPTZ := pg_catalog\.clock_timestamp\(\)/);
  assert.match(sign, /signed_at\s*\)[\s\S]*?v_now\s*\)/, 'a assinatura grava v_now');
});

test('identidade: código + CPF conferidos no banco, mesma resposta para os dois erros, trava no 5º', () => {
  const check = functionBody('esign_portal_check_signer');
  assert.match(check, new RegExp(`c_max_attempts CONSTANT INTEGER := ${esign.ESIGN_MAX_ATTEMPTS};`), 'tentativas = as da tela');
  // Os dois são calculados antes de decidir (sem "&&" curto que denuncie qual errou).
  assert.match(check, /v_ok_code := [^;]*;\s*\r?\n\s*v_ok_cpf := [^;]*;/);
  assert.equal([...check.matchAll(/jsonb_build_object\('status', 'failed'/g)].length, 2, 'uma resposta de erro só (com e sem contagem)');
  assert.doesNotMatch(check, /'status', 'wrong_code'|'status', 'wrong_cpf'|'bad_code'|'bad_cpf'/, 'nada que diga qual dos dois errou');
  // Sem código ativo ou sem CPF no cadastro: indisponível, e isso NÃO conta como erro de quem assina.
  assert.match(check, /'status', 'unavailable'/);
  // Travou: nem a identidade certa passa até a administração liberar.
  assert.match(check, /IF p_count AND v_req\.locked_at IS NOT NULL THEN\s*\r?\n\s*RETURN jsonb_build_object\('status', 'locked'/);
  assert.match(check, /'pedido_travado'/);
  // A assinatura confere a identidade DEPOIS de validar a entrada, e a entrada ruim não gasta tentativa.
  const sign = functionBody('esign_portal_sign');
  const counting = sign.indexOf('esign_portal_check_signer(v_id, p_code, p_cpf, TRUE)');
  assert.ok(counting > 0, 'a assinatura confere a identidade contando tentativa');
  assert.ok(sign.lastIndexOf("'invalid_input'", counting) > 0, 'há recusa de entrada ruim antes da conferência que conta');
  assert.equal(sign.slice(counting).includes("'invalid_input'"), false, 'depois de contar tentativa, nada mais recusa por entrada ruim');
});

test('assinar: concordâncias marcadas, nome completo, vínculo do papel e PNG conferido pelo banco', () => {
  const sign = functionBody('esign_portal_sign');
  assert.match(sign, /IF p_agree_read IS NOT TRUE OR p_agree_means IS NOT TRUE THEN/);
  const limits = esign.ESIGN_SIGNATURE_LIMITS;
  assert.match(sign, new RegExp(`octet_length\\(v_png\\) NOT BETWEEN ${limits.minBytes} AND ${limits.maxBytes}`));
  assert.match(sign, new RegExp(`v_width NOT BETWEEN ${limits.minWidth} AND ${limits.maxWidth} OR v_height NOT BETWEEN ${limits.minHeight} AND ${limits.maxHeight}`));
  assert.match(sign, /'\\x89504e470d0a1a0a'::bytea/, 'cabeçalho PNG');
  // Mesma chave de idempotência: repete sem duplicar, mas só com a identidade certa.
  assert.match(sign, /idempotency_key = p_idempotency_key/);
  assert.match(sign, /esign_portal_check_signer\(v_id, p_code, p_cpf, FALSE\)/, 'repetir exige identidade, sem contar tentativa');
  // Tela e banco: vínculos e papéis.
  assert.deepEqual(
    [...esign.ESIGN_RELATIONS.map(item => item.value)].sort(),
    [...checkList('esign_signatures_relation_check')].sort(),
    'vínculos da tela = CHECK do banco',
  );
  assert.match(sql, /signer_role = 'patient' AND declared_relation = 'proprio_paciente'/);
  assert.match(sql, /signer_role = 'guardian' AND declared_relation <> 'proprio_paciente'/);
  assert.deepEqual(esign.esignRelationsFor('patient').map(item => item.value), ['proprio_paciente']);
  assert.ok(esign.esignRelationsFor('guardian').every(item => item.value !== 'proprio_paciente'));
  assert.match(sql, /agreed_read IS TRUE AND agreed_means IS TRUE/, 'o CHECK repete: concordância marcada ou não grava');
});

test('dúvida só com o token e no máximo 3; recusa pede a identidade e fecha o pedido', () => {
  const respond = functionBody('esign_portal_respond');
  assert.match(respond, /IF v_count >= 3 THEN/);
  assert.match(respond, /'too_many'/);
  assert.match(respond, /esign_portal_check_signer\(v_id, p_code, p_cpf, TRUE\)/, 'recusa confere a identidade');
  assert.match(respond, /status = 'refused'/);
  assert.match(sql, /CONSTRAINT esign_responses_kind_check CHECK \(kind IN \('refusal', 'doubt'\)\)/);
});

test('portal só do service_role; administração só de quem passa em esign_require(TRUE)', () => {
  const grants = /DO \$esign2_grants\$[\s\S]*?\$esign2_grants\$;/.exec(sql)[0];
  const portalList = /-- Portal: SÓ a Edge Function[\s\S]*?\] LOOP[\s\S]*?END LOOP;/.exec(grants)[0];
  for (const name of PORTAL_RPCS) {
    assert.match(portalList, new RegExp(`'${name}\\(`), `${name} é do portal`);
    const def = definition(name);
    assert.match(def, /SECURITY DEFINER/, `${name} é SECURITY DEFINER`);
    assert.match(def, /SET search_path = pg_catalog/, `${name} com search_path fechado`);
  }
  assert.match(portalList, /REVOKE ALL ON FUNCTION public\.%s FROM PUBLIC, anon, authenticated/);
  assert.match(portalList, /GRANT EXECUTE ON FUNCTION public\.%s TO service_role/);
  assert.doesNotMatch(portalList, /TO [^;]*authenticated/, 'quem está logado não chama o portal');
  const adminList = /-- Administração\.[\s\S]*?END LOOP;/.exec(grants)[0];
  for (const name of ADMIN_RPCS) {
    assert.match(adminList, new RegExp(`'${name}\\(`), `${name} é da administração`);
    assert.match(functionBody(name), /esign_require\(TRUE\)/, `${name} exige a administração`);
  }
  assert.match(adminList, /GRANT EXECUTE ON FUNCTION public\.%s TO authenticated/);
  // As internas não são chamáveis por ninguém de fora.
  for (const internal of ['esign_portal_gate(uuid)', 'esign_portal_check_signer(uuid,text,text,boolean)', 'esign_guard_append_only()']) {
    assert.match(grants, new RegExp(`'${internal.replace(/[()]/g, '\\$&')}'`), `${internal} revogada`);
  }
});

test('baixar o PDF final e as evidências entra na trilha, e só existe esses dois arquivos', () => {
  const read = functionBody('esign_read_final');
  assert.match(read, /p_kind NOT IN \('final', 'evidence'\)/);
  assert.match(read, /'pdf_final_baixado'/);
  assert.match(read, /'evidencias_baixadas'/);
  assert.match(functionBody('esign_release_request'), /'pedido_liberado'/);
});

test('o PDF final é gerado DEPOIS da assinatura gravada, e só quando o pedido está assinado', () => {
  for (const name of ['esign_portal_final_input', 'esign_portal_store_final']) {
    assert.match(functionBody(name), /v_req\.status <> 'signed'/, `${name} só para pedido assinado`);
  }
  // Na Edge: a assinatura volta mesmo se o PDF falhar (final_pending), e o próximo acesso refaz.
  const noComments = stripJsComments(edge);
  assert.match(noComments, /try \{\s*final = await ensureFinal\(/);
  assert.match(noComments, /final_pending: !final/);
  assert.match(noComments, /action === 'download_final'[\s\S]*await ensureFinal\(/, 'baixar depois também gera, se faltar');
});

test('Edge Function esign-portal: lista pública fechada, limites de uso e log sem dado pessoal', () => {
  const code = stripJsComments(edge);
  // Nada de dado pessoal ou chave interna na resposta.
  const keys = /const PUBLIC_KEYS = new Set\(\[([\s\S]*?)\]\);/.exec(code)[1];
  for (const forbidden of ['request_id', 'signature_id', 'signer_cpf', 'signer_name', 'cpf', 'code', 'token', 'client', 'events', 'access_code']) {
    assert.doesNotMatch(keys, new RegExp(`'${forbidden}'`), `${forbidden} nunca sai pela resposta pública`);
  }
  assert.match(code, /publicShape\(/);
  // Limites por link, por rede e do download.
  for (const name of ['esign-portal-read', 'esign-portal-identity', 'esign-portal-ip', 'esign-portal-download']) {
    assert.match(code, new RegExp(`'${name}'`), `${name} é usado`);
    const env = name.toUpperCase().replace(/-/g, '_');
    assert.match(code, new RegExp(`EDGE_RATE_LIMIT_${env}_WINDOW_SECONDS`), `${name} tem janela padrão`);
    assert.match(code, new RegExp(`EDGE_RATE_LIMIT_${env}_MAX_REQUESTS`), `${name} tem máximo padrão`);
  }
  assert.match(code, /enforceEdgeRateLimit\(/);
  assert.match(code, /readEnvironment: readRateEnvironment/);
  // Token vem no corpo, com formato fixo; o banco só vê o hash.
  assert.match(code, /const TOKEN_PATTERN = \/\^\[A-Za-z0-9_-\]\{43\}\$\//);
  assert.match(code, /tokenHash = await sha256Hex\(token\)/);
  // Log: só correlationId, operação e ação; nunca CPF, código, nome, token ou IP.
  const logs = [...code.matchAll(/logOperationalEvent\(([\s\S]*?)\);/g)].map(item => item[1]);
  assert.ok(logs.length >= 2, 'registra falha de PDF e falha geral');
  for (const log of logs) {
    assert.doesNotMatch(log, /cpf|code|token|name|ip\b|body/i, 'log sem dado pessoal');
  }
  assert.doesNotMatch(code, /console\.(log|info|debug|error|warn)/, 'nada de console com dado da pessoa');
  // Erro de servidor é frase genérica.
  assert.match(code, /jsonResponse\(\{ error: GENERIC_ERROR \}, 500\)/);
  // A biblioteca de PDF é fixada na versão e só carrega quando precisa montar.
  assert.match(code, /await import\('npm:pdf-lib@1\.17\.1'\)/);
  assert.doesNotMatch(code, /^import .*pdf-lib/m, 'sem import estático da biblioteca');
  // O corpo cabe uma assinatura (PNG até 150 KB em base64) e nada além disso.
  assert.match(code, /const MAX_BODY_BYTES = 262_144;/);
  assert.match(code, /body\.agreeRead === true/);
  assert.match(code, /body\.agreeMeans === true/);
});

test('Edge Function: a conferência de identidade acontece no banco, nunca aqui', () => {
  const code = stripJsComments(edge);
  assert.doesNotMatch(code, /supabaseAdmin\s*\.from\(/, 'nenhuma tabela lida direto');
  assert.doesNotMatch(code, /access_code|responsavel_cpf|patients/, 'a função não lê cadastro');
  for (const rpcName of PORTAL_RPCS) assert.match(code, new RegExp(`'${rpcName}'`), `${rpcName} é chamada`);
  // O PDF final é montado a partir do que o banco devolve e guardado SEM hash vindo daqui.
  const store = /rpc\(supabaseAdmin, 'esign_portal_store_final', \{([\s\S]*?)\}\)/.exec(code)[1];
  assert.doesNotMatch(store, /sha|size/i);
});

test('as ações da página existem na Edge Function (e só elas)', () => {
  const used = [...portalService.matchAll(/callEsignPortal\('(\w+)'/g)].map(item => item[1]);
  assert.deepEqual([...new Set(used)].sort(), ['authorize', 'doubt', 'download_final', 'open', 'original', 'refuse', 'sign']);
  const code = stripJsComments(edge);
  for (const action of used) assert.match(code, new RegExp(`'${action}'`), `${action} existe na função`);
  assert.match(code, /\['authorize', 'sign', 'refuse', 'download_final'\]\.includes\(action\)/, 'ação desconhecida = pedido inválido');
});

test('serviço público do link: só a função esign-portal, nada guardado no aparelho', () => {
  const code = stripJsComments(portalService);
  assert.match(code, /supabase\.functions\.invoke\('esign-portal'/);
  assert.doesNotMatch(code, /supabase\s*\.(from|rpc)\(/, 'não toca em tabela nem RPC direto');
  assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|document\.cookie/, 'token, código, CPF e assinatura não ficam no aparelho');
  assert.doesNotMatch(code, /e-?mail|mailto/i);
  assert.equal(esign.ESIGN_LINK_PATH, '/documento');
  assert.match(code, /export function readEsignTokenFromHash/);
  assert.match(code, /idempotencyKey/);
});

test('serviço da administração: baixar o assinado, liberar e ler respostas passam por RPC liberada', () => {
  const code = stripJsComments(adminService);
  for (const name of ADMIN_RPCS) assert.match(code, new RegExp(`call\\('${name}'`), `${name} tem função no serviço`);
  assert.match(code, /kind !== 'final' && kind !== 'evidence'/);
});

test('a tela e o PDF usam as mesmas listas do banco (eventos, vínculos, categorias, método)', () => {
  assert.deepEqual(Object.keys(pdf.EVENT_LABELS).sort(), Object.keys(esign.ESIGN_EVENT_LABELS).sort(), 'eventos');
  for (const [kind, label] of Object.entries(esign.ESIGN_EVENT_LABELS)) assert.equal(pdf.EVENT_LABELS[kind], label, `rótulo de ${kind}`);
  assert.deepEqual(Object.keys(pdf.RELATION_LABELS).sort(), esign.ESIGN_RELATIONS.map(item => item.value).sort(), 'vínculos');
  for (const item of esign.ESIGN_RELATIONS) assert.equal(pdf.RELATION_LABELS[item.value], item.label, `rótulo de ${item.value}`);
  assert.deepEqual(Object.keys(pdf.CATEGORY_LABELS).sort(), esign.ESIGN_CATEGORIES.map(item => item.value).sort(), 'categorias');
  const sqlMethod = /c_method_version CONSTANT SMALLINT := (\d+);/.exec(sql)[1];
  assert.equal(String(pdf.ESIGN_METHOD_VERSION), sqlMethod, 'a versão do método do PDF = a gravada na assinatura');
  // Tipos de evento da trilha: a última definição do CHECK cobre os que o PDF sabe nomear.
  const kinds = [...stripSqlComments(sql).match(/CONSTRAINT esign_events_kind_check CHECK \(kind IN \(([\s\S]*?)\)\);/)[1].matchAll(/'([^']+)'/g)].map(item => item[1]);
  assert.deepEqual(kinds.sort(), Object.keys(pdf.EVENT_LABELS).sort());
  for (const kind of ['pdf_final_gerado', 'pdf_final_baixado', 'evidencias_baixadas']) assert.ok(kinds.includes(kind), kind);
  assert.ok(sql1.includes("'pedido_liberado'"), 'a parte 1 já tinha os eventos de identidade');
});

test('CPF: mascarado no PDF entregue, inteiro só no relatório de evidências', () => {
  assert.equal(pdf.maskCpf('111.444.777-35'), '***.444.777-**');
  assert.equal(pdf.maskCpf('11144477735'), '***.444.777-**');
  assert.equal(pdf.maskCpf('123'), '***.***.***-**', 'CPF estranho nunca vaza pedaço');
  assert.equal(pdf.maskCpf(null), '***.***.***-**');
  assert.equal(pdf.formatCpf('11144477735'), '111.444.777-35');
  assert.equal(pdf.formatCpf('1234'), '');
  const finalSource = /export async function buildFinalPdf[\s\S]*?\r?\n}\r?\n/.exec(pdfSource)[0];
  assert.doesNotMatch(finalSource, /formatCpf\(|input\.signer_cpf\b(?!\))/, 'o PDF entregue só usa o CPF por maskCpf');
  assert.match(finalSource, /maskCpf\(input\.signer_cpf\)/);
  const evidenceSource = /export async function buildEvidencePdf[\s\S]*?\r?\n}\r?\n/.exec(pdfSource)[0];
  assert.match(evidenceSource, /formatCpf\(input\.signer_cpf\)/);
});

test('texto do PDF: só o que a fonte padrão desenha e linhas que cabem', () => {
  const safe = pdf.pdfSafe('Ñandú “ok” — 日本 ☺ \u00a0x\n\ty…');
  assert.ok([...safe].every(char => char.charCodeAt(0) <= 0xff), 'nada fora do Latin-1');
  assert.doesNotMatch(safe, /[\r\n\t]/);
  assert.equal(pdf.pdfSafe(null), '');
  assert.equal(pdf.pdfSafe('Política de Atenção à Saúde'), 'Política de Atenção à Saúde', 'acentos do português ficam');
  const measure = value => value.length * 5;
  const lines = pdf.wrapText('uma frase comprida '.repeat(30) + 'palavraenormeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', 200, measure);
  assert.ok(lines.length > 5);
  for (const line of lines) assert.ok(measure(line) <= 200, `linha cabe: "${line}"`);
  assert.deepEqual(pdf.wrapText('', 200, measure), ['']);
});

test('datas do PDF: UTC e horário de Brasília, nunca a data local da Edge', () => {
  assert.equal(pdf.formatUtc('2026-12-11T22:39:14Z'), '11/12/2026 22:39:14 UTC');
  assert.equal(pdf.formatBrasilia('2026-12-11T22:39:14Z'), '11/12/2026 19:39:14 (horário de Brasília)');
  assert.equal(pdf.formatBrasilia('2027-01-11T02:30:00Z'), '10/01/2027 23:30:00 (horário de Brasília)', 'a data vira a do dia anterior em Brasília');
  assert.equal(pdf.formatDateBr('2027-01-11'), '11/01/2027');
  assert.equal(pdf.formatUtc('lixo'), '');
  assert.equal(pdf.formatDateBr(null), '');
});

test('imagem da assinatura: aceita data URL ou base64 puro, recusa o que não é base64 ou foge do tamanho', () => {
  const body = 'A'.repeat(800);
  assert.equal(pdf.cleanSignatureBase64(`data:image/png;base64,${body}`), body);
  assert.equal(pdf.cleanSignatureBase64(body), body);
  assert.equal(pdf.cleanSignatureBase64('abc'), null, 'pequena demais');
  assert.equal(pdf.cleanSignatureBase64('A'.repeat(230_000)), null, 'grande demais');
  assert.equal(pdf.cleanSignatureBase64(`data:image/jpeg;base64,${body}`), null, 'só PNG');
  assert.equal(pdf.cleanSignatureBase64(`${body}!!`), null);
  assert.equal(pdf.cleanSignatureBase64(null), null);
});

// ---- Montagem do PDF com uma biblioteca falsa: prova o que vai escrito, sem depender do pdf-lib ----

function fakeLib({ failLoad = false } = {}) {
  const drawn = [];
  const makePage = () => ({
    drawText: (text) => drawn.push(String(text)),
    drawLine() {}, drawRectangle() {}, drawImage() {},
  });
  const makeDoc = (pages = 0) => {
    const doc = {
      pages: Array.from({ length: pages }, makePage),
      embedFont: async () => ({ widthOfTextAtSize: (text, size) => String(text).length * size * 0.5 }),
      embedPng: async () => ({ width: 300, height: 120 }),
      addPage() { const page = makePage(); doc.pages.push(page); return page; },
      getPageCount: () => doc.pages.length,
      setTitle() {}, setProducer() {}, setCreator() {}, setCreationDate() {}, setModificationDate() {},
      save: async () => new TextEncoder().encode(`%PDF-1.4 fake ${doc.pages.length}`),
    };
    return doc;
  };
  return {
    drawn,
    StandardFonts: { Helvetica: 'Helvetica', HelveticaBold: 'Helvetica-Bold' },
    rgb: (r, g, b) => ({ r, g, b }),
    PDFDocument: {
      load: async () => { if (failLoad) throw new Error('encrypted'); return makeDoc(2); },
      create: async () => makeDoc(0),
    },
  };
}

const sampleInput = () => ({
  request_id: '5f1c2d3e-aaaa-4bbb-8ccc-0123456789ab',
  clinic_name: 'Clínica Teste',
  category: 'politica',
  title: 'Termo de Ciência e Concordância',
  version_label: '01/2027',
  effective_from: '2027-01-11',
  published_at: '2026-12-11T14:00:00Z',
  original_name: 'politica.pdf',
  original_sha256: 'ab'.repeat(32),
  declaration_read: 'Li o documento por inteiro.',
  declaration_means: 'Concordo em assinar de forma eletrônica.',
  original_base64: 'JVBERi0=',
  patient_name: 'Criança Teste',
  signer_role: 'guardian',
  declared_relation: 'mae',
  signer_name: 'Maria da Silva',
  registered_name: 'Maria S. da Silva',
  signer_cpf: '11144477735',
  signature_base64: 'iVBORw0KGgo=',
  signature_sha256: 'cd'.repeat(32),
  client: { ip: '203.0.113.9', user_agent: 'Teste/1.0' },
  method_version: 1,
  signed_at: '2026-12-11T22:39:14.518+00:00',
  request_created_at: '2026-12-11T20:00:00Z',
  first_viewed_at: '2026-12-11T22:30:00Z',
  events: Array.from({ length: 60 }, (_, index) => ({
    seq: index + 1, at: '2026-12-11T22:30:00Z', kind: 'documento_visualizado', actor: 'patient', event_hash: 'ef'.repeat(32),
  })),
});

test('PDF final: original + folha de formalização, CPF só mascarado, sem IP nem aparelho', async () => {
  const lib = fakeLib();
  const result = await pdf.buildFinalPdf(lib, sampleInput());
  assert.equal(result.originalEmbedded, true);
  assert.equal(result.originalPages, 2);
  const text = lib.drawn.join('\n');
  assert.match(text, /\*\*\*\.444\.777-\*\*/);
  assert.doesNotMatch(text, /11144477735|111\.444\.777-35/, 'CPF inteiro nunca no PDF entregue');
  assert.doesNotMatch(text, /203\.0\.113\.9|Teste\/1\.0/, 'IP e aparelho ficam fora do PDF entregue');
  assert.match(text, new RegExp('ab'.repeat(16)), 'o SHA-256 do original está na folha');
  assert.match(text, /Maria da Silva/);
  assert.match(text, /Nome no cadastro da clínica/, 'nome diferente do cadastro é mostrado');
  assert.match(text, /\[x\] Li o documento por inteiro\./);
  assert.match(text, /\[x\] Concordo em assinar de forma eletrônica\./);
  assert.match(text, /19:39:14 \(horário de Brasília\)/);
  assert.match(text, /Vínculo com o paciente \(declarado por quem assina\)/, 'o vínculo é dito como declarado, não comprovado');
  assert.match(text, /não é comprovado por documento/);
  assert.match(new TextDecoder().decode(result.bytes), /^%PDF-/);
});

test('PDF final: original ilegível ou protegido vira só a folha, dizendo isso e marcando original_embedded = false', async () => {
  const lib = fakeLib({ failLoad: true });
  const result = await pdf.buildFinalPdf(lib, sampleInput());
  assert.equal(result.originalEmbedded, false);
  assert.equal(result.originalPages, 0);
  assert.match(lib.drawn.join('\n'), /original não pôde ser incorporado/);
  assert.match(lib.drawn.join('\n'), new RegExp('ab'.repeat(16)), 'o hash identifica o original que a clínica guarda');
});

test('relatório de evidências: CPF inteiro, IP, aparelho e a trilha do pedido (só para a administração)', async () => {
  const lib = fakeLib();
  const bytes = await pdf.buildEvidencePdf(lib, sampleInput());
  const text = lib.drawn.join('\n');
  assert.match(text, /111\.444\.777-35/);
  assert.match(text, /203\.0\.113\.9/);
  assert.match(text, /Teste\/1\.0/);
  assert.match(text, /Documento visualizado/);
  assert.match(text, /Documento interno da clínica\./, 'avisa que não é para compartilhar');
  assert.match(new TextDecoder().decode(bytes), /^%PDF-/);
  assert.ok(lib.drawn.filter(line => line === ('ef'.repeat(8))).length >= 60, 'um hash abreviado por evento');
});

test('ajudantes de CPF, código de acesso e nome da página do link', () => {
  assert.equal(esign.formatCpfInput('11144477735'), '111.444.777-35');
  assert.equal(esign.formatCpfInput('111a444'), '111.444');
  assert.equal(esign.cpfDigits('111.444.777-35 extra 99'), '11144477735');
  assert.equal(esign.isValidCpf('111.444.777-35'), true);
  assert.equal(esign.isValidCpf('111.444.777-36'), false);
  assert.equal(esign.isValidCpf('111.111.111-11'), false, 'sequência repetida não vale');
  assert.equal(esign.formatAccessCodeInput('k7m2pq'), 'K7M-2PQ');
  assert.equal(esign.formatAccessCodeInput('K7M-2P0Q1'), 'K7M-2PQ', '0, 1, I e O não existem no código');
  assert.equal(esign.isCompleteAccessCode('K7M-2PQ'), true);
  assert.equal(esign.isCompleteAccessCode('K7M2PQ'), false);
  assert.ok(esign.esignNameProblem('Maria'));
  assert.ok(esign.esignNameProblem('  '));
  assert.equal(esign.esignNameProblem('Maria da Silva'), null);
  assert.equal(esign.readEsignTokenFromHash, undefined, 'a leitura do token mora no serviço da página');
  assert.match(esign.esignSignerHeading('guardian', 'Ana'), /responsável por Ana/);
  assert.match(esign.esignSignerHeading('patient', ''), /paciente/);
});

test('mensagens da página para cada estado do pedido: sem culpa, sem dado pessoal', () => {
  for (const status of ['not_found', 'expired', 'not_yet', 'locked', 'refused', 'cancelled', 'superseded', 'unavailable', 'signed']) {
    const message = esign.esignPortalStateMessage(status);
    assert.ok(message.length > 20, `${status} tem mensagem`);
    assert.doesNotMatch(message, /CPF|código de acesso:|\d{3}\.\d{3}/, `${status} sem dado pessoal`);
  }
  assert.equal(esign.esignPortalStateMessage('inventado'), '');
  assert.doesNotMatch(esign.ESIGN_PORTAL_BLOCKED_MESSAGE, /CPF|nome do responsável/i, 'não diz qual dado falta (quem abre não precisa saber)');
});

test('o roteiro de validação do banco da parte 2 existe e cobre os cenários combinados', async () => {
  const scenarios = await read('../supabase/validation/20261210c_assinaturas_parte2_scenarios.sql');
  assert.match(scenarios, /^BEGIN;/m);
  assert.match(scenarios, /ROLLBACK;\s*$/);
  for (const number of Array.from({ length: 14 }, (_, index) => index + 1)) {
    assert.match(scenarios, new RegExp(`cenario ${number} falhou`), `cenário ${number} existe`);
  }
  for (const name of [...PORTAL_RPCS, ...ADMIN_RPCS]) {
    assert.match(scenarios, new RegExp(name), `${name} é chamada de verdade no roteiro`);
  }
  assert.match(scenarios, /esign_verify_chain/, 'a cadeia da trilha é conferida no fim');
});
