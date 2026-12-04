import { escapeHtml } from "./notify";
import type { PendingRecord, PendingStatus } from "./pending";
import type { AttachmentInfo } from "./preview";

export const STATUS_TEXT: Record<PendingStatus, string> = {
  pending: "Waiting to send",
  sending: "Sending…",
  sent: "Sent",
  cancelled: "Cancelled",
  failed: "Failed",
};

export const NOT_FOUND_TEXT = "Mail not found";

export function statusText(record: PendingRecord): string {
  const text = STATUS_TEXT[record.status];
  return record.status === "failed" && record.error ? `${text}: ${record.error}` : text;
}

function layout(body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Gmail Brand Domains</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 720px; margin: 40px auto; padding: 0 16px; color: #222; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 12px; }
  dt { color: #666; } dd { margin: 0; word-break: break-all; }
  #preview { width: 100%; height: 360px; border: 1px solid #ddd; border-radius: 8px; margin-top: 16px; background: #fff; }
  .files { color: #555; font-size: 14px; margin: 6px 0 0; }
  #status { font-size: 20px; font-weight: 600; margin: 24px 0 8px; }
  #countdown { color: #666; }
  #actions { display: flex; gap: 12px; margin-top: 16px; }
  button { font-size: 18px; padding: 10px 28px; border-radius: 8px; border: 1px solid #ccc; cursor: pointer; background: #fff; }
  button.send { background: #1a73e8; border-color: #1a73e8; color: #fff; }
  button:disabled { opacity: .5; cursor: default; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

export function renderNotFoundPage(): string {
  return layout(`<p id="status">${NOT_FOUND_TEXT}</p><p>The link may have expired.</p>`);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** `attachments` is null when the payload is gone (sent / cancelled), which also hides the preview. */
export function renderConfirmPage(id: string, record: PendingRecord, now: number, attachments: AttachmentInfo[] | null = null): string {
  const remainingMs = Math.max(0, record.deadline - now);
  const rows: [string, string][] = [
    ["From", record.fromAddress],
    ["To", record.recipients.to.join(", ")],
  ];
  if (record.recipients.cc.length) rows.push(["Cc", record.recipients.cc.join(", ")]);
  if (record.recipients.bcc.length) rows.push(["Bcc", record.recipients.bcc.join(", ")]);
  rows.push(["Subject", record.subject]);

  const pending = record.status === "pending";
  const actions = pending
    ? `<p id="countdown" data-remaining-ms="${remainingMs}"></p>
<div id="actions"><button class="send" data-action="send">Send now</button><button data-action="cancel">Don't send</button></div>`
    : "";

  const preview =
    pending && attachments
      ? `<iframe id="preview" title="Mail preview" sandbox src="/c/${id}/preview"></iframe>` +
        (attachments.length
          ? `<p class="files">Attachments: ${attachments.map((a) => `${escapeHtml(a.filename)} (${formatSize(a.size)})`).join(", ")}</p>`
          : "")
      : "";

  return layout(`<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(v)}</dd>`).join("")}</dl>
${preview}
<p id="status">${escapeHtml(statusText(record))}</p>
${actions}
${pending ? script(id) : ""}`);
}

function script(id: string): string {
  return `<script>
(() => {
  const base = "/c/${id}";
  const statusEl = document.getElementById("status");
  const countdownEl = document.getElementById("countdown");
  const actionsEl = document.getElementById("actions");
  const TEXT = ${JSON.stringify(STATUS_TEXT)};
  const label = (r) => r.status === "failed" && r.error ? TEXT.failed + ": " + r.error : (TEXT[r.status] || r.status);
  const end = Date.now() + Number(countdownEl.dataset.remainingMs);
  let timer;

  function finish(result) {
    clearInterval(timer);
    actionsEl.remove();
    countdownEl.remove();
    statusEl.textContent = label(result);
  }

  async function poll(tries) {
    const r = await fetch(base + "/status").then((res) => res.json()).catch(() => null);
    if (r && r.status !== "pending" && r.status !== "sending") return finish(r);
    if (tries > 0) setTimeout(() => poll(tries - 1), 1000);
    else if (r) finish(r);
  }

  function tick() {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    countdownEl.textContent = "Sending automatically in " + left + (left === 1 ? " second" : " seconds");
    if (left === 0) {
      clearInterval(timer);
      actionsEl.remove();
      countdownEl.remove();
      statusEl.textContent = TEXT.sending;
      poll(10);
    }
  }

  function show(r) {
    if (r.status === "sending") { finish(r); statusEl.textContent = TEXT.sending; poll(10); }
    else finish(r);
  }

  async function getStatus() {
    return fetch(base + "/status").then((res) => (res.ok ? res.json() : null)).catch(() => null);
  }

  actionsEl.addEventListener("click", async (event) => {
    const action = event.target.dataset && event.target.dataset.action;
    if (!action) return;
    const buttons = actionsEl.querySelectorAll("button");
    buttons.forEach((b) => (b.disabled = true));
    const res = await fetch(base + "/" + action, { method: "POST" }).catch(() => null);
    // On any error, show what the server says actually happened; never guess.
    const r = res && res.ok ? await res.json().catch(() => null) : await getStatus();
    if (r && r.status !== "pending") return show(r);
    buttons.forEach((b) => (b.disabled = false));
    statusEl.textContent = r ? TEXT.pending + " (that didn't go through, please try again)" : "Network error, please try again";
  });

  tick();
  timer = setInterval(tick, 250);
})();
</script>`;
}
