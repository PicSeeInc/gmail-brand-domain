import { escapeHtml } from "./notify";
import type { PendingRecord, PendingStatus } from "./pending";
import type { Recipients } from "./recipients";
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
  dd.edit { word-break: normal; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; border-bottom: 1px solid #e0e0e0; padding: 0 0 4px; }
  .chip { display: inline-flex; align-items: center; gap: 2px; background: #e8f0fe; border: 1px solid #d2e3fc; border-radius: 16px; padding: 1px 2px 1px 10px; font-size: 14px; }
  .chip button.x { font-size: 15px; line-height: 1; padding: 3px 6px; border: none; border-radius: 50%; background: transparent; color: #444; }
  .chip button.x:hover { background: #d2e3fc; }
  .chips input { flex: 1; min-width: 180px; border: none; outline: none; font: inherit; font-size: 14px; padding: 4px 0; background: transparent; }
  .chips input.invalid { color: #c5221f; text-decoration: underline wavy #c5221f; }
  .hint { color: #888; font-size: 13px; margin: 4px 0 0; }
  #edit-bar { display: flex; gap: 8px; align-items: center; margin-top: 12px; padding: 8px 12px; background: #fef7e0; border-radius: 8px; }
  #edit-bar[hidden] { display: none; }
  #edit-bar button { font-size: 15px; padding: 6px 18px; }
  #edit-msg { flex: 1; color: #8a5300; font-size: 14px; }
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
  const pending = record.status === "pending";
  const { recipients } = record;

  // While pending, To / Cc / Bcc are editable chips; the script takes over their rendering.
  const chipField = (field: keyof Recipients, label: string) =>
    `<dt>${label}</dt><dd class="edit"><div class="chips" data-field="${field}">` +
    recipients[field]
      .map((a) => `<span class="chip" data-email="${escapeHtml(a)}">${escapeHtml(a)}<button type="button" class="x" aria-label="Remove ${escapeHtml(a)}">×</button></span>`)
      .join("") +
    `<input type="text" aria-label="Add ${label} recipients" autocomplete="off" spellcheck="false"></div></dd>`;
  const textField = (label: string, list: string[]) => (list.length ? `<dt>${label}</dt><dd>${escapeHtml(list.join(", "))}</dd>` : "");

  const rows =
    `<dt>From</dt><dd>${escapeHtml(record.fromAddress)}</dd>` +
    (pending
      ? chipField("to", "To") + chipField("cc", "Cc") + chipField("bcc", "Bcc")
      : textField("To", recipients.to) + textField("Cc", recipients.cc) + textField("Bcc", recipients.bcc)) +
    `<dt>Subject</dt><dd>${escapeHtml(record.subject)}</dd>`;

  const editBar = pending
    ? `<p class="hint">Click × to remove a recipient, or type an address and press Enter to add one.</p>
<div id="edit-bar"${record.held ? "" : " hidden"}><span id="edit-msg"></span><button type="button" id="discard">Discard</button><button type="button" id="save" class="send">Save</button></div>`
    : "";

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

  return layout(`<dl>${rows}</dl>
${editBar}
${preview}
<p id="status">${escapeHtml(statusText(record))}</p>
${actions}
${pending ? script(id, record) : ""}`);
}

/** JSON that is safe inside an inline <script>. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

function script(id: string, record: PendingRecord): string {
  return `<script>
(() => {
  const base = "/c/${id}";
  const TEXT = ${scriptJson(STATUS_TEXT)};
  const FIELDS = ["to", "cc", "bcc"];
  const EMAIL = /^[^\\s@<>(),;:"]+@[^\\s@<>(),;:"]+\\.[^\\s@<>(),;:"]+$/;
  const statusEl = document.getElementById("status");
  const countdownEl = document.getElementById("countdown");
  const actionsEl = document.getElementById("actions");
  const sendBtn = actionsEl.querySelector('[data-action="send"]');
  const bar = document.getElementById("edit-bar");
  const msg = document.getElementById("edit-msg");
  const saveBtn = document.getElementById("save");
  const discardBtn = document.getElementById("discard");
  const label = (r) => r.status === "failed" && r.error ? TEXT.failed + ": " + r.error : (TEXT[r.status] || r.status);
  const copy = (r) => ({ to: r.to.slice(), cc: r.cc.slice(), bcc: r.bcc.slice() });
  const box = (field) => document.querySelector('[data-field="' + field + '"]');
  const post = (action) => fetch(base + "/" + action, { method: "POST" }).then((res) => (res.ok ? res.json() : null)).catch(() => null);

  let saved = ${scriptJson(record.recipients)};
  let current = copy(saved);
  let held = ${record.held ? "true" : "false"};
  let dirty = held; // opened while paused: offer to save or resume
  let done = false;
  let end = Date.now() + Number(countdownEl.dataset.remainingMs);
  let timer;

  // ---- recipients as chips ----
  function render(field) {
    const el = box(field);
    if (!el) return;
    el.querySelectorAll(".chip").forEach((c) => c.remove());
    const input = el.querySelector("input");
    current[field].forEach((email) => {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.dataset.email = email;
      chip.appendChild(document.createTextNode(email));
      if (!done) {
        const x = document.createElement("button");
        x.type = "button";
        x.className = "x";
        x.setAttribute("aria-label", "Remove " + email);
        x.textContent = "×";
        x.addEventListener("click", () => {
          current[field] = current[field].filter((a) => a !== email);
          render(field);
          changed();
        });
        chip.appendChild(x);
      }
      el.insertBefore(chip, input || null);
    });
  }
  const renderAll = () => FIELDS.forEach(render);

  /** Turns what is typed in a field's box into chips; returns false if something is invalid. */
  function commit(field) {
    const input = box(field) && box(field).querySelector("input");
    if (!input) return true;
    const tokens = input.value.split(/[,;、\\n]+/).map((t) => t.trim()).filter(Boolean);
    const bad = [];
    let added = false;
    tokens.forEach((token) => {
      const angle = token.match(/<([^<>]*)>/);
      const address = (angle ? angle[1] : token).trim().toLowerCase();
      if (!EMAIL.test(address)) bad.push(token);
      else if (!current[field].includes(address)) {
        current[field].push(address);
        added = true;
      }
    });
    input.value = bad.join(", ");
    input.classList.toggle("invalid", bad.length > 0);
    if (added) {
      render(field);
      changed();
    }
    return bad.length === 0;
  }

  FIELDS.forEach((field) => {
    const input = box(field).querySelector("input");
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === "Tab" && input.value.trim())) {
        e.preventDefault();
        commit(field);
      } else if (e.key === "Backspace" && input.value === "" && current[field].length) {
        current[field].pop();
        render(field);
        changed();
      }
    });
    input.addEventListener("blur", () => commit(field));
    input.addEventListener("input", () => input.classList.remove("invalid"));
  });

  function setDirty(value) {
    dirty = value;
    if (value) bar.removeAttribute("hidden");
    else bar.setAttribute("hidden", "");
    sendBtn.disabled = value;
    tick();
  }

  // The first change pauses the server-side countdown, so nothing goes out half-edited.
  function changed() {
    if (done) return;
    msg.textContent = "";
    if (!dirty) setDirty(true);
    if (held) return;
    held = true;
    tick();
    post("hold").then((r) => {
      if (r && r.status !== "pending") return show(r);
      if (!r) {
        held = false;
        msg.textContent = "Could not pause the countdown: it is still running.";
        tick();
      }
    });
  }

  saveBtn.addEventListener("click", async () => {
    for (const field of FIELDS) {
      if (!commit(field)) {
        msg.textContent = "Fix the highlighted address first.";
        return;
      }
    }
    saveBtn.disabled = discardBtn.disabled = true;
    const res = await fetch(base + "/recipients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(current),
    }).catch(() => null);
    const r = res ? await res.json().catch(() => null) : null;
    saveBtn.disabled = discardBtn.disabled = false;
    if (res && res.ok && r) {
      saved = copy(r.recipients);
      current = copy(saved);
      held = false;
      end = Date.now() + r.remainingMs;
      renderAll();
      return setDirty(false);
    }
    if (r && r.status && r.status !== "pending") return show(r);
    msg.textContent = (r && r.error) || "Could not save, please try again.";
  });

  discardBtn.addEventListener("click", async () => {
    current = copy(saved);
    renderAll();
    FIELDS.forEach((field) => {
      const input = box(field).querySelector("input");
      input.value = "";
      input.classList.remove("invalid");
    });
    msg.textContent = "";
    saveBtn.disabled = discardBtn.disabled = true;
    const r = await post("resume");
    saveBtn.disabled = discardBtn.disabled = false;
    if (r && r.status !== "pending") return show(r);
    if (!r) {
      msg.textContent = "Could not restart the countdown, please try again.";
      return;
    }
    held = r.held;
    end = Date.now() + r.remainingMs;
    setDirty(held);
  });

  // ---- countdown, send and cancel ----
  function lockEditing() {
    done = true;
    document.querySelectorAll("[data-field] input").forEach((i) => i.remove());
    renderAll();
    bar.setAttribute("hidden", "");
  }

  function finish(result) {
    clearInterval(timer);
    lockEditing();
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
    if (done) return;
    if (held) {
      countdownEl.textContent = "Paused while you edit. Nothing is sent until you save or discard.";
      return;
    }
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    countdownEl.textContent = "Sending automatically in " + left + (left === 1 ? " second" : " seconds");
    if (left === 0) {
      clearInterval(timer);
      lockEditing();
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
    sendBtn.disabled = dirty;
    statusEl.textContent = r ? TEXT.pending + " (that didn't go through, please try again)" : "Network error, please try again";
  });

  renderAll();
  tick();
  timer = setInterval(tick, 250);
})();
</script>`;
}
