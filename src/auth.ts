import type { DomainConfig, UserConfig } from "./config";
import type { DkimResult } from "./dkim";

function domainOf(address: string): string {
  return address.slice(address.lastIndexOf("@") + 1).toLowerCase();
}

/** A cryptographically valid DKIM signature whose d= is exactly the sender's domain. */
export function alignedSignature(results: DkimResult[], senderAddress: string): DkimResult | null {
  const domain = domainOf(senderAddress);
  return results.find((r) => r.valid && r.domain === domain) ?? null;
}

export interface AuthorizeInput {
  envelopeFrom: string;
  headerFrom: string | undefined;
  /** Number of From header fields; more than one could hide an unsigned From. */
  fromHeaderCount: number;
  dkim: DkimResult[];
}

/**
 * Authorizes a sender only when it is listed in the config and the message carries a
 * valid DKIM signature from the sender's own domain (Gmail signs with d=gmail.com).
 * This does not depend on headers added by any relay, which a sender could forge.
 */
export function authorize(dom: DomainConfig, input: AuthorizeInput): { user: UserConfig; signature: DkimResult } | null {
  if (!input.headerFrom || input.fromHeaderCount !== 1) return null;
  const sender = input.envelopeFrom.trim().toLowerCase();
  if (sender !== input.headerFrom.trim().toLowerCase()) return null;
  const user = dom.users.find((u) => u.email === sender);
  if (!user) return null;
  const signature = alignedSignature(input.dkim, sender);
  return signature ? { user, signature } : null;
}

function isBridge(address: string, dom: DomainConfig): boolean {
  const a = address.toLowerCase();
  const at = a.lastIndexOf("@");
  return a.slice(at + 1) === dom.bridgeDomain && a.slice(0, at).split("+")[0] === dom.bridge;
}

export interface AddressHeaders {
  to: string[];
  cc: string[];
  /** Number of To / Cc header fields in the message. */
  toCount: number;
  ccCount: number;
}

/**
 * True when the exact address the mail was delivered to (gbd+<identity>@<domain>) is in a
 * To or Cc header covered by the signature. This stops someone from re-sending an old
 * signed message the user once sent them, and keeps the unsigned SMTP recipient from
 * choosing a different identity than the one the user wrote.
 *
 * DKIM only covers the bottom-most instance of a header, so a message with more than one
 * To or Cc field is refused: an extra unsigned one could have been added on top.
 */
export function addressedToBridge(dom: DomainConfig, envelopeTo: string, headers: AddressHeaders, signature: DkimResult): boolean {
  if (headers.toCount > 1 || headers.ccCount > 1) return false;
  const delivered = envelopeTo.trim().toLowerCase();
  if (!isBridge(delivered, dom)) return false;
  const matches = (list: string[]) => list.some((a) => a.trim().toLowerCase() === delivered);
  return (
    (signature.signedHeaders.includes("to") && matches(headers.to)) ||
    (signature.signedHeaders.includes("cc") && matches(headers.cc))
  );
}
