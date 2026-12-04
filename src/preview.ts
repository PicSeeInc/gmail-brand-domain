import { escapeHtml } from "./notify";
import type { OutgoingMail } from "./providers/types";

/**
 * Served with this CSP so the preview can't run scripts or load anything remote
 * (no tracking pixels from quoted mail), and can only be framed by the confirm page.
 */
export const PREVIEW_CSP =
  "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; frame-ancestors 'self'";

export interface AttachmentInfo {
  filename: string;
  size: number;
}

function base64Size(b64: string): number {
  const clean = b64.replace(/\s+/g, "");
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/** Regular (non-inline) attachments, as recipients will see them listed. */
export function listAttachments(mail: OutgoingMail): AttachmentInfo[] {
  return mail.attachments
    .filter((a) => a.disposition !== "inline")
    .map((a) => ({ filename: a.filename, size: base64Size(a.contentBase64) }));
}

/** The body exactly as it will be sent, with inline images resolved to data URLs. */
export function renderPreviewDocument(mail: OutgoingMail): string {
  let body: string;
  if (mail.html) {
    const inline = new Map(
      mail.attachments
        .filter((a) => a.disposition === "inline" && a.contentId)
        .map((a) => [a.contentId!.toLowerCase(), `data:${a.mimeType};base64,${a.contentBase64}`]),
    );
    body = mail.html.replace(/(["'(])cid:([^"')\s>]+)/gi, (whole, quote: string, cid: string) => {
      const url = inline.get(cid.toLowerCase());
      return url ? `${quote}${url}` : whole;
    });
  } else if (mail.text) {
    body = `<pre style="white-space:pre-wrap;font-family:inherit;margin:0">${escapeHtml(mail.text)}</pre>`;
  } else {
    body = '<p style="color:#888">(no body)</p>';
  }
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-family:system-ui,sans-serif;font-size:14px;margin:12px;color:#222;word-break:break-word}img{max-width:100%}</style></head><body>${body}</body></html>`;
}
