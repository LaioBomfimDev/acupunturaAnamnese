// ============================================================
// Financeiro (etapa 1, 23/10/2026) — contas da tela, sem banco.
//
// O banco grava e protege (20261023_financeiro_etapa1.sql): o valor de
// cada atendimento é gravado quando ele vira Atendido, e dinheiro
// lançado só se anula com motivo. Aqui se lê o que foi gravado e se
// monta o que a tela mostra: o que falta receber, o que falta pagar, o
// repasse de cada profissional e o resumo do mês.
//
// Dinheiro sempre em centavos inteiros. Datas sempre "AAAA-MM-DD" no
// fuso da clínica, comparadas como texto: sem Date, sem fuso no meio.
//
// Duas contas existem dos dois lados e precisam bater:
//  - resolvePrice  ↔ public.finance_resolve_price
//  - packageShare  ↔ a parte da sessão em public.finance_charge_appointment
//
// Convênio (Fase 2, 20261103): o dinheiro da operadora entra pelas contas
// como recebimento (operatorReceiptsFrom em utils/tissXml.js), e a
// cobrança de convênio só "atrasa" depois do lote enviado + o prazo da
// operadora (convenioDueOn). Antes ela atrasava no dia seguinte ao
// atendimento.
// ============================================================

import { CONVENIO_PAYMENT_METHODS, convenioDueOn } from './tissXml.js';
import { APPOINTMENT_TYPES, appointmentTypeLabel } from './appointmentTypes.js';

export const CLINIC_TIME_ZONE = 'America/Sao_Paulo';

// Espelha o CHECK das tabelas do financeiro (sem Convênio, que é etapa 2).
export const PAYMENT_METHODS = [
  { id: 'pix', label: 'Pix' },
  { id: 'dinheiro', label: 'Dinheiro' },
  { id: 'cartao_debito', label: 'Cartão de débito' },
  { id: 'cartao_credito', label: 'Cartão de crédito' },
  { id: 'outro', label: 'Outro' },
];

// Saída (conta, gasto rápido, compra) aceita também Transferência e Boleto
// (20261110b, CHECK finance_expenses_method_check). Mudou um, muda o outro.
export const EXPENSE_METHODS = [
  { id: 'pix', label: 'Pix' },
  { id: 'dinheiro', label: 'Dinheiro' },
  { id: 'transferencia', label: 'Transferência' },
  { id: 'boleto', label: 'Boleto' },
  { id: 'cartao_debito', label: 'Cartão de débito' },
  { id: 'cartao_credito', label: 'Cartão de crédito' },
  { id: 'outro', label: 'Outro' },
];

// Catálogo único em utils/appointmentTypes.js (Agenda, Financeiro e
// Convênios leem o mesmo).
export const FINANCE_APPOINTMENT_TYPES = APPOINTMENT_TYPES;

export const PAYOUT_MODES = [
  { id: 'percent', label: '% do valor do atendimento' },
  { id: 'per_appointment', label: 'Valor fixo por atendimento' },
  { id: 'salary', label: 'Salário fixo mensal' },
  { id: 'none', label: 'Não recebe pelo sistema' },
];

export const PAYMENT_PLANS = [
  { id: 'upfront', label: 'À vista' },
  { id: 'installments', label: 'Parcelado' },
  { id: 'per_session', label: 'A cada sessão' },
];

export const PAYOUT_BASIS = [
  { id: 'on_payment', label: 'Quando o paciente paga' },
  { id: 'on_attendance', label: 'Quando o atendimento acontece' },
];

export const RECURRING_FREQUENCIES = [
  { id: 'monthly', label: 'Todo mês' },
  { id: 'weekly', label: 'Toda semana' },
  { id: 'biweekly', label: 'A cada 15 dias' },
];

export const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export function labelOf(list, id) {
  return list.find(item => item.id === id)?.label || '';
}

export function methodLabel(id) {
  const convenio = CONVENIO_PAYMENT_METHODS.find(row => row.id === id);
  // Boleto da saída não é o da operadora: só o que a saída não tem (TED,
  // depósito) leva "da operadora".
  if (convenio && !EXPENSE_METHODS.some(row => row.id === id)) return `${convenio.label} da operadora`;
  return labelOf(EXPENSE_METHODS, id) || 'Outro';
}

/** Com a área, o nome daquela área ("Avaliação psicológica"). */
export function typeLabel(id, discipline = null) {
  return appointmentTypeLabel(id, discipline);
}

// ---------- dinheiro ----------

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const BRL_WHOLE = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 0, maximumFractionDigits: 0 });

/** R$ 150 quando é inteiro, R$ 133,33 quando tem centavos. */
export function formatBRL(cents) {
  if (cents == null || !Number.isFinite(Number(cents))) return '–';
  const value = Number(cents);
  return (value % 100 === 0 ? BRL_WHOLE : BRL).format(value / 100).replace(/[\u00a0\u202f]/g, ' ');
}

/** Sempre com centavos, como se escreve em recibo: "R$ 320,00". */
export function formatBRLWithCents(cents) {
  if (cents == null || !Number.isFinite(Number(cents))) return '–';
  return BRL.format(Number(cents) / 100).replace(/\s/g, ' ');
}

/** "150", "150,5", "1.234,56", "R$ 90" → centavos. Vazio ou inválido → null. */
export function parseBRLInput(text) {
  const raw = String(text ?? '').replace(/R\$/i, '').replace(/\s/g, '');
  if (!raw) return null;
  if (!/^\d{1,3}(\.\d{3})*(,\d{1,2})?$|^\d+(,\d{1,2})?$|^\d+(\.\d{1,2})$/.test(raw)) return null;
  let normalized;
  if (raw.includes(',')) normalized = raw.replace(/\./g, '').replace(',', '.');
  else if (/^\d+\.\d{1,2}$/.test(raw)) normalized = raw;
  else normalized = raw.replace(/\./g, '');
  const value = Math.round(Number(normalized) * 100);
  return Number.isFinite(value) ? value : null;
}

/** Centavos → texto do campo ("150" ou "133,33"). */
export function centsToInput(cents) {
  if (cents == null) return '';
  const value = Number(cents);
  if (value % 100 === 0) return String(value / 100);
  return (value / 100).toFixed(2).replace('.', ',');
}

// ---------- valor por extenso (recibos, 10/11/2026) ----------

const UNITS = ['zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez',
  'onze', 'doze', 'treze', 'catorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
const TENS = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
const HUNDREDS = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];

function wordsBelowThousand(value) {
  if (value === 100) return 'cem';
  const hundred = Math.floor(value / 100);
  const rest = value % 100;
  const parts = [];
  if (hundred) parts.push(HUNDREDS[hundred]);
  if (rest) {
    if (rest < 20) parts.push(UNITS[rest]);
    else parts.push(rest % 10 ? `${TENS[Math.floor(rest / 10)]} e ${UNITS[rest % 10]}` : TENS[Math.floor(rest / 10)]);
  }
  return parts.join(' e ');
}

/** Inteiro de 0 a 999.999.999 por extenso ("mil e duzentos", "dois milhões e cinquenta"). */
export function integerInWords(value) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number < 0 || number > 999999999) return '';
  if (number === 0) return 'zero';
  const millions = Math.floor(number / 1000000);
  const thousands = Math.floor((number % 1000000) / 1000);
  const rest = number % 1000;
  const groups = [];
  if (millions) groups.push({ value: millions, text: millions === 1 ? 'um milhão' : `${wordsBelowThousand(millions)} milhões` });
  if (thousands) groups.push({ value: thousands, text: thousands === 1 ? 'mil' : `${wordsBelowThousand(thousands)} mil` });
  if (rest) groups.push({ value: rest, text: wordsBelowThousand(rest) });
  // "e" antes do último grupo quando ele é menor que cem ou centena redonda
  // ("mil e cinquenta", "mil e duzentos", "um milhão e mil"); senão, só
  // espaço ("mil duzentos e um").
  return groups.reduce((text, group, index) => {
    if (index === 0) return group.text;
    const isLast = index === groups.length - 1;
    const joinWithE = isLast && (group.value < 100 || group.value % 100 === 0);
    return `${text}${joinWithE ? ' e ' : ' '}${group.text}`;
  }, '');
}

/** Centavos por extenso: "duzentos e oitenta reais e cinquenta centavos". */
export function amountInWords(cents) {
  const value = Math.round(Number(cents));
  if (!Number.isFinite(value) || value < 0) return '';
  const reais = Math.floor(value / 100);
  const centavos = value % 100;
  const parts = [];
  if (reais) {
    const words = integerInWords(reais);
    // "um milhão de reais", "dois milhões de reais"
    const de = reais % 1000000 === 0 ? ' de' : '';
    parts.push(`${words}${de} ${reais === 1 ? 'real' : 'reais'}`);
  }
  if (centavos) parts.push(`${integerInWords(centavos)} ${centavos === 1 ? 'centavo' : 'centavos'}`);
  return parts.length ? parts.join(' e ') : 'zero real';
}

/** "Catu/BA" a partir do endereço da clínica ("…, Catu – BA, CEP …"); vazio se não achar. */
export function placeFromAddress(address) {
  const match = String(address || '').match(/([A-Za-zÀ-ÿ' .]+?)\s*[–—/-]\s*([A-Z]{2})\b/);
  if (!match) return '';
  const city = match[1].split(',').pop().trim();
  return city ? `${city}/${match[2]}` : '';
}

const LONG_MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** "Catu/BA, 10 de novembro de 2026." (sem local, só a data). */
export function placeAndDate(place, day) {
  const [year, month, date] = String(day).split('-').map(Number);
  const when = `${date} de ${LONG_MONTHS[month - 1]} de ${year}`;
  return place ? `${place}, ${when}.` : `${when[0].toUpperCase()}${when.slice(1)}.`;
}

/** CPF 000.000.000-00 ou CNPJ 00.000.000/0000-00 (também alfanumérico). */
export function formatPersonDocument(value) {
  const raw = String(value || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (/^\d{11}$/.test(raw)) return raw.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  if (/^[0-9A-Z]{12}\d{2}$/.test(raw)) return raw.replace(/^(.{2})(.{3})(.{3})(.{4})(.{2})$/, '$1.$2.$3/$4-$5');
  return value || '';
}

// ---------- compras (itens e recibo) ----------

/** "2", "1,5", "0,250" → milésimos inteiros (2000, 1500, 250). Vazio, zero ou inválido → null. */
export function parseQuantityInput(text) {
  const raw = String(text ?? '').trim();
  if (!/^\d{1,7}([.,]\d{1,3})?$/.test(raw)) return null;
  const thousandths = Math.round(Number(raw.replace(',', '.')) * 1000);
  return thousandths > 0 ? thousandths : null;
}

/** Milésimos → número que vai para o banco (1500 → 1.5). */
export function quantityFromThousandths(thousandths) {
  return thousandths / 1000;
}

/** Milésimos → texto do campo e do recibo (2000 → "2", 1500 → "1,5"). */
export function quantityToText(thousandths) {
  return String(thousandths / 1000).replace('.', ',');
}

// Meio para cima em inteiros, a mesma conta de round(quantidade × valor) do
// banco (finance_register_purchase), sem erro de ponto flutuante.
export function purchaseItemTotal({ quantityThousandths, unitCents }) {
  if (!Number.isInteger(quantityThousandths) || !Number.isInteger(unitCents)) return 0;
  return Math.floor((quantityThousandths * unitCents + 500) / 1000);
}

export function purchaseTotal(items) {
  return (items || []).reduce((total, item) => total + purchaseItemTotal(item), 0);
}

/** "2026-000123" → "Nº 2026-000123". */
export function formatReceiptNumber(number) {
  return number ? `Nº ${number}` : '';
}

/** Itens gravados de uma compra, na ordem em que foram lançados. */
export function itemsOfPurchase(items, expenseId) {
  return (items || [])
    .filter(item => item.expense_id === expenseId)
    .sort((a, b) => a.position - b.position);
}

/** Para os quadros: R$ 18.420 vira "18,4 mil"; abaixo de mil fica inteiro. */
export function formatShortBRL(cents) {
  if (cents == null) return '–';
  const reais = Math.round(Number(cents) / 100);
  if (Math.abs(reais) < 1000) return formatBRL(reais * 100);
  const thousands = reais / 1000;
  const text = (Math.round(thousands * 10) / 10).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  return `${text} mil`;
}

// ---------- datas (texto AAAA-MM-DD) ----------

export function todayInClinic(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CLINIC_TIME_ZONE }).format(now);
}

function parts(day) {
  const [year, month, date] = String(day).split('-').map(Number);
  return { year, month, date };
}

function toKey(year, month, date) {
  return `${year}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDays(day, amount) {
  const { year, month, date } = parts(day);
  const value = new Date(Date.UTC(year, month - 1, date + amount));
  return toKey(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate());
}

export function daysBetween(from, to) {
  const a = parts(from);
  const b = parts(to);
  return Math.round((Date.UTC(b.year, b.month - 1, b.date) - Date.UTC(a.year, a.month - 1, a.date)) / 86400000);
}

function weekdayOf(day) {
  const { year, month, date } = parts(day);
  return new Date(Date.UTC(year, month - 1, date)).getUTCDay();
}

export function formatDay(day) {
  if (!day) return '–';
  const { year, month, date } = parts(day);
  return `${String(date).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
}

export function formatShortDay(day) {
  if (!day) return '–';
  const { month, date } = parts(day);
  return `${String(date).padStart(2, '0')}/${String(month).padStart(2, '0')}`;
}

/** Mês que contém `day`: { key: '2026-10', from, to, label: 'outubro de 2026' }. */
export function monthOf(day) {
  const { year, month } = parts(day);
  return {
    key: `${year}-${String(month).padStart(2, '0')}`,
    from: toKey(year, month, 1),
    to: toKey(year, month, daysInMonth(year, month)),
    label: `${MONTHS[month - 1]} de ${year}`,
  };
}

export function shiftMonth(month, amount) {
  const { year, month: index } = parts(`${month.key}-01`);
  const total = year * 12 + (index - 1) + amount;
  return monthOf(toKey(Math.floor(total / 12), (total % 12) + 1, 1));
}

export function inRange(day, range) {
  return Boolean(day) && day >= range.from && day <= range.to;
}

// ---------- valores ----------

/**
 * Valor de um atendimento pela tabela. Mesma ordem do banco: tipo do
 * profissional > tipo da instituição > padrão do profissional > padrão
 * da instituição. Devolve também de onde veio, para a tela dizer.
 */
export function resolvePrice(prices, { discipline, type = null, professionalId = null }) {
  const candidates = (prices || []).filter(row => row.active !== false
    && row.discipline === discipline
    && (row.appointment_type == null || row.appointment_type === type)
    && (row.professional_id == null || row.professional_id === professionalId));
  const rank = row => (row.appointment_type == null ? 2 : 0) + (row.professional_id == null ? 1 : 0);
  const best = [...candidates].sort((a, b) => rank(a) - rank(b))[0];
  if (!best) return { cents: null, source: null };
  const source = `${best.professional_id == null ? 'inst' : 'own'}-${best.appointment_type == null ? 'default' : 'type'}`;
  return { cents: best.price_cents, source };
}

/**
 * Parte de uma sessão de pacote: o que falta do valor ÷ as sessões que
 * faltam na previsão; a última prevista leva o resto. Passou do previsto:
 * 0 quando o pacote "não cobra", null quando a sessão vira avulsa.
 * Avaliação neuropsicológica (kind 'assessment', 10/11/2026): o primeiro
 * atendimento leva o valor inteiro, os outros saem sem valor.
 */
/**
 * Valor combinado deste paciente para a área e o serviço, ou null (aí
 * vale a tabela da área). Espelho de finance_patient_price no banco
 * (20261111b): mudou um, muda o outro. Serviço escolhido vence o
 * combinado da área inteira; desativado não conta.
 */
export function patientPriceFor(patientPrices, { discipline, type = null }) {
  const rows = (patientPrices || []).filter(row => row.active !== false
    && row.discipline === discipline
    && (row.appointment_type == null || row.appointment_type === type));
  if (!rows.length) return null;
  rows.sort((a, b) => (a.appointment_type == null ? 1 : 0) - (b.appointment_type == null ? 1 : 0));
  return rows[0].price_cents;
}

export function packageShare({ totalCents, discountCents = 0, usedCents, done, planned, overPlan = 'free', kind = 'closed' }) {
  if (done >= planned) return overPlan === 'free' ? 0 : null;
  const remaining = totalCents - discountCents - usedCents;
  if (remaining <= 0) return 0;
  if (kind === 'assessment') return remaining;
  const left = planned - done;
  if (left <= 1) return remaining;
  return Math.floor(remaining / left);
}

/** Simulação da Configuração: sessões com a previsão mudando no meio. */
export function simulateClosedPackage({ totalCents, planned, changeAfter = null, newPlanned = null, sessions }) {
  const shares = [];
  let used = 0;
  for (let index = 0; index < sessions; index += 1) {
    const currentPlanned = changeAfter != null && index >= changeAfter ? newPlanned : planned;
    const share = packageShare({ totalCents, usedCents: used, done: index, planned: currentPlanned, overPlan: 'free' });
    shares.push(share);
    used += share;
  }
  return shares;
}

/**
 * Linha do pacote no detalhe da Agenda (sem dinheiro). Atendido: a sessão
 * que ele gastou. Ainda por vir: quantas já foram feitas, porque o número
 * só existe depois que acontece (falta não gasta sessão).
 */
/**
 * Como está cada pacote ativo (11/11/2026, pedido da administradora:
 * "tem que sempre checar com a administradora"). Sessão feita é a
 * cobrança do pacote que vale — falta não gasta sessão, igual ao banco.
 *
 * state:
 *   'over'   = passou do previsto; `extra` diz quantas a mais e
 *              `extraFree` se elas saem R$ 0 (over_plan = 'free') ou
 *              cobradas como avulsas;
 *   'ending' = está na última prevista (left 1) ou já usou todas (0);
 *   null     = seguindo, sem nada a decidir.
 *
 * Não existe aviso de "pacote parado": o paciente usa as sessões quando
 * quer (decisão de 11/11/2026), então demora não é problema.
 */
export function packageUsage({ packages = [], charges = [] }) {
  const done = new Map();
  for (const charge of charges) {
    if (!charge.package_id || charge.voided_at || charge.source !== 'appointment') continue;
    done.set(charge.package_id, (done.get(charge.package_id) || 0) + 1);
  }
  return (packages || [])
    .filter(pkg => pkg.status === 'active')
    .map(pkg => {
      const used = done.get(pkg.id) || 0;
      const left = pkg.sessions_planned - used;
      return {
        pkg,
        done: used,
        left,
        extra: left < 0 ? -left : 0,
        extraFree: pkg.over_plan !== 'single',
        state: left < 0 ? 'over' : left <= 1 ? 'ending' : null,
      };
    });
}

/** Só os pacotes que pedem atenção, os que passaram na frente. */
export function packagesNeedingAttention(input) {
  const order = { over: 0, ending: 1 };
  return packageUsage(input)
    .filter(row => row.state)
    .sort((a, b) => order[a.state] - order[b.state] || a.left - b.left);
}

export function packageSessionLabel(info) {
  if (!info) return '';
  if (info.kind === 'assessment') {
    // Anamnese + sessões liberadas + devolutiva, todos já pagos.
    if (info.session != null) {
      if (info.session > info.planned) return `${info.name}: atendimento ${info.session} (passou dos ${info.planned} liberados, sem cobrança)`;
      return `${info.name}: atendimento ${info.session} de ${info.planned} liberados`;
    }
    return `${info.name}: ${info.done} de ${info.planned} ${info.planned === 1 ? 'atendimento liberado já feito' : 'atendimentos liberados já feitos'}`;
  }
  const closed = info.kind === 'closed';
  if (info.session != null) {
    if (closed && info.session > info.planned) return `${info.name}: sessão ${info.session} (passou das ${info.planned} previstas)`;
    return `${info.name}: sessão ${info.session} de ${info.planned}${closed ? ' previstas' : ''}`;
  }
  const noun = info.planned === 1 ? 'sessão feita' : 'sessões feitas';
  return `${info.name}: ${info.done} de ${info.planned} ${closed ? `${info.planned === 1 ? 'prevista' : 'previstas'} já feitas` : noun}`;
}

/** Pacote de sessões contadas: valor por sessão e quanto fica abaixo do avulso. */
export function packageSizeInfo({ totalCents, sessions, singleCents }) {
  const perSession = sessions > 0 ? Math.round(totalCents / sessions) : null;
  const discountPercent = singleCents > 0 && perSession != null
    ? Math.round((1 - perSession / singleCents) * 100)
    : null;
  return { perSession, discountPercent };
}

/** Parcelas como o banco gera: iguais, o resto na última. */
export function splitInstallments(totalCents, count) {
  const n = Math.max(1, Math.floor(count));
  const base = Math.floor(totalCents / n);
  return Array.from({ length: n }, (_, index) => base + (index === n - 1 ? totalCents - base * n : 0));
}

// ---------- o que falta receber ----------

function sumBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    if (!row[key]) continue;
    map.set(row[key], (map.get(row[key]) || 0) + row.amount_cents);
  }
  return map;
}

function liveReceipts(receipts) {
  return (receipts || []).filter(row => !row.voided_at);
}

function packageChargesInOrder(charges, packageId) {
  return (charges || [])
    .filter(row => row.package_id === packageId && !row.voided_at)
    .sort((a, b) => (a.session_number ?? Infinity) - (b.session_number ?? Infinity)
      || String(a.created_at || '').localeCompare(String(b.created_at || '')));
}

/** Parcelas com o desconto do encerramento tirado das últimas. */
function installmentsAfterDiscount(installments, discountCents) {
  const list = [...installments].sort((a, b) => a.number - b.number).map(row => ({ ...row }));
  let left = discountCents || 0;
  for (let index = list.length - 1; index >= 0 && left > 0; index -= 1) {
    const cut = Math.min(left, list[index].amount_cents);
    list[index].amount_cents -= cut;
    left -= cut;
  }
  return list.filter(row => row.amount_cents > 0);
}

/** O que o pacote cobra, na ordem em que o pagamento vai cobrindo. */
function packageDues(pkg, charges, installments) {
  if (pkg.payment_plan === 'per_session') {
    return packageChargesInOrder(charges, pkg.id)
      .filter(row => (row.price_cents || 0) > 0)
      .map(row => ({
        kind: row.source === 'package_rest' ? 'rest' : 'session',
        dueOn: row.service_on,
        amount: row.price_cents,
        chargeId: row.id,
        sessionNumber: row.session_number,
        professionalId: row.professional_id,
      }));
  }
  const own = (installments || []).filter(row => row.package_id === pkg.id);
  return installmentsAfterDiscount(own, pkg.discount_cents).map(row => ({
    kind: 'installment',
    dueOn: row.due_on,
    amount: row.amount_cents,
    installmentNumber: row.number,
    professionalId: pkg.professional_id,
  }));
}

/**
 * Tudo o que falta receber, item por item: atendimento avulso feito e não
 * pago (vence no dia do atendimento), parcela de pacote, sessão de pacote
 * "a cada sessão". Também o atendimento que ficou sem valor na tabela e o
 * crédito de quem pagou um atendimento que deixou de valer.
 */
export function buildReceivables({ charges = [], packages = [], installments = [], receipts = [], tissStatus = [], today }) {
  const live = liveReceipts(receipts);
  const guideByCharge = new Map((tissStatus || []).map(row => [row.cobranca, row]));
  const paidByCharge = sumBy(live, 'charge_id');
  const paidByPackage = sumBy(live, 'package_id');
  const items = [];
  const missingPrice = [];
  const credits = new Map();
  // Crédito de operadora: pagamento de convênio num atendimento que deixou
  // de valer. Nunca vira crédito do paciente.
  const convenioCredits = new Map();

  for (const charge of charges) {
    if (charge.package_id || charge.source !== 'appointment') continue;
    const paid = paidByCharge.get(charge.id) || 0;
    const byConvenio = isConvenioCharge(charge);
    if (charge.voided_at) {
      if (paid > 0 && byConvenio) convenioCredits.set(charge.convenio_id, (convenioCredits.get(charge.convenio_id) || 0) + paid);
      else if (paid > 0) credits.set(charge.patient_id, (credits.get(charge.patient_id) || 0) + paid);
      continue;
    }
    if (charge.price_cents == null) {
      missingPrice.push(charge);
      continue;
    }
    const open = charge.price_cents - paid;
    if (open <= 0) continue;
    const guide = byConvenio ? guideByCharge.get(charge.id) || null : null;
    const convenioDue = guide ? convenioDueOn({ sentOn: guide.enviado_em, termDays: guide.prazo_dias }) : null;
    items.push({
      key: `charge:${charge.id}`,
      kind: 'charge',
      payer: byConvenio ? 'convenio' : 'patient',
      convenioId: byConvenio ? charge.convenio_id : null,
      tussCode: byConvenio ? charge.tuss_code || null : null,
      patientId: charge.patient_id,
      professionalId: charge.professional_id,
      discipline: charge.discipline,
      appointmentType: charge.appointment_type,
      chargeId: charge.id,
      dueOn: convenioDue || charge.service_on,
      // Convênio sem lote enviado (ou sem prazo da operadora) não vence.
      hasDue: !byConvenio || Boolean(convenioDue),
      guide: guide ? {
        id: guide.guia,
        number: guide.numero_guia,
        status: guide.situacao,
        batch: guide.lote,
        sentOn: guide.enviado_em,
        glosaCents: Math.min(guide.glosa_centavos || 0, open),
      } : null,
      totalCents: charge.price_cents,
      openCents: open,
    });
  }

  for (const pkg of packages) {
    if (pkg.status === 'voided') continue;
    let paid = paidByPackage.get(pkg.id) || 0;
    for (const due of packageDues(pkg, charges, installments)) {
      const covered = Math.min(paid, due.amount);
      paid -= covered;
      const open = due.amount - covered;
      if (open <= 0) continue;
      items.push({
        key: `package:${pkg.id}:${due.kind}:${due.chargeId || due.installmentNumber}`,
        kind: due.kind,
        payer: 'patient',
        convenioId: null,
        patientId: pkg.patient_id,
        professionalId: due.professionalId || pkg.professional_id,
        discipline: pkg.discipline,
        packageId: pkg.id,
        packageName: pkg.name,
        sessionNumber: due.sessionNumber ?? null,
        sessionsPlanned: pkg.sessions_planned,
        installmentNumber: due.installmentNumber ?? null,
        installments: pkg.installments,
        dueOn: due.dueOn,
        totalCents: due.amount,
        openCents: open,
      });
    }
  }

  for (const item of items) {
    item.late = Boolean(today) && item.hasDue !== false && item.dueOn < today;
    item.daysLate = item.late ? daysBetween(item.dueOn, today) : 0;
  }
  items.sort((a, b) => (a.late === b.late ? 0 : a.late ? -1 : 1) || a.dueOn.localeCompare(b.dueOn));

  return { items, missingPrice, credits, convenioCredits };
}

/** Cobrança que a operadora paga (20261102): nunca cobra o paciente. */
export function isConvenioCharge(charge) {
  return charge?.payer === 'convenio' && Boolean(charge.convenio_id);
}

/**
 * "A receber" por quem paga: pacientes (particular) e cada operadora.
 * Item de convênio nunca entra no grupo do paciente.
 */
export function splitReceivablesByPayer(items) {
  const patients = [];
  const byConvenio = new Map();
  for (const item of items || []) {
    if (item.payer !== 'convenio') {
      patients.push(item);
      continue;
    }
    const group = byConvenio.get(item.convenioId)
      || { convenioId: item.convenioId, items: [], openCents: 0, lateCents: 0, oldestDue: item.dueOn };
    group.items.push(item);
    group.openCents += item.openCents;
    if (item.late) group.lateCents += item.openCents;
    if (item.dueOn < group.oldestDue) group.oldestDue = item.dueOn;
    byConvenio.set(item.convenioId, group);
  }
  const convenios = [...byConvenio.values()]
    .sort((a, b) => (b.lateCents > 0) - (a.lateCents > 0) || a.oldestDue.localeCompare(b.oldestDue));
  return { patients, convenios };
}

/** Itens a receber de cada paciente, com o total e o atraso. */
export function groupReceivablesByPatient(items) {
  const groups = new Map();
  for (const item of items) {
    const group = groups.get(item.patientId) || { patientId: item.patientId, items: [], openCents: 0, lateCents: 0, oldestDue: item.dueOn };
    group.items.push(item);
    group.openCents += item.openCents;
    if (item.late) group.lateCents += item.openCents;
    if (item.dueOn < group.oldestDue) group.oldestDue = item.dueOn;
    groups.set(item.patientId, group);
  }
  return [...groups.values()].sort((a, b) => (b.lateCents > 0) - (a.lateCents > 0) || a.oldestDue.localeCompare(b.oldestDue));
}

/**
 * Divide um recebimento entre os itens escolhidos, na ordem da lista
 * (o mais antigo primeiro), e entre as formas de pagamento. Devolve as
 * linhas que vão para o banco: uma por item e por forma.
 */
export function allocateReceipt(items, splits) {
  const targets = items.map(item => ({ item, left: item.openCents }));
  const rows = [];
  for (const split of splits) {
    let amount = split.amountCents;
    for (const target of targets) {
      if (amount <= 0) break;
      if (target.left <= 0) continue;
      const part = Math.min(amount, target.left);
      target.left -= part;
      amount -= part;
      const existing = rows.find(row => row.method === split.method && row.key === target.item.key);
      if (existing) existing.amount_cents += part;
      else rows.push({
        key: target.item.key,
        method: split.method,
        amount_cents: part,
        ...(target.item.chargeId && !target.item.packageId ? { charge_id: target.item.chargeId } : { package_id: target.item.packageId }),
      });
    }
    if (amount > 0) return { rows: [], error: 'O valor passa do que foi escolhido para pagar.' };
  }
  for (const row of rows) delete row.key;
  return { rows, error: '' };
}

// ---------- repasse ----------

/** Quanto de cada atendimento já foi pago (0 a 1), pacote a pacote. */
export function chargePaidFractions({ charges = [], packages = [], receipts = [] }) {
  const live = liveReceipts(receipts);
  const paidByCharge = sumBy(live, 'charge_id');
  const paidByPackage = sumBy(live, 'package_id');
  const fractions = new Map();

  for (const charge of charges) {
    if (charge.voided_at || charge.package_id) continue;
    if (charge.price_cents == null) fractions.set(charge.id, 0);
    else if (charge.price_cents === 0) fractions.set(charge.id, 1);
    else fractions.set(charge.id, Math.min(1, (paidByCharge.get(charge.id) || 0) / charge.price_cents));
  }

  for (const pkg of packages) {
    let paid = paidByPackage.get(pkg.id) || 0;
    for (const charge of packageChargesInOrder(charges, pkg.id)) {
      const price = charge.price_cents || 0;
      if (price === 0) { fractions.set(charge.id, 1); continue; }
      const covered = Math.min(paid, price);
      paid -= covered;
      fractions.set(charge.id, covered / price);
    }
  }
  return fractions;
}

/** Jeito de receber de cada pessoa (linha sem área e sem tipo). */
export function baseRuleOf(rules, professionalId) {
  return (rules || []).find(row => row.professional_id === professionalId && !row.discipline && !row.appointment_type) || null;
}

export function describeRule(base, overrides = []) {
  if (!base) return 'Ainda não configurado';
  if (base.mode === 'salary') return 'Salário fixo mensal';
  if (base.mode === 'none') return 'Não recebe pelo sistema';
  const main = base.mode === 'percent'
    ? `${String(Number(base.percent)).replace('.', ',')}% do valor do atendimento`
    : `${formatBRL(base.amount_cents)} por atendimento`;
  return overrides.length ? `${main} · ${overrides.length} ${overrides.length === 1 ? 'exceção' : 'exceções'}` : main;
}

/**
 * Repasse de cada profissional. O devido é acumulado (desde o início do
 * financeiro), para nada se perder entre um mês e outro: pela regra da
 * instituição, conta o atendimento feito ou só a parte já paga pelo
 * paciente. O mês mostra o que foi gerado e pago nele.
 */
export function buildPayouts({ charges = [], packages = [], receipts = [], expenses = [], repasseCategoryId, basis = 'on_payment', month }) {
  const fractions = basis === 'on_payment' ? chargePaidFractions({ charges, packages, receipts }) : null;
  const byProfessional = new Map();
  const entry = id => {
    if (!byProfessional.has(id)) {
      byProfessional.set(id, { professionalId: id, monthCount: 0, monthGeneratedCents: 0, monthPayoutCents: 0, dueCents: 0, paidCents: 0, monthPaidCents: 0 });
    }
    return byProfessional.get(id);
  };

  for (const charge of charges) {
    if (charge.voided_at || !charge.professional_id) continue;
    const row = entry(charge.professional_id);
    const fraction = fractions ? (fractions.get(charge.id) ?? 0) : 1;
    row.dueCents += (charge.payout_cents || 0) * fraction;
    if (month && inRange(charge.service_on, month)) {
      if (charge.source === 'appointment') row.monthCount += 1;
      row.monthGeneratedCents += charge.price_cents || 0;
      row.monthPayoutCents += charge.payout_cents || 0;
    }
  }

  for (const expense of expenses) {
    if (expense.voided_at || expense.skipped || !expense.paid_on || !expense.professional_id) continue;
    if (expense.category_id !== repasseCategoryId) continue;
    const row = entry(expense.professional_id);
    row.paidCents += expense.amount_cents;
    if (month && inRange(expense.paid_on, month)) row.monthPaidCents += expense.amount_cents;
  }

  for (const row of byProfessional.values()) {
    row.dueCents = Math.round(row.dueCents);
    row.balanceCents = row.dueCents - row.paidCents;
  }
  return byProfessional;
}

// ---------- saídas fixas e o que falta pagar ----------

/** Vencimentos de uma saída fixa entre duas datas (inclusive). */
export function recurringOccurrences(rec, from, to) {
  if (!rec || rec.active === false) return [];
  const start = rec.starts_on > from ? rec.starts_on : from;
  const end = rec.ends_on && rec.ends_on < to ? rec.ends_on : to;
  if (start > end) return [];
  const days = [];

  if (rec.frequency === 'monthly') {
    // A cada N meses (trimestral = 3, anual = 12): conta a partir do mês do
    // primeiro vencimento (`starts_on`), nunca do mês que a tela está vendo.
    const every = recurringEvery(rec);
    const anchor = parts(rec.starts_on);
    const first = parts(start);
    const behind = (first.year - anchor.year) * 12 + (first.month - anchor.month);
    let index = anchor.year * 12 + (anchor.month - 1) + Math.max(0, Math.floor(behind / every)) * every;
    for (let guard = 0; guard < 600; guard += 1) {
      const year = Math.floor(index / 12);
      const month = (index % 12) + 1;
      const day = toKey(year, month, Math.min(rec.day_of_month, daysInMonth(year, month)));
      if (day > end) break;
      if (day >= start) days.push(day);
      index += every;
    }
    return days;
  }

  const step = rec.frequency === 'biweekly' ? 14 : 7;
  // A quinzena conta a partir da primeira vez depois do início da saída.
  let day = rec.starts_on;
  while (weekdayOf(day) !== Number(rec.weekday)) day = addDays(day, 1);
  if (day < start) {
    const jumps = Math.ceil(daysBetween(day, start) / step);
    day = addDays(day, jumps * step);
  }
  for (let guard = 0; day <= end && guard < 2000; guard += 1) {
    days.push(day);
    day = addDays(day, step);
  }
  return days;
}

/** De quantos em quantos meses a saída fixa vence (1 = todo mês). */
export function recurringEvery(rec) {
  const every = Number(rec?.every_months);
  return Number.isInteger(every) && every >= 1 ? every : 1;
}

/** Atalhos da saída fixa por mês; "outro" deixa escrever o número de meses. */
export const RECURRING_PERIODS = [
  { id: 'monthly', label: 'Todo mês', every: 1 },
  { id: 'every2', label: 'A cada 2 meses', every: 2 },
  { id: 'every3', label: 'A cada 3 meses (trimestral)', every: 3 },
  { id: 'every4', label: 'A cada 4 meses', every: 4 },
  { id: 'every6', label: 'A cada 6 meses (semestral)', every: 6 },
  { id: 'every12', label: 'Uma vez por ano (anual)', every: 12 },
  { id: 'everyN', label: 'Outro intervalo em meses…', every: null },
  { id: 'weekly', label: 'Toda semana' },
  { id: 'biweekly', label: 'A cada 15 dias' },
];

/** Escolha da tela a partir do que está gravado. */
export function periodChoiceOf(rec) {
  if (rec.frequency !== 'monthly') return rec.frequency;
  const every = recurringEvery(rec);
  return RECURRING_PERIODS.find(option => option.every === every)?.id || 'everyN';
}

export function describeRecurring(rec) {
  if (rec.frequency === 'monthly') {
    const every = recurringEvery(rec);
    if (every === 12) return `uma vez por ano, dia ${rec.day_of_month}`;
    if (every > 1) return `a cada ${every} meses, dia ${rec.day_of_month}`;
    return `todo dia ${rec.day_of_month}`;
  }
  const weekday = WEEKDAYS[rec.weekday] || '';
  const article = rec.weekday === 0 || rec.weekday === 6 ? 'todo' : 'toda';
  return rec.frequency === 'weekly' ? `${article} ${weekday}` : `a cada 15 dias, ${weekday}`;
}

/**
 * O que falta pagar até `until`: vencimento de saída fixa sem pagamento
 * (desde a data de início do financeiro), saída lançada "a pagar" e o
 * repasse que ainda não foi pago a cada profissional.
 */
export function buildPayables({ recurring = [], expenses = [], startsOn, until, today, payouts = null }) {
  const settled = new Set(expenses
    .filter(row => row.recurring_id && !row.voided_at)
    .map(row => `${row.recurring_id}:${row.occurrence_on}`));
  const items = [];

  for (const rec of recurring) {
    const from = startsOn && startsOn > rec.starts_on ? startsOn : rec.starts_on;
    for (const day of recurringOccurrences(rec, from, until)) {
      if (settled.has(`${rec.id}:${day}`)) continue;
      items.push({
        key: `recurring:${rec.id}:${day}`,
        kind: 'recurring',
        recurringId: rec.id,
        occurrenceOn: day,
        dueOn: day,
        description: rec.description,
        categoryId: rec.category_id,
        professionalId: rec.professional_id || null,
        personId: rec.person_id || null,
        amountCents: rec.amount_cents ?? null,
      });
    }
  }

  for (const expense of expenses) {
    if (expense.voided_at || expense.skipped || expense.paid_on || !expense.due_on) continue;
    items.push({
      key: `pending:${expense.id}`,
      kind: 'pending',
      expenseId: expense.id,
      dueOn: expense.due_on,
      description: expense.description,
      categoryId: expense.category_id,
      professionalId: expense.professional_id || null,
      personId: expense.person_id || null,
      amountCents: expense.amount_cents,
    });
  }

  if (payouts) {
    for (const row of payouts.values()) {
      if (row.balanceCents <= 0) continue;
      items.push({
        key: `payout:${row.professionalId}`,
        kind: 'payout',
        professionalId: row.professionalId,
        dueOn: until,
        description: 'Repasse',
        amountCents: row.balanceCents,
      });
    }
  }

  for (const item of items) item.late = item.kind !== 'payout' && Boolean(today) && item.dueOn < today;
  items.sort((a, b) => (a.late === b.late ? 0 : a.late ? -1 : 1) || a.dueOn.localeCompare(b.dueOn));
  return items;
}

// ---------- Contas do mês (20261110b, opção A) ----------

/**
 * Lista de partida da planilha da clínica (10/11/2026), na ordem dela,
 * com a categoria padrão mais próxima (finance_ensure_defaults). Nada de
 * valor nem dia: quem preenche é a administração.
 */
export const FIXED_BILL_TEMPLATE = [
  { name: 'Aluguel', category: 'Aluguel' },
  { name: 'Energia elétrica', category: 'Contas de consumo', varies: true },
  { name: 'Água', category: 'Contas de consumo', varies: true },
  { name: 'Internet', category: 'Contas de consumo' },
  { name: 'Telefone', category: 'Contas de consumo' },
  { name: 'Sistema de gestão', category: 'Outros' },
  { name: 'Contabilidade', category: 'Outros' },
  { name: 'Salários e encargos', category: 'Salários e diárias' },
  { name: 'Pagamento dos terapeutas', category: 'Salários e diárias', off: true },
  { name: 'Materiais de escritório', category: 'Material', varies: true },
  { name: 'Materiais terapêuticos', category: 'Material', varies: true },
  { name: 'Produtos de limpeza', category: 'Material', varies: true },
  { name: 'Manutenção de equipamentos', category: 'Manutenção', varies: true },
  { name: 'Marketing e publicidade', category: 'Outros' },
  { name: 'Impostos e taxas', category: 'Impostos e taxas', varies: true },
  { name: 'Outras despesas', category: 'Outros', varies: true },
];

/** Saída fixa cujo valor muda (com previsão ou sem valor). */
export function recurringVaries(rec) {
  return Boolean(rec?.amount_varies) || rec?.amount_cents == null;
}

const BILL_GROUPS = ['late', 'today', 'upcoming', 'paid', 'skipped'];

/**
 * Contas do mês: cada vencimento de saída fixa do mês (pago, "não houve"
 * ou em aberto) e cada saída lançada "a pagar" que vence no mês, em
 * grupos por situação. Conta pela data do serviço: o vencimento da conta
 * fixa é o mês dela, mesmo paga em outro mês. Gasto rápido e compra
 * contam pelo dia em que foram pagos.
 */
export function buildMonthBills({ recurring = [], expenses = [], month, today, startsOn = null }) {
  const live = expenses.filter(row => !row.voided_at);
  const settled = new Map(live.filter(row => row.recurring_id).map(row => [`${row.recurring_id}:${row.occurrence_on}`, row]));
  const items = [];
  const seen = new Set();

  for (const rec of recurring) {
    const from = [month.from, startsOn, rec.starts_on].filter(Boolean).sort().pop();
    for (const day of recurringOccurrences({ ...rec, active: true }, from, month.to)) {
      const key = `${rec.id}:${day}`;
      const expense = settled.get(key) || null;
      // Saída fixa desativada só aparece no que já foi pago ou marcado.
      if (rec.active === false && !expense) continue;
      seen.add(key);
      items.push(billItem({ rec, day, expense, today }));
    }
  }
  // Vencimento pago numa data que o cadastro não gera mais (dia mudou).
  for (const [key, expense] of settled) {
    if (seen.has(key) || !inRange(expense.occurrence_on, month)) continue;
    const rec = recurring.find(row => row.id === expense.recurring_id) || null;
    items.push(billItem({ rec, day: expense.occurrence_on, expense, today }));
  }
  for (const row of live) {
    if (row.recurring_id || row.paid_on || row.skipped || !row.due_on || !inRange(row.due_on, month)) continue;
    items.push({
      key: `pending:${row.id}`,
      kind: 'pending',
      expenseId: row.id,
      dueOn: row.due_on,
      description: row.description,
      categoryId: row.category_id,
      plannedCents: row.amount_cents,
      amountCents: row.amount_cents,
      varies: false,
      status: dueStatus(row.due_on, today),
      expense: null,
    });
  }

  items.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.description.localeCompare(b.description, 'pt-BR'));
  const groups = Object.fromEntries(BILL_GROUPS.map(id => [id, items.filter(item => item.status === id)]));
  const sum = list => list.reduce((total, item) => total + (item.amountCents || 0), 0);
  const open = [...groups.late, ...groups.today, ...groups.upcoming];

  const oneOff = live.filter(row => !row.recurring_id && !row.skipped && row.paid_on && inRange(row.paid_on, month));
  const quick = expenses
    .filter(row => (row.is_quick || row.is_purchase) && row.paid_on && inRange(row.paid_on, month))
    .sort((a, b) => b.paid_on.localeCompare(a.paid_on) || String(b.created_at).localeCompare(String(a.created_at)));
  const quickCents = quick.filter(row => !row.voided_at).reduce((total, row) => total + row.amount_cents, 0);

  const fixedCents = sum(items.filter(item => item.kind === 'recurring' && item.status !== 'skipped'));
  const paidCents = sum(groups.paid) + oneOff.reduce((total, row) => total + row.amount_cents, 0);
  const openCents = sum(open);
  return {
    items,
    groups,
    groupCents: Object.fromEntries(BILL_GROUPS.map(id => [id, sum(groups[id])])),
    quick,
    fixedCents,
    quickCents,
    paidCents,
    openCents,
    openWithoutAmount: open.filter(item => item.amountCents == null).length,
    paidPercent: paidCents + openCents > 0 ? Math.round((paidCents / (paidCents + openCents)) * 100) : 0,
  };
}

function dueStatus(dueOn, today) {
  if (!today) return 'upcoming';
  if (dueOn < today) return 'late';
  return dueOn === today ? 'today' : 'upcoming';
}

function billItem({ rec, day, expense, today }) {
  const status = expense ? (expense.skipped ? 'skipped' : 'paid') : dueStatus(day, today);
  const plannedCents = rec?.amount_cents ?? null;
  return {
    key: `recurring:${rec?.id || expense?.recurring_id}:${day}`,
    kind: 'recurring',
    recurringId: rec?.id || expense?.recurring_id,
    occurrenceOn: day,
    dueOn: day,
    description: rec?.description || expense?.description || 'Saída fixa',
    categoryId: rec?.category_id || expense?.category_id,
    professionalId: rec?.professional_id || null,
    personId: rec?.person_id || null,
    plannedCents,
    // Pago: o que saiu de verdade. Em aberto: a previsão (ou nada).
    amountCents: expense ? (expense.skipped ? 0 : expense.amount_cents) : plannedCents,
    varies: recurringVaries(rec),
    status,
    expense,
  };
}

// ---------- resumo do mês ----------

export function buildMonthSummary({ receipts = [], expenses = [], charges = [], packages = [], receivables, payables, month, today }) {
  const chargeById = new Map(charges.map(row => [row.id, row]));
  const packageById = new Map(packages.map(row => [row.id, row]));
  const monthReceipts = liveReceipts(receipts).filter(row => inRange(row.received_on, month));
  const monthExpenses = expenses.filter(row => !row.voided_at && !row.skipped && row.paid_on && inRange(row.paid_on, month));

  const byArea = new Map();
  const byMethod = new Map();
  for (const row of monthReceipts) {
    const area = row.charge_id ? chargeById.get(row.charge_id)?.discipline : packageById.get(row.package_id)?.discipline;
    byArea.set(area || 'outra', (byArea.get(area || 'outra') || 0) + row.amount_cents);
    byMethod.set(row.method, (byMethod.get(row.method) || 0) + row.amount_cents);
  }
  const byCategory = new Map();
  for (const row of monthExpenses) byCategory.set(row.category_id, (byCategory.get(row.category_id) || 0) + row.amount_cents);

  const inCents = monthReceipts.reduce((total, row) => total + row.amount_cents, 0);
  const outCents = monthExpenses.reduce((total, row) => total + row.amount_cents, 0);
  const openItems = receivables?.items || [];
  const lateItems = openItems.filter(item => item.late);
  const latePatientItems = lateItems.filter(item => item.payer !== 'convenio');
  const convenioItems = openItems.filter(item => item.payer === 'convenio');
  const monthPayables = (payables || []).filter(item => item.kind === 'payout' || item.dueOn <= month.to);
  const unknownAmounts = monthPayables.filter(item => item.amountCents == null).length;

  return {
    inCents,
    outCents,
    resultCents: inCents - outCents,
    receiptCount: new Set(monthReceipts.map(row => row.group_id)).size,
    expenseCount: monthExpenses.length,
    receivableCents: openItems.reduce((total, item) => total + item.openCents, 0),
    receivableCount: openItems.length,
    lateCents: lateItems.reduce((total, item) => total + item.openCents, 0),
    // Atraso de paciente só conta o particular; o de convênio é da operadora.
    latePatients: new Set(latePatientItems.map(item => item.patientId)).size,
    lateConvenios: new Set(lateItems.filter(item => item.payer === 'convenio').map(item => item.convenioId)).size,
    receivableConvenioCents: convenioItems.reduce((total, item) => total + item.openCents, 0),
    receivableConvenioCount: convenioItems.length,
    payableCents: monthPayables.reduce((total, item) => total + (item.amountCents || 0), 0),
    payableCount: monthPayables.length,
    payableLate: monthPayables.filter(item => item.late).length,
    payableUnknown: unknownAmounts,
    payoutCents: monthPayables.filter(item => item.kind === 'payout').reduce((total, item) => total + item.amountCents, 0),
    byArea: [...byArea.entries()].sort((a, b) => b[1] - a[1]),
    byMethod: [...byMethod.entries()].sort((a, b) => b[1] - a[1]),
    byCategory: [...byCategory.entries()].sort((a, b) => b[1] - a[1]),
    isCurrentMonth: Boolean(today) && inRange(today, month),
  };
}

// ---------- configuração ----------

/** Quem entra em "Como cada um recebe": a equipe ativa, quem atende primeiro. */
export function payableMembers(members) {
  return (members || [])
    .filter(member => member.is_active !== false)
    .sort((a, b) => (a.has_agenda === false) - (b.has_agenda === false)
      || String(a.full_name || '').localeCompare(String(b.full_name || ''), 'pt-BR'));
}

/**
 * As quatro partes da Configuração e se cada uma está pronta. Valores:
 * toda área de quem atende tem valor padrão. Pacotes: há modelo ou a
 * administração disse que não vende. Equipe: quem atende tem jeito de
 * receber. Saídas: há saída fixa ou a administração conferiu.
 */
export function buildConfigStatus({ settings, prices = [], models = [], rules = [], members = [], recurring = [] }) {
  const attending = (members || []).filter(member => member.is_active !== false && member.has_agenda !== false);
  const areas = [...new Set(attending.flatMap(member => member.disciplines || []))];
  const withDefault = new Set(prices.filter(row => !row.professional_id && !row.appointment_type).map(row => row.discipline));
  const missingAreas = areas.filter(area => !withDefault.has(area));
  const configured = attending.filter(member => baseRuleOf(rules, member.id));

  const valores = withDefault.size > 0 && missingAreas.length === 0
    ? { ok: true, line: `${withDefault.size} ${withDefault.size === 1 ? 'área com valor' : 'áreas com valor'}` }
    : { ok: false, line: withDefault.size === 0 ? 'nenhuma área com valor' : `${missingAreas.length} ${missingAreas.length === 1 ? 'área sem valor' : 'áreas sem valor'}` };
  const pacotes = models.length > 0 || settings?.packages_reviewed
    ? { ok: true, line: models.length ? `${models.length} ${models.length === 1 ? 'modelo' : 'modelos'}` : 'a clínica não vende pacote' }
    : { ok: false, line: 'conferir os pacotes' };
  const equipe = attending.length > 0 && configured.length === attending.length
    ? { ok: true, line: `${configured.length} ${configured.length === 1 ? 'pessoa configurada' : 'pessoas configuradas'}` }
    : { ok: false, line: `${configured.length} de ${attending.length} ${attending.length === 1 ? 'que atende' : 'que atendem'}` };
  const saidas = recurring.length > 0 || settings?.expenses_reviewed
    ? { ok: true, line: recurring.length ? `${recurring.length} ${recurring.length === 1 ? 'saída fixa' : 'saídas fixas'}` : 'sem saída fixa' }
    : { ok: false, line: 'conferir as saídas fixas' };

  const steps = { valores, pacotes, equipe, saidas };
  return { ...steps, started: Boolean(settings), readyCount: Object.values(steps).filter(step => step.ok).length };
}

/** Linha de quem paga ou recebe, para as listas. */
export function payeeName({ professionalId, personId }, { membersById, peopleById }) {
  if (professionalId) return membersById.get(professionalId)?.full_name || 'Profissional';
  if (personId) {
    const person = peopleById.get(personId);
    return person ? `${person.name}${person.role_label ? ` · ${person.role_label}` : ''}` : 'Pessoa';
  }
  return '';
}
