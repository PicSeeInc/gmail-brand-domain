import type { OutgoingMail } from "./providers/types";
import type { Recipients } from "./recipients";

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function threadHeaders(inReplyTo?: string): Record<string, string> {
  return inReplyTo ? { "In-Reply-To": inReplyTo, References: inReplyTo } : {};
}

export interface NoticeSender {
  email: string;
  name?: string;
}

function notice(from: NoticeSender, userEmail: string, subject: string, inReplyTo: string | undefined, text: string, html: string): OutgoingMail {
  return {
    from: from.name ? { email: from.email, name: from.name } : { email: from.email },
    recipients: { to: [userEmail], cc: [], bcc: [] },
    subject,
    text,
    html: `<div style="font-family:sans-serif;font-size:14px;line-height:1.6">${html}</div>`,
    attachments: [],
    headers: threadHeaders(inReplyTo),
  };
}

function formatTime(ms: number, timeZone: string): string {
  return new Date(ms).toLocaleString("en-US", {
    timeZone,
    timeZoneName: "short",
    hour12: false,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

export function confirmationMail(a: {
  /** The identity the mail goes out as, e.g. Brand Team <service@brand.example>. */
  from: NoticeSender;
  delaySeconds: number;
  userEmail: string;
  fromAddress: string;
  recipients: Recipients;
  /** Subject of the user's mail; the notice uses it so Gmail threads them together. */
  subject: string;
  /** Subject recipients will see, when it differs (a forward sent as a reply). */
  mailSubject?: string;
  confirmUrl: string;
  deadline: number;
  timeZone: string;
  inReplyTo?: string;
}): OutgoingMail {
  const rows: [string, string][] = [
    ["From", a.fromAddress],
    ["To", a.recipients.to.join(", ")],
  ];
  if (a.recipients.cc.length) rows.push(["Cc", a.recipients.cc.join(", ")]);
  if (a.recipients.bcc.length) rows.push(["Bcc", a.recipients.bcc.join(", ")]);
  rows.push(["Subject", a.mailSubject ?? a.subject]);
  const delay = plural(a.delaySeconds, "second");
  const when = formatTime(a.deadline, a.timeZone);

  const text = [
    `This mail will be sent automatically in ${delay} (around ${when}).`,
    "",
    ...rows.map(([k, v]) => `${k}: ${v}`),
    "",
    `Preview, send now or cancel: ${a.confirmUrl}`,
  ].join("\n");

  const html = [
    `<p>This mail will be sent automatically in <b>${delay}</b> (around ${escapeHtml(when)}).</p>`,
    `<table cellpadding="4">${rows.map(([k, v]) => `<tr><td style="color:#666">${k}</td><td>${escapeHtml(v)}</td></tr>`).join("")}</table>`,
    `<p><a href="${escapeHtml(a.confirmUrl)}">Preview, send now or cancel</a><br><span style="color:#666">${escapeHtml(a.confirmUrl)}</span></p>`,
  ].join("");

  return notice(a.from, a.userEmail, `[Pending] ${a.subject}`, a.inReplyTo, text, html);
}

const USAGE_TEXT = [
  "How to use: put the recipients at the very top of the body, for example:",
  "",
  "to: user@example.com",
  "cc: cc@example.com, cc2@example.com",
  "bcc: bcc@example.com",
  "",
  "Then a blank line and your message. When replying without these lines, the mail goes to the original sender in Gmail's quote.",
].join("\n");

export function errorMail(a: { from: NoticeSender; userEmail: string; subject: string; reason: string; inReplyTo?: string }): OutgoingMail {
  const text = `This mail was not sent.\n\nReason: ${a.reason}\n\n${USAGE_TEXT}`;
  const html =
    `<p>This mail was not sent.</p><p><b>Reason:</b> ${escapeHtml(a.reason)}</p>` +
    `<pre style="background:#f5f5f5;padding:8px">${escapeHtml(USAGE_TEXT)}</pre>`;
  return notice(a.from, a.userEmail, `[Not sent] ${a.subject}`, a.inReplyTo, text, html);
}
