import { describe, expect, it } from "vitest";
import { listAttachments, renderPreviewDocument } from "../src/preview";
import type { OutgoingMail } from "../src/providers/types";

const base: OutgoingMail = {
  from: { email: "service@brand.example" },
  recipients: { to: ["a@x.example"], cc: [], bcc: [] },
  subject: "hi",
  attachments: [],
  headers: {},
};

describe("renderPreviewDocument", () => {
  it("renders the html body with inline images as data URLs", () => {
    const doc = renderPreviewDocument({
      ...base,
      html: '<div>Hello<img src="cid:logo01"><img src="CID:logo01"></div>',
      attachments: [{ filename: "logo.png", mimeType: "image/png", contentBase64: "iVBORw0K", disposition: "inline", contentId: "logo01" }],
    });
    expect(doc).toContain("Hello");
    expect(doc).toContain('src="data:image/png;base64,iVBORw0K"');
    expect(doc).not.toMatch(/cid:/i);
  });

  it("leaves unknown cid references alone", () => {
    expect(renderPreviewDocument({ ...base, html: '<img src="cid:missing">' })).toContain('src="cid:missing"');
  });

  it("renders a text-only body escaped in a pre block", () => {
    const doc = renderPreviewDocument({ ...base, text: "Hi <b>there</b>\n> quoted" });
    expect(doc).toContain("<pre");
    expect(doc).toContain("Hi &lt;b&gt;there&lt;/b&gt;");
    expect(doc).not.toContain("<b>there</b>");
  });

  it("says so when there is no body", () => {
    expect(renderPreviewDocument(base)).toContain("(no body)");
  });
});

describe("listAttachments", () => {
  it("lists regular attachments with their size, without inline images", () => {
    const list = listAttachments({
      ...base,
      attachments: [
        { filename: "quote.pdf", mimeType: "application/pdf", contentBase64: "QUJDRA==", disposition: "attachment" },
        { filename: "logo.png", mimeType: "image/png", contentBase64: "iVBO", disposition: "inline", contentId: "logo01" },
      ],
    });
    expect(list).toEqual([{ filename: "quote.pdf", size: 4 }]);
  });
});
