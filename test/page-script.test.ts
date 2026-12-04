import { describe, expect, it } from "vitest";
import { renderConfirmPage } from "../src/page";
import type { PendingRecord } from "../src/pending";

// Runs the confirmation page's inline script against a tiny fake DOM.
class FakeEl {
  textContent = "";
  removed = false;
  disabled = false;
  dataset: Record<string, string> = {};
  listeners: ((e: { target: FakeEl }) => unknown)[] = [];
  children: FakeEl[] = [];
  remove() {
    this.removed = true;
  }
  addEventListener(_type: string, fn: (e: { target: FakeEl }) => unknown) {
    this.listeners.push(fn);
  }
  querySelectorAll() {
    return this.children;
  }
}

const record: PendingRecord = {
  id: "a".repeat(32),
  status: "pending",
  deadline: 1_000_000 + 60_000,
  userEmail: "u@gmail.example",
  notifyAddress: "gbd-bot@brand.example",
  fromAddress: "gina@brand.example",
  subject: "hi",
  recipients: { to: ["a@x.example"], cc: [], bcc: [] },
};

function setup(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  const html = renderConfirmPage(record.id, record, 1_000_000);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
  const send = Object.assign(new FakeEl(), { dataset: { action: "send" } });
  const cancel = Object.assign(new FakeEl(), { dataset: { action: "cancel" } });
  const els = {
    status: new FakeEl(),
    countdown: Object.assign(new FakeEl(), { dataset: { remainingMs: "60000" } }),
    actions: Object.assign(new FakeEl(), { children: [send, cancel] }),
  };
  const document = { getElementById: (id: keyof typeof els) => els[id] };
  const noop = () => 0;
  new Function("document", "fetch", "setInterval", "clearInterval", "setTimeout", script)(document, fetchImpl, noop, noop, noop);
  const click = async (el: FakeEl) => {
    await Promise.all(els.actions.listeners.map((fn) => fn({ target: el })));
    await new Promise((r) => setTimeout(r, 0));
  };
  return { els, send, cancel, click };
}

const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)));

describe("confirmation page script", () => {
  it("keeps the buttons when cancel fails but the mail is still pending", async () => {
    const { els, cancel, send, click } = setup((url, init) =>
      init?.method === "POST" ? Promise.reject(new TypeError("network")) : json({ status: "pending", remainingMs: 50_000 }),
    );
    await click(cancel);
    expect(els.actions.removed).toBe(false);
    expect(send.disabled).toBe(false);
    expect(cancel.disabled).toBe(false);
    expect(els.status.textContent).not.toContain("Failed");
    expect(els.status.textContent).toContain("please try again");
  });

  it("shows the server's real status when a send request errors", async () => {
    const { els, send, click } = setup((url, init) =>
      init?.method === "POST" ? Promise.resolve(new Response("", { status: 502 })) : json({ status: "sent", remainingMs: 0 }),
    );
    await click(send);
    expect(els.actions.removed).toBe(true);
    expect(els.status.textContent).toBe("Sent");
  });

  it("shows the result of a successful cancel", async () => {
    const { els, cancel, click } = setup(() => json({ status: "cancelled", remainingMs: 0 }));
    await click(cancel);
    expect(els.actions.removed).toBe(true);
    expect(els.status.textContent).toBe("Cancelled");
  });
});
