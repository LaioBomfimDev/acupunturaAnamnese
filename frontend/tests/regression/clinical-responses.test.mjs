// "Escalas e entrevistas" num lugar só (07/12/2026): o que chegou, o
// histórico único e a fronteira de leitura no banco.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  buildResponseHistory, groupHistoryByMonth, inboxByPatient, newResponses,
} from '../../src/utils/clinicalResponses.js';

const read = path => readFile(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');

const inbox = [
  { kind: 'scale', id: '1', patientId: 'a', state: 'answered', at: '2026-12-08T10:00:00Z', isNew: true, hasRisk: false },
  { kind: 'scale', id: '2', patientId: 'b', state: 'answered', at: '2026-12-07T10:00:00Z', isNew: true, hasRisk: true },
  { kind: 'interview', id: '3', patientId: 'a', state: 'waiting', at: '2026-12-09T10:00:00Z', isNew: false, hasRisk: false },
];

test('aviso do que chegou: só o novo, com risco primeiro', () => {
  assert.deepEqual(newResponses(inbox).map(item => item.id), ['2', '1']);
});

test('selos da lista: novas, esperando e risco por paciente', () => {
  const map = inboxByPatient(inbox);
  assert.deepEqual(map.get('a'), { fresh: 1, waiting: 1, risk: false });
  assert.deepEqual(map.get('b'), { fresh: 1, waiting: 0, risk: true });
});

test('histórico junta tudo, sem repetir envio respondido nem mostrar cancelado', () => {
  const history = buildResponseHistory({
    applications: [{ id: 'ap', instrumentId: 'phq9', appliedAt: '2026-11-20T12:00:00Z', source: 'area_do_paciente' }],
    requests: [
      { id: 'r1', instrumentId: 'phq9', status: 'submitted', sentAt: '2026-11-18T12:00:00Z' },
      { id: 'r2', instrumentId: 'gad7', status: 'pending', sentAt: '2026-12-02T12:00:00Z' },
    ],
    interviews: [
      { id: 'i1', interviewId: 'x', status: 'cancelled', createdAt: '2026-12-03T12:00:00Z' },
      { id: 'i2', interviewId: 'x', status: 'submitted', channel: 'link', submittedAt: '2026-12-04T12:00:00Z', voidedAt: '2026-12-05T12:00:00Z' },
    ],
    anamneses: [{ id: 'n1', anamneseId: 'y', status: 'submitted', submittedAt: '2026-12-06T12:00:00Z' }],
  });
  assert.deepEqual(history.map(item => [item.id, item.state]), [
    ['n1', 'answered'], ['i2', 'voided'], ['r2', 'waiting'], ['ap', 'answered'],
  ]);
  assert.deepEqual(groupHistoryByMonth(history).map(g => [g.label, g.items.length]), [
    ['Dezembro de 2026', 3], ['Novembro de 2026', 1],
  ]);
});

test('banco: mesma regra de leitura das escalas, sem resposta nem nota na lista', async () => {
  const sql = (await read('../supabase/migrations/20261207_central_respostas.sql')).replace(/--[^\n]*/g, '');
  assert.equal(sql.match(/public\.can_read_patient_instruments\((candidate|v_patient)/g).length, 2);
  assert.equal(sql.match(/public\.can_access_clinical_data\(v_uid\)/g).length, 2);
  assert.doesNotMatch(sql, /pgp_sym_decrypt|get_clinical_encryption_key|answers_encrypted|payload/);
  assert.match(sql, /ALTER TABLE public\.clinical_response_views ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /REVOKE ALL ON TABLE public\.clinical_response_views FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /ON CONFLICT ON CONSTRAINT clinical_response_views_pkey/);
});

test('tela: histórico é a primeira aba e o aviso abre a resposta', async () => {
  const source = await read('src/components/instruments/ScalesScreen.jsx');
  assert.match(source, /useState\('historico'\)/);
  assert.match(source, /initialOpen=\{wanted\}/);
  const history = await read('src/components/instruments/PatientResponseHistory.jsx');
  assert.match(history, /markClinicalResponseSeen\(item\.kind, item\.id\)/);
  assert.doesNotMatch(history, /acknowledgeInstrumentRisk/, 'abrir não é "Vi o alerta"');
});
