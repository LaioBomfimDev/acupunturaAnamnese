import { createCorsContext, createServiceClient } from '../_shared/security.ts';
import { enforceEdgeRateLimit } from '../_shared/rateLimit.ts';
import { readClinicalJsonBody } from '../_shared/clinicalPayload.ts';
import { createCorrelationId, logOperationalEvent } from '../_shared/observability.ts';
import { buildEvidencePdf, buildFinalPdf, cleanSignatureBase64 } from '../_shared/esignPdf.ts';
import type { FinalInput } from '../_shared/esignPdf.ts';

// ============================================================
// Documentos e assinaturas eletrônicas — página pública do link
//
// Function pública (sem JWT), como a Área do Paciente: quem recebe o link
// (o paciente ou o responsável) não tem conta no Supabase Auth. Desenho em
// supabase/migrations/20261210b_assinaturas_parte1.sql e
// 20261210c_assinaturas_parte2.sql. O que vale:
//
//   * o link leva só um token aleatório (43 caracteres), no fragmento (#)
//     da página, que o navegador nunca manda ao servidor; aqui chega no
//     corpo do POST e o banco guarda só o SHA-256 dele;
//   * ler o documento pede só o token (o PDF é o mesmo para todos os
//     destinatários, sem dado pessoal); assinar, recusar e baixar o PDF
//     final pedem também o código de acesso da Área do Paciente + o CPF de
//     quem assina, conferidos no banco com o cadastro. Erro de código e
//     erro de CPF dão a MESMA resposta; o quinto erro trava o pedido até a
//     administração liberar;
//   * quem manda a imagem da assinatura NÃO decide nada: o banco confere
//     PNG, tamanho e dimensões, grava cifrado com a hora do servidor, e o
//     SHA-256 do PDF final é calculado pelo banco, nunca por aqui;
//   * o PDF final é montado DEPOIS de a assinatura estar gravada. Se a
//     montagem falhar, a assinatura continua valendo e o PDF é refeito no
//     próximo acesso; se duas montagens correrem juntas, vale a primeira
//     que o banco guardou, e é ela que volta para as duas;
//   * resposta de erro é sempre frase genérica; nada de CPF, nome, código
//     ou token em log.
// ============================================================

const MAX_BODY_BYTES = 262_144;
const LINK_ERROR = 'Este link não é válido.';
const GENERIC_ERROR = 'Não foi possível concluir agora. Tente de novo em instantes.';
const BAD_REQUEST = 'Pedido inválido.';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Limites de uso (consumePersistentRateLimit). Mais apertados que o padrão
// da plataforma onde a conta é de tentativa de identidade. Cada nome pode ser
// trocado por variável de ambiente EDGE_RATE_LIMIT_<NOME>_WINDOW_SECONDS /
// _MAX_REQUESTS (a variável da função vale mais que o padrão daqui).
const RATE_DEFAULTS: Record<string, string> = {
  // leitura do documento: por link
  EDGE_RATE_LIMIT_ESIGN_PORTAL_READ_WINDOW_SECONDS: '60',
  EDGE_RATE_LIMIT_ESIGN_PORTAL_READ_MAX_REQUESTS: '40',
  // tudo o que pede código + CPF: por link
  EDGE_RATE_LIMIT_ESIGN_PORTAL_IDENTITY_WINDOW_SECONDS: '600',
  EDGE_RATE_LIMIT_ESIGN_PORTAL_IDENTITY_MAX_REQUESTS: '12',
  // mesma coisa, por rede (quem tenta vários links)
  EDGE_RATE_LIMIT_ESIGN_PORTAL_IP_WINDOW_SECONDS: '600',
  EDGE_RATE_LIMIT_ESIGN_PORTAL_IP_MAX_REQUESTS: '40',
  // baixar o PDF final depois de assinado: o erro de identidade aqui não
  // trava o pedido (já fechado), então o freio é só este limite
  EDGE_RATE_LIMIT_ESIGN_PORTAL_DOWNLOAD_WINDOW_SECONDS: '3600',
  EDGE_RATE_LIMIT_ESIGN_PORTAL_DOWNLOAD_MAX_REQUESTS: '10',
};

const readRateEnvironment = (name: string) => Deno.env.get(name) ?? RATE_DEFAULTS[name];

async function sha256Hex(text: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

// O limite persistente pede UUID como sujeito: deriva um estável e opaco
// (não dá para voltar ao token/IP a partir dele).
async function opaqueSubject(namespace: string, value: string) {
  const hex = await sha256Hex(`sistema-acup:esign-portal:${namespace}:${value}`);
  const bytes = hex.slice(0, 32).match(/../g)!.map(pair => parseInt(pair, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const out = bytes.map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${out.slice(0, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}-${out.slice(16, 20)}-${out.slice(20)}`;
}

function clientIp(req: Request) {
  const forwarded = req.headers.get('x-forwarded-for') || '';
  const first = forwarded.split(',')[0]?.trim();
  return (first || req.headers.get('x-real-ip') || '').slice(0, 64);
}

type Admin = ReturnType<typeof createServiceClient>;
type Json = (body: unknown, status?: number, headers?: Record<string, string>) => Response;
type Rpc = Record<string, unknown>;

async function limit(
  supabaseAdmin: Admin,
  jsonResponse: Json,
  functionName: string,
  namespace: string,
  subject: string,
) {
  return await enforceEdgeRateLimit({
    supabaseAdmin,
    subjectId: await opaqueSubject(namespace, subject),
    functionName,
    jsonResponse,
    readEnvironment: readRateEnvironment,
  });
}

// O que cada resposta pública pode levar. Chave fora da lista é descartada:
// o banco pode ganhar campo novo sem ele vazar por aqui.
const PUBLIC_KEYS = new Set([
  'status', 'field', 'attempts_left', 'replay', 'signed_at', 'has_final', 'request_status',
  'clinic_name', 'clinic_color', 'patient_first_name', 'signer_role', 'category', 'title',
  'description', 'version_label', 'effective_from', 'published_at', 'due_at', 'original_name',
  'original_size', 'original_sha256', 'declaration_read', 'declaration_means', 'blocked',
  'pdf_base64', 'sha256', 'file_name',
]);

function publicShape(value: unknown): Rpc {
  const source = value && typeof value === 'object' ? value as Rpc : {};
  const out: Rpc = {};
  for (const key of Object.keys(source)) {
    if (PUBLIC_KEYS.has(key)) out[key] = source[key];
  }
  return out;
}

async function rpc(supabaseAdmin: Admin, name: string, args: Rpc): Promise<Rpc> {
  const { data, error } = await supabaseAdmin.rpc(name, args);
  if (error || !data || typeof data !== 'object') throw new Error('rpc_unavailable');
  return data as Rpc;
}

// ----------------------------------------------------------
// PDF final: gera se ainda não existe e devolve SEMPRE o que o banco guardou
// ----------------------------------------------------------

type StoredFinal = { pdf_base64: string; sha256: string; file_name: string };

async function readStored(supabaseAdmin: Admin, requestId: string): Promise<StoredFinal | null> {
  const stored = await rpc(supabaseAdmin, 'esign_portal_read_final', { p_request_id: requestId });
  if (stored.status !== 'ok') return null;
  const sha = String(stored.sha256 || '');
  return {
    pdf_base64: String(stored.pdf_base64 || ''),
    sha256: sha,
    file_name: `documento-assinado-${sha.slice(0, 8)}.pdf`,
  };
}

async function ensureFinal(supabaseAdmin: Admin, requestId: string): Promise<StoredFinal | null> {
  const existing = await readStored(supabaseAdmin, requestId);
  if (existing) return existing;

  const input = await rpc(supabaseAdmin, 'esign_portal_final_input', { p_request_id: requestId });
  if (input.status === 'has_final') return await readStored(supabaseAdmin, requestId);
  if (input.status !== 'ok') return null;

  // Carrega a biblioteca só quando precisa montar (as outras ações não pagam por ela).
  const PDFLib = await import('npm:pdf-lib@1.17.1');
  const data = input as unknown as FinalInput;
  const final = await buildFinalPdf(PDFLib, data);
  const evidence = await buildEvidencePdf(PDFLib, data);

  await rpc(supabaseAdmin, 'esign_portal_store_final', {
    p_request_id: requestId,
    p_final_b64: bytesToBase64(final.bytes),
    p_evidence_b64: bytesToBase64(evidence),
    p_original_embedded: final.originalEmbedded,
  });
  // Mesmo que outra montagem tenha guardado primeiro, vale o que está no banco.
  return await readStored(supabaseAdmin, requestId);
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// ----------------------------------------------------------
// Ações
// ----------------------------------------------------------

const text = (value: unknown, max: number) => String(value ?? '').slice(0, max);

async function handle(
  req: Request,
  supabaseAdmin: Admin,
  body: Record<string, unknown>,
  action: string,
  tokenHash: string,
  jsonResponse: Json,
): Promise<Response> {
  const ip = clientIp(req);

  // Ler o documento: só o token.
  if (action === 'open' || action === 'original') {
    const limited = await limit(supabaseAdmin, jsonResponse, 'esign-portal-read', 'read', tokenHash);
    if (limited) return limited;
    const result = await rpc(supabaseAdmin, action === 'open' ? 'esign_portal_open' : 'esign_portal_original', {
      p_token_hash: tokenHash,
    });
    if (result.status === 'not_found') return jsonResponse({ error: LINK_ERROR, status: 'not_found' }, 404);
    if (action === 'original' && result.status === 'ok') {
      return jsonResponse(publicShape({
        status: 'ok',
        pdf_base64: result.pdf_base64,
        sha256: result.sha256,
        file_name: result.file_name,
      }));
    }
    return jsonResponse(publicShape(result));
  }

  // Dúvida: só o token, no máximo 3 por pedido (o banco conta).
  if (action === 'doubt') {
    const limited = await limit(supabaseAdmin, jsonResponse, 'esign-portal-read', 'read', tokenHash);
    if (limited) return limited;
    const result = await rpc(supabaseAdmin, 'esign_portal_respond', {
      p_token_hash: tokenHash,
      p_kind: 'doubt',
      p_reason: text(body.reason, 600),
      p_code: null,
      p_cpf: null,
    });
    if (result.status === 'not_found') return jsonResponse({ error: LINK_ERROR, status: 'not_found' }, 404);
    return jsonResponse(publicShape(result));
  }

  // Daqui para baixo: código + CPF de quem assina.
  if (!['authorize', 'sign', 'refuse', 'download_final'].includes(action)) {
    return jsonResponse({ error: BAD_REQUEST }, 400);
  }
  const code = text(body.code, 16);
  const cpf = text(body.cpf, 20);

  if (ip) {
    const ipLimited = await limit(supabaseAdmin, jsonResponse, 'esign-portal-ip', 'ip', ip);
    if (ipLimited) return ipLimited;
  }
  const identityLimited = await limit(
    supabaseAdmin,
    jsonResponse,
    action === 'download_final' ? 'esign-portal-download' : 'esign-portal-identity',
    action === 'download_final' ? 'download' : 'identity',
    tokenHash,
  );
  if (identityLimited) return identityLimited;

  if (action === 'authorize') {
    const result = await rpc(supabaseAdmin, 'esign_portal_authorize', {
      p_token_hash: tokenHash, p_code: code, p_cpf: cpf,
    });
    if (result.status === 'not_found') return jsonResponse({ error: LINK_ERROR, status: 'not_found' }, 404);
    return jsonResponse(publicShape(result));
  }

  if (action === 'refuse') {
    const result = await rpc(supabaseAdmin, 'esign_portal_respond', {
      p_token_hash: tokenHash,
      p_kind: 'refusal',
      p_reason: text(body.reason, 600),
      p_code: code,
      p_cpf: cpf,
    });
    if (result.status === 'not_found') return jsonResponse({ error: LINK_ERROR, status: 'not_found' }, 404);
    return jsonResponse(publicShape(result));
  }

  if (action === 'download_final') {
    const auth = await rpc(supabaseAdmin, 'esign_portal_authorize', {
      p_token_hash: tokenHash, p_code: code, p_cpf: cpf,
    });
    if (auth.status === 'not_found') return jsonResponse({ error: LINK_ERROR, status: 'not_found' }, 404);
    if (auth.status !== 'ok') return jsonResponse(publicShape(auth));
    if (auth.request_status !== 'signed') return jsonResponse({ status: 'not_signed' });
    const final = await ensureFinal(supabaseAdmin, String(auth.request_id));
    if (!final) return jsonResponse({ status: 'not_signed' });
    return jsonResponse({ status: 'ok', ...publicShape(final) });
  }

  // sign
  const signature = cleanSignatureBase64(body.signature);
  if (!signature) return jsonResponse({ status: 'invalid_input', field: 'signature' }, 400);
  const idempotencyKey = text(body.idempotencyKey, 40);
  if (!UUID_PATTERN.test(idempotencyKey)) return jsonResponse({ error: BAD_REQUEST }, 400);

  const result = await rpc(supabaseAdmin, 'esign_portal_sign', {
    p_token_hash: tokenHash,
    p_code: code,
    p_cpf: cpf,
    p_name: text(body.name, 160),
    p_relation: text(body.relation, 40),
    p_agree_read: body.agreeRead === true,
    p_agree_means: body.agreeMeans === true,
    p_signature_b64: signature,
    p_idempotency_key: idempotencyKey,
    p_client: { ip, user_agent: text(req.headers.get('user-agent'), 300) },
  });
  if (result.status === 'not_found') return jsonResponse({ error: LINK_ERROR, status: 'not_found' }, 404);
  if (result.status === 'invalid_input') return jsonResponse(publicShape(result), 400);
  if (result.status !== 'ok') return jsonResponse(publicShape(result));

  // Assinatura gravada. O PDF final vem agora; se falhar, o próximo acesso refaz.
  let final: StoredFinal | null = null;
  try {
    final = await ensureFinal(supabaseAdmin, String(result.request_id));
  } catch {
    logOperationalEvent('error', 'esign_final_pdf_failed', {
      correlationId: createCorrelationId(),
      operation: 'esign_final_pdf',
    });
  }
  return jsonResponse({
    ...publicShape(result),
    final: final ? { pdf_base64: final.pdf_base64, sha256: final.sha256, file_name: final.file_name } : null,
    final_pending: !final,
  });
}

Deno.serve(async (req) => {
  const cors = createCorsContext(req);
  if (!cors.allowed) return cors.rejectResponse();
  const { headers: corsHeaders, jsonResponse } = cors;

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Método não permitido.' }, 405);
  }

  const correlationId = createCorrelationId();
  let action = '';

  try {
    const supabaseAdmin = createServiceClient();
    const body = await readClinicalJsonBody(req, MAX_BODY_BYTES).catch(() => null);
    if (!body) return jsonResponse({ error: BAD_REQUEST }, 400);
    action = String(body.action || '');

    const token = String(body.token || '');
    if (!TOKEN_PATTERN.test(token)) return jsonResponse({ error: LINK_ERROR, status: 'not_found' }, 404);
    const tokenHash = await sha256Hex(token);

    return await handle(req, supabaseAdmin, body, action, tokenHash, jsonResponse);
  } catch {
    logOperationalEvent('error', 'esign_portal_failed', {
      correlationId,
      operation: 'esign_portal',
      action: /^[a-z_]{1,16}$/.test(action) ? action : undefined,
    });
    return jsonResponse({ error: GENERIC_ERROR }, 500);
  }
});
