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

async function serviceModule() {
  const { createServer } = await import('vite');
  const server = await createServer({ root, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' });
  try {
    return { ...(await server.ssrLoadModule('/src/services/appointmentService.js')) };
  } finally {
    // o módulo já está carregado em memória; fechar o servidor não o descarrega
    await server.close();
  }
}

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

test('situação: a decisão mais nova vale e "Voltou" limpa', () => {
  const at = (day, outcome) => ({ recurrence_group_id: 'g1', outcome, decided_at: `2026-12-${day}T12:00:00.000Z` });
  assert.equal(ending.packageSituation('g1', [], []), null);
  assert.equal(ending.packageSituation('g1', [at('02', 'paused')], []).outcome, 'paused');
  assert.equal(ending.packageSituation('g1', [at('02', 'paused'), at('03', 'stopped')], []).outcome, 'stopped');
  assert.equal(ending.packageSituation('g1', [at('02', 'stopped'), at('03', 'resumed')], []), null);
  assert.equal(ending.packageSituation('g2', [at('02', 'paused')], []), null);
});

test('situação: sessão nova no pacote depois da decisão traz o aviso de volta', () => {
  const outcomes = [{ recurrence_group_id: 'g1', outcome: 'completed', decided_at: '2026-12-02T12:00:00.000Z' }];
  const before = row('a', '2026-12-09', 'scheduled', { created_at: '2026-11-01T10:00:00.000Z' });
  const after = row('b', '2026-12-16', 'scheduled', { created_at: '2026-12-03T10:00:00.000Z' });
  assert.ok(ending.packageSituation('g1', outcomes, [before]));
  assert.equal(ending.packageSituation('g1', outcomes, [before, after]), null);
  // sessão nova já cancelada não conta
  assert.ok(ending.packageSituation('g1', outcomes, [before, { ...after, status: 'cancelled' }]));
  assert.equal(ending.isPackageEndingDecided({ groupId: 'g1' }, outcomes, [before]), true);
});

test('frases da situação', () => {
  assert.equal(ending.packageSituationText(null), 'Em andamento');
  assert.match(ending.packageSituationText({ outcome: 'paused', decidedAt: '2026-12-02T15:00:00.000Z' }), /^Pausou em \d\d\/\d\d$/);
});

test('sessões que sobram: só agendadas que ainda não começaram; as passadas ficam de fora', () => {
  const rows = [
    row('a', '2026-11-25', 'attended'),
    row('b', '2026-11-27', 'scheduled'),            // já passou sem resultado
    row('c', '2026-12-09', 'scheduled'),
    row('d', '2026-12-16', 'scheduled'),
    row('e', '2026-12-23', 'cancelled'),
    row('f', '2026-12-30', 'excused'),
    row('g', '2026-12-31', 'no_show'),
    { ...row('h', '2026-12-10', 'scheduled'), kind: 'block' },
  ];
  const left = ending.leftoverSessions(rows, NOW);
  assert.deepEqual(left.future.map(item => item.id), ['c', 'd']);
  assert.equal(left.pastOpen, 1);
});

test('as ações: acabou, pausou, parou, voltou gravam; adicionar só abre o agendamento', () => {
  assert.deepEqual(ending.PACKAGE_OUTCOME_ACTIONS.map(item => item.id), ['completed', 'paused', 'stopped']);
  assert.deepEqual(ending.PACKAGE_OUTCOME_ACTIONS.map(item => item.label), ['Acabou', 'Pausou', 'Parou']);
  assert.equal(ending.PACKAGE_RESUME_ACTION.id, 'resumed');
  assert.equal(ending.PACKAGE_ADD_SESSIONS_LABEL, 'Adicionar sessões');
  assert.equal(ending.PACKAGE_SITUATION_TITLE, 'Situação do pacote');
});

test('cancelar o que sobrou usa só "Cancelado pela clínica" e nunca falta (não vai para Evoluções)', async () => {
  const calls = [];
  const runtime = {
    getAuthenticatedUser: async () => ({ id: 'u1' }),
    from: () => {
      const query = {
        update(patch) { calls.push(['update', patch]); return query; },
        eq(col, val) { calls.push(['eq', col, val]); return query; },
        gte(col, val) { calls.push(['gte', col, val]); return query; },
        select() { return Promise.resolve({ data: [{ id: 'c' }], error: null }); },
      };
      return query;
    },
  };
  const { cancelSeriesFrom } = await serviceModule();
  const now = new Date('2026-12-02T12:00:00.000Z').toISOString();
  const result = await cancelSeriesFrom('g1', { fromIso: now, reason: ending.PACKAGE_CANCEL_REASONS.stopped, runtime });
  assert.equal(result.length, 1);
  const patch = calls.find(call => call[0] === 'update')[1];
  assert.equal(patch.status, 'cancelled');
  assert.ok(!['excused', 'no_show', 'attended'].includes(patch.status));
  assert.deepEqual(calls.find(call => call[0] === 'eq' && call[1] === 'status'), ['eq', 'status', 'scheduled']);
  assert.deepEqual(calls.find(call => call[0] === 'gte'), ['gte', 'starts_at', now]);
});

test('a fila de Evoluções só enxerga attended, no_show e excused: cancelled fica de fora', async () => {
  const view = await readFile(path.resolve(root, '../supabase/migrations/20260929_evolution_queue_production_start.sql'), 'utf8');
  assert.match(view, /a\.status IN \('attended', 'no_show', 'excused'\)/);
});

test('a janela do pacote tem a seção Situação do pacote e a Agenda a liga', async () => {
  const dialog = await readFile(path.join(root, 'src/components/panels/agenda/PackageSessionsDialog.jsx'), 'utf8');
  assert.match(dialog, /aria-label=\{PACKAGE_SITUATION_TITLE\}/);
  assert.match(dialog, /setPackageOutcome\(/);
  assert.match(dialog, /cancelSeriesFrom\(/);
  assert.match(dialog, /fromIso: new Date\(\)\.toISOString\(\)/);
  assert.doesNotMatch(dialog, /'excused'|'no_show'|updateAppointmentStatus/);
  const agenda = await readFile(path.join(root, 'src/components/panels/Agenda.jsx'), 'utf8');
  assert.match(agenda, /packageEndingRange\(/);
  assert.match(agenda, /findEndingPackages\(/);
  assert.match(agenda, /aria-label="Pacotes acabando"/);
  assert.match(agenda, /listPackageOutcomes\(/);
  assert.match(agenda, /onSituationChange=/);
  assert.match(agenda, /onSessionsCancelled=/);
  assert.match(agenda, /onAddSessions=/);
  const util = await readFile(path.join(root, 'src/utils/agendaPackageEnding.js'), 'utf8');
  assert.doesNotMatch(util, /from '\.\/finance/);
});

test('migrations: só código fechado, sem paciente nem texto, escrita só pela função', async () => {
  const first = await readFile(path.resolve(root, '../supabase/migrations/20261202_agenda_pacote_desfecho.sql'), 'utf8');
  assert.match(first, /ENABLE ROW LEVEL SECURITY/);
  assert.match(first, /GRANT SELECT ON public\.agenda_package_outcomes TO authenticated/);
  assert.doesNotMatch(first, /GRANT (INSERT|UPDATE|DELETE)/);
  assert.doesNotMatch(first, /patient_id/);
  assert.match(first, /can_manage_agenda\(v_clinic\)/);
  const second = await readFile(path.resolve(root, '../supabase/migrations/20261204_agenda_pacote_situacao.sql'), 'utf8');
  assert.match(second, /outcome IS NOT NULL AND outcome IN \('completed', 'paused', 'stopped', 'resumed'\)/);
  assert.match(second, /NOT IN \('completed', 'paused', 'stopped', 'resumed'\)/);
  assert.match(second, /SET search_path = pg_catalog, public/);
  assert.match(second, /can_manage_agenda\(v_clinic\)/);
  assert.doesNotMatch(second, /patient_id|GRANT (INSERT|UPDATE|DELETE)/);
});
