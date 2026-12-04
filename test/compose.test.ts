import { describe, expect, it } from "vitest";
import PostalMime from "postal-mime";
import example from "../config.example.yaml?raw";
import eml from "./fixtures/reply-with-directive.eml?raw";
import { parseConfig } from "../src/config";
import { composeOutgoing } from "../src/compose";

const cfg = parseConfig(example);
const dom = cfg.domains[0];
const recipients = { to: ["amy@example.com"], cc: ["bob@example.com"], bcc: [] };
const gina = { name: "gina", displayName: "Gina from Brand" };

describe("composeOutgoing", () => {
  it("builds the outgoing mail as the chosen identity", async () => {
    const parsed = await PostalMime.parse(eml);
    const out = composeOutgoing(parsed, gina, dom, recipients);
    expect(out.from).toEqual({ email: "gina@brand.example", name: "Gina from Brand" });
    expect(out.recipients).toEqual(recipients);
    expect(out.subject).toBe("Re: 報價詢問");
  });

  it("strips the directive block from text and html but keeps the quote", async () => {
    const out = composeOutgoing(await PostalMime.parse(eml), gina, dom, recipients);
    expect(out.text?.startsWith("您好，附件請查收。")).toBe(true);
    expect(out.text).toContain("寫道：");
    expect(out.html).not.toContain("amy@example.com");
    expect(out.html).not.toContain("cc:");
    expect(out.html).toContain("gmail_quote");
  });

  it("keeps attachments and inline images", async () => {
    const out = composeOutgoing(await PostalMime.parse(eml), gina, dom, recipients);
    const pdf = out.attachments.find((a) => a.filename === "quote.pdf");
    const logo = out.attachments.find((a) => a.filename === "logo.png");
    expect(pdf).toMatchObject({ mimeType: "application/pdf", disposition: "attachment" });
    expect(atob(pdf!.contentBase64)).toBe("%PDF-1.4 fake quote");
    expect(logo).toMatchObject({ mimeType: "image/png", disposition: "inline", contentId: "ii_logo01" });
  });

  it("preserves threading headers", async () => {
    const out = composeOutgoing(await PostalMime.parse(eml), gina, dom, recipients);
    expect(out.headers["In-Reply-To"]).toBe("<orig@bank.example>");
    expect(out.headers["References"]).toBe("<first@bank.example> <orig@bank.example>");
  });

  it("sends from the given domain", async () => {
    const out = composeOutgoing(await PostalMime.parse(eml), { name: "hello" }, cfg.domains[1], recipients);
    expect(out.from).toEqual({ email: "hello@example.com" });
  });

  it("omits threading headers when the source has none", async () => {
    const plain = "From: a@gmail.example\r\nTo: gbd@brand.example\r\nSubject: hi\r\n\r\nto: amy@example.com\r\n\r\nHello\r\n";
    const out = composeOutgoing(await PostalMime.parse(plain), { name: "service" }, dom, recipients);
    expect(out.headers).toEqual({});
    expect(out.from).toEqual({ email: "service@brand.example" });
    expect(out.text).toBe("Hello\n");
    expect(out.html).toBeUndefined();
  });

  it("drops the html part when a bcc address would still be visible in it", async () => {
    const raw =
      "From: a@gmail.example\r\nTo: gbd@brand.example\r\nSubject: hi\r\nContent-Type: multipart/alternative; boundary=b\r\n\r\n" +
      "--b\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nto: a@x.example\r\nbcc: secret@x.example\r\n\r\nHello\r\n" +
      "--b\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n<table><tr><td>to: a@x.example</td></tr><tr><td>bcc:</td><td>secret@x.example</td></tr></table><p>Hello</p>\r\n--b--\r\n";
    const out = composeOutgoing(await PostalMime.parse(raw), { name: "service" }, dom, { to: ["a@x.example"], cc: [], bcc: ["secret@x.example"] });
    expect(out.html).toBeUndefined();
    expect(out.text).toBe("Hello");
  });
});
