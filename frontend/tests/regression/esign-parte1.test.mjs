// ============================================================
// Documentos e assinaturas eletrônicas, parte 1 (10/12/2026): banco,
// trilha imutável e envio de pedidos com link. O que estes testes guardam:
// - as cinco tabelas nascem fechadas (RLS ligada, sem policy, REVOKE ALL) e
//   só se chega a elas pelas RPCs `esign_*`, todas SECURITY DEFINER com
//   `search_path = pg_catalog` e liberadas só a `authenticated`;
// - versão publicada, PDF publicado e trilha não mudam nem saem (gatilhos),
//   e o gatilho da versão cobre TODAS as colunas da tabela (coluna nova que
//   ficar de fora deixaria a versão publicada editável);
// - o SHA-256 do PDF é calculado no banco e conferido no próprio gatilho;
// - a trilha é uma cadeia de hash e a fórmula mora numa função só;
// - as listas fechadas da tela (categorias, situações, eventos, quem assina)
//   são as mesmas dos CHECKs do banco;
// - o link leva só o token no fragmento (#): nunca nome, CPF nem telefone;
// - sem e-mail em lugar nenhum (decisão de 10/12/2026) e sem fallback local
//   no serviço;
// - a tabela com FK para patients entra em KEPT_ON_PURPOSE da exclusão de
//   paciente (patient-erasure.test.mjs), com o motivo.
// O comportamento do banco (chamando as RPCs de verdade, com papéis e
// ROLLBACK) está em supabase/validation/20261210b_assinaturas_parte1_scenarios.sql.
// ============================================================

import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as esign from '../../src/utils/esign.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = file => readFile(path.join(root, file), 'utf8');
const sql = await read('../supabase/migrations/20261210b_assinaturas_parte1.sql');
const sqlPart2 = await read('../supabase/migrations/20261210c_assinaturas_parte2.sql');
const service = await read('src/services/esignService.js');
const utilSource = await read('src/utils/esign.js');

// Comentário não é código: os testes de "nunca faz X" olham só o que executa.
const stripSqlComments = text => text.replace(/--[^\r\n]*/g, '');
const stripJsComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\r\n]*/g, '$1');

const TABLES = ['esign_documents', 'esign_versions', 'esign_version_pdfs', 'esign_requests', 'esign_events'];
const PUBLIC_RPCS = [
  'esign_save_draft', 'esign_save_draft_pdf', 'esign_publish_version', 'esign_discard_draft',
  'esign_read_original', 'esign_list_versions', 'esign_dispatch', 'esign_list_requests',
  'esign_get_request_link', 'esign_cancel_request', 'esign_renew_request', 'esign_verify_chain',
];

function functionBody(name) {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start >= 0, `${name} existe na migration`);
  const tag = /AS \$(\w+)\$/.exec(sql.slice(start))[1];
  const from = sql.indexOf(`$${tag}$`, start);
  const end = sql.indexOf(`$${tag}$`, from + tag.length + 2);
  return sql.slice(from, end);
}

// `source` e `last`: a parte 2 refaz o CHECK dos eventos (DROP + ADD) com os
// tipos novos; a lista valendo é a ÚLTIMA definição entre as duas migrações.
function checkList(constraint, source = sql, last = false) {
  const pattern = new RegExp(`CONSTRAINT ${constraint}[\\s\\S]*?IN \\(([^)]*)\\)`, 'g');
  const matches = [...stripSqlComments(source).matchAll(pattern)];
  assert.ok(matches.length > 0, `${constraint} existe`);
  const match = last ? matches[matches.length - 1] : matches[0];
  return [...match[1].matchAll(/'([^']+)'/g)].map(item => item[1]);
}

test('as cinco tabelas nascem fechadas: RLS ligada, sem policy, sem acesso direto', () => {
  const lock = /DO \$esign_lock_tables\$[\s\S]*?\$esign_lock_tables\$;/.exec(sql);
  assert.ok(lock, 'bloco que tranca as tabelas');
  for (const table of TABLES) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table} \\(`), `${table} é criada`);
    assert.ok(lock[0].includes(`'${table}'`), `${table} entra na tranca`);
  }
  assert.match(lock[0], /ENABLE ROW LEVEL SECURITY/);
  assert.match(lock[0], /REVOKE ALL ON TABLE public\.%I FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(sql, /CREATE POLICY/i, 'sem policy: só RPC');
  assert.doesNotMatch(sql, /GRANT (SELECT|INSERT|UPDATE|DELETE|ALL)[^;]*ON (TABLE )?public\.esign_/i, 'nenhum GRANT de tabela');
});

test('toda função esign_ é SECURITY DEFINER com search_path fechado, e só as públicas vão a authenticated', () => {
  const definitions = [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.(esign_\w+)\(([\s\S]*?)\)\s*RETURNS[\s\S]*?\$(\w+)\$;/g)];
  assert.ok(definitions.length >= 20, 'o leitor acha as funções');
  for (const [full, name] of definitions) {
    assert.match(full, /SET search_path = pg_catalog/, `${name} fixa o search_path`);
  }
  for (const name of PUBLIC_RPCS) {
    const [full] = definitions.find(([, fn]) => fn === name) || [];
    assert.ok(full, `${name} existe`);
    assert.match(full, /SECURITY DEFINER/, `${name} é SECURITY DEFINER`);
    assert.ok(new RegExp(`'${name}\\(`).test(sql), `${name} entra na lista de GRANT`);
  }
  const grants = /DO \$esign_grants\$[\s\S]*?\$esign_grants\$;/.exec(sql)[0];
  assert.match(grants, /REVOKE ALL ON FUNCTION public\.%s FROM PUBLIC, anon/);
  assert.match(grants, /GRANT EXECUTE ON FUNCTION public\.%s TO authenticated/);
  for (const internal of ['esign_log_event', 'esign_event_hash', 'esign_expire_overdue']) {
    assert.match(sql, new RegExp(`REVOKE ALL ON FUNCTION public\\.${internal}\\([^)]*\\)\\s+FROM PUBLIC, anon, authenticated;`), `${internal} é interna`);
  }
});

test('todas as RPCs começam por esign_require (administração mexe, recepção só vê)', () => {
  for (const name of PUBLIC_RPCS) {
    const body = functionBody(name);
    assert.match(body, /esign_require\((TRUE|FALSE)\)/, `${name} confere quem chama`);
  }
  const mexem = ['esign_save_draft', 'esign_save_draft_pdf', 'esign_publish_version', 'esign_discard_draft',
    'esign_read_original', 'esign_dispatch', 'esign_cancel_request', 'esign_renew_request', 'esign_verify_chain'];
  for (const name of mexem) assert.match(functionBody(name), /esign_require\(TRUE\)/, `${name} é só da administração`);
  for (const name of ['esign_list_requests', 'esign_get_request_link', 'esign_list_versions']) {
    assert.match(functionBody(name), /esign_require\(FALSE\)/, `${name} a recepção também usa`);
  }
  const require = functionBody('esign_require');
  assert.match(require, /can_manage_patient_portal/, 'administração = mesma regra da Área do Paciente');
  assert.match(require, /is_receptionist/, 'recepção só leitura');
});

test('versão publicada, PDF publicado e trilha não mudam; o gatilho cobre todas as colunas da versão', () => {
  assert.match(sql, /CREATE TRIGGER trg_esign_guard_version\s+BEFORE UPDATE OR DELETE ON public\.esign_versions/);
  assert.match(sql, /CREATE TRIGGER trg_esign_guard_version_pdf\s+BEFORE UPDATE OR DELETE ON public\.esign_version_pdfs/);
  assert.match(sql, /CREATE TRIGGER trg_esign_guard_request\s+BEFORE UPDATE OR DELETE ON public\.esign_requests/);
  assert.match(sql, /CREATE TRIGGER trg_esign_guard_events_row\s+BEFORE UPDATE OR DELETE ON public\.esign_events/);
  assert.match(sql, /CREATE TRIGGER trg_esign_guard_events_truncate\s+BEFORE TRUNCATE ON public\.esign_events/);

  // Coluna nova em esign_versions que ficar fora do gatilho = versão publicada editável.
  const table = /CREATE TABLE IF NOT EXISTS public\.esign_versions \(([\s\S]*?)\r?\n\);/.exec(sql)[1];
  const columns = [...table.matchAll(/^\s{2}(\w+) [A-Z]/gm)].map(item => item[1])
    .filter(name => !['CONSTRAINT'].includes(name));
  assert.ok(columns.length >= 20, 'o leitor acha as colunas');
  const guard = functionBody('esign_guard_version');
  const frozen = columns.filter(name => !['superseded_at', 'superseded_by'].includes(name));
  for (const column of frozen) {
    assert.ok(guard.includes(`NEW.${column}`) && guard.includes(`OLD.${column}`), `o gatilho compara ${column}`);
  }
  // superseded_* é a única mexida permitida depois de publicar, e só uma vez.
  assert.match(guard, /OLD\.superseded_at IS NOT NULL/);
});

test('o SHA-256 do PDF é do banco: publicar calcula e o gatilho confere', () => {
  assert.match(functionBody('esign_publish_version'), /encode\(extensions\.digest\(p\.content, 'sha256'\), 'hex'\)/);
  const guard = functionBody('esign_guard_version');
  assert.match(guard, /encode\(extensions\.digest\(p\.content, 'sha256'\), 'hex'\) = NEW\.original_sha256/);
  assert.match(guard, /octet_length\(p\.content\) = NEW\.original_size/);
  // A tela não manda hash: nenhuma RPC recebe o SHA-256 como parâmetro.
  for (const name of PUBLIC_RPCS) {
    const header = new RegExp(`FUNCTION public\\.${name}\\(([^)]*)\\)`).exec(sql)[1];
    assert.doesNotMatch(header, /sha/i, `${name} não recebe hash`);
  }
  assert.doesNotMatch(stripJsComments(service), /sha256|digest\(/i, 'o serviço nunca calcula nem envia hash');
  // Publicado exige hash de 64 hex, tamanho e nome, com IS NOT NULL explícito (AGENTS.md §9).
  assert.match(sql, /original_sha256 IS NOT NULL AND original_sha256 ~ '\^\[0-9a-f\]\{64\}\$'/);
  assert.match(sql, /original_size IS NOT NULL AND original_size > 0/);
});

test('o PDF só entra como PDF inteiro e de até 5 MB', () => {
  assert.match(sql, /byte_size BETWEEN 100 AND 5242880/);
  assert.match(sql, /substring\(content FROM 1 FOR 5\) = '\\x255044462d'::bytea/);
  const upload = functionBody('esign_save_draft_pdf');
  assert.match(upload, /\\x2525454f46/, 'confere o %%EOF no fim');
  assert.match(upload, /> 5242880/);
  assert.equal(esign.ESIGN_MAX_PDF_BYTES, 5242880);
  assert.match(upload, /ON CONFLICT ON CONSTRAINT esign_version_pdfs_pkey/, 'ON CONFLICT pelo nome da constraint (AGENTS.md §9)');
});

test('a trilha é uma cadeia de hash e a fórmula mora numa função só', () => {
  const formula = functionBody('esign_event_hash');
  assert.match(formula, /'sha256'/);
  assert.match(formula, /to_char\(p_at AT TIME ZONE 'UTC'/, 'data em UTC');
  const log = functionBody('esign_log_event');
  assert.match(log, /pg_advisory_xact_lock\(hashtextextended\('esign_events:'/, 'uma fila por instituição: sem buraco na sequência');
  assert.match(log, /public\.esign_event_hash\(/);
  assert.match(functionBody('esign_verify_chain'), /public\.esign_event_hash\(/, 'quem confere usa a mesma fórmula');
  assert.equal([...sql.matchAll(/extensions\.digest\(\s*concat_ws\(/g)].length, 1, 'a fórmula não se repete em outro lugar');
  assert.match(sql, /CONSTRAINT esign_events_pkey PRIMARY KEY \(clinic_id, seq\)/);
  assert.match(sql, /prev_hash ~ '\^\[0-9a-f\]\{64\}\$' AND event_hash ~ '\^\[0-9a-f\]\{64\}\$'/);
  // Sem FK nas referências (a trilha sobrevive a qualquer cadastro) e sem dado pessoal nos detalhes.
  const events = /CREATE TABLE IF NOT EXISTS public\.esign_events \(([\s\S]*?)\r?\n\);/.exec(sql)[1];
  for (const column of ['actor_user_id', 'document_id', 'version_id', 'request_id', 'patient_id']) {
    assert.doesNotMatch(events, new RegExp(`${column} UUID[^,\\n]*REFERENCES`), `${column} sem FK na trilha`);
  }
  assert.match(sql, /octet_length\(details::text\) <= 2000/);
});

test('a tela e o banco usam as mesmas listas fechadas', () => {
  const same = (label, fromScreen, fromSql) => assert.deepEqual([...fromScreen].sort(), [...fromSql].sort(), label);
  same('categorias', esign.ESIGN_CATEGORIES.map(item => item.value), checkList('esign_documents_category_check'));
  same('quem assina', esign.ESIGN_SIGNER_MODES.map(item => item.value), checkList('esign_versions_mode_check'));
  same('papel de quem assina', esign.ESIGN_SIGNER_ROLES.map(item => item.value), checkList('esign_requests_role_check'));
  same('situação do pedido', esign.ESIGN_REQUEST_STATUSES.map(item => item.value), checkList('esign_requests_status_check'));
  same('situação da versão', esign.ESIGN_VERSION_STATUSES.map(item => item.value), checkList('esign_versions_status_check'));
  same('tipos de evento', Object.keys(esign.ESIGN_EVENT_LABELS), checkList('esign_events_kind_check', `${sql}\n${sqlPart2}`, true));
  assert.deepEqual(
    [...esign.ESIGN_CLOSED_STATUSES].sort(),
    ['cancelled', 'refused', 'signed', 'superseded'],
    'encerradas = as do gatilho do pedido',
  );
  assert.match(functionBody('esign_guard_request'), /OLD\.status IN \('signed', 'refused', 'cancelled', 'superseded'\)/);

  const missing = /RETURNS TEXT\[\][\s\S]*?\$esign_signer_missing\$;/.exec(sql);
  assert.ok(missing, 'esign_signer_missing existe');
  for (const code of Object.keys(esign.ESIGN_MISSING_LABELS)) {
    assert.ok(missing[0].includes(`'${code}'`), `o banco devolve ${code}`);
  }
  const modes = /v_mode NOT IN \(([^)]*)\)/.exec(functionBody('esign_dispatch'));
  assert.deepEqual(
    [...modes[1].matchAll(/'([^']+)'/g)].map(item => item[1]).sort(),
    esign.ESIGN_DISPATCH_MODES.map(item => item.value).sort(),
    'formas de envio',
  );
  assert.match(functionBody('esign_dispatch'), new RegExp(`c_max CONSTANT INTEGER := ${esign.ESIGN_MAX_DISPATCH};`), 'limite do envio');
});

test('as duas declarações de concordância nascem do texto da especificação, e a tela as lê do banco', () => {
  const declaration = functionBody('esign_default_declaration');
  assert.match(declaration, /Declaro que tive acesso ao conteúdo integral deste documento, realizei sua leitura, compreendi as informações apresentadas e concordo com as condições estabelecidas\./);
  assert.match(declaration, /Reconheço e aceito a utilização deste meio eletrônico para formalizar minha assinatura e manifestação de concordância\./);
  assert.match(sql, /declaration_read TEXT NOT NULL DEFAULT public\.esign_default_declaration\('read'\)/);
  assert.doesNotMatch(utilSource, /Declaro que tive acesso/, 'o texto mora no banco, não numa cópia da tela');
});

test('o pedido: um valendo por paciente e versão, nunca apagado, e o link só guarda hash e cópia cifrada', () => {
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS esign_requests_one_live[\s\S]*?WHERE status IN \('pending', 'viewed', 'signed', 'expired'\)/);
  assert.match(sql, /patient_id UUID NOT NULL REFERENCES public\.patients\(id\) ON DELETE RESTRICT/);
  assert.match(sql, /link_token_hash TEXT NOT NULL/);
  assert.match(sql, /link_token_encrypted BYTEA NOT NULL/);
  assert.match(sql, /esign_requests_token_key UNIQUE \(link_token_hash\)/);
  assert.doesNotMatch(sql, /link_token(?!_hash|_encrypted)\w* TEXT/, 'o token em claro nunca é coluna');
  assert.match(functionBody('esign_new_token'), /gen_random_bytes\(32\)/, '32 bytes aleatórios do banco');
  assert.match(functionBody('esign_dispatch'), /pgp_sym_encrypt\(v_token, public\.get_clinical_encryption_key\(\)\)/);
  assert.match(functionBody('esign_dispatch'), /ON CONFLICT DO NOTHING/, 'repetir o envio não duplica');
  assert.match(functionBody('esign_get_request_link'), /'link_copiado'/, 'copiar o link entra na trilha');
  assert.match(functionBody('esign_renew_request'), /esign_new_token\(\)/, 'renovar troca o link');
});

test('prazo: pedido vencido vira expirado de verdade (com trilha) e não entrega mais o link', () => {
  assert.match(functionBody('esign_effective_status'), /p_due <= pg_catalog\.now\(\) THEN 'expired'/);
  assert.match(functionBody('esign_expire_overdue'), /'pedido_expirado'/);
  assert.match(functionBody('esign_list_requests'), /esign_expire_overdue\(v_clinic\)/);
  assert.match(functionBody('esign_get_request_link'), /esign_effective_status\(v_row\.status, v_row\.due_at\) NOT IN \('pending', 'viewed'\)/);
  assert.match(functionBody('esign_end_of_day'), /America\/Sao_Paulo/, 'prazo vale até o fim do dia da clínica');
});

test('nova versão substitui a anterior e fecha os pedidos abertos dela, sem tocar nos assinados', () => {
  const publish = functionBody('esign_publish_version');
  assert.match(publish, /pg_advisory_xact_lock\(hashtextextended\('esign_doc:'/, 'duas publicações do mesmo documento não se cruzam');
  assert.match(publish, /SET status = 'superseded'/);
  assert.match(publish, /r\.status IN \('pending', 'viewed', 'expired'\)/, 'o assinado fica de fora');
  assert.match(publish, /'versao_substituida'/);
});

test('cadastro: o banco diz o que falta, e a tela não assina por ele', () => {
  const missing = functionBody('esign_signer_missing');
  assert.match(missing, /esign_cpf_valid/, 'CPF conferido pelos dígitos verificadores');
  const cpf = functionBody('esign_cpf_valid');
  assert.match(cpf, /\(v_sum \* 10\) % 11/, 'dígito verificador pelo módulo 11');
  assert.match(cpf, /\^\(\\d\)\\1\{10\}\$/, 'recusa CPF de dígito repetido');
  assert.equal(esign.esignMissingSummary([]), '');
  assert.equal(esign.esignMissingSummary(['responsavel_cpf']), 'Falta: CPF do responsável.');
  assert.equal(
    esign.esignMissingSummary(['data_nascimento', 'cpf_paciente']),
    'Falta: Data de nascimento do paciente e CPF do paciente.',
  );
  assert.equal(esign.esignMissingSummary(['codigo_desconhecido']), '', 'código novo do banco não vira texto inventado');
  assert.equal(esign.esignRequestBlocked({ missing: ['cpf_paciente'] }), true);
  assert.equal(esign.esignRequestBlocked({ missing: [] }), false);
  assert.equal(esign.esignRequestBlocked(null), false);
});

test('o link leva só o token, no fragmento (#): nunca nome, CPF, telefone nem data de nascimento', () => {
  const token = 'A'.repeat(43);
  assert.equal(esign.esignLinkUrl('https://app.exemplo.com.br/', token), `https://app.exemplo.com.br/documento#${token}`);
  assert.equal(esign.esignLinkUrl('https://app.exemplo.com.br', 'curto'), '', 'token fora do formato não vira link');
  assert.equal(esign.esignLinkUrl('https://app.exemplo.com.br', `${token}?cpf=1`), '', 'nada além do token');
  assert.equal(esign.esignLinkUrl('', token), '', 'sem endereço não há link');
  assert.equal(esign.esignLinkUrl('https://x.com', null), '');
  const url = esign.esignLinkUrl('https://app.exemplo.com.br', token);
  assert.ok(!url.includes('?'), 'sem query string: o servidor nem recebe o token');

  const message = esign.buildEsignLinkMessage({
    clinicName: 'Clínica Exemplo',
    documentTitle: 'Política de agendamentos',
    link: url,
    dueAt: '2027-01-25',
  });
  assert.match(message, /Clínica Exemplo/);
  assert.match(message, /Política de agendamentos/);
  assert.ok(message.includes(url));
  assert.match(message, /Prazo sugerido: até 25\/01\/2027\./);
  assert.match(message, /código de acesso da Área do Paciente/, 'a pessoa sabe que entra pelo código');
  assert.doesNotMatch(esign.buildEsignLinkMessage({ link: url }), /Prazo/, 'sem prazo, a frase some');
});

test('PDF escolhido é conferido antes de enviar; o banco confere de novo', () => {
  assert.equal(esign.esignPdfProblem(null), 'Escolha o arquivo PDF.');
  assert.match(esign.esignPdfProblem({ name: 'termo.docx', size: 1000 }), /termina em \.pdf/);
  assert.match(esign.esignPdfProblem({ name: 'termo.pdf', size: 0 }), /vazio/);
  assert.match(esign.esignPdfProblem({ name: 'termo.pdf', size: esign.ESIGN_MAX_PDF_BYTES + 1 }), /5,0 MB/);
  assert.equal(esign.esignPdfProblem({ name: 'Termo.PDF', size: 1000 }), null);
  assert.equal(esign.isPdfBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])), true);
  assert.equal(esign.isPdfBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00])), false, 'um .docx renomeado não passa');
  const bytes = new Uint8Array(70000).map((_, index) => index % 251);
  assert.deepEqual(esign.base64ToBytes(esign.bytesToBase64(bytes)), bytes, 'base64 de ida e volta, inclusive em pedaços');
  assert.equal(esign.formatEsignSize(1536 * 1024), '1,5 MB');
  assert.equal(esign.formatEsignSize(340 * 1024), '340 KB');
});

test('datas e contagens: o dia do calendário não anda por causa de fuso, e falta de dado é traço', () => {
  assert.equal(esign.formatEsignDate('2027-01-11'), '11/01/2027');
  assert.equal(esign.formatEsignDate('2027-01-11T02:30:00Z'), '10/01/2027', 'instante na hora da clínica (UTC-3)');
  assert.equal(esign.formatEsignDate(null), '');
  assert.equal(esign.formatEsignDate('lixo'), '');
  assert.deepEqual(
    esign.summarizeEsignCounts({ total: 10, pending: 3, viewed: 2, signed: 4, refused: 0, expired: 1, cancelled: 0, superseded: 0 }),
    { total: 10, open: 5, signed: 4, refused: 0, expired: 1, closed: 0 },
  );
  assert.deepEqual(
    esign.summarizeEsignCounts(null),
    { total: null, open: null, signed: null, refused: null, expired: null, closed: null },
    'sem contagem não vira zero',
  );
  assert.equal(esign.canCopyEsignLink({ status: 'pending' }), true);
  assert.equal(esign.canCopyEsignLink({ status: 'viewed' }), true);
  for (const status of ['signed', 'refused', 'expired', 'cancelled', 'superseded']) {
    assert.equal(esign.canCopyEsignLink({ status }), false, `${status} não copia link`);
  }
  assert.equal(esign.esignRequestStatusLabel('signed'), 'Assinado');
  assert.equal(esign.esignEventLabel('link_copiado'), 'Link copiado');
  assert.equal(esign.esignCategoryLabel('politica'), 'Política da clínica');
});

test('o serviço só chama as RPCs esign_ liberadas, nunca lê tabela, nunca cai em fallback local', () => {
  const called = new Set([...service.matchAll(/(?:call|supabase\.rpc)\(\s*'(\w+)'/g)].map(item => item[1]));
  assert.ok(called.size >= 10, 'o leitor acha as chamadas');
  // A parte 2 acrescenta três RPCs da administração (baixar o assinado, liberar, ler respostas).
  const allowed = [...PUBLIC_RPCS, 'esign_read_final', 'esign_release_request', 'esign_read_responses'];
  for (const name of called) assert.ok(allowed.includes(name), `${name} é uma RPC liberada na migration`);
  for (const name of PUBLIC_RPCS) assert.ok(called.has(name), `${name} tem função no serviço`);
  assert.doesNotMatch(service, /\.from\(/, 'as tabelas não têm leitura direta');
  assert.doesNotMatch(service, /localStorage|sessionStorage/, 'prova de assinatura nunca fica no aparelho');
  assert.match(service, /ESIGN_MIGRATION_HINT/, 'migração ausente vira erro claro, não lista vazia');
  assert.match(service, /supabase\/migrations\/20261210b_assinaturas_parte1\.sql/);
  assert.match(service, /error\?\.code === '40001'/, 'conflito de revisão é reconhecível pela tela');
});

test('sem e-mail em nenhum lugar (decisão de 10/12/2026): o aviso é um link que a pessoa manda sozinha', () => {
  const noComments = text => text.replace(/--[^\r\n]*/g, '').replace(/\/\/[^\r\n]*/g, '');
  for (const [label, source] of [['migration', sql], ['serviço', service], ['util', utilSource]]) {
    assert.doesNotMatch(noComments(source), /e-?mail|mailto|smtp|sendgrid|resend/i, `${label} sem e-mail`);
  }
  assert.doesNotMatch(noComments(service) + noComments(utilSource), /fetch\(|wa\.me|whatsapp\.com|XMLHttpRequest/i, 'o sistema não envia nada sozinho');
});

test('a exclusão de paciente conhece a tabela com FK para patients, com o motivo', async () => {
  const erasure = await read('tests/regression/patient-erasure.test.mjs');
  assert.match(erasure, /esign_requests:\s*'[^']{20,}'/, 'esign_requests em KEPT_ON_PURPOSE com motivo');
  const withFk = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+) \(([\s\S]*?)\r?\n\);/g)]
    .filter(([, , columns]) => /\bpatient_id\s+UUID\b[^,]*?\bREFERENCES\s+(?:public\.)?patients\s*\(/i.test(columns))
    .map(([, name]) => name);
  assert.deepEqual(withFk, ['esign_requests'], 'a única tabela nova com FK para patients é a que está na lista');
});

test('o roteiro de validação do banco existe e cobre os cenários combinados', async () => {
  const file = '../supabase/validation/20261210b_assinaturas_parte1_scenarios.sql';
  assert.ok(existsSync(path.join(root, file)), 'arquivo de cenários');
  const scenarios = await read(file);
  assert.match(scenarios, /^BEGIN;/m);
  assert.match(scenarios, /^ROLLBACK;/m, 'nada fica gravado');
  for (let n = 1; n <= 15; n += 1) {
    assert.match(scenarios, new RegExp(`cenario ${n} falhou`), `cenário ${n} existe`);
  }
});
