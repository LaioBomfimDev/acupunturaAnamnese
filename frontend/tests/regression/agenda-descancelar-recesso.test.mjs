import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { canRestore, seriesRestoreTargets } from '../../src/utils/agendaRestore.js';
import {
  RECESS_MAX_DAYS,
  appointmentCountLabel,
  groupRecessTargets,
  splitRecessTargets,
  recessDays,
  recessRange,
  recessReason,
  validateRecess,
} from '../../src/utils/agendaRecess.js';

// Pedido de 07/12/2026: cancelamento sem querer volta para a agenda (só de
// hoje em diante) sem cair nas Evoluções, e o recesso cancela a faixa.

const read = rel => readFile(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const NOW = new Date(2026, 11, 7, 14, 0);
const at = (day, hour = 9) => new Date(2026, 11, day, hour).toISOString();
const row = (day, status, extra = {}) => ({
  id: `${day}-${status}`, kind: 'appointment', status, starts_at: at(day), ...extra,
});

test('volta só cancelado de hoje em diante', () => {
  assert.equal(canRestore(row(6, 'cancelled'), NOW), false);
  assert.equal(canRestore(row(7, 'cancelled'), NOW), true, 'hoje cedo ainda volta');
  assert.equal(canRestore(row(20, 'excused'), NOW), true);
  for (const status of ['scheduled', 'attended', 'no_show']) {
    assert.equal(canRestore(row(20, status), NOW), false);
  }
  assert.equal(canRestore(row(20, 'cancelled', { kind: 'block' }), NOW), false);
});

test('"esta e as próximas" não traz cancelamento do paciente nem sessão anterior', () => {
  const group = { recurrence_group_id: 'g' };
  const rows = [
    row(8, 'cancelled', group),
    row(15, 'cancelled', group),
    row(22, 'excused', group),
    row(29, 'cancelled', group),
    row(30, 'cancelled', { recurrence_group_id: 'outro' }),
  ];
  assert.deepEqual(seriesRestoreTargets(rows, rows[1], NOW).map(item => item.id), ['15-cancelled', '29-cancelled']);
});

test('recesso: faixa, limites e nada antes de agora', () => {
  assert.deepEqual(recessDays('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  const name = 'Recesso';
  assert.equal(validateRecess({ from: '2026-12-07', to: '2026-12-07', name }, NOW), '');
  assert.match(validateRecess({ from: '2026-12-06', to: '2026-12-10', name }, NOW), /hoje em diante/);
  assert.match(validateRecess({ from: '2026-12-10', to: '2026-12-09', name }, NOW), /antes do primeiro/);
  assert.match(validateRecess({ from: '2026-12-08', to: '2027-12-08', name }, NOW), new RegExp(`${RECESS_MAX_DAYS} dias`));
  assert.match(validateRecess({ from: '2026-12-08', to: '2026-12-09', name: ' ' }, NOW), /nome/);

  const today = recessRange('2026-12-07', '2026-12-08', NOW);
  assert.equal(today.fromIso, NOW.toISOString(), 'atendimento de hoje que já passou não é cancelado');
  assert.equal(today.toIso, new Date(2026, 11, 9).toISOString());
  assert.equal(recessReason('Recesso de fim de ano'), 'Recesso de fim de ano');
  assert.equal(recessReason('Carnaval'), 'Recesso: Carnaval');
  assert.equal(appointmentCountLabel(1), '1 atendimento');
  assert.equal(appointmentCountLabel(2), '2 atendimentos');
});

test('o banco barra a volta de atendimento evoluído e a fila ignora Agendado e cancelado pela clínica', async () => {
  const sql = await read('../../../supabase/migrations/20261207_agenda_descancelar_evolucao.sql');
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /NEW\.status IN \('scheduled', 'ready', 'cancelled'\)/);
  assert.match(sql, /patient_evolutions/);
  assert.match(sql, /BEFORE UPDATE OF status ON public\.appointments/);

  const queue = await read('../../../supabase/migrations/20260929_evolution_queue_production_start.sql');
  assert.match(queue, /a\.status IN \('attended', 'no_show', 'excused'\)/);

  const service = await read('../../src/services/appointmentService.js');
  assert.match(service, /const patch = \{ status: 'scheduled', cancellation_reason: null \}/);
});

test('a Agenda liga os botões e o recesso é só da administração', async () => {
  const src = await read('../../src/components/panels/Agenda.jsx');
  assert.match(src, /canRestore\(selectedAppointment\)/);
  assert.match(src, /<CancelledDialog/);
  assert.match(src, /canConfigureAgenda && \(\r?\n\s*<button type="button" className="agt-item" onClick=\{\(\) => setShowRecess\(true\)\}>/);
});

test('recesso: quem fica fora do recesso mantém tudo marcado', () => {
  const item = (id, patient, day) => ({ id, patient_id: patient, starts_at: at(day) });
  const targets = [item('a1', 'ana', 20), item('b1', 'bia', 18), item('a2', 'ana', 27)];
  const groups = groupRecessTargets(targets);
  assert.deepEqual(groups.map(group => group.key), ['bia', 'ana']);
  assert.deepEqual(groups[1].items.map(entry => entry.id), ['a1', 'a2']);
  const split = splitRecessTargets(targets, new Set(['ana']));
  assert.deepEqual(split.cancel.map(entry => entry.id), ['b1']);
  assert.deepEqual(split.keep.map(entry => entry.id), ['a1', 'a2']);
  assert.equal(splitRecessTargets(targets, new Set()).keep.length, 0, 'por padrão todos entram');
});

test('a janela do recesso grava só o que não foi mantido', async () => {
  const src = await read('../../src/components/panels/agenda/RecessDialog.jsx');
  assert.match(src, /cancelForRecess\(split\.cancel\.map/);
  assert.match(src, /type="checkbox"/);
  assert.doesNotMatch(src, /cancelForRecess\(preview\.map/);
});
