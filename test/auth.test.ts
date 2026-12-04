import { describe, expect, it } from "vitest";
import example from "../config.example.yaml?raw";
import { parseConfig } from "../src/config";
import { addressedToBridge, alignedSignature, authorize } from "../src/auth";
import type { DkimResult } from "../src/dkim";

const dom = parseConfig(example).domains[0];
const GMAIL_OK: DkimResult = { valid: true, domain: "gmail.example", selector: "20230601", signedHeaders: ["to", "subject", "from"] };

const input = (over: Partial<Parameters<typeof authorize>[1]> = {}) => ({
  envelopeFrom: "alice@gmail.example",
  headerFrom: "Alice@gmail.example",
  fromHeaderCount: 1,
  dkim: [GMAIL_OK],
  ...over,
});

describe("alignedSignature", () => {
  it("returns a valid signature from the sender's domain", () => {
    expect(alignedSignature([GMAIL_OK], "a@Gmail.example")).toBe(GMAIL_OK);
  });

  it("ignores invalid signatures and other domains", () => {
    expect(alignedSignature([{ ...GMAIL_OK, valid: false }], "a@gmail.example")).toBeNull();
    expect(alignedSignature([{ ...GMAIL_OK, domain: "evil.com" }], "a@gmail.example")).toBeNull();
    expect(alignedSignature([{ ...GMAIL_OK, domain: "mail.gmail.example" }], "a@gmail.example")).toBeNull();
  });
});

describe("authorize", () => {
  it("returns the user and signature for a listed sender with an aligned DKIM signature", () => {
    const r = authorize(dom, input());
    expect(r?.user.email).toBe("alice@gmail.example");
    expect(r?.signature).toBe(GMAIL_OK);
  });

  it("rejects when envelope from and header From differ", () => {
    expect(authorize(dom, input({ envelopeFrom: "attacker@gmail.example" }))).toBeNull();
  });

  it("rejects an unlisted sender even with a valid signature", () => {
    expect(authorize(dom, input({ envelopeFrom: "x@gmail.example", headerFrom: "x@gmail.example" }))).toBeNull();
  });

  it("rejects without a valid aligned DKIM signature", () => {
    expect(authorize(dom, input({ dkim: [] }))).toBeNull();
    expect(authorize(dom, input({ dkim: [{ ...GMAIL_OK, valid: false }] }))).toBeNull();
  });

  it("rejects a message with more than one From header", () => {
    expect(authorize(dom, input({ fromHeaderCount: 2 }))).toBeNull();
  });

  it("rejects a missing header From", () => {
    expect(authorize(dom, input({ headerFrom: undefined }))).toBeNull();
  });
});

describe("addressedToBridge with a separate bridge domain", () => {
  const split = { ...dom, bridgeDomain: "relay.example" };
  const one = (to: string[]) => ({ to, cc: [], toCount: 1, ccCount: 0 });

  it("accepts the bridge on the bridge domain", () => {
    expect(addressedToBridge(split, "gbd+gina@relay.example", one(["gbd+gina@relay.example"]), GMAIL_OK)).toBe(true);
  });

  it("does not treat the sending domain as a bridge", () => {
    expect(addressedToBridge(split, "gbd+gina@brand.example", one(["gbd+gina@brand.example"]), GMAIL_OK)).toBe(false);
  });
});

describe("addressedToBridge", () => {
  const one = (to: string[], cc: string[] = []) => ({ to, cc, toCount: to.length ? 1 : 0, ccCount: cc.length ? 1 : 0 });
  const signedCc = { ...GMAIL_OK, signedHeaders: ["from", "to", "cc"] };

  it("accepts the delivered bridge address in a signed To", () => {
    expect(addressedToBridge(dom, "gbd+gina@brand.example", one(["gbd+gina@brand.example"]), GMAIL_OK)).toBe(true);
  });

  it("accepts the delivered bridge address in a signed Cc, case-insensitively", () => {
    expect(addressedToBridge(dom, "gbd@brand.example", one(["x@y.example"], ["GBD@brand.example"]), signedCc)).toBe(true);
  });

  it("rejects when the header holding the bridge is not signed", () => {
    expect(addressedToBridge(dom, "gbd@brand.example", one(["x@y.example"], ["gbd@brand.example"]), GMAIL_OK)).toBe(false);
  });

  it("rejects a message not addressed to the bridge (e.g. replayed or Bcc)", () => {
    expect(addressedToBridge(dom, "gbd@brand.example", one(["someone@example.com"]), GMAIL_OK)).toBe(false);
  });

  it("rejects when the delivered address differs from the signed bridge address", () => {
    // Signed To says gbd+service; the SMTP recipient was changed to gbd+gina.
    expect(addressedToBridge(dom, "gbd+gina@brand.example", one(["gbd+service@brand.example"]), GMAIL_OK)).toBe(false);
  });

  it("rejects more than one To header (an unsigned one could be added on top)", () => {
    const headers = { to: ["gbd@brand.example", "attacker@x.example"], cc: [], toCount: 2, ccCount: 0 };
    expect(addressedToBridge(dom, "gbd@brand.example", headers, GMAIL_OK)).toBe(false);
  });

  it("rejects more than one Cc header", () => {
    const headers = { to: ["x@y.example"], cc: ["gbd@brand.example", "a@b.example"], toCount: 1, ccCount: 2 };
    expect(addressedToBridge(dom, "gbd@brand.example", headers, signedCc)).toBe(false);
  });
});
