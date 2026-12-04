import { describe, expect, it } from "vitest";
import example from "../config.example.yaml?raw";
import { parseConfig } from "../src/config";
import splitBridge from "./fixtures/config.split-bridge.yaml?raw";
import { parseDirectives, parseForwardHeader, parseQuotedSender, resolveRecipients, validateEditedRecipients } from "../src/recipients";

const cfg = parseConfig(example);

describe("parseDirectives", () => {
  it("parses a to/cc/bcc block at the top, skipping leading blank lines", () => {
    const r = parseDirectives("\n\nto: a@x.example\ncc: b@x.example, c@x.example\nbcc: d@x.example\n\nHello");
    expect(r.found).toBe(true);
    expect(r.recipients).toEqual({ to: ["a@x.example"], cc: ["b@x.example", "c@x.example"], bcc: ["d@x.example"] });
    expect(r.invalid).toEqual([]);
  });

  it("splits on comma, semicolon and 、", () => {
    const r = parseDirectives("to: a@x.example; b@x.example、c@x.example");
    expect(r.recipients.to).toEqual(["a@x.example", "b@x.example", "c@x.example"]);
  });

  it("accepts display-name addresses", () => {
    const r = parseDirectives('to: "Amy Lin" <Amy@X.example>, Bob <b@x.example>');
    expect(r.recipients.to).toEqual(["amy@x.example", "b@x.example"]);
  });

  it("accepts uppercase keys and a full-width colon", () => {
    expect(parseDirectives("TO：a@x.example").recipients.to).toEqual(["a@x.example"]);
  });

  it("appends repeated directive lines", () => {
    expect(parseDirectives("to: a@x.example\nto: b@x.example").recipients.to).toEqual(["a@x.example", "b@x.example"]);
  });

  it("stops at the first non-directive line", () => {
    const r = parseDirectives("to: a@x.example\nHello\ncc: b@x.example");
    expect(r.recipients.cc).toEqual([]);
  });

  it("ignores directives after body text", () => {
    const r = parseDirectives("Hello\nto: a@x.example");
    expect(r.found).toBe(false);
  });

  it("reports invalid tokens", () => {
    expect(parseDirectives("to: a@x.example, not-an-email").invalid).toEqual(["not-an-email"]);
  });
});

describe("parseQuotedSender", () => {
  it("parses the zh-TW Gmail quote line", () => {
    const text = "好的，收到。\n\n林小美 <client1@bank.example> 於 2026年12月2日週三 下午1:45寫道：\n\n> 原信內容";
    expect(parseQuotedSender(text)).toBe("client1@bank.example");
  });

  it("parses the zh-CN Gmail quote line", () => {
    expect(parseQuotedSender("ok\n\n林小美 <a@x.example> 于2026年12月2日周三 13:45写道：\n> hi")).toBe("a@x.example");
  });

  it("parses the English Gmail quote line with a comma in the name", () => {
    expect(parseQuotedSender("ok\n\nOn Wed, Dec 2, 2026 at 1:45 PM Lin, Amy <a@x.example> wrote:\n> hi")).toBe("a@x.example");
  });

  it("parses a quote line wrapped onto two lines", () => {
    expect(parseQuotedSender("ok\n\nOn Wed, Dec 2, 2026 at 1:45 PM Lin, Amy\n<a@x.example> wrote:\n> hi")).toBe("a@x.example");
  });

  it("parses a quote line without a display name", () => {
    expect(parseQuotedSender("ok\n\nb@x.example 於 2026年12月2日週三 下午1:45寫道：\n> hi")).toBe("b@x.example");
  });

  it("returns the first quote header when replies are nested", () => {
    const text = "ok\n\nA <a@x.example> 於 2026年12月2日週三 下午1:45寫道：\n> hi\n> B <b@x.example> 於 2026年12月1日週二 上午9:00寫道：\n>> older";
    expect(parseQuotedSender(text)).toBe("a@x.example");
  });

  it("ignores a 'wrote:' phrase inside body text that is not followed by a quote", () => {
    expect(parseQuotedSender("Thanks <bob@x.example> for the note, he wrote: hi there\n\nBest")).toBeNull();
  });

  it("refuses to guess inside a forwarded message", () => {
    const fwd = "FYI\n\n---------- Forwarded message ---------\nFrom: Carol <c@x.example>\nDate: Tue\n\nOn Tue, Bob <b@x.example> wrote:\n> hi";
    expect(parseQuotedSender(fwd)).toBeNull();
    const zh = "請看\n\n---------- 已轉寄郵件 ---------\n寄件者：Carol <c@x.example>\n\nBob <b@x.example> 於 2026年12月1日週二 上午9:00寫道：\n> hi";
    expect(parseQuotedSender(zh)).toBeNull();
  });

  it("returns null without a quote", () => {
    expect(parseQuotedSender("just a note to a@x.example")).toBeNull();
  });
});

describe("resolveRecipients", () => {
  const quote = "\n\nA <q@x.example> 於 2026年12月2日週三 下午1:45寫道：\n> hi";

  it("prefers directives over the quote", () => {
    expect(resolveRecipients("to: a@x.example\n\nHello" + quote, cfg)).toEqual({
      ok: true,
      source: "directive",
      recipients: { to: ["a@x.example"], cc: [], bcc: [] },
    });
  });

  it("falls back to the quoted sender", () => {
    expect(resolveRecipients("Hello" + quote, cfg)).toEqual({
      ok: true,
      source: "quote",
      recipients: { to: ["q@x.example"], cc: [], bcc: [] },
    });
  });

  it("fails when there is neither a directive nor a quote", () => {
    expect(resolveRecipients("Hello", cfg).ok).toBe(false);
  });

  it("fails and names the bad token when a directive address is invalid", () => {
    const r = resolveRecipients("to: a@x.example, oops\n\nHello", cfg);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("oops");
  });

  it("drops bridge addresses of every configured domain", () => {
    const r = resolveRecipients("to: a@x.example, gbd@brand.example, gbd+gina@brand.example\ncc: gbd+hello@example.com, b@x.example", cfg);
    expect(r).toEqual({ ok: true, source: "directive", recipients: { to: ["a@x.example"], cc: ["b@x.example"], bcc: [] } });
  });

  it("drops the bridge on a separate bridge domain only", () => {
    const split = parseConfig(splitBridge);
    const r = resolveRecipients("to: a@x.example, gbd+gina@relay.example\ncc: gbd@brand.example", split);
    expect(r).toEqual({ ok: true, source: "directive", recipients: { to: ["a@x.example"], cc: ["gbd@brand.example"], bcc: [] } });
  });

  it("drops the user's own addresses", () => {
    const own = ["alice@gmail.example", "gina@brand.example"];
    const r = resolveRecipients("to: a@x.example, gina@brand.example\ncc: alice@gmail.example, ray@brand.example", cfg, own);
    expect(r).toEqual({ ok: true, source: "directive", recipients: { to: ["a@x.example"], cc: ["ray@brand.example"], bcc: [] } });
  });

  it("refuses a quoted sender that is the user's own identity", () => {
    const r = resolveRecipients("Hello\n\nGina <gina@brand.example> 於 2026年12月2日週三 下午1:45寫道：\n> hi", cfg, ["gina@brand.example"]);
    expect(r.ok).toBe(false);
  });

  it("fails when only bridge addresses remain", () => {
    expect(resolveRecipients("Hello\n\nX <gbd+gina@brand.example> 於 2026年12月2日週三 下午1:45寫道：\n> hi", cfg).ok).toBe(false);
  });

  it("dedupes across lists with priority to > cc > bcc", () => {
    const r = resolveRecipients("to: a@x.example\ncc: a@x.example, b@x.example\nbcc: b@x.example, a@x.example, c@x.example", cfg);
    expect(r).toEqual({ ok: true, source: "directive", recipients: { to: ["a@x.example"], cc: ["b@x.example"], bcc: ["c@x.example"] } });
  });

  it("fails when a directive block has no to address", () => {
    const r = resolveRecipients("cc: b@x.example\n\nHello", cfg);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("to:");
  });
});

// Shaped like Gmail's zh-TW forward: English marker, mixed labels, long Cc wrapped mid-list.
const ZH_FORWARD = [
  "轉給客戶～",
  "",
  "--",
  "Gina",
  "",
  "---------- Forwarded message ---------",
  "寄件者： 王小明 <ming@client.example>",
  "Date: 2026年11月6日週五 下午4:24",
  "Subject: Re: 報價",
  "To: Brand Team <service@brand.example>",
  "Cc: 陳大文 <tai@client.example>, 李美美 <may@client.example>, 林小芳 <",
  "chiling@client.example>, 吳小華 <hua@client.example>",
  "",
  "你好，請提供報價。",
  "",
  "Brand Team <service@brand.example> 於 2026年11月3日週二 下午1:06寫道：",
  "",
  "> 好的",
].join("\n");

const EN_FORWARD = [
  "FYI",
  "",
  "---------- Forwarded message ---------",
  "From: Amy Lin <amy@client.example>",
  "Date: Wed, Dec 2, 2026 at 1:45 PM",
  "Subject: Quote",
  "To: <gina@brand.example>, Bob <bob@client.example>",
  "",
  "Hello",
].join("\n");

const OWN = ["alice@gmail.example", "service@brand.example", "gina@brand.example"];

describe("parseForwardHeader", () => {
  it("reads a zh-TW Gmail forward header, joining wrapped lines", () => {
    const h = parseForwardHeader(ZH_FORWARD)!;
    expect(h).toMatchObject({
      from: "ming@client.example",
      fromDisplay: "王小明 <ming@client.example>",
      date: "2026年11月6日週五 下午4:24",
      subject: "Re: 報價",
      to: ["service@brand.example"],
      cc: ["tai@client.example", "may@client.example", "chiling@client.example", "hua@client.example"],
      lang: "zh",
    });
    expect(ZH_FORWARD.slice(h.index).startsWith("---------- Forwarded message")).toBe(true);
  });

  it("reads an English Gmail forward header", () => {
    expect(parseForwardHeader(EN_FORWARD)).toMatchObject({
      from: "amy@client.example",
      to: ["gina@brand.example", "bob@client.example"],
      cc: [],
      lang: "en",
    });
  });

  it("returns null without a forward", () => {
    expect(parseForwardHeader("Hello\n\nA <a@x.example> wrote:\n> hi")).toBeNull();
  });
});

describe("resolveRecipients (forward)", () => {
  it("replies to all: original sender in To, everyone else in Cc, without you", () => {
    expect(resolveRecipients(ZH_FORWARD, cfg, OWN)).toEqual({
      ok: true,
      source: "forward",
      recipients: {
        to: ["ming@client.example"],
        cc: ["tai@client.example", "may@client.example", "chiling@client.example", "hua@client.example"],
        bcc: [],
      },
    });
  });

  it("sends to the original recipients when you sent the forwarded mail", () => {
    const mine = ZH_FORWARD.replace("寄件者： 王小明 <ming@client.example>", "寄件者： Brand Team <service@brand.example>").replace(
      "To: Brand Team <service@brand.example>",
      "To: 王小明 <ming@client.example>",
    );
    expect(resolveRecipients(mine, cfg, OWN)).toMatchObject({
      ok: true,
      source: "forward",
      recipients: { to: ["ming@client.example"], cc: ["tai@client.example", "may@client.example", "chiling@client.example", "hua@client.example"] },
    });
  });

  it("moves Cc to To when no To recipient is left", () => {
    const text = EN_FORWARD.replace("From: Amy Lin <amy@client.example>", "From: <gina@brand.example>").replace(
      "To: <gina@brand.example>, Bob <bob@client.example>",
      "To: <gina@brand.example>\nCc: Bob <bob@client.example>",
    );
    expect(resolveRecipients(text, cfg, OWN)).toMatchObject({ ok: true, recipients: { to: ["bob@client.example"], cc: [] } });
  });

  it("fails when nobody but you is on the forwarded mail", () => {
    const text = EN_FORWARD.replace("From: Amy Lin <amy@client.example>", "From: <gina@brand.example>").replace(", Bob <bob@client.example>", "");
    expect(resolveRecipients(text, cfg, OWN).ok).toBe(false);
  });

  it("lets a to: line override the forward", () => {
    expect(resolveRecipients(`to: new@x.example\n\n${EN_FORWARD}`, cfg, OWN)).toMatchObject({ source: "directive", recipients: { to: ["new@x.example"], cc: [] } });
  });

  it("uses the reply quote when you reply to a mail that contains a forward", () => {
    const text = "Thanks!\n\nAmy <amy@client.example> 於 2026年12月2日週三 下午1:45寫道：\n\n> see below\n> ---------- Forwarded message ---------\n> From: x <x@y.example>";
    expect(resolveRecipients(text, cfg, OWN)).toMatchObject({ source: "quote", recipients: { to: ["amy@client.example"] } });
  });
});

describe("validateEditedRecipients", () => {
  it("normalizes, accepts display names and dedupes (To over Cc over Bcc)", () => {
    expect(
      validateEditedRecipients({ to: [" Amy <AMY@x.example> "], cc: ["amy@x.example", "b@x.example"], bcc: ["b@x.example", "c@x.example"] }, cfg),
    ).toEqual({ ok: true, recipients: { to: ["amy@x.example"], cc: ["b@x.example"], bcc: ["c@x.example"] } });
  });

  it("allows the user's own address when added by hand", () => {
    expect(validateEditedRecipients({ to: ["a@x.example"], cc: ["alice@gmail.example"] }, cfg)).toMatchObject({ ok: true });
  });

  it("rejects bad input", () => {
    expect(validateEditedRecipients({ to: ["oops"] }, cfg)).toEqual({ ok: false, error: expect.stringContaining("oops") });
    expect(validateEditedRecipients({ to: [], cc: ["a@x.example"] }, cfg)).toEqual({ ok: false, error: expect.stringContaining("To") });
    expect(validateEditedRecipients({ to: ["gbd+gina@brand.example"] }, cfg)).toEqual({ ok: false, error: expect.stringContaining("bridge") });
    expect(validateEditedRecipients({ to: "a@x.example" }, cfg).ok).toBe(false);
    expect(validateEditedRecipients(null, cfg).ok).toBe(false);
    const many = Array.from({ length: 51 }, (_, i) => `u${i}@x.example`);
    expect(validateEditedRecipients({ to: many }, cfg)).toEqual({ ok: false, error: expect.stringContaining("50") });
  });
});
