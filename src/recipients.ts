import type { GbdConfig } from "./config";

export interface Recipients {
  to: string[];
  cc: string[];
  bcc: string[];
}

export interface DirectiveParse {
  found: boolean;
  recipients: Recipients;
  invalid: string[];
}

export type RecipientResult =
  | { ok: true; recipients: Recipients; source: "directive" | "quote" | "forward" }
  | { ok: false; reason: string };

/** One `to:` / `cc:` / `bcc:` line (ASCII or full-width colon, any case). */
export const DIRECTIVE_LINE = /^\s*(to|cc|bcc)\s*[:：]\s*(.*)$/i;

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export function isValidEmail(address: string): boolean {
  return EMAIL.test(address);
}

/** Splits an address list on , ; 、 — but not inside quotes or angle brackets. */
function splitAddressList(list: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote = false;
  let inAngle = false;
  for (const ch of list) {
    if (ch === '"') inQuote = !inQuote;
    else if (ch === "<" && !inQuote) inAngle = true;
    else if (ch === ">" && !inQuote) inAngle = false;
    if (!inQuote && !inAngle && (ch === "," || ch === ";" || ch === "、")) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter((p) => p !== "");
}

/** `"Amy" <a@x.example>` → `a@x.example`; bare tokens are returned trimmed. */
function extractAddress(token: string): string {
  const angle = token.match(/<([^<>]*)>/);
  return (angle ? angle[1] : token).trim().replace(/^mailto:/i, "").toLowerCase();
}

function emptyRecipients(): Recipients {
  return { to: [], cc: [], bcc: [] };
}

export function parseDirectives(text: string): DirectiveParse {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const recipients = emptyRecipients();
  const invalid: string[] = [];
  let found = false;
  for (const line of lines) {
    if (!found && line.trim() === "") continue;
    const m = line.match(DIRECTIVE_LINE);
    if (!m) break;
    found = true;
    const field = m[1].toLowerCase() as keyof Recipients;
    for (const token of splitAddressList(m[2])) {
      const address = extractAddress(token);
      if (isValidEmail(address)) recipients[field].push(address);
      else invalid.push(token);
    }
  }
  return { found, recipients, invalid };
}

const QUOTE_PATTERNS: RegExp[] = [
  // Name <a@x.example> 於 … 寫道： / 于 … 写道： / On … Name <a@x.example> wrote:
  // The header may be wrapped onto a second line by Gmail's plain-text formatter.
  /<\s*([^\s<>@]+@[^\s<>@]+)\s*>[^<>\n]{0,200}?(?:\n[^<>\n]{0,200}?)?(?:寫道|写道|wrote)\s*[:：]/gi,
  // a@x.example 於 … 寫道：  (no display name, no angle brackets)
  /(?:^|\s)([^\s<>@]+@[^\s<>@]+)\s+(?:於|于)[^\n]{0,120}?(?:寫道|写道)\s*[:：]/g,
  // On … a@x.example wrote:
  /(?:^|\s)([^\s<>@]+@[^\s<>@]+)\s+wrote\s*:/gi,
];

/** A real quote header ends its line and is followed (after blank lines) by "> " quoted text. */
const FOLLOWED_BY_QUOTE = /^[ \t]*\n(?:[ \t]*\n)*[ \t]*>/;

/** Gmail's forward separator (en / zh-TW / zh-CN). */
const FORWARD_MARKER = /^-{5,}\s*(?:Forwarded message|已轉寄郵件|轉寄的郵件|转发的邮件)\s*-{5,}/im;

export interface ForwardHeader {
  /** Offset of the forward separator in the (CRLF-normalized) text. */
  index: number;
  /** Offset just past the header block (the blank line that ends it, or the end of the text). */
  end: number;
  from: string | null;
  /** The From value as written, e.g. "Amy Lin <amy@example.com>". */
  fromDisplay: string;
  date: string;
  subject: string;
  to: string[];
  cc: string[];
  /** Language of Gmail's labels, used to write the reply line the same way Gmail would. */
  lang: "zh" | "en";
}

const FORWARD_FIELDS: [keyof Pick<ForwardHeader, "fromDisplay" | "date" | "subject">, RegExp][] = [
  ["fromDisplay", /^(From|寄件者|寄件人|发件人)\s*[:：]\s*(.*)$/i],
  ["date", /^(Date|日期|Sent)\s*[:：]\s*(.*)$/i],
  ["subject", /^(Subject|主旨|主題|主题)\s*[:：]\s*(.*)$/i],
];
const FORWARD_LISTS: ["to" | "cc", RegExp][] = [
  ["to", /^(To|收件者|收件人)\s*[:：]\s*(.*)$/i],
  ["cc", /^(Cc|副本|抄送)\s*[:：]\s*(.*)$/i],
];

function addressList(value: string): string[] {
  return splitAddressList(value)
    .map(extractAddress)
    .filter(isValidEmail);
}

/**
 * Reads the header block Gmail puts under "---------- Forwarded message ---------"
 * (From / Date / Subject / To / Cc, labels in English or Chinese). Gmail's plain-text
 * part wraps long lines, so a line without a label continues the previous field.
 */
export function parseForwardHeader(text: string): ForwardHeader | null {
  const normalized = text.replace(/\r\n?/g, "\n");
  const marker = FORWARD_MARKER.exec(normalized);
  if (!marker) return null;

  const fields: Record<string, string> = {};
  let current: string | null = null;
  let lang: "zh" | "en" = "en";
  let pos = normalized.indexOf("\n", marker.index);
  let end = normalized.length;
  while (pos !== -1 && pos < normalized.length) {
    const next = normalized.indexOf("\n", pos + 1);
    const line = normalized.slice(pos + 1, next === -1 ? undefined : next);
    if (line.trim() === "") {
      end = pos + 1;
      break;
    }
    const field = [...FORWARD_FIELDS, ...FORWARD_LISTS].find(([, re]) => re.test(line.trim()));
    if (field) {
      const m = line.trim().match(field[1])!;
      current = field[0];
      fields[current] = m[2].trim();
      if (current === "fromDisplay" && /[^\x00-\x7f]/.test(m[1])) lang = "zh";
    } else if (current) {
      fields[current] += " " + line.trim();
    }
    pos = next;
  }
  if (fields.fromDisplay === undefined && fields.to === undefined) return null;

  const fromDisplay = (fields.fromDisplay ?? "").replace(/<\s+/g, "<").replace(/\s+>/g, ">");
  const fromAddress = fromDisplay ? extractAddress(fromDisplay) : "";
  return {
    index: marker.index,
    end,
    from: isValidEmail(fromAddress) ? fromAddress : null,
    fromDisplay,
    date: fields.date ?? "",
    subject: fields.subject ?? "",
    to: addressList(fields.to ?? ""),
    cc: addressList(fields.cc ?? ""),
    lang,
  };
}

function findQuote(text: string): { index: number; address: string } | null {
  const normalized = text.replace(/\r\n?/g, "\n");
  let best: { index: number; address: string } | null = null;
  for (const pattern of QUOTE_PATTERNS) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(normalized)) !== null) {
      if (FOLLOWED_BY_QUOTE.test(normalized.slice(m.index + m[0].length))) {
        if (best === null || m.index < best.index) best = { index: m.index, address: m[1].toLowerCase() };
        break;
      }
    }
  }
  return best && isValidEmail(best.address) ? best : null;
}

/**
 * Finds the original sender in the first Gmail quote header ("… <a@x.example> 於 … 寫道："
 * followed by "> " quoted lines). Returns null when the header sits inside a forwarded
 * message: that is handled by parseForwardHeader instead.
 */
export function parseQuotedSender(text: string): string | null {
  const quote = findQuote(text);
  if (!quote) return null;
  const forward = FORWARD_MARKER.exec(text.replace(/\r\n?/g, "\n"));
  return forward && forward.index < quote.index ? null : quote.address;
}

/** A bridge address of any configured domain (never a real recipient). */
export function isBridgeAddress(address: string, cfg: GbdConfig): boolean {
  const at = address.lastIndexOf("@");
  const host = address.slice(at + 1);
  const base = address.slice(0, at).split("+")[0];
  return cfg.domains.some((d) => host === d.bridgeDomain && base === d.bridge);
}

/** Drops bridges, the user's own addresses and duplicates (to wins over cc over bcc). */
function cleanRecipients(r: Recipients, cfg: GbdConfig, own: string[]): Recipients {
  const seen = new Set<string>(own.map((a) => a.toLowerCase()));
  const pick = (list: string[]) =>
    list.filter((a) => {
      if (isBridgeAddress(a, cfg) || seen.has(a)) return false;
      seen.add(a);
      return true;
    });
  const to = pick(r.to);
  const cc = pick(r.cc);
  const bcc = pick(r.bcc);
  return { to, cc, bcc };
}

/** `own`: the user's Gmail and identity addresses (see ownAddresses), never used as recipients. */
export function resolveRecipients(text: string, cfg: GbdConfig, own: string[] = []): RecipientResult {
  const directive = parseDirectives(text);
  if (directive.found) {
    if (directive.invalid.length > 0) {
      return { ok: false, reason: `Unrecognized address: ${directive.invalid.join(", ")}` };
    }
    const recipients = cleanRecipients(directive.recipients, cfg, own);
    if (recipients.to.length === 0) {
      return { ok: false, reason: "Add at least one valid address on a to: line." };
    }
    return { ok: true, recipients, source: "directive" };
  }
  const quote = findQuote(text);
  const forward = parseForwardHeader(text);
  if (forward && (!quote || forward.index < quote.index)) {
    // Forwarding a mail to the bridge means "reply to all" on it.
    const fromIsMine = !forward.from || own.includes(forward.from) || isBridgeAddress(forward.from, cfg);
    const draft = fromIsMine
      ? { to: forward.to, cc: forward.cc, bcc: [] }
      : { to: [forward.from!], cc: [...forward.to, ...forward.cc], bcc: [] };
    let recipients = cleanRecipients(draft, cfg, own);
    if (recipients.to.length === 0) recipients = { to: recipients.cc, cc: [], bcc: [] };
    if (recipients.to.length > 0) return { ok: true, recipients, source: "forward" };
    return { ok: false, reason: "The forwarded mail has no recipient other than you. Add a to: line with the recipients." };
  }
  const quoted = quote?.address;
  if (quoted) {
    const recipients = cleanRecipients({ to: [quoted], cc: [], bcc: [] }, cfg, own);
    if (recipients.to.length > 0) return { ok: true, recipients, source: "quote" };
    return { ok: false, reason: `The sender in the quoted mail (${quoted}) is you or the bridge. Add a to: line with the recipients.` };
  }
  return { ok: false, reason: "No recipient found. Start the body with a to: line, or reply to a mail so Gmail quotes its sender." };
}

export const MAX_EDITED_RECIPIENTS = 50;

export type EditResult = { ok: true; recipients: Recipients } | { ok: false; error: string };

/**
 * Checks recipients edited by hand on the confirmation page. Unlike automatic parsing,
 * the user's own addresses are allowed (they chose them); bridge addresses are not.
 */
export function validateEditedRecipients(input: unknown, cfg: GbdConfig): EditResult {
  if (!input || typeof input !== "object") return { ok: false, error: "Expected { to, cc, bcc }." };
  const obj = input as Record<string, unknown>;
  const draft = emptyRecipients();
  for (const field of ["to", "cc", "bcc"] as const) {
    const list = obj[field] ?? [];
    if (!Array.isArray(list) || list.some((a) => typeof a !== "string")) return { ok: false, error: `${field} must be a list of addresses.` };
    for (const token of list as string[]) {
      if (token.trim() === "") continue;
      const address = extractAddress(token);
      if (!isValidEmail(address)) return { ok: false, error: `Not a valid address: ${token.trim()}` };
      if (isBridgeAddress(address, cfg)) return { ok: false, error: `${address} is the bridge address, not a recipient.` };
      draft[field].push(address);
    }
  }
  const recipients = cleanRecipients(draft, cfg, []);
  if (recipients.to.length === 0) return { ok: false, error: "Add at least one To recipient." };
  const total = recipients.to.length + recipients.cc.length + recipients.bcc.length;
  if (total > MAX_EDITED_RECIPIENTS) return { ok: false, error: `At most ${MAX_EDITED_RECIPIENTS} recipients.` };
  return { ok: true, recipients };
}
