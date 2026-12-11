// ============================================================
// Assinaturas eletrônicas — PDF final e relatório de evidências
//
// Montados na Edge Function esign-portal DEPOIS de o pedido estar assinado
// (a assinatura vale por si; o PDF pode ser refeito se a geração falhar).
//
// A biblioteca pdf-lib chega por PARÂMETRO (`lib`), não por import: o
// arquivo fica sem dependência de pacote e os testes rodam sem Deno.
// Quem chama (esign-portal/index.ts) faz `import * as PDFLib from
// 'npm:pdf-lib@1.17.1'` e passa.
//
// Regras que não são óbvias:
//   * Fonte padrão do PDF (Helvetica, WinAnsi): texto fora do Latin-1 não
//     tem glifo e FAZ O pdf-lib LANÇAR ERRO — todo texto passa por pdfSafe.
//   * O PDF entregue a quem assinou mostra o CPF MASCARADO (***.456.789-**);
//     o CPF inteiro, o IP e o aparelho só vão no relatório de evidências,
//     que só a administração baixa.
//   * Original protegido por senha ou ilegível: o final vira só a folha de
//     formalização com o SHA-256 do original, e `originalEmbedded` = false
//     (o banco guarda a marca; a tela avisa a administração).
//   * O texto do método (ESIGN_METHOD_TEXT) é versionado
//     (ESIGN_METHOD_VERSION, gravado na assinatura): mudou o texto, sobe a
//     versão. Texto a validar com o jurídico antes do uso real.
// ============================================================

// deno-lint-ignore no-explicit-any
type PdfLib = any;

export const ESIGN_METHOD_VERSION = 1;

export const ESIGN_METHOD_TEXT = [
  'Assinatura eletrônica simples: não usa certificado digital ICP-Brasil.',
  'A pessoa recebeu da clínica um link exclusivo deste pedido, abriu o documento e o leu na própria página.',
  'Para assinar, informou o código de acesso da Área do Paciente e o CPF de quem assina, conferidos pelo sistema com o cadastro da clínica.',
  'Marcou as duas declarações acima (leitura e concordância; aceite do meio eletrônico) e desenhou a assinatura na tela.',
  'A data e a hora são as do servidor do sistema (UTC). O vínculo com o paciente (mãe, pai, tutor legal…) é declarado por quem assina e não é comprovado por documento.',
  'O SHA-256 do documento original está nesta folha: qualquer alteração no arquivo muda esse código.',
];

export const RELATION_LABELS: Record<string, string> = {
  proprio_paciente: 'O próprio paciente',
  mae: 'Mãe',
  pai: 'Pai',
  tutor_legal: 'Tutor(a) legal',
  curador: 'Curador(a)',
  outro_responsavel_legal: 'Outro responsável legal',
};

export const CATEGORY_LABELS: Record<string, string> = {
  politica: 'Política da clínica',
  consentimento: 'Termo de consentimento',
  contrato: 'Contrato de serviços',
  autorizacao: 'Autorização',
  ciencia: 'Termo de ciência',
  outro: 'Outro',
};

// Espelho de ESIGN_EVENT_LABELS (frontend/src/utils/esign.js); o teste confere.
export const EVENT_LABELS: Record<string, string> = {
  documento_criado: 'Documento criado',
  versao_criada: 'Versão criada',
  rascunho_descartado: 'Rascunho descartado',
  versao_publicada: 'Versão publicada',
  versao_substituida: 'Versão substituída',
  original_baixado: 'PDF original baixado',
  pedido_criado: 'Pedido criado',
  pedido_cancelado: 'Pedido cancelado',
  pedido_renovado: 'Pedido renovado',
  pedido_expirado: 'Pedido expirado',
  link_copiado: 'Link copiado',
  documento_visualizado: 'Documento visualizado',
  assinatura_tentada: 'Assinatura iniciada',
  autenticacao_ok: 'Identidade confirmada',
  autenticacao_falhou: 'Identidade não confirmada',
  concordancia_registrada: 'Concordância registrada',
  assinatura_concluida: 'Assinatura concluída',
  recusa_registrada: 'Recusa registrada',
  duvida_registrada: 'Dúvida registrada',
  pedido_travado: 'Pedido bloqueado',
  pedido_liberado: 'Pedido liberado',
  pdf_final_gerado: 'PDF final gerado',
  pdf_final_baixado: 'PDF final baixado',
  evidencias_baixadas: 'Relatório de evidências baixado',
};

const ACTOR_LABELS: Record<string, string> = {
  staff: 'Equipe',
  patient: 'Paciente/responsável',
  system: 'Sistema',
};

// ----------------------------------------------------------
// Texto e datas
// ----------------------------------------------------------

/** Só o que a fonte padrão do PDF desenha (Latin-1); o resto vira "?". */
export function pdfSafe(value: unknown): string {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/[‘’‚]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/[   ]/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^ -~¡-ÿ]/g, '?');
}

/** CPF para o PDF entregue: só os 5 dígitos do meio. */
export function maskCpf(cpf: unknown): string {
  const digits = String(cpf ?? '').replace(/\D/g, '');
  if (digits.length !== 11) return '***.***.***-**';
  return `***.${digits.slice(3, 6)}.${digits.slice(6, 9)}-**`;
}

/** CPF inteiro, formatado (só no relatório de evidências). */
export function formatCpf(cpf: unknown): string {
  const digits = String(cpf ?? '').replace(/\D/g, '');
  if (digits.length !== 11) return '';
  return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
}

/** "AAAA-MM-DD" → "DD/MM/AAAA" (data de calendário, sem fuso). */
export function formatDateBr(value: unknown): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ''));
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

const two = (n: number) => String(n).padStart(2, '0');

/** ISO → "DD/MM/AAAA HH:MM:SS UTC". */
export function formatUtc(iso: unknown): string {
  const date = new Date(String(iso ?? ''));
  if (Number.isNaN(date.getTime())) return '';
  return `${two(date.getUTCDate())}/${two(date.getUTCMonth() + 1)}/${date.getUTCFullYear()} `
    + `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} UTC`;
}

/** ISO → "DD/MM/AAAA HH:MM:SS (horário de Brasília)". */
export function formatBrasilia(iso: unknown): string {
  const date = new Date(String(iso ?? ''));
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const pick = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  return `${pick('day')}/${pick('month')}/${pick('year')} ${pick('hour')}:${pick('minute')}:${pick('second')} (horário de Brasília)`;
}

/** Quebra o texto em linhas que cabem em maxWidth; palavra maior que a linha é cortada. */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  let current = '';
  const push = () => { if (current) { lines.push(current); current = ''; } };
  for (const word of pdfSafe(text).split(' ').filter(Boolean)) {
    if (measure(word) > maxWidth) {
      push();
      let piece = '';
      for (const char of word) {
        if (measure(piece + char) > maxWidth && piece) { lines.push(piece); piece = ''; }
        piece += char;
      }
      current = piece;
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (measure(candidate) <= maxWidth) {
      current = candidate;
    } else {
      push();
      current = word;
    }
  }
  push();
  return lines.length ? lines : [''];
}

// ----------------------------------------------------------
// Folha: escreve de cima para baixo e abre página nova quando acaba o espaço
// ----------------------------------------------------------

const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 48;

type SheetOptions = { size?: number; bold?: boolean; indent?: number; gapAfter?: number; gray?: boolean };

class Sheet {
  lib: PdfLib;
  doc: PdfLib;
  font: PdfLib;
  bold: PdfLib;
  page: PdfLib;
  y = 0;
  ownPages: PdfLib[] = [];

  constructor(lib: PdfLib, doc: PdfLib, font: PdfLib, bold: PdfLib) {
    this.lib = lib;
    this.doc = doc;
    this.font = font;
    this.bold = bold;
    this.newPage();
  }

  newPage() {
    this.page = this.doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    this.ownPages.push(this.page);
    this.y = PAGE_HEIGHT - MARGIN;
  }

  ensure(space: number) {
    if (this.y - space < MARGIN + 28) this.newPage();
  }

  get contentWidth() {
    return PAGE_WIDTH - MARGIN * 2;
  }

  text(raw: string, options: SheetOptions = {}) {
    const size = options.size ?? 10;
    const font = options.bold ? this.bold : this.font;
    const indent = options.indent ?? 0;
    const lineHeight = size * 1.35;
    const color = options.gray ? this.lib.rgb(0.35, 0.35, 0.35) : this.lib.rgb(0.07, 0.07, 0.07);
    const lines = wrapText(raw, this.contentWidth - indent, s => font.widthOfTextAtSize(s, size));
    for (const line of lines) {
      this.ensure(lineHeight);
      this.y -= lineHeight;
      this.page.drawText(line, { x: MARGIN + indent, y: this.y, size, font, color });
    }
    this.y -= options.gapAfter ?? 3;
  }

  /** `keepWith`: espaço que o conteúdo logo abaixo precisa (título nunca fica sozinho no fim da folha). */
  heading(raw: string, keepWith = 40) {
    this.ensure(keepWith);
    this.y -= 8;
    this.text(raw, { size: 11.5, bold: true, gapAfter: 2 });
    this.page.drawLine({
      start: { x: MARGIN, y: this.y + 1 },
      end: { x: PAGE_WIDTH - MARGIN, y: this.y + 1 },
      thickness: 0.6,
      color: this.lib.rgb(0.75, 0.75, 0.75),
    });
    this.y -= 4;
  }

  field(label: string, value: string) {
    this.text(label, { size: 8.5, gray: true, gapAfter: 0 });
    this.text(value || '—', { size: 10, gapAfter: 5 });
  }

  image(png: PdfLib, maxWidth: number, maxHeight: number) {
    const scale = Math.min(maxWidth / png.width, maxHeight / png.height, 1);
    const width = png.width * scale;
    const height = png.height * scale;
    this.ensure(height + 16);
    this.y -= height + 6;
    this.page.drawRectangle({
      x: MARGIN, y: this.y - 4, width: width + 16, height: height + 8,
      borderColor: this.lib.rgb(0.6, 0.6, 0.6), borderWidth: 0.7,
    });
    this.page.drawImage(png, { x: MARGIN + 8, y: this.y, width, height });
    this.y -= 10;
  }

  /** Rodapé em toda folha que ESTE módulo criou (não toca nas páginas do original). */
  footers(left: string) {
    const total = this.ownPages.length;
    this.ownPages.forEach((page, index) => {
      const size = 7.5;
      const color = this.lib.rgb(0.45, 0.45, 0.45);
      page.drawText(pdfSafe(left), { x: MARGIN, y: 26, size, font: this.font, color });
      const label = `Folha ${index + 1} de ${total}`;
      page.drawText(label, {
        x: PAGE_WIDTH - MARGIN - this.font.widthOfTextAtSize(label, size), y: 26, size, font: this.font, color,
      });
    });
  }
}

const splitHash = (hex: string) => [hex.slice(0, 32), hex.slice(32)].filter(Boolean).join('\n');

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// ----------------------------------------------------------
// Entrada (o que esign_portal_final_input devolve)
// ----------------------------------------------------------

export type FinalInput = {
  request_id: string;
  clinic_name: string;
  category: string;
  title: string;
  version_label: string;
  effective_from: string | null;
  published_at: string | null;
  original_name: string;
  original_sha256: string;
  declaration_read: string;
  declaration_means: string;
  original_base64: string;
  patient_name: string;
  signer_role: string;
  declared_relation: string;
  signer_name: string;
  registered_name: string;
  signer_cpf: string;
  signature_base64: string;
  signature_sha256: string;
  client: { ip?: string; user_agent?: string };
  method_version: number;
  signed_at: string;
  request_created_at: string | null;
  first_viewed_at: string | null;
  events: Array<{ seq: number; at: string; kind: string; actor: string; event_hash: string }>;
};

const shortId = (id: string) => String(id || '').replace(/-/g, '').slice(0, 8);

// ----------------------------------------------------------
// PDF final: original + folha de formalização
// ----------------------------------------------------------

export async function buildFinalPdf(
  lib: PdfLib,
  input: FinalInput,
): Promise<{ bytes: Uint8Array; originalEmbedded: boolean; originalPages: number }> {
  let doc: PdfLib;
  let originalEmbedded = true;
  let originalPages = 0;
  try {
    doc = await lib.PDFDocument.load(decodeBase64(input.original_base64), { updateMetadata: false });
    originalPages = doc.getPageCount();
  } catch {
    // PDF protegido por senha ou fora do padrão: o final leva só a folha.
    doc = await lib.PDFDocument.create();
    originalEmbedded = false;
  }

  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const sheet = new Sheet(lib, doc, font, bold);

  sheet.text('Folha de formalização da assinatura eletrônica', { size: 16, bold: true, gapAfter: 2 });
  sheet.text(input.clinic_name, { size: 11, gray: true, gapAfter: 8 });
  if (originalEmbedded) {
    sheet.text(
      `Este arquivo reúne o documento original (${originalPages} ${originalPages === 1 ? 'página' : 'páginas'}) e esta folha, que formaliza a assinatura.`,
      { size: 9.5, gray: true, gapAfter: 4 },
    );
  } else {
    sheet.text(
      'O documento original não pôde ser incorporado a este arquivo (proteção ou formato do PDF). A clínica o guarda inteiro; o SHA-256 abaixo o identifica.',
      { size: 9.5, bold: true, gapAfter: 4 },
    );
  }

  sheet.heading('1. Documento');
  sheet.field('Título', input.title);
  sheet.field('Tipo', CATEGORY_LABELS[input.category] || '');
  sheet.field('Versão', input.version_label);
  sheet.field('Vigência a partir de', formatDateBr(input.effective_from));
  sheet.field('Publicado em', formatUtc(input.published_at));
  sheet.field('Arquivo original', input.original_name);
  sheet.field('SHA-256 do documento original', splitHash(input.original_sha256));

  sheet.heading('2. Quem assinou');
  sheet.field('Paciente', input.patient_name);
  sheet.field('Assinado por', input.signer_name);
  sheet.field('Vínculo com o paciente (declarado por quem assina)', RELATION_LABELS[input.declared_relation] || '');
  sheet.field('CPF', maskCpf(input.signer_cpf));
  if (input.registered_name && input.registered_name.trim() !== input.signer_name.trim()) {
    sheet.field('Nome no cadastro da clínica', input.registered_name);
  }

  sheet.heading('3. Declarações marcadas');
  sheet.text(`[x] ${input.declaration_read}`, { gapAfter: 5 });
  sheet.text(`[x] ${input.declaration_means}`, { gapAfter: 5 });

  sheet.heading('4. Data e hora da assinatura');
  sheet.field('Registrada pelo servidor do sistema', `${formatBrasilia(input.signed_at)}\n${formatUtc(input.signed_at)}`.replace('\n', ' · '));

  sheet.heading('5. Assinatura desenhada', 150);
  const png = await doc.embedPng(decodeBase64(input.signature_base64));
  sheet.image(png, 240, 90);

  sheet.heading('6. Como a identidade foi conferida');
  ESIGN_METHOD_TEXT.forEach(paragraph => sheet.text(paragraph, { size: 9.5, gapAfter: 3 }));
  sheet.text(`Método ${input.method_version}. Pedido ${shortId(input.request_id)}.`, { size: 8.5, gray: true });

  sheet.footers(`Assinatura eletrônica · pedido ${shortId(input.request_id)} · original SHA-256 ${input.original_sha256.slice(0, 16)}…`);

  doc.setTitle(pdfSafe(`${input.title} (assinado)`));
  doc.setProducer('Sistema Vitalis - assinatura eletronica');
  doc.setCreator('Sistema Vitalis');
  const signedAt = new Date(input.signed_at);
  if (!Number.isNaN(signedAt.getTime())) {
    doc.setCreationDate(signedAt);
    doc.setModificationDate(signedAt);
  }
  return { bytes: await doc.save(), originalEmbedded, originalPages };
}

// ----------------------------------------------------------
// Relatório de evidências (só a administração baixa)
// ----------------------------------------------------------

export async function buildEvidencePdf(lib: PdfLib, input: FinalInput): Promise<Uint8Array> {
  const doc = await lib.PDFDocument.create();
  const font = await doc.embedFont(lib.StandardFonts.Helvetica);
  const bold = await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const sheet = new Sheet(lib, doc, font, bold);

  sheet.text('Relatório de evidências da assinatura eletrônica', { size: 16, bold: true, gapAfter: 2 });
  sheet.text(input.clinic_name, { size: 11, gray: true, gapAfter: 6 });
  sheet.text(
    'Documento interno da clínica. Traz dados pessoais (CPF completo, IP e aparelho): não compartilhe nem anexe a mensagens.',
    { size: 9.5, bold: true, gapAfter: 4 },
  );

  sheet.heading('Identificação');
  sheet.field('Pedido', input.request_id);
  sheet.field('Documento', `${input.title} · versão ${input.version_label}`);
  sheet.field('SHA-256 do documento original', splitHash(input.original_sha256));
  sheet.field('SHA-256 da imagem da assinatura', splitHash(input.signature_sha256));

  sheet.heading('Quem assinou');
  sheet.field('Paciente', input.patient_name);
  sheet.field('Nome digitado por quem assinou', input.signer_name);
  sheet.field('Nome no cadastro da clínica', input.registered_name);
  sheet.field('CPF conferido com o cadastro', formatCpf(input.signer_cpf));
  sheet.field('Papel no pedido', input.signer_role === 'guardian' ? 'Responsável' : 'Paciente');
  sheet.field('Vínculo declarado', RELATION_LABELS[input.declared_relation] || '');

  sheet.heading('Datas (servidor do sistema)');
  sheet.field('Pedido criado em', formatUtc(input.request_created_at));
  sheet.field('Primeira visualização', formatUtc(input.first_viewed_at));
  sheet.field('Assinado em', `${formatUtc(input.signed_at)} · ${formatBrasilia(input.signed_at)}`);

  sheet.heading('Aparelho de quem assinou');
  sheet.field('Endereço IP', String(input.client?.ip || ''));
  sheet.field('Navegador (user agent)', String(input.client?.user_agent || ''));

  sheet.heading('Assinatura desenhada', 150);
  sheet.image(await doc.embedPng(decodeBase64(input.signature_base64)), 240, 90);

  sheet.heading('Método (versão ' + input.method_version + ')');
  ESIGN_METHOD_TEXT.forEach(paragraph => sheet.text(paragraph, { size: 9.5, gapAfter: 3 }));

  sheet.heading('Trilha deste pedido', 90);
  sheet.text('Cada evento guarda o hash do anterior (cadeia). Hash abreviado: 16 primeiros caracteres.', { size: 8.5, gray: true, gapAfter: 4 });
  const columns = { seq: MARGIN, at: MARGIN + 34, kind: MARGIN + 150, actor: MARGIN + 330, hash: MARGIN + 430 };
  const header = () => {
    sheet.ensure(18);
    sheet.y -= 12;
    const y = sheet.y;
    [['Nº', columns.seq], ['Data e hora (UTC)', columns.at], ['Evento', columns.kind], ['Quem', columns.actor], ['Hash', columns.hash]]
      .forEach(([label, x]) => sheet.page.drawText(String(label), { x: Number(x), y, size: 8, font: bold, color: lib.rgb(0.2, 0.2, 0.2) }));
    sheet.y -= 3;
  };
  header();
  let pageBefore = sheet.page;
  for (const event of input.events) {
    sheet.ensure(14);
    if (sheet.page !== pageBefore) { pageBefore = sheet.page; header(); }
    sheet.y -= 12;
    const y = sheet.y;
    const draw = (value: string, x: number) =>
      sheet.page.drawText(pdfSafe(value), { x, y, size: 7.8, font, color: lib.rgb(0.1, 0.1, 0.1) });
    draw(String(event.seq), columns.seq);
    draw(formatUtc(event.at).replace(' UTC', ''), columns.at);
    draw(EVENT_LABELS[event.kind] || event.kind, columns.kind);
    draw(ACTOR_LABELS[event.actor] || event.actor, columns.actor);
    draw(String(event.event_hash || '').slice(0, 16), columns.hash);
  }
  const last = input.events[input.events.length - 1];
  if (last) {
    sheet.y -= 6;
    sheet.text(`Último evento listado: nº ${last.seq}, hash ${last.event_hash}.`, { size: 8, gray: true });
  }

  sheet.footers(`Relatório de evidências · pedido ${shortId(input.request_id)} · uso interno`);
  doc.setTitle(pdfSafe(`Evidências da assinatura - ${input.title}`));
  doc.setProducer('Sistema Vitalis - assinatura eletronica');
  doc.setCreator('Sistema Vitalis');
  const signedAt = new Date(input.signed_at);
  if (!Number.isNaN(signedAt.getTime())) {
    doc.setCreationDate(signedAt);
    doc.setModificationDate(signedAt);
  }
  return await doc.save();
}

// ----------------------------------------------------------
// Imagem da assinatura: o que chega do aparelho
// ----------------------------------------------------------

/** "data:image/png;base64,AAAA" ou só o base64 → base64 puro, ou null. */
export function cleanSignatureBase64(value: unknown): string | null {
  const text = String(value ?? '').trim();
  const raw = text.startsWith('data:') ? text.replace(/^data:image\/png;base64,/i, '') : text;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(raw) && raw.length >= 600 && raw.length <= 220_000 ? raw : null;
}
