/**
 * Minimal DKIM verifier (RFC 6376) for rsa-sha256 signatures, using WebCrypto.
 * Signatures with a body length limit (l=) are rejected: they let anyone append content.
 */

/** Returns the DKIM TXT record text for `<selector>._domainkey.<domain>`, or null. */
export type DkimKeyResolver = (selector: string, domain: string) => Promise<string | null>;

export interface DkimResult {
  valid: boolean;
  domain: string;
  selector: string;
  /** Lowercased header names from h=. */
  signedHeaders: string[];
  reason?: string;
}

interface RawHeader {
  name: string; // lowercased
  raw: string; // full field including folding, without the final CRLF
}

/** Bytes → string with one char per byte, so canonicalization can work on exact bytes. */
function toBinaryString(input: ArrayBuffer | string): string {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return out;
}

function fromBinaryString(s: string): Uint8Array {
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

function base64ToBytes(b64: string): Uint8Array {
  return fromBinaryString(atob(b64));
}

function splitMessage(raw: string): { headers: RawHeader[]; body: string } {
  const text = raw.replace(/\r?\n/g, "\r\n");
  const sep = text.indexOf("\r\n\r\n");
  const head = sep === -1 ? text : text.slice(0, sep);
  const body = sep === -1 ? "" : text.slice(sep + 4);
  const headers: RawHeader[] = [];
  for (const line of head.split("\r\n")) {
    if (/^[ \t]/.test(line) && headers.length) {
      headers[headers.length - 1].raw += "\r\n" + line;
    } else if (line.includes(":")) {
      headers.push({ name: line.slice(0, line.indexOf(":")).trim().toLowerCase(), raw: line });
    }
  }
  return { headers, body };
}

function parseTags(value: string): Map<string, string> {
  const tags = new Map<string, string>();
  for (const part of value.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    tags.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim());
  }
  return tags;
}

function relaxedHeader(raw: string): string {
  const colon = raw.indexOf(":");
  const name = raw.slice(0, colon).trim().toLowerCase();
  const value = raw
    .slice(colon + 1)
    .replace(/\r\n/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
  return `${name}:${value}`;
}

function canonHeader(raw: string, relaxed: boolean): string {
  return relaxed ? relaxedHeader(raw) : raw;
}

function canonBody(body: string, relaxed: boolean): string {
  let b = body;
  if (relaxed) {
    b = b
      .split("\r\n")
      .map((line) => line.replace(/[ \t]+/g, " ").replace(/ $/, ""))
      .join("\r\n");
  }
  b = b.replace(/(\r\n)*$/, "");
  if (b.length > 0) return b + "\r\n";
  return relaxed ? "" : "\r\n";
}

async function sha256Base64(data: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", fromBinaryString(data)));
  return btoa(String.fromCharCode(...digest));
}

export function parseKeyRecord(record: string): { k: string; p: string } | null {
  const tags = parseTags(record);
  const p = (tags.get("p") ?? "").replace(/\s+/g, "");
  if (!p) return null;
  return { k: (tags.get("k") ?? "rsa").toLowerCase(), p };
}

/** Removes the b= value from a DKIM-Signature field, keeping everything else byte-for-byte. */
function withEmptySignature(raw: string): string {
  return raw.replace(/(^|;)(\s*b\s*=)[^;]*/i, "$1$2");
}

async function verifyOne(sig: RawHeader, headers: RawHeader[], body: string, resolveKey: DkimKeyResolver, now: number): Promise<DkimResult> {
  const tags = parseTags(sig.raw.slice(sig.raw.indexOf(":") + 1).replace(/\r\n/g, ""));
  const domain = (tags.get("d") ?? "").toLowerCase();
  const selector = tags.get("s") ?? "";
  const signedHeaders = (tags.get("h") ?? "")
    .split(":")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const result = (valid: boolean, reason?: string): DkimResult => ({ valid, domain, selector, signedHeaders, ...(reason ? { reason } : {}) });

  if (tags.get("v") !== "1") return result(false, "unsupported version");
  if ((tags.get("a") ?? "").toLowerCase() !== "rsa-sha256") return result(false, "unsupported algorithm");
  if (!domain || !selector) return result(false, "missing d= or s=");
  if (!signedHeaders.includes("from")) return result(false, "From is not signed");
  if (tags.has("l")) return result(false, "l= body length limits are not accepted");
  const expires = tags.get("x");
  if (expires && Number(expires) * 1000 < now) return result(false, "signature expired");

  const [headerCanon = "simple", bodyCanon = "simple"] = (tags.get("c") ?? "simple/simple").toLowerCase().split("/");
  const bh = (tags.get("bh") ?? "").replace(/\s+/g, "");
  const b = (tags.get("b") ?? "").replace(/\s+/g, "");

  if ((await sha256Base64(canonBody(body, bodyCanon === "relaxed"))) !== bh) {
    return result(false, "body hash mismatch");
  }

  // Header instances are consumed bottom-up (RFC 6376 §5.4.2).
  const used = new Set<number>();
  const relaxedH = headerCanon === "relaxed";
  let data = "";
  for (const name of signedHeaders) {
    for (let i = headers.length - 1; i >= 0; i--) {
      if (headers[i].name === name && !used.has(i)) {
        used.add(i);
        data += canonHeader(headers[i].raw, relaxedH) + "\r\n";
        break;
      }
    }
  }
  data += canonHeader(withEmptySignature(sig.raw), relaxedH);

  const record = await resolveKey(selector, domain).catch(() => null);
  const key = record ? parseKeyRecord(record) : null;
  if (!key || key.k !== "rsa") return result(false, "public key not found");

  try {
    const cryptoKey = await crypto.subtle.importKey("spki", base64ToBytes(key.p), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, base64ToBytes(b), fromBinaryString(data));
    return ok ? result(true) : result(false, "signature mismatch");
  } catch (err) {
    return result(false, `signature check failed: ${(err as Error).message}`);
  }
}

/** Verifies every DKIM-Signature in the message (at most 5). */
export async function verifyDkim(input: ArrayBuffer | string, resolveKey: DkimKeyResolver, now = Date.now()): Promise<DkimResult[]> {
  const { headers, body } = splitMessage(toBinaryString(input));
  const signatures = headers.filter((h) => h.name === "dkim-signature").slice(0, 5);
  return Promise.all(signatures.map((sig) => verifyOne(sig, headers, body, resolveKey, now)));
}

/** Looks up DKIM keys over DNS-over-HTTPS (Cloudflare 1.1.1.1). */
export const dohKeyResolver: DkimKeyResolver = async (selector, domain) => {
  const name = `${selector}._domainkey.${domain}`;
  const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`, {
    headers: { Accept: "application/dns-json" },
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { Status: number; Answer?: { type: number; data: string }[] };
  if (json.Status !== 0) return null;
  const txt = json.Answer?.filter((a) => a.type === 16).map((a) => a.data.replace(/^"|"$/g, "").replace(/"\s*"/g, ""));
  return txt?.find((t) => /(^|;)\s*p=/.test(t)) ?? null;
};
