import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import {
  checkPackageMove,
  deletableSessions,
  movableSessions,
  packageMoveOrder,
  packagePatterns,
  planPackageMove,
} from '../../src/utils/agendaPackageEdit.js';

// Pedido de 08/12/2026: paciente trocou de dia e o sistema só oferecia
// "Acabou / Pausou / Parou". Agora o pacote muda de dia ou é excluído.

const read = rel => readFile(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const NOW = new Date(2026, 11, 8, 12, 0); // terça
const row = (day, status = 'scheduled', hour = 14) => ({
  id: `s${day}-${hour}`,
  kind: 'appointment',
  status,
  professional_id: 'p',
  starts_at: new Date(2026, 11, day, hour).toISOString(),
  ends_at: new Date(2026, 11, day, hour + 1).toISOString(),
});
const days = plan => plan.map(item => item.start.getDate());

test('só o que ainda vai acontecer muda ou é excluído', () => {
  const rows = [
    row(1, 'attended'), row(8, 'scheduled', 9), row(15), row(22, 'excused'),
    row(29, 'cancelled'), row(30, 'no_show'),
  ];
  assert.deepEqual(movableSessions(rows, NOW).map(item => item.id), ['s15-14']);
  assert.deepEqual(deletableSessions(rows, NOW).map(item => item.id), ['s15-14', 's29-14']);
});

test('muda para o novo dia da mesma semana, mantendo a duração', () => {
  const sessions = [row(15), row(22)];
  const [pattern] = packagePatterns(sessions);
  const plan = planPackageMove(sessions, { key: pattern.key, weekday: 4, time: '15:30' }, NOW);
  assert.deepEqual(days(plan), [17, 24]);
  assert.equal(plan[0].end - plan[0].start, 3600000);
  assert.equal(plan[0].start.getHours(), 15);
});

test('se a primeira cairia no passado, todas andam uma semana', () => {
  const sessions = [row(10), row(17)]; // quintas
  const [pattern] = packagePatterns(sessions);
  const plan = planPackageMove(sessions, { key: pattern.key, weekday: 1, time: '14:00' }, NOW);
  assert.deepEqual(days(plan), [14, 21]);
});

test('duas vezes por semana: só o horário escolhido muda', () => {
  const sessions = [row(15), row(17), row(22)];
  const patterns = packagePatterns(sessions);
  assert.equal(patterns.length, 2);
  assert.equal(patterns[0].count, 2, 'o mais usado vem primeiro');
  const plan = planPackageMove(sessions, { key: patterns[1].key, weekday: 5, time: '14:00' }, NOW);
  assert.deepEqual(plan.map(item => item.row.id), ['s17-14']);
});

test('horário ocupado fica como está, e o que dependia dele também', () => {
  const sessions = [row(15), row(22)];
  const [pattern] = packagePatterns(sessions);
  const other = { ...row(17), id: 'outro' };
  const plan = planPackageMove(sessions, { key: pattern.key, weekday: 4, time: '14:00' }, NOW);
  const items = checkPackageMove(plan, { appointments: [...sessions, other] });
  assert.deepEqual(items.map(item => item.conflict), [true, false]);
  assert.deepEqual(packageMoveOrder(items).map(item => item.row.id), ['s22-14']);
});

test('indo para mais tarde grava da última para a primeira', () => {
  const sessions = [row(8), row(15)]; // meia hora depois, hoje às 14h ainda não passou
  const [pattern] = packagePatterns(sessions);
  const plan = planPackageMove(sessions, { key: pattern.key, weekday: 2, time: '14:30' }, NOW);
  const items = checkPackageMove(plan, { appointments: sessions });
  assert.deepEqual(packageMoveOrder(items).map(item => item.row.id), ['s15-14', 's8-14']);
});

test('a janela do pacote oferece mudar e excluir, e a sessão continua fixa', async () => {
  const dialog = await read('../../src/components/panels/agenda/PackageSessionsDialog.jsx');
  assert.match(dialog, /<PackageEditSection/);
  const section = await read('../../src/components/panels/agenda/PackageEditSection.jsx');
  assert.match(section, /rescheduledFrom: null/);
  assert.match(section, /isDeleteConfirmationValid\(typed\)/);
  assert.match(section, /canDelete && deletable\.length > 0/);
  assert.doesNotMatch(section, /setPackageOutcome/);
  const agenda = await read('../../src/components/panels/Agenda.jsx');
  assert.match(agenda, /canDelete=\{canDeleteAppointment\}/);
});
