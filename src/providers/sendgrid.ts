import { ProviderError, type MailProvider, type OutgoingMail } from "./types";

const ENDPOINT = "https://api.sendgrid.com/v3/mail/send";

const toList = (addresses: string[]) => addresses.map((email) => ({ email }));

/** SendGrid v3 Web API adapter (uses the same API key as SendGrid SMTP). */
export class SendGridProvider implements MailProvider {
  constructor(
    private apiKey: string,
    private fetchFn: typeof fetch = (...args) => fetch(...args),
  ) {}

  async send(mail: OutgoingMail): Promise<void> {
    const { to, cc, bcc } = mail.recipients;
    const personalization: Record<string, unknown> = { to: toList(to) };
    if (cc.length) personalization.cc = toList(cc);
    if (bcc.length) personalization.bcc = toList(bcc);

    const content: { type: string; value: string }[] = [];
    if (mail.text) content.push({ type: "text/plain", value: mail.text });
    if (mail.html) content.push({ type: "text/html", value: mail.html });
    if (content.length === 0) content.push({ type: "text/plain", value: " " });

    const body: Record<string, unknown> = {
      personalizations: [personalization],
      from: mail.from,
      subject: mail.subject,
      content,
    };
    if (mail.attachments.length) {
      body.attachments = mail.attachments.map((a) => ({
        content: a.contentBase64,
        filename: a.filename,
        type: a.mimeType,
        disposition: a.disposition,
        ...(a.contentId ? { content_id: a.contentId } : {}),
      }));
    }
    if (Object.keys(mail.headers).length) body.headers = mail.headers;

    const res = await this.fetchFn(ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      let message = detail;
      try {
        const parsed = JSON.parse(detail) as { errors?: { message?: string }[] };
        message = parsed.errors?.map((e) => e.message).filter(Boolean).join("; ") || detail;
      } catch {
        // not JSON; keep raw text
      }
      throw new ProviderError(`SendGrid ${res.status}: ${message}`, res.status);
    }
  }
}
