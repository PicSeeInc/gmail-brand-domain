import { describe, expect, it } from "vitest";
import relaxed from "./fixtures/dkim/relaxed.eml?raw";
import simple from "./fixtures/dkim/simple.eml?raw";
import relaxedSimple from "./fixtures/dkim/relaxed-simple.eml?raw";
import bodyLength from "./fixtures/dkim/body-length.eml?raw";
import expiring from "./fixtures/dkim/expiring.eml?raw";
import keyRecord from "./fixtures/dkim/gmail-test-key.txt?raw";
import { parseKeyRecord, verifyDkim, type DkimKeyResolver } from "../src/dkim";

// Fixtures were signed by mailauth (an independent DKIM implementation) with a throwaway key.
const resolver: DkimKeyResolver = async (selector, domain) =>
  selector === "test" && domain === "gmail.example" ? keyRecord.trim() : null;
const SIGNED_AT = Date.UTC(2026, 11, 3, 2, 30);

describe("verifyDkim", () => {
  it("verifies a relaxed/relaxed multipart message", async () => {
    const [r] = await verifyDkim(relaxed, resolver, SIGNED_AT);
    expect(r).toMatchObject({ valid: true, domain: "gmail.example", selector: "test" });
    expect(r.signedHeaders).toEqual(expect.arrayContaining(["from", "to", "subject"]));
  });

  it("verifies simple/simple and relaxed/simple", async () => {
    expect((await verifyDkim(simple, resolver, SIGNED_AT))[0].valid).toBe(true);
    expect((await verifyDkim(relaxedSimple, resolver, SIGNED_AT))[0].valid).toBe(true);
  });

  it("still verifies after a relay prepends headers", async () => {
    const relayed = "Received: from mx.cloudflare.net\r\nARC-Seal: i=1; a=rsa-sha256; cv=none\r\n" + relaxed;
    expect((await verifyDkim(relayed, resolver, SIGNED_AT))[0].valid).toBe(true);
  });

  it("accepts ArrayBuffer input", async () => {
    const buf = new TextEncoder().encode(relaxed).buffer as ArrayBuffer;
    expect((await verifyDkim(buf, resolver, SIGNED_AT))[0].valid).toBe(true);
  });

  it("verifies a message whose line endings were turned into bare LF", async () => {
    expect((await verifyDkim(simple.replace(/\r\n/g, "\n"), resolver, SIGNED_AT))[0].valid).toBe(true);
  });

  it("fails when the body was altered", async () => {
    const [r] = await verifyDkim(simple.replace("Hi   there", "Hi there!"), resolver, SIGNED_AT);
    expect(r.valid).toBe(false);
    expect(r.reason).toContain("body hash");
  });

  it("fails when the From header was altered", async () => {
    const [r] = await verifyDkim(simple.replace("From: Alice <alice@gmail.example>", "From: Mallory <attacker@gmail.example>"), resolver, SIGNED_AT);
    expect(r.valid).toBe(false);
  });

  it("fails with a different key", async () => {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const spki = new Uint8Array((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer);
    const other = `v=DKIM1; k=rsa; p=${btoa(String.fromCharCode(...spki))}`;
    const [r] = await verifyDkim(simple, async () => other, SIGNED_AT);
    expect(r.valid).toBe(false);
    expect(r.reason).toContain("signature");
  });

  it("fails when the key cannot be found", async () => {
    const [r] = await verifyDkim(simple, async () => null, SIGNED_AT);
    expect(r.valid).toBe(false);
    expect(r.reason).toContain("key");
  });

  it("rejects signatures with a body length limit", async () => {
    const [r] = await verifyDkim(bodyLength, resolver, SIGNED_AT);
    expect(r.valid).toBe(false);
    expect(r.reason).toContain("l=");
  });

  it("rejects expired signatures", async () => {
    expect((await verifyDkim(expiring, resolver, SIGNED_AT))[0].valid).toBe(true);
    const [r] = await verifyDkim(expiring, resolver, Date.UTC(2026, 11, 3, 4, 0));
    expect(r.valid).toBe(false);
    expect(r.reason).toContain("expired");
  });

  it("returns no results for an unsigned message", async () => {
    expect(await verifyDkim("From: a@gmail.example\r\nSubject: hi\r\n\r\nbody\r\n", resolver, SIGNED_AT)).toEqual([]);
  });
});

describe("parseKeyRecord", () => {
  it("reads p= from a TXT record", () => {
    expect(parseKeyRecord("v=DKIM1; k=rsa; p=MIIBabc")).toEqual({ k: "rsa", p: "MIIBabc" });
  });

  it("treats an empty p= as revoked", () => {
    expect(parseKeyRecord("v=DKIM1; p=")).toBeNull();
  });
});
