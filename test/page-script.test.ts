import { describe, expect, it } from "vitest";
import { parseHTML } from "linkedom";
import { renderConfirmPage } from "../src/page";
import type { PendingRecord } from "../src/pending";

// Runs the confirmation page's inline script against linkedom (a JS DOM) with a fake fetch.

const NOW = 1_000_000;
const baseRecord: PendingRecord = {
  id: "a".repeat(32),
  status: "pending",
  deadline: NOW + 60_000,
  userEmail: "u@gmail.example",
  notifyAddress: "gina@brand.example",
  fromAddress: "gina@brand.example",
  subject: "hi",
  recipients: { to: ["a@x.example"], cc: ["b@x.example"], bcc: [] },
};

interface Call {
  url: string;
  method: string;
  body?: unknown;
  type?: string | null;
}

type Reply = (call: Call) => unknown | Promise<unknown>;

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(reply: Reply, record: Partial<PendingRecord> = {}) {
  const html = renderConfirmPage(baseRecord.id, { ...baseRecord, ...record }, NOW, []);
  const { window, document } = parseHTML(html);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      url,
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      type: init.headers ? new Headers(init.headers).get("Content-Type") : null,
    };
    calls.push(call);
    const out = await reply(call);
    if (out instanceof Response) return out;
    if (out instanceof Error) throw out;
    return new Response(JSON.stringify(out));
  };
  const noop = () => 0;
  new Function("document", "fetch", "setInterval", "clearInterval", "setTimeout", script)(document, fetchImpl, noop, noop, noop);

  const $ = (sel: string) => document.querySelector(sel) as any;
  const chips = (field: string) => [...document.querySelectorAll(`[data-field="${field}"] .chip`)].map((c: any) => c.dataset.email);
  const input = (field: string) => $(`[data-field="${field}"] input`);
  const fire = async (el: any, type: string, props: Record<string, unknown> = {}) => {
    const ev = new window.Event(type, { bubbles: true, cancelable: true });
    for (const [k, v] of Object.entries(props)) Object.defineProperty(ev, k, { value: v });
    el.dispatchEvent(ev);
    await flush();
    await flush();
  };
  const click = (el: any) => fire(el, "click");
  const type = async (field: string, text: string, key = "Enter") => {
    input(field).value = text;
    await fire(input(field), "keydown", { key });
  };
  const removeChip = (field: string, email: string) => click($(`[data-field="${field}"] .chip[data-email="${email}"] button`));
  return { document, $, chips, input, click, fire, type, removeChip, calls };
}

const pending = (extra: Partial<Record<string, unknown>> = {}) => ({ status: "pending", remainingMs: 50_000, held: false, recipients: baseRecord.recipients, ...extra });

describe("confirmation page script: send / cancel", () => {
  it("keeps the buttons when cancel fails but the mail is still pending", async () => {
    const page = setup((c) => (c.method === "POST" ? new TypeError("network") : pending()));
    await page.click(page.$('[data-action="cancel"]'));
    expect(page.$("#status").textContent).not.toContain("Failed");
    expect(page.$("#status").textContent).toContain("please try again");
    expect(page.$('[data-action="send"]').disabled).toBe(false);
  });

  it("shows the server's real status when a send request errors", async () => {
    const page = setup((c) => (c.method === "POST" ? new Response("oops", { status: 500 }) : pending({ status: "sent" })));
    await page.click(page.$('[data-action="send"]'));
    expect(page.$("#status").textContent).toBe("Sent");
  });

  it("shows the result of a successful cancel and locks the recipients", async () => {
    const page = setup(() => pending({ status: "cancelled" }));
    await page.click(page.$('[data-action="cancel"]'));
    expect(page.$("#status").textContent).toBe("Cancelled");
    expect(page.$("#actions")).toBeNull();
    expect(page.document.querySelectorAll(".chip button").length).toBe(0);
    expect(page.document.querySelectorAll("[data-field] input").length).toBe(0);
  });
});

describe("confirmation page script: editing recipients", () => {
  it("shows every recipient as a removable chip, with an empty Bcc field to add to", () => {
    const page = setup(() => pending());
    expect(page.chips("to")).toEqual(["a@x.example"]);
    expect(page.chips("cc")).toEqual(["b@x.example"]);
    expect(page.chips("bcc")).toEqual([]);
    expect(page.input("bcc")).toBeTruthy();
    expect(page.$("#edit-bar").hidden).toBe(true);
  });

  it("removing a chip pauses the countdown once and asks to save", async () => {
    const page = setup(() => pending({ held: true }));
    await page.removeChip("cc", "b@x.example");
    await page.type("to", "c@x.example");
    expect(page.chips("cc")).toEqual([]);
    expect(page.calls.filter((c) => c.url.endsWith("/hold") && c.method === "POST")).toHaveLength(1);
    expect(page.$("#edit-bar").hidden).toBe(false);
    expect(page.$("#countdown").textContent).toContain("Paused");
    expect(page.$('[data-action="send"]').disabled).toBe(true);
  });

  it("adds addresses typed with Enter, comma or a paste of several", async () => {
    const page = setup(() => pending({ held: true }));
    await page.type("to", "C@x.example");
    await page.type("cc", "d@x.example", ",");
    page.input("bcc").value = "e@x.example; f@x.example";
    await page.fire(page.input("bcc"), "blur");
    expect(page.chips("to")).toEqual(["a@x.example", "c@x.example"]);
    expect(page.chips("cc")).toEqual(["b@x.example", "d@x.example"]);
    expect(page.chips("bcc")).toEqual(["e@x.example", "f@x.example"]);
  });

  it("keeps an invalid address in the box and marks it", async () => {
    const page = setup(() => pending({ held: true }));
    await page.type("to", "not-an-address");
    expect(page.chips("to")).toEqual(["a@x.example"]);
    expect(page.input("to").value).toBe("not-an-address");
    expect(page.input("to").classList.contains("invalid")).toBe(true);
  });

  it("Backspace in an empty box removes the last chip", async () => {
    const page = setup(() => pending({ held: true }));
    await page.type("cc", "", "Backspace");
    expect(page.chips("cc")).toEqual([]);
  });

  it("Save sends the edited recipients as JSON and restarts the countdown", async () => {
    const saved = { to: ["a@x.example", "c@x.example"], cc: [], bcc: [] };
    const page = setup((c) => (c.url.endsWith("/recipients") ? pending({ recipients: saved, remainingMs: 60_000 }) : pending({ held: true })));
    await page.removeChip("cc", "b@x.example");
    page.input("to").value = "c@x.example"; // typed but not yet confirmed: included on save
    await page.click(page.$("#save"));
    const call = page.calls.find((c) => c.url.endsWith("/recipients"))!;
    expect(call).toMatchObject({ method: "POST", type: "application/json", body: saved });
    expect(page.chips("to")).toEqual(["a@x.example", "c@x.example"]);
    expect(page.$("#edit-bar").hidden).toBe(true);
    expect(page.$('[data-action="send"]').disabled).toBe(false);
    expect(page.$("#countdown").textContent).toContain("Sending automatically in");
  });

  it("shows the server's reason when saving fails and keeps the edits", async () => {
    const page = setup((c) =>
      c.url.endsWith("/recipients") ? new Response(JSON.stringify({ error: "Add at least one To recipient." }), { status: 400 }) : pending({ held: true }),
    );
    await page.removeChip("to", "a@x.example");
    await page.click(page.$("#save"));
    expect(page.$("#edit-msg").textContent).toContain("Add at least one To recipient.");
    expect(page.$("#edit-bar").hidden).toBe(false);
    expect(page.chips("to")).toEqual([]);
  });

  it("Discard restores the recipients and resumes the countdown", async () => {
    const page = setup((c) => (c.url.endsWith("/resume") ? pending({ remainingMs: 60_000 }) : pending({ held: true })));
    await page.removeChip("to", "a@x.example");
    await page.click(page.$("#discard"));
    expect(page.chips("to")).toEqual(["a@x.example"]);
    expect(page.calls.some((c) => c.url.endsWith("/resume") && c.method === "POST")).toBe(true);
    expect(page.$("#edit-bar").hidden).toBe(true);
    expect(page.$('[data-action="send"]').disabled).toBe(false);
  });

  it("a page opened while paused offers to save or resume", () => {
    const page = setup(() => pending({ held: true }), { held: true });
    expect(page.$("#edit-bar").hidden).toBe(false);
    expect(page.$("#countdown").textContent).toContain("Paused");
  });

  it("stops editing when the mail was sent meanwhile", async () => {
    const page = setup((c) => (c.url.endsWith("/hold") ? pending({ status: "sent" }) : pending({ status: "sent" })));
    await page.removeChip("cc", "b@x.example");
    expect(page.$("#status").textContent).toBe("Sent");
    expect(page.document.querySelectorAll("[data-field] input").length).toBe(0);
  });
});
