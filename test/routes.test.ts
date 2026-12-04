import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";
import example from "../config.example.yaml?raw";
import { setProviderFactory } from "../src/pending";
import type { MailProvider, OutgoingMail } from "../src/providers/types";

class FakeProvider implements MailProvider {
  sent: OutgoingMail[] = [];
  async send(mail: OutgoingMail) {
    this.sent.push(mail);
  }
}

let provider: FakeProvider;
let counter = 0;

async function createPending(subject = "Re: <報價>") {
  counter += 1;
  const id = `${counter.toString(16).padStart(8, "0")}${"ab".repeat(12)}`;
  const mail: OutgoingMail = {
    from: { email: "gina@brand.example" },
    recipients: { to: ["amy@example.com"], cc: ["bob@example.com"], bcc: [] },
    subject,
    text: "hello",
    attachments: [],
    headers: {},
  };
  await env.GBD_PENDING.put(`pending/${id}.json`, JSON.stringify(mail));
  await env.PENDING_MAIL.getByName(id).create({
    id,
    deadline: Date.now() + 60_000,
    userEmail: "alice@gmail.example",
    notifyAddress: "gbd-bot@brand.example",
    fromAddress: "gina@brand.example",
    subject,
    recipients: mail.recipients,
  });
  return id;
}

const base = "https://gbd.brand.example";

beforeEach(async () => {
  provider = new FakeProvider();
  setProviderFactory(() => provider);
  await env.GBD_CONFIG.put("config.yaml", example);
});

afterEach(() => setProviderFactory(null));

describe("confirmation page", () => {
  it("shows a pending mail with buttons, countdown and escaped details", async () => {
    const id = await createPending();
    const res = await SELF.fetch(`${base}/c/${id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    const html = await res.text();
    expect(html).toContain(">Send now</button>");
    expect(html).toContain(">Don't send</button>");
    expect(html).toContain("Waiting to send");
    expect(html).toContain('<html lang="en">');
    expect(html).not.toMatch(/寄件身份|收件者|主旨|等待|秒/);
    expect(html).toMatch(/data-remaining-ms="(5\d|60)\d{3}"/);
    expect(html).toContain("Re: &lt;報價&gt;");
    expect(html).toContain("amy@example.com");
    expect(html).toContain("bob@example.com");
  });

  it("ships a page script that parses", async () => {
    const id = await createPending();
    const html = await (await SELF.fetch(`${base}/c/${id}`)).text();
    const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
    expect(script).toContain("addEventListener");
    expect(() => new Function(script)).not.toThrow();
  });

  it("POST send sends it and the page then shows Sent without buttons", async () => {
    const id = await createPending();
    const res = await SELF.fetch(`${base}/c/${id}/send`, { method: "POST" });
    expect(await res.json()).toMatchObject({ status: "sent" });
    expect(provider.sent).toHaveLength(1);
    const html = await (await SELF.fetch(`${base}/c/${id}`)).text();
    expect(html).toContain("Sent");
    expect(html).not.toContain("</button>");
  });

  it("POST cancel cancels it and the page shows Cancelled", async () => {
    const id = await createPending();
    const res = await SELF.fetch(`${base}/c/${id}/cancel`, { method: "POST" });
    expect(await res.json()).toMatchObject({ status: "cancelled" });
    expect(provider.sent).toHaveLength(0);
    expect(await (await SELF.fetch(`${base}/c/${id}`)).text()).toContain("Cancelled");
  });

  it("GET status returns JSON", async () => {
    const id = await createPending();
    const body = (await (await SELF.fetch(`${base}/c/${id}/status`)).json()) as { status: string; remainingMs: number };
    expect(body.status).toBe("pending");
    expect(body.remainingMs).toBeGreaterThan(50_000);
  });

  it("returns 404 for an unknown id", async () => {
    const res = await SELF.fetch(`${base}/c/${"f".repeat(32)}`);
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("Mail not found");
    expect((await SELF.fetch(`${base}/c/${"f".repeat(32)}/send`, { method: "POST" })).status).toBe(404);
  });

  it("returns 404 for a malformed id and other paths", async () => {
    expect((await SELF.fetch(`${base}/c/xyz`)).status).toBe(404);
    expect((await SELF.fetch(`${base}/`)).status).toBe(404);
  });

  it("returns 405 for GET on an action", async () => {
    const id = await createPending();
    expect((await SELF.fetch(`${base}/c/${id}/send`)).status).toBe(405);
    expect(provider.sent).toHaveLength(0);
  });

  it("shows a sandboxed preview and the attachment list while pending", async () => {
    const id = await createPending();
    const mail = (await (await env.GBD_PENDING.get(`pending/${id}.json`))!.json()) as OutgoingMail;
    mail.html = "<p>Preview body</p>";
    mail.attachments = [{ filename: "報價單.pdf", mimeType: "application/pdf", contentBase64: "QUJDRA==", disposition: "attachment" }];
    await env.GBD_PENDING.put(`pending/${id}.json`, JSON.stringify(mail));

    const page = await (await SELF.fetch(`${base}/c/${id}`)).text();
    expect(page).toMatch(new RegExp(`<iframe[^>]*sandbox[^>]*src="/c/${id}/preview"|<iframe[^>]*src="/c/${id}/preview"[^>]*sandbox`));
    expect(page).toContain("報價單.pdf");

    const res = await SELF.fetch(`${base}/c/${id}/preview`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("sandbox");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("img-src data:");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(await res.text()).toContain("Preview body");
  });

  it("drops the preview once the mail is sent", async () => {
    const id = await createPending();
    await SELF.fetch(`${base}/c/${id}/send`, { method: "POST" });
    expect((await SELF.fetch(`${base}/c/${id}/preview`)).status).toBe(404);
    expect(await (await SELF.fetch(`${base}/c/${id}`)).text()).not.toContain("<iframe");
  });

  it("returns 405 for POST on the preview", async () => {
    const id = await createPending();
    expect((await SELF.fetch(`${base}/c/${id}/preview`, { method: "POST" })).status).toBe(405);
  });

  describe("editing recipients", () => {
    const post = (id: string, action: string, body?: unknown, type = "application/json") =>
      SELF.fetch(`${base}/c/${id}/${action}`, {
        method: "POST",
        headers: body === undefined ? {} : { "Content-Type": type },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    it("holds, then saves new recipients and restarts the countdown", async () => {
      const id = await createPending();
      expect(await (await post(id, "hold")).json()).toMatchObject({ status: "pending", held: true });
      expect(await (await SELF.fetch(`${base}/c/${id}/status`)).json()).toMatchObject({ held: true });

      const res = await post(id, "recipients", { to: ["new@x.example"], cc: ["amy@example.com"], bcc: [] });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { held: boolean; remainingMs: number; recipients: unknown };
      expect(body).toMatchObject({ status: "pending", held: false, recipients: { to: ["new@x.example"], cc: ["amy@example.com"], bcc: [] } });
      expect(body.remainingMs).toBeGreaterThan(55_000);
    });

    it("resumes the countdown without changes", async () => {
      const id = await createPending();
      await post(id, "hold");
      expect(await (await post(id, "resume")).json()).toMatchObject({ status: "pending", held: false });
    });

    it("refuses invalid recipients with a reason and changes nothing", async () => {
      const id = await createPending();
      const res = await post(id, "recipients", { to: ["oops"], cc: [], bcc: [] });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: expect.stringContaining("oops") });
      expect((await env.PENDING_MAIL.getByName(id).getRecord())?.recipients.to).toEqual(["amy@example.com"]);
    });

    it("only accepts JSON posts", async () => {
      const id = await createPending();
      expect((await post(id, "recipients", { to: ["a@x.example"] }, "text/plain")).status).toBe(415);
      expect((await SELF.fetch(`${base}/c/${id}/recipients`)).status).toBe(405);
      expect((await SELF.fetch(`${base}/c/${id}/hold`)).status).toBe(405);
    });

    it("refuses changes once the mail is sent", async () => {
      const id = await createPending();
      await post(id, "send");
      const res = await post(id, "recipients", { to: ["new@x.example"] });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ status: "sent" });
    });
  });
});
