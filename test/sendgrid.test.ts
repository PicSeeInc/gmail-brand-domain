import { describe, expect, it } from "vitest";
import { SendGridProvider } from "../src/providers/sendgrid";
import { ProviderError, type OutgoingMail } from "../src/providers/types";

function fakeFetch(status = 202, body = "") {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const mail: OutgoingMail = {
  from: { email: "gina@brand.example", name: "Gina from Brand" },
  recipients: { to: ["amy@example.com"], cc: [], bcc: [] },
  subject: "Re: 報價",
  text: "hello",
  html: "<p>hello</p>",
  attachments: [
    { filename: "logo.png", mimeType: "image/png", contentBase64: "iVBO", disposition: "inline", contentId: "ii_logo01" },
  ],
  headers: { "In-Reply-To": "<orig@x.example>" },
};

describe("SendGridProvider", () => {
  it("posts a v3 mail/send request", async () => {
    const { fn, calls } = fakeFetch();
    await new SendGridProvider("SG.key", fn).send(mail);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.sendgrid.com/v3/mail/send");
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("authorization")).toBe("Bearer SG.key");
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.personalizations).toEqual([{ to: [{ email: "amy@example.com" }] }]);
    expect(body.from).toEqual({ email: "gina@brand.example", name: "Gina from Brand" });
    expect(body.subject).toBe("Re: 報價");
    expect(body.content).toEqual([
      { type: "text/plain", value: "hello" },
      { type: "text/html", value: "<p>hello</p>" },
    ]);
    expect(body.attachments).toEqual([
      { content: "iVBO", filename: "logo.png", type: "image/png", disposition: "inline", content_id: "ii_logo01" },
    ]);
    expect(body.headers).toEqual({ "In-Reply-To": "<orig@x.example>" });
  });

  it("includes cc and bcc only when present and omits missing content parts", async () => {
    const { fn, calls } = fakeFetch();
    await new SendGridProvider("k", fn).send({
      ...mail,
      html: undefined,
      attachments: [],
      headers: {},
      recipients: { to: ["a@x.example"], cc: ["b@x.example"], bcc: ["c@x.example"] },
    });
    const body = JSON.parse(calls[0].init.body as string);
    expect(body.personalizations).toEqual([
      { to: [{ email: "a@x.example" }], cc: [{ email: "b@x.example" }], bcc: [{ email: "c@x.example" }] },
    ]);
    expect(body.content).toEqual([{ type: "text/plain", value: "hello" }]);
    expect(body.attachments).toBeUndefined();
    expect(body.headers).toBeUndefined();
  });

  it("throws ProviderError with status and SendGrid's message on failure", async () => {
    const { fn } = fakeFetch(400, JSON.stringify({ errors: [{ message: "The from address does not match a verified Sender Identity." }] }));
    const err = await new SendGridProvider("k", fn).send(mail).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(400);
    expect(err.message).toContain("does not match a verified Sender Identity");
  });
});
