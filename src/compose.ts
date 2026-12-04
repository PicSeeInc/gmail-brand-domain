import type { Attachment, Email } from "postal-mime";
import { htmlToText, stripDirectivesHtml, stripDirectivesText } from "./body";
import type { DomainConfig, Identity } from "./config";
import { forwardToReplyHtml, forwardToReplyText, replySubject } from "./forward";
import { parseForwardHeader } from "./recipients";
import type { OutgoingAttachment, OutgoingMail } from "./providers/types";
import type { Recipients } from "./recipients";

export function toBase64(content: ArrayBuffer | Uint8Array): string {
  const bytes = content instanceof Uint8Array ? content : new Uint8Array(content);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

function attachmentBase64(a: Attachment): string {
  if (typeof a.content === "string") {
    return a.encoding === "base64" ? a.content : toBase64(new TextEncoder().encode(a.content));
  }
  return toBase64(a.content);
}

function toOutgoingAttachment(a: Attachment, index: number): OutgoingAttachment {
  const contentId = a.contentId?.replace(/^<|>$/g, "") || undefined;
  const out: OutgoingAttachment = {
    filename: a.filename || `attachment-${index + 1}`,
    mimeType: a.mimeType || "application/octet-stream",
    contentBase64: attachmentBase64(a),
    disposition: a.disposition === "inline" && contentId ? "inline" : "attachment",
  };
  if (out.disposition === "inline") out.contentId = contentId;
  return out;
}

export interface ComposeOptions {
  /** The user forwarded a mail to the bridge: send it as a reply to that mail. */
  asReply?: boolean;
}

export function composeOutgoing(
  parsed: Email,
  identity: Identity,
  dom: DomainConfig,
  recipients: Recipients,
  options: ComposeOptions = {},
): OutgoingMail {
  const from = identity.displayName
    ? { email: `${identity.name}@${dom.domain}`, name: identity.displayName }
    : { email: `${identity.name}@${dom.domain}` };
  const headers: Record<string, string> = {};
  if (parsed.inReplyTo) headers["In-Reply-To"] = parsed.inReplyTo;
  if (parsed.references) headers["References"] = parsed.references;

  const mail: OutgoingMail = {
    from,
    recipients,
    subject: options.asReply ? replySubject(parsed.subject ?? "") : (parsed.subject ?? ""),
    attachments: parsed.attachments.map(toOutgoingAttachment),
    headers,
  };
  if (parsed.text) {
    const text = stripDirectivesText(parsed.text);
    const header = options.asReply ? parseForwardHeader(text) : null;
    mail.text = header ? forwardToReplyText(text, header) : text;
  }
  if (parsed.html) {
    let html = stripDirectivesHtml(parsed.html);
    if (options.asReply) {
      const header = parseForwardHeader(parsed.text ?? htmlToText(html));
      if (header) html = forwardToReplyHtml(html, header);
    }
    // If the stripper missed part of the block, never let Bcc recipients see each other.
    const visible = htmlToText(html).toLowerCase();
    if (!recipients.bcc.some((a) => visible.includes(a))) mail.html = html;
  }
  return mail;
}
