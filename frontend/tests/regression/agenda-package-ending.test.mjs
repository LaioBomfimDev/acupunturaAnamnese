// Aviso "Pacote acabando" no calendário da Agenda (02/12/2026): só Agenda,
// sem Financeiro. Regra em AGENTS.md §7.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ending = await import(new URL('../../src/utils/agendaPackageEnding.js', import.meta.url).href);

const NOW = new Date('2026-12-02T12:00:00.000Z');

function row(id, isoDay, status, extra = {}) {
  return {
    id,
    kind: 'appointment',
    recurrence_group_id: 'g1',
    patient_id: 'p1',
    professional_id: 'pro1',
    discipline: 'psicologia',
    starts_at: `${isoDay}T17:00:00.000Z`,
    ends_at: `${isoDay}T17:50:00.000Z`,
    status,
    ...extra,
  };
}

test('avisa quando sobra uma sessão agendada (a última)', () => {
  const rows = [
    row('a', '2026-11-18', 'attended'),
    row('b', '2026-11-25', 'attended'),
    row('c', '2026-12-09', 'scheduled'),
  ];
  const result = ending.findEndingPackages(rows, { now: NOW });
  assert.equal(result.length, 1);
  assert.equal(result[0].state, 'last');
  assert.match(ending.packageEndingText(result[0]), /Falta só 1 sessão/);
});

test('avisa quando acabou e não há nenhuma agendada (o caso de sumir da agenda)', () => {
  const rows = [
    row('a', '2026-11-18', 'attended'),
    row('b', '2026-11-25', 'attended'),
  ];
  const result = ending.findEndingPackages(rows, { now: NOW });
  assert.equal(result.length, 1);
  assert.equal(result[0].state, 'ended');
  assert.match(ending.packageEndingText(result[0]), /Acabou o pacote/);
});

test('não avisa com duas ou mais sessões ainda agendadas', () => {
  const rows = [
    row('a', '2026-11-25', 'attended'),
    row('b', '2026-12-09', 'scheduled'),
    row('c', '2026-12-16', 'scheduled'),
  ];
  assert.equal(ending.findEndingPackages(rows, { now: NOW }).length, 0);
});

test('não avisa de pacote que acabou há mais de 30 dias', () => {
  const rows = [row('a', '2026-10-01', 'attended'), row('b', '2026-10-08', 'attended')];
  assert.equal(ending.findEndingPackages(rows, { now: NOW }).length, 0);
});

test('não avisa quando o paciente já tem outro atendimento futuro com a mesma pessoa', () => {
  const rows = [
    row('a', '2026-11-25', 'attended'),
    row('n', '2026-12-10', 'scheduled', { recurrence_group_id: 'g2' }),
  ];
  assert.equal(ending.findEndingPackages(rows, { now: NOW }).filter(item => item.groupId === 'g1').length, 0);
});

test('cancelado pela clínica não conta e bloqueio nunca vira pacote', () => {
  const rows = [
    row('a', '2026-11-25', 'attended'),
    row('b', '2026-12-09', 'cancelled'),
    { ...row('k', '2026-12-09', 'scheduled'), kind: 'block' },
  ];
  const result = ending.findEndingPackages(rows, { now: NOW });
  assert.equal(result.length, 1);
  assert.equal(result[0].state, 'ended');
});

test('filtra por profissional e lista "acabou" antes de "última"', () => {
  const rows = [
    row('a', '2026-11-25', 'attended'),
    row('b', '2026-12-09', 'scheduled'),
    row('x', '2026-11-20', 'attended', { recurrence_group_id: 'g3', patient_id: 'p3', professional_id: 'pro2' }),
  ];
  assert.equal(ending.findEndingPackages(rows, { now: NOW, professionalId: 'pro1' }).length, 1);
  const all = ending.findEndingPackages(rows, { now: NOW });
  assert.deepEqual(all.map(item => item.state), ['ended', 'last']);
});

test('título no plural certo', () => {
  assert.equal(ending.packageEndingTitle([{}]), '1 pacote acabando');
  assert.equal(ending.packageEndingTitle([{}, {}]), '2 pacotes acabando');
});

test('o desfecho vale só para aquele fim: sessão nova no pacote traz o aviso de volta', () => {
  const entry = { groupId: 'g1', lastStartsAt: '2026-12-09T17:00:00.000Z' };
  const decided = [{ recurrence_group_id: 'g1', outcome: 'paused', last_session_at: '2026-12-09T17:00:00+00:00' }];
  assert.equal(ending.isPackageEndingDecided(entry, decided), true);
  assert.equal(ending.isPackageEndingDecided({ ...entry, lastStartsAt: '2026-12-16T17:00:00.000Z' }, decided), false);
  assert.equal(ending.isPackageEndingDecided({ ...entry, groupId: 'g2' }, decided), false);
  assert.equal(ending.isPackageEndingDecided(entry, []), false);
});

test('as quatro ações: acabou, pausou, parou gravam; adicionar só abre o agendamento', () => {
  assert.deepEqual(ending.PACKAGE_OUTCOME_ACTIONS.map(item => item.id), ['completed', 'paused', 'stopped']);
  assert.deepEqual(ending.PACKAGE_OUTCOME_ACTIONS.map(item => item.label), ['Acabou', 'Pausou', 'Parou']);
  assert.equal(ending.PACKAGE_ADD_SESSIONS_LABEL, 'Adicionar sessões');
});

test('Agenda monta o aviso pela janela própria e grava o desfecho pelo serviço', async () => {
  const agenda = await readFile(path.join(root, 'src/components/panels/Agenda.jsx'), 'utf8');
  assert.match(agenda, /packageEndingRange\(/);
  assert.match(agenda, /findEndingPackages\(/);
  assert.match(agenda, /aria-label="Pacotes acabando"/);
  assert.match(agenda, /setPackageOutcome\(/);
  assert.match(agenda, /listPackageOutcomes\(/);
  assert.match(agenda, /addSessionsTo\(entry\)/);
  const util = await readFile(path.join(root, 'src/utils/agendaPackageEnding.js'), 'utf8');
  assert.doesNotMatch(util, /from '\.\/finance/);
});

test('migration: só código fechado, sem paciente nem texto, escrita só pela função', async () => {
  const sql = await readFile(path.resolve(root, '../supabase/migrations/20261202_agenda_pacote_desfecho.sql'), 'utf8');
  assert.match(sql, /outcome IS NOT NULL AND outcome IN \('completed', 'paused', 'stopped'\)/);
  assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /GRANT SELECT ON public\.agenda_package_outcomes TO authenticated/);
  assert.doesNotMatch(sql, /GRANT (INSERT|UPDATE|DELETE)/);
  assert.doesNotMatch(sql, /patient_id/);
  assert.match(sql, /SET search_path = pg_catalog, public/);
  assert.match(sql, /can_manage_agenda\(v_clinic\)/);
});
