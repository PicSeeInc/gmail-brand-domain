import { describe, expect, it } from "vitest";
import { stripDirectivesHtml, stripDirectivesText } from "../src/body";

const count = (s: string, sub: string) => s.split(sub).length - 1;

describe("stripDirectivesText", () => {
  it("removes the directive block and the blank lines after it", () => {
    expect(stripDirectivesText("to: a@x.example\ncc: b@x.example\n\nHello\n> quoted")).toBe("Hello\n> quoted");
  });

  it("removes leading blank lines before the block too", () => {
    expect(stripDirectivesText("\r\nTO：a@x.example\r\n\r\nHello")).toBe("Hello");
  });

  it("leaves text without a directive unchanged", () => {
    expect(stripDirectivesText("\nHello\nto: a@x.example")).toBe("\nHello\nto: a@x.example");
  });
});

describe("stripDirectivesHtml", () => {
  it("removes a Gmail-shaped directive block with a mailto link", () => {
    const quote = '<div class="gmail_quote"><div dir="ltr" class="gmail_attr">A &lt;q@x.example&gt; 於 2026年12月2日週三 下午1:45寫道：<br></div><blockquote>hi</blockquote></div>';
    const html = `<div dir="ltr">to: <a href="mailto:a@x.example">a@x.example</a><div>cc: b@x.example</div><div><br></div><div>Hello</div></div><br>${quote}`;
    const out = stripDirectivesHtml(html);
    expect(out.startsWith('<div dir="ltr">')).toBe(true);
    expect(out).toContain("Hello");
    expect(out).toContain(quote);
    expect(out).not.toContain("a@x.example");
    expect(out).not.toContain("cc:");
    expect(count(out, "<div")).toBe(count(out, "</div>"));
  });

  it("decodes entities for matching and consumes the <br> line break", () => {
    expect(stripDirectivesHtml('<div dir="ltr">TO：Amy &lt;a@x.example&gt;<br>Hello</div>')).toBe('<div dir="ltr">Hello</div>');
  });

  it("leaves html unchanged when to: only appears after body text", () => {
    const html = '<div dir="ltr">Hello<div>to: a@x.example</div></div>';
    expect(stripDirectivesHtml(html)).toBe(html);
  });

  it("handles a directive split across inline spans", () => {
    const out = stripDirectivesHtml('<div dir="ltr"><span>to:</span> <b>a@x.example</b><br><br>Hello</div>');
    expect(out).toBe('<div dir="ltr">Hello</div>');
  });

  it("treats unknown inline tags such as <code> as part of the line", () => {
    expect(stripDirectivesHtml('<div dir="ltr">bcc: <code>s@x.example</code><br>Hello</div>')).toBe('<div dir="ltr">Hello</div>');
  });
});
