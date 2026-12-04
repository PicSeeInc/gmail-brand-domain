import { DIRECTIVE_LINE } from "./recipients";

/** Removes the leading to/cc/bcc block (and blank lines around it) from a plain-text body. */
export function stripDirectivesText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length && lines[i].trim() === "") i++;
  if (i >= lines.length || !DIRECTIVE_LINE.test(lines[i])) return text;
  while (i < lines.length && DIRECTIVE_LINE.test(lines[i])) i++;
  while (i < lines.length && lines[i].trim() === "") i++;
  return lines.slice(i).join("\n");
}

type Token =
  | { kind: "text"; raw: string }
  | { kind: "tag"; raw: string; name: string; closing: boolean }
  | { kind: "other"; raw: string };

/** Tags that start a new visible line; every other tag is treated as inline. */
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "body", "br", "dd", "div", "dl", "dt", "fieldset", "figure",
  "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "head", "header", "hr", "html", "img", "li", "main",
  "nav", "ol", "p", "pre", "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);
const RAW_TEXT_TAGS = new Set(["style", "script", "title"]);

function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  const re = /<!--[\s\S]*?-->|<![^>]*>|<\/?([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>|[^<]+|</g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const raw = m[0];
    if (m[1]) tokens.push({ kind: "tag", raw, name: m[1].toLowerCase(), closing: raw.startsWith("</") });
    else if (raw.startsWith("<!") || raw.startsWith("<!--")) tokens.push({ kind: "other", raw });
    else tokens.push({ kind: "text", raw });
  }
  return tokens;
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ent: string) => {
    const lower = ent.toLowerCase();
    if (lower.startsWith("#x")) return String.fromCodePoint(parseInt(lower.slice(2), 16));
    if (lower.startsWith("#")) return String.fromCodePoint(parseInt(lower.slice(1), 10));
    const named: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " " };
    return named[lower] ?? whole;
  });
}

function isInline(t: Token): boolean {
  return t.kind === "tag" && !BLOCK_TAGS.has(t.name);
}

function isTag(t: Token | undefined, name: string, closing?: boolean): boolean {
  return t?.kind === "tag" && t.name === name && (closing === undefined || t.closing === closing);
}

/**
 * Removes the leading to/cc/bcc block from an HTML body. The body is read as visible
 * "lines" separated by block tags and <br>; leading lines that are blank or directives
 * lose their text, inline tags and terminating <br>. Block tags are kept so the markup
 * stays balanced. Nothing changes unless a directive line is found first.
 */
export function stripDirectivesHtml(html: string): string {
  const tokens = tokenize(html);
  const remove = new Set<number>();
  let pendingBlank: number[] = [];
  let found = false;
  let i = 0;

  while (i < tokens.length) {
    // Skip structural tokens between lines (block tags, comments, raw-text elements).
    const t = tokens[i];
    if (t.kind === "other" || (t.kind === "tag" && !isInline(t) && t.name !== "br")) {
      if (t.kind === "tag" && !t.closing && RAW_TEXT_TAGS.has(t.name)) {
        while (i < tokens.length && !isTag(tokens[i], t.name, true)) i++;
      }
      i++;
      continue;
    }

    // Collect one visible line.
    const lineTokens: number[] = [];
    let text = "";
    while (i < tokens.length) {
      const cur = tokens[i];
      if (cur.kind === "text") text += cur.raw;
      else if (!isInline(cur)) break;
      lineTokens.push(i);
      i++;
    }
    const terminator = isTag(tokens[i], "br") ? i : -1;
    if (terminator !== -1) {
      lineTokens.push(terminator);
      i++;
    }

    const visible = decodeEntities(text).replace(/ /g, " ");
    if (visible.trim() === "") {
      if (found) lineTokens.forEach((n) => remove.add(n));
      else pendingBlank.push(...lineTokens);
      continue;
    }
    if (!DIRECTIVE_LINE.test(visible)) break;
    found = true;
    pendingBlank.forEach((n) => remove.add(n));
    pendingBlank = [];
    lineTokens.forEach((n) => remove.add(n));
  }

  if (!found) return html;
  return tokens.filter((_, n) => !remove.has(n)).map((t) => t.raw).join("");
}

/** Minimal HTML → text for recipient parsing when a mail has no text/plain part. */
export function htmlToText(html: string): string {
  const withBreaks = html
    .replace(/<(style|script|title)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(div|p|blockquote|li|tr|h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeEntities(withBreaks).replace(/ /g, " ").replace(/\n{3,}/g, "\n\n").trim();
}
