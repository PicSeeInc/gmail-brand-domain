import { describe, expect, it } from "vitest";
import example from "../config.example.yaml?raw";
import { parseConfig } from "../src/config";
import { confirmationMail, errorMail } from "../src/notify";

const cfg = parseConfig(example);
const base = {
  from: { email: "gina@brand.example", name: "Gina from Brand" },
  delaySeconds: cfg.delaySeconds,
  userEmail: "alice@gmail.example",
  fromAddress: "gina@brand.example",
  recipients: { to: ["amy@example.com"], cc: ["bob@example.com"], bcc: ["carl@example.com"] },
  subject: "Re: 報價",
  confirmUrl: "https://gbd.brand.example/c/0123456789abcdef0123456789abcdef",
  deadline: Date.UTC(2026, 11, 4, 2, 1, 0),
  timeZone: "Asia/Taipei",
};

describe("confirmationMail", () => {
  const mail = confirmationMail({ ...base, inReplyTo: "<CAuser123@mail.gmail.example>" });

  it("goes from the notify address to the user only", () => {
    expect(mail.from).toEqual({ email: "gina@brand.example", name: "Gina from Brand" });
    expect(mail.recipients).toEqual({ to: ["alice@gmail.example"], cc: [], bcc: [] });
    expect(mail.subject).toBe("[Pending] Re: 報價");
  });

  it("lists sender, every recipient, the link and the delay in text and html", () => {
    for (const body of [mail.text!, mail.html!]) {
      for (const s of ["gina@brand.example", "amy@example.com", "bob@example.com", "carl@example.com", base.confirmUrl, "60 seconds"]) {
        expect(body).toContain(s);
      }
    }
  });

  it("shows the send time in the configured time zone", () => {
    expect(mail.text).toContain("10:01");
    expect(mail.text).toContain("GMT+8");
    expect(confirmationMail({ ...base, timeZone: "UTC" }).text).toContain("02:01");
  });

  it("is written in English", () => {
    for (const body of [mail.text!, mail.html!]) expect(body).not.toMatch(/寄|收件|主旨|秒/);
    expect(mail.text).toContain("send now or cancel");
  });

  it("threads under the user's message", () => {
    expect(mail.headers).toEqual({ "In-Reply-To": "<CAuser123@mail.gmail.example>", References: "<CAuser123@mail.gmail.example>" });
  });

  it("escapes html in the subject", () => {
    expect(confirmationMail({ ...base, subject: "a<b" }).html).toContain("a&lt;b");
    expect(confirmationMail({ ...base, subject: "a<b" }).headers).toEqual({});
  });
});

describe("errorMail", () => {
  const mail = errorMail({ from: { email: "service@brand.example" }, userEmail: "alice@gmail.example", subject: "Re: 報價", reason: "No recipient found" });

  it("explains the reason and how to use directives", () => {
    expect(mail.from).toEqual({ email: "service@brand.example" });
    expect(mail.recipients.to).toEqual(["alice@gmail.example"]);
    expect(mail.subject).toBe("[Not sent] Re: 報價");
    for (const body of [mail.text!, mail.html!]) {
      expect(body).toContain("No recipient found");
      expect(body).toContain("to:");
      expect(body).toContain("cc:");
      expect(body).toContain("bcc:");
      expect(body).toContain("was not sent");
      expect(body).not.toMatch(/用法|沒有寄出|原因/);
    }
  });
});
