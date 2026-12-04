import type { Env } from "./env";
import { loadConfig } from "./config";
import { handleInbound } from "./inbound";
import { validateEditedRecipients } from "./recipients";
import { renderConfirmPage, renderNotFoundPage } from "./page";
import { payloadKey, type PendingRecord } from "./pending";
import { listAttachments, PREVIEW_CSP, renderPreviewDocument } from "./preview";
import type { OutgoingMail } from "./providers/types";

export { PendingMail } from "./pending";

const ROUTE = /^\/c\/([0-9a-f]{32})(?:\/(status|send|cancel|preview|hold|resume|recipients))?\/?$/;
const POST_ACTIONS = new Set(["send", "cancel", "hold", "resume", "recipients"]);
const NO_CACHE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

/** The page only runs its own inline script, talks to this origin and frames its own preview. */
const PAGE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function html(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { ...NO_CACHE, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": PAGE_CSP },
  });
}

function json(record: PendingRecord, now: number, status = 200): Response {
  const body = {
    status: record.status,
    remainingMs: Math.max(0, record.deadline - now),
    held: record.held ?? false,
    recipients: record.recipients,
    error: record.error,
  };
  return new Response(JSON.stringify(body), { status, headers: { ...NO_CACHE, "Content-Type": "application/json" } });
}

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), { status, headers: { ...NO_CACHE, "Content-Type": "application/json" } });
}

async function handleFetch(request: Request, env: Env): Promise<Response> {
  const match = new URL(request.url).pathname.match(ROUTE);
  if (!match) return new Response("Not found", { status: 404, headers: NO_CACHE });
  const [, id, action] = match;

  const isPost = POST_ACTIONS.has(action ?? "");
  if (isPost && request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { ...NO_CACHE, Allow: "POST" } });
  }
  if (!isPost && request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: { ...NO_CACHE, Allow: "GET" } });
  }

  const stub = env.PENDING_MAIL.getByName(id);
  let record = await stub.getRecord();
  if (!record) {
    return action ? new Response(JSON.stringify({ status: "not_found" }), { status: 404, headers: NO_CACHE }) : html(renderNotFoundPage(), 404);
  }
  if (action === "send") record = await stub.sendNow();
  if (action === "cancel") record = await stub.cancel();
  if (action === "hold") record = await stub.hold();
  if (action === "resume") record = await stub.resume();
  if (action === "recipients") {
    // JSON only: a cross-site form or no-cors request cannot send this content type.
    if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
      return jsonError("Expected application/json.", 415);
    }
    if (record.status !== "pending") return json(record, Date.now(), 409);
    const body = await request.json().catch(() => undefined);
    const result = validateEditedRecipients(body, await loadConfig(env.GBD_CONFIG));
    if (!result.ok) return jsonError(result.error, 400);
    record = await stub.updateRecipients(result.recipients);
    if (record.status !== "pending") return json(record, Date.now(), 409);
  }

  // The payload exists only while the mail is pending; afterwards there is nothing to preview.
  const loadPayload = async (): Promise<OutgoingMail | null> => {
    if (record!.status !== "pending") return null;
    const object = await env.GBD_PENDING.get(payloadKey(id));
    return object ? ((await object.json()) as OutgoingMail) : null;
  };

  if (action === "preview") {
    const mail = await loadPayload();
    if (!mail) return new Response("Preview not available", { status: 404, headers: NO_CACHE });
    return new Response(renderPreviewDocument(mail), {
      headers: { ...NO_CACHE, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": PREVIEW_CSP },
    });
  }

  const now = Date.now();
  if (action) return json(record, now);
  const mail = await loadPayload();
  return html(renderConfirmPage(id, record, now, mail ? listAttachments(mail) : null));
}

export default {
  fetch: handleFetch,

  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    const raw = await new Response(message.raw).arrayBuffer();
    const outcome = await handleInbound({ raw, envelopeFrom: message.from, envelopeTo: message.to, rawSize: message.rawSize }, env);
    console.log(JSON.stringify({ event: "inbound", from: message.from, to: message.to, ...outcome }));
  },
} satisfies ExportedHandler<Env>;
