import { describe, expect, it } from "vitest";
import PostalMime from "postal-mime";
import example from "../config.example.yaml?raw";
import forwardEml from "./fixtures/forward.eml?raw";
import { parseConfig } from "../src/config";
import { composeOutgoing } from "../src/compose";
import { forwardToReplyHtml, forwardToReplyText, replySubject } from "../src/forward";
import { parseForwardHeader } from "../src/recipients";

const dom = parseConfig(example).domains[0];
const service = { name: "service" };
const recipients = { to: ["ming@client.example"], cc: ["tai@client.example"], bcc: [] };

describe("replySubject", () => {
  it("turns a forward subject into a reply subject", () => {
    expect(replySubject("Fwd: Re: 報價")).toBe("Re: 報價");
    expect(replySubject("Fwd: Quote")).toBe("Re: Quote");
    expect(replySubject("FW: Quote")).toBe("Re: Quote");
    expect(replySubject("轉寄：報價")).toBe("Re: 報價");
    expect(replySubject("Quote")).toBe("Re: Quote");
  });
});

describe("forwardToReplyText", () => {
  it("replaces the forward header with a zh reply line and quotes the original", () => {
    const parsed = parseForwardHeader("x\n\n---------- Forwarded message ---------\n寄件者： A <a@x.example>\nDate: 2026年11月6日週五 下午4:24\n\nHi\n> old\n")!;
    const out = forwardToReplyText("x\n\n---------- Forwarded message ---------\n寄件者： A <a@x.example>\nDate: 2026年11月6日週五 下午4:24\n\nHi\n> old\n", parsed);
    expect(out).toBe("x\n\nA <a@x.example> 於 2026年11月6日週五 下午4:24寫道：\n\n> Hi\n>> old\n");
  });

  it("writes an English reply line for an English forward", () => {
    const text = "x\n\n---------- Forwarded message ---------\nFrom: A <a@x.example>\nDate: Wed, Dec 2, 2026 at 1:45 PM\nTo: <b@x.example>\n\nHi";
    expect(forwardToReplyText(text, parseForwardHeader(text)!)).toBe("x\n\nOn Wed, Dec 2, 2026 at 1:45 PM, A <a@x.example> wrote:\n\n> Hi\n");
  });
});

describe("forwardToReplyHtml", () => {
  it("leaves html without a Gmail forward block alone", () => {
    const text = "---------- Forwarded message ---------\nFrom: A <a@x.example>\n\nHi";
    expect(forwardToReplyHtml("<div>Hi</div>", parseForwardHeader(text)!)).toBe("<div>Hi</div>");
  });
});

describe("composeOutgoing as a reply to a forward", () => {
  it("sends a reply-styled mail", async () => {
    const out = composeOutgoing(await PostalMime.parse(forwardEml), service, dom, recipients, { asReply: true });
    expect(out.subject).toBe("Re: 報價");

    expect(out.text).toContain("轉給客戶～");
    expect(out.text).toContain("王小明 <ming@client.example> 於 2026年11月6日週五 下午4:24寫道：");
    expect(out.text).toContain("> 你好，請提供報價。");
    expect(out.text).toContain(">> 好的");
    expect(out.text).not.toContain("Forwarded message");
    expect(out.text).not.toContain("Cc:");

    const html = out.html!;
    expect(html).toContain("<div>轉給客戶～</div>");
    expect(html).not.toContain("Forwarded message");
    expect(html).not.toContain("tai@client.example");
    expect(html).toMatch(/class="gmail_attr">王小明 &lt;ming@client\.example&gt; 於 2026年11月6日週五 下午4:24寫道：<br><\/div><blockquote class="gmail_quote"[^>]*><div dir="ltr"><div>你好，請提供報價。<\/div>/);
    // The nested reply quote is kept and the structure stays balanced.
    expect(html).toContain('<blockquote class="gmail_quote">好的</blockquote>');
    expect((html.match(/<div\b/g) ?? []).length).toBe((html.match(/<\/div>/g) ?? []).length);
  });

  it("keeps the forward as is when not asked to reply", async () => {
    const out = composeOutgoing(await PostalMime.parse(forwardEml), service, dom, recipients);
    expect(out.subject).toBe("Fwd: Re: 報價");
    expect(out.text).toContain("Forwarded message");
  });
});
