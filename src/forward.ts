import { escapeHtml } from "./notify";
import { parseForwardHeader, type ForwardHeader } from "./recipients";

/**
 * Forwarding a mail to the bridge means "reply to all". These helpers make the outgoing
 * mail look like that reply: "Fwd:" becomes "Re:", and Gmail's forward header block
 * becomes the quote line Gmail itself writes ("X 於 … 寫道：" / "On …, X wrote:") with the
 * original mail quoted below it.
 */

const FORWARD_PREFIX = /^\s*(?:fwd?|fw|轉寄|转发)\s*[:：]\s*/i;
const REPLY_PREFIX = /^\s*(?:re|回覆|回复)\s*[:：]/i;

export function replySubject(subject: string): string {
  const rest = subject.replace(FORWARD_PREFIX, "");
  return REPLY_PREFIX.test(rest) ? rest : `Re: ${rest}`;
}

export function wroteLine(h: ForwardHeader): string {
  if (h.lang === "zh") return h.date ? `${h.fromDisplay} 於 ${h.date}寫道：` : `${h.fromDisplay} 寫道：`;
  return h.date ? `On ${h.date}, ${h.fromDisplay} wrote:` : `${h.fromDisplay} wrote:`;
}

/** `header` must come from parseForwardHeader on this same text. */
export function forwardToReplyText(text: string, header: ForwardHeader): string {
  const normalized = text.replace(/\r\n?/g, "\n");
  const body = normalized.slice(header.end).replace(/^\n+/, "").replace(/\n+$/, "");
  const quoted = body
    .split("\n")
    .map((line) => (line === "" ? ">" : line.startsWith(">") ? `>${line}` : `> ${line}`))
    .join("\n");
  return `${normalized.slice(0, header.index)}${wroteLine(header)}\n\n${quoted}\n`;
}

const ATTR_OPEN = /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bgmail_attr\b[^"']*["'][^>]*>/gi;
const QUOTE_OPEN = /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bgmail_quote\b[^"']*["'][^>]*>/gi;
const FORWARD_TEXT = /^\s*-{5,}\s*(?:Forwarded message|已轉寄郵件|轉寄的郵件|转发的邮件)/i;
const QUOTE_STYLE = "margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex";

/** Index just past the </div> that closes the <div> opening at `start`, or -1. */
function closingDiv(html: string, start: number): number {
  const tag = /<!--[\s\S]*?-->|<(\/?)div\b[^>]*>/gi;
  tag.lastIndex = start;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(html)) !== null) {
    if (m[0].startsWith("<!--")) continue;
    depth += m[1] ? -1 : 1;
    if (depth === 0) return m.index + m[0].length;
  }
  return -1;
}

/**
 * Rewrites Gmail's forward block (a div.gmail_quote holding a div.gmail_attr that starts
 * with the forward separator) into a reply quote. Returns the html unchanged when the
 * structure is not recognized.
 */
export function forwardToReplyHtml(html: string, header: ForwardHeader): string {
  ATTR_OPEN.lastIndex = 0;
  let attr: RegExpExecArray | null;
  while ((attr = ATTR_OPEN.exec(html)) !== null) {
    const attrEnd = closingDiv(html, attr.index);
    if (attrEnd === -1) return html;
    const attrText = html.slice(attr.index + attr[0].length, attrEnd).replace(/<[^>]*>/g, "");
    if (!FORWARD_TEXT.test(attrText)) continue;

    // The innermost div.gmail_quote that contains the attribution.
    let container: { start: number; openEnd: number; end: number } | null = null;
    QUOTE_OPEN.lastIndex = 0;
    let q: RegExpExecArray | null;
    while ((q = QUOTE_OPEN.exec(html)) !== null && q.index < attr.index) {
      const end = closingDiv(html, q.index);
      if (end >= attrEnd) container = { start: q.index, openEnd: q.index + q[0].length, end };
    }
    if (!container) return html;

    const closeTagStart = html.lastIndexOf("</", container.end - 1);
    const original = html.slice(attrEnd, closeTagStart).replace(/^(?:\s|<br\s*\/?>)+/i, "");
    return (
      html.slice(0, container.openEnd) +
      `<div dir="ltr" class="gmail_attr">${escapeHtml(wroteLine(header))}<br></div>` +
      `<blockquote class="gmail_quote" style="${QUOTE_STYLE}">${original}</blockquote>` +
      html.slice(closeTagStart)
    );
  }
  return html;
}

