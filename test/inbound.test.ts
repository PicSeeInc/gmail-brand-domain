import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import example from "../config.example.yaml?raw";
import splitBridge from "./fixtures/config.split-bridge.yaml?raw";
import directiveEml from "./fixtures/reply-with-directive.eml?raw";
import forwardEml from "./fixtures/forward.eml?raw";
import { handleInbound, MAX_RAW_SIZE } from "../src/inbound";
import { setProviderFactory } from "../src/pending";
import type { MailProvider, OutgoingMail } from "../src/providers/types";
import { createTestSigner, type TestSigner } from "./helpers/sign";

class FakeProvider implements MailProvider {
  sent: OutgoingMail[] = [];
  async send(mail: OutgoingMail) {
    this.sent.push(mail);
  }
}

let messageCounter = 0;
function plainEml(body: string, opts: { from?: string; to?: string; extraHeaders?: string } = {}) {
  messageCounter += 1;
  return (
    (opts.extraHeaders ?? "") +
    `From: ${opts.from ?? "alice@gmail.example"}\r\nTo: ${opts.to ?? "gbd+gina@brand.example"}\r\nSubject: Re: hi\r\n` +
    `Message-ID: <m${messageCounter}-${Date.now()}@mail.gmail.example>\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${body}`
  );
}

const NOW = 1_800_000_000_000;
let idCounter = 0;
let ID = "";
let provider: FakeProvider;
let signer: TestSigner;
// The fixture is delivered to several tests; give each delivery its own Message-ID.
const freshDirectiveEml = () => directiveEml.replace("<CAuser123@mail.gmail.example>", `<CAuser${++messageCounter}@mail.gmail.example>`);

function run(raw: string, envelopeFrom = "alice@gmail.example", envelopeTo = "gbd+gina@brand.example", rawSize?: number) {
  return handleInbound(
    { raw, envelopeFrom, envelopeTo, rawSize },
    env,
    { provider, now: () => NOW, newId: () => ID, resolveDkimKey: signer.resolver },
  );
}

const stored = async () => (await (await env.GBD_PENDING.get(`pending/${ID}.json`))!.json()) as OutgoingMail;

beforeAll(async () => {
  signer = await createTestSigner();
});

beforeEach(async () => {
  idCounter += 1;
  ID = idCounter.toString(16).padStart(32, "a");
  provider = new FakeProvider();
  setProviderFactory(() => provider);
  await env.GBD_CONFIG.put("config.yaml", example);
});

afterEach(() => setProviderFactory(null));

describe("handleInbound", () => {
  it("queues a signed directive reply and sends the confirmation", async () => {
    const eml = freshDirectiveEml();
    const messageId = eml.match(/Message-ID: (<[^>]+>)/)![1];
    expect(await run(await signer.sign(eml))).toEqual({ kind: "queued", id: ID });

    const mail = await stored();
    expect(mail.from.email).toBe("gina@brand.example");
    expect(mail.recipients).toEqual({ to: ["amy@example.com"], cc: ["bob@example.com"], bcc: [] });

    const record = await env.PENDING_MAIL.getByName(ID).getRecord();
    expect(record?.status).toBe("pending");
    expect(record?.deadline).toBe(NOW + 60_000);

    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0].recipients.to).toEqual(["alice@gmail.example"]);
    expect(provider.sent[0].text).toContain(`https://gbd.brand.example/c/${ID}`);
    expect(provider.sent[0].headers["In-Reply-To"]).toBe(messageId);
  });

  it("sends the confirmation from the identity, with its display name", async () => {
    expect(await run(await signer.sign(freshDirectiveEml()))).toEqual({ kind: "queued", id: ID });
    expect(provider.sent[0].from).toEqual({ email: "gina@brand.example", name: "Gina from Brand" });
    const record = await env.PENDING_MAIL.getByName(ID).getRecord();
    expect(record).toMatchObject({ notifyAddress: "gina@brand.example", notifyName: "Gina from Brand" });
  });

  it("sends a mail forwarded to the bridge as a reply to all", async () => {
    const eml = forwardEml.replace("<CAfwd001@mail.gmail.example>", `<CAfwd${++messageCounter}@mail.gmail.example>`).replace(/\r?\n/g, "\r\n");
    const raw = await signer.sign(eml);
    expect(await run(raw, "alice@gmail.example", "gbd+service@brand.example")).toEqual({ kind: "queued", id: ID });

    const mail = await stored();
    expect(mail.from.email).toBe("service@brand.example");
    expect(mail.recipients).toEqual({
      to: ["ming@client.example"],
      cc: ["tai@client.example", "may@client.example", "chiling@client.example"],
      bcc: [],
    });
    expect(mail.subject).toBe("Re: 報價");
    expect(mail.text).toContain("寫道：");
    expect(mail.text).not.toContain("Forwarded message");

    expect(provider.sent[0].subject).toBe("[Pending] Fwd: Re: 報價"); // threads with the user's own mail
    expect(provider.sent[0].text).toContain("Subject: Re: 報價"); // shows what recipients will get
    expect((await env.PENDING_MAIL.getByName(ID).getRecord())?.subject).toBe("Re: 報價");
  });

  it("queues a quote-only reply to the quoted sender", async () => {
    const raw = plainEml("好的\r\n\r\n林小美 <client1@bank.example> 於 2026年12月2日週三 下午1:45寫道：\r\n\r\n> 原信\r\n");
    expect((await run(await signer.sign(raw))).kind).toBe("queued");
    expect((await stored()).recipients.to).toEqual(["client1@bank.example"]);
  });

  it("ignores an unlisted sender without replying", async () => {
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { from: "stranger@gmail.example" }));
    expect((await run(raw, "stranger@gmail.example")).kind).toBe("ignored");
    expect(provider.sent).toHaveLength(0);
    expect(await env.GBD_PENDING.get(`pending/${ID}.json`)).toBeNull();
  });

  it("ignores an unsigned message even with a forged Cloudflare pass header", async () => {
    const forged = "Authentication-Results: mx.cloudflare.net; dkim=pass header.d=gmail.example; dmarc=pass header.from=gmail.example\r\n";
    expect((await run(plainEml("to: a@x.example\r\n\r\nhi", { extraHeaders: forged }))).kind).toBe("ignored");
    expect(provider.sent).toHaveLength(0);
  });

  it("ignores a message signed by a different domain", async () => {
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi"), { domain: "evil.com" });
    const outcome = await run(raw);
    expect(outcome.kind).toBe("ignored");
    expect(outcome).toMatchObject({ reason: expect.stringContaining("(signatures: evil.com") });
    expect(provider.sent).toHaveLength(0);
  });

  it("ignores a message with an extra unsigned From header on top", async () => {
    const signed = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { from: "alice@gmail.example" }));
    expect((await run("From: alice@gmail.example\r\n" + signed)).kind).toBe("ignored");
    expect(provider.sent).toHaveLength(0);
  });

  it("rejects a signed message not addressed to the bridge (replay or Bcc)", async () => {
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { to: "someone@example.com" }));
    const outcome = await run(raw);
    expect(outcome.kind).toBe("rejected");
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0].text).toContain("gbd@brand.example");
    expect(await env.GBD_PENDING.get(`pending/${ID}.json`)).toBeNull();
  });

  it("ignores a replay that adds an unsigned To: bridge header on top, without mailing the user", async () => {
    const signed = await signer.sign(plainEml("Hi\r\n\r\nA <q@x.example> 於 2026年12月2日週三 下午1:45寫道：\r\n\r\n> hi\r\n", { to: "attacker@x.example" }));
    const outcome = await run("To: gbd@brand.example\r\n" + signed, "alice@gmail.example", "gbd@brand.example");
    expect(outcome.kind).toBe("ignored");
    expect(provider.sent).toHaveLength(0);
    expect(await env.GBD_PENDING.get(`pending/${ID}.json`)).toBeNull();
  });

  it("rejects when the delivery address differs from the signed bridge address", async () => {
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { to: "gbd+service@brand.example" }));
    expect((await run(raw, "alice@gmail.example", "gbd+gina@brand.example")).kind).toBe("rejected");
    expect(await env.GBD_PENDING.get(`pending/${ID}.json`)).toBeNull();
  });

  it("handles a redelivered message only once", async () => {
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi"));
    expect((await run(raw)).kind).toBe("queued");
    const second = await run(raw);
    expect(second).toEqual({ kind: "ignored", reason: expect.stringContaining("duplicate") });
    expect(provider.sent).toHaveLength(1);
  });

  describe("replay hardening", () => {
    // postal-mime reads the first instance of a header; DKIM covers the last. A copy of a
    // genuine signed mail must not be re-sent by putting new headers on top of it.
    const signedDirective = async () => signer.sign(freshDirectiveEml());

    for (const header of ["Message-ID: <new-id@x.example>", "Subject: injected", "Content-Type: text/plain", "In-Reply-To: <x@x.example>", "Date: Mon, 1 Jan 2024 00:00:00 +0000"]) {
      it(`ignores a signed mail with an extra ${header.split(":")[0]} on top`, async () => {
        const raw = `${header}\r\n${await signedDirective()}`;
        expect((await run(raw)).kind).toBe("ignored");
        expect(provider.sent).toHaveLength(0);
      });
    }

    it("ignores a mail whose Message-ID is not signed", async () => {
      const raw = await signer.sign(freshDirectiveEml(), { headers: ["from", "to", "subject"] });
      expect(await run(raw)).toEqual({ kind: "ignored", reason: expect.stringContaining("Message-ID") });
    });

    it("ignores a replayed copy even with a new Message-ID on top", async () => {
      const raw = await signedDirective();
      expect((await run(raw)).kind).toBe("queued");
      expect((await run(`Message-ID: <again@x.example>\r\n${raw}`)).kind).toBe("ignored");
    });
  });

  it("makes no DNS lookup for mail whose From is not on the list, even from a listed envelope sender", async () => {
    let lookups = 0;
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { from: "stranger@gmail.example" }));
    for (const envelopeFrom of ["stranger@gmail.example", "alice@gmail.example"]) {
      const res = await handleInbound({ raw, envelopeFrom, envelopeTo: "gbd+gina@brand.example" }, env, {
        provider,
        now: () => NOW,
        newId: () => ID,
        resolveDkimKey: async (...a) => (lookups++, signer.resolver(...a)),
      });
      expect(res).toEqual({ kind: "ignored", reason: `unauthorized sender stranger@gmail.example (envelope ${envelopeFrom})` });
    }
    expect(lookups).toBe(0);
    expect(provider.sent).toHaveLength(0);
  });

  it("queues mail sent through a Gmail send-as alias, whose envelope sender is another account", async () => {
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { from: "alice@gmail.example" }));
    expect(await run(raw, "main-account@gmail.example")).toEqual({ kind: "queued", id: ID });
    expect(provider.sent[0].recipients.to).toEqual(["alice@gmail.example"]);
  });

  it("sends at most one oversized-mail notice per user per hour", async () => {
    for (let i = 0; i < 3; i++) await run("x", "dave@gmail.example", "gbd@brand.example", MAX_RAW_SIZE + 1);
    expect(provider.sent).toHaveLength(1);
  });

  it("rejects an oversized message from a configured user without parsing it", async () => {
    const outcome = await run("not even parsed", "alice@gmail.example", "gbd@brand.example", MAX_RAW_SIZE + 1);
    expect(outcome.kind).toBe("rejected");
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0].subject).toContain("[Not sent]");
  });

  it("ignores an oversized message from anyone else", async () => {
    expect((await run("x", "stranger@gmail.example", "gbd@brand.example", MAX_RAW_SIZE + 1)).kind).toBe("ignored");
    expect(provider.sent).toHaveLength(0);
  });

  it("rejects with an error mail when no recipient can be found", async () => {
    expect((await run(await signer.sign(plainEml("just a note")))).kind).toBe("rejected");
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0].subject).toBe("[Not sent] Re: hi");
    expect(await env.GBD_PENDING.get(`pending/${ID}.json`)).toBeNull();
  });

  it("ignores everything when the config cannot be loaded", async () => {
    await env.GBD_CONFIG.put("config.yaml", "domain: [broken");
    expect((await run(await signer.sign(freshDirectiveEml()))).kind).toBe("ignored");
    expect(provider.sent).toHaveLength(0);
  });

  it("cancels the pending mail when the confirmation cannot be sent", async () => {
    let calls = 0;
    provider.send = async (mail) => {
      calls += 1;
      if (calls === 1) throw new Error("SendGrid 500");
      provider.sent.push(mail);
    };
    expect((await run(await signer.sign(freshDirectiveEml()))).kind).toBe("rejected");
    expect((await env.PENDING_MAIL.getByName(ID).getRecord())?.status).toBe("cancelled");
    expect(await env.GBD_PENDING.get(`pending/${ID}.json`)).toBeNull();
    expect(provider.sent[0].subject).toContain("[Not sent]");
  });

  it("sends from another configured domain", async () => {
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { to: "gbd+hello@example.com" }));
    expect((await run(raw, "alice@gmail.example", "gbd+hello@example.com")).kind).toBe("queued");
    expect((await stored()).from.email).toBe("hello@example.com");
    expect(provider.sent[0].from).toEqual({ email: "hello@example.com" });
    expect((await env.PENDING_MAIL.getByName(ID).getRecord())?.notifyAddress).toBe("hello@example.com");
  });

  it("ignores a user who is not listed under the bridge's domain", async () => {
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { from: "dave@gmail.example", to: "gbd+hello@example.com" }));
    expect((await run(raw, "dave@gmail.example", "gbd+hello@example.com")).kind).toBe("ignored");
    expect(provider.sent).toHaveLength(0);
  });

  it("ignores mail to an unconfigured domain", async () => {
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { to: "gbd@nowhere.example" }));
    expect((await run(raw, "alice@gmail.example", "gbd@nowhere.example")).kind).toBe("ignored");
    expect((await run("x", "alice@gmail.example", "gbd@nowhere.example", MAX_RAW_SIZE + 1)).kind).toBe("ignored");
    expect(provider.sent).toHaveLength(0);
  });

  it("receives on the bridge domain and sends from the sending domain", async () => {
    await env.GBD_CONFIG.put("config.yaml", splitBridge);
    const raw = await signer.sign(plainEml("to: a@x.example\r\n\r\nhi", { to: "gbd+gina@relay.example" }));
    expect((await run(raw, "alice@gmail.example", "gbd+gina@relay.example")).kind).toBe("queued");
    expect((await stored()).from.email).toBe("gina@brand.example");
    expect(provider.sent[0].from).toEqual({ email: "gina@brand.example" });
    expect(provider.sent[0].text).toContain(`https://gbd.relay.example/c/${ID}`);
  });

  it("uses the html body for recipients when there is no text part", async () => {
    const raw =
      "From: alice@gmail.example\r\nTo: gbd@brand.example\r\nSubject: hi\r\nMessage-ID: <html1@mail.gmail.example>\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n" +
      '<div dir="ltr">to: <a href="mailto:a@x.example">a@x.example</a><div><br></div><div>Hello</div></div>';
    expect((await run(await signer.sign(raw), "alice@gmail.example", "gbd@brand.example")).kind).toBe("queued");
    const mail = await stored();
    expect(mail.recipients.to).toEqual(["a@x.example"]);
    expect(mail.from.email).toBe("service@brand.example");
  });
});
