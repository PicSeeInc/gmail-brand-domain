import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import example from "../config.example.yaml?raw";
import { setProviderFactory, type PendingRecord } from "../src/pending";
import type { MailProvider, OutgoingMail } from "../src/providers/types";

class FakeProvider implements MailProvider {
  sent: OutgoingMail[] = [];
  failWith: Error | null = null;
  delayMs = 0;
  async send(mail: OutgoingMail) {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.failWith && mail.from.email !== "gbd-bot@brand.example") throw this.failWith;
    this.sent.push(mail);
  }
}

const payload: OutgoingMail = {
  from: { email: "gina@brand.example" },
  recipients: { to: ["amy@example.com"], cc: [], bcc: [] },
  subject: "Re: 報價",
  text: "hello",
  attachments: [],
  headers: {},
};

let provider: FakeProvider;
let counter = 0;

function newId() {
  counter += 1;
  return counter.toString(16).padStart(32, "0");
}

async function createPending(deadline = Date.now() + 60_000) {
  const id = newId();
  await env.GBD_PENDING.put(`pending/${id}.json`, JSON.stringify(payload));
  const stub = env.PENDING_MAIL.getByName(id);
  await stub.create({
    id,
    deadline,
    userEmail: "alice@gmail.example",
    notifyAddress: "gbd-bot@brand.example",
    fromAddress: "gina@brand.example",
    subject: "Re: 報價",
    recipients: payload.recipients,
    inReplyTo: "<CAuser123@mail.gmail.example>",
  });
  return { id, stub };
}

beforeEach(async () => {
  provider = new FakeProvider();
  setProviderFactory(() => provider);
  await env.GBD_CONFIG.put("config.yaml", example);
});

afterEach(() => setProviderFactory(null));

describe("PendingMail", () => {
  it("create stores a pending record and sets the alarm at the deadline", async () => {
    const deadline = Date.now() + 60_000;
    const { stub } = await createPending(deadline);
    const rec = (await stub.getRecord()) as PendingRecord;
    expect(rec.status).toBe("pending");
    expect(rec.deadline).toBe(deadline);
    await runInDurableObject(stub, async (_obj, state) => {
      expect(await state.storage.getAlarm()).toBe(deadline);
    });
  });

  it("sendNow sends the stored payload once and deletes it", async () => {
    const { id, stub } = await createPending();
    const rec = await stub.sendNow();
    expect(rec.status).toBe("sent");
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]).toEqual(payload);
    expect(await env.GBD_PENDING.get(`pending/${id}.json`)).toBeNull();
    await runInDurableObject(stub, async (_obj, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it("cancel prevents sending", async () => {
    const { id, stub } = await createPending();
    expect((await stub.cancel()).status).toBe("cancelled");
    expect(await env.GBD_PENDING.get(`pending/${id}.json`)).toBeNull();
    await runInDurableObject(stub, async (_obj, state) => {
      expect(await state.storage.getAlarm()).toBeNull();
    });
    expect((await stub.sendNow()).status).toBe("cancelled");
    expect(provider.sent).toHaveLength(0);
  });

  it("the alarm sends the mail", async () => {
    const { stub } = await createPending();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.getRecord())?.status).toBe("sent");
    expect(provider.sent).toHaveLength(1);
  });

  it("concurrent send clicks and the alarm send exactly once", async () => {
    provider.delayMs = 50;
    const { stub } = await createPending();
    const results = await Promise.all([stub.sendNow(), stub.sendNow(), runDurableObjectAlarm(stub), stub.cancel()]);
    expect(provider.sent).toHaveLength(1);
    expect((await stub.getRecord())?.status).toBe("sent");
    expect((results[3] as PendingRecord).status).not.toBe("cancelled");
  });

  it("a provider failure marks the record failed and notifies the user", async () => {
    provider.failWith = new Error("SendGrid 403: forbidden");
    await env.GBD_CONFIG.delete("config.yaml"); // the notice must not depend on config
    const { stub } = await createPending();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const rec = await stub.getRecord();
    expect(rec?.status).toBe("failed");
    expect(rec?.error).toContain("SendGrid 403");
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0].from.email).toBe("gbd-bot@brand.example");
    expect(provider.sent[0].recipients.to).toEqual(["alice@gmail.example"]);
    expect(provider.sent[0].text).toContain("SendGrid 403");
  });

  it("a missing payload marks the record failed", async () => {
    const { id, stub } = await createPending();
    await env.GBD_PENDING.delete(`pending/${id}.json`);
    const rec = await stub.sendNow();
    expect(rec.status).toBe("failed");
    expect(rec.error).toBe("payload missing");
  });

  it("hold stops the countdown until resumed", async () => {
    const { id, stub } = await createPending();
    expect(await stub.hold()).toMatchObject({ status: "pending", held: true });
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    expect(provider.sent).toHaveLength(0);

    const before = Date.now();
    const resumed = await stub.resume();
    expect(resumed).toMatchObject({ status: "pending", held: false });
    expect(resumed.deadline).toBeGreaterThanOrEqual(before + 60_000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(provider.sent[0].recipients.to).toEqual(["amy@example.com"]);
    expect(await env.GBD_PENDING.get(`pending/${id}.json`)).toBeNull();
  });

  it("updateRecipients changes who gets the mail and restarts the countdown", async () => {
    const { id, stub } = await createPending(Date.now() + 5_000);
    await stub.hold();
    const recipients = { to: ["new@x.example"], cc: ["amy@example.com"], bcc: ["hidden@x.example"] };
    const before = Date.now();
    const updated = await stub.updateRecipients(recipients);
    expect(updated).toMatchObject({ status: "pending", held: false, recipients });
    expect(updated.deadline).toBeGreaterThanOrEqual(before + 60_000);
    const stored = (await (await env.GBD_PENDING.get(`pending/${id}.json`))!.json()) as OutgoingMail;
    expect(stored.recipients).toEqual(recipients);

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(provider.sent[0].recipients).toEqual(recipients);
  });

  it("updateRecipients drops the html part when a new Bcc address is visible in it", async () => {
    const id = newId();
    await env.GBD_PENDING.put(`pending/${id}.json`, JSON.stringify({ ...payload, html: "<p>cc hidden@x.example</p>", text: undefined }));
    const stub = env.PENDING_MAIL.getByName(id);
    await stub.create({ id, deadline: Date.now() + 60_000, userEmail: "alice@gmail.example", notifyAddress: "gina@brand.example", fromAddress: "gina@brand.example", subject: "s", recipients: payload.recipients });
    await stub.updateRecipients({ to: ["amy@example.com"], cc: [], bcc: ["hidden@x.example"] });
    const stored = (await (await env.GBD_PENDING.get(`pending/${id}.json`))!.json()) as OutgoingMail;
    expect(stored.html).toBeUndefined();
    expect(stored.text).toContain("hidden@x.example"); // the text part is kept (from the html) so the mail is not empty
  });

  it("does not change a mail that was already sent", async () => {
    const { stub } = await createPending();
    await stub.sendNow();
    const after = await stub.updateRecipients({ to: ["new@x.example"], cc: [], bcc: [] });
    expect(after).toMatchObject({ status: "sent", recipients: payload.recipients });
    expect((await stub.hold()).held).toBeFalsy();
  });

  it("getRecord returns null for an unknown id", async () => {
    expect(await env.PENDING_MAIL.getByName(newId()).getRecord()).toBeNull();
  });
});
