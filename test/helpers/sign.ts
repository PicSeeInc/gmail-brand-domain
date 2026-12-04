// Test-only DKIM signer (relaxed/relaxed, rsa-sha256). The verifier itself is checked
// against fixtures signed by mailauth in dkim.test.ts; this helper just produces signed
// messages for pipeline tests.
import type { DkimKeyResolver } from "../../src/dkim";

const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

export interface TestSigner {
  sign(message: string, opts?: { domain?: string; headers?: string[] }): Promise<string>;
  resolver: DkimKeyResolver;
}

export async function createTestSigner(): Promise<TestSigner> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const spki = (await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer;
  const record = `v=DKIM1; k=rsa; p=${b64(spki)}`;

  async function sign(message: string, opts: { domain?: string; headers?: string[] } = {}): Promise<string> {
    const domain = opts.domain ?? "gmail.example";
    const names = opts.headers ?? ["from", "to", "cc", "subject", "message-id", "in-reply-to", "references"];
    const text = message.replace(/\r?\n/g, "\r\n");
    const sep = text.indexOf("\r\n\r\n");
    const head = text.slice(0, sep);
    const body = text.slice(sep + 4);
    const fields: { name: string; raw: string }[] = [];
    for (const line of head.split("\r\n")) {
      if (/^[ \t]/.test(line)) fields[fields.length - 1].raw += "\r\n" + line;
      else fields.push({ name: line.slice(0, line.indexOf(":")).toLowerCase(), raw: line });
    }
    const relaxed = (raw: string) => {
      const i = raw.indexOf(":");
      return raw.slice(0, i).trim().toLowerCase() + ":" + raw.slice(i + 1).replace(/\r\n/g, "").replace(/[ \t]+/g, " ").trim();
    };
    let cbody = body.split("\r\n").map((l) => l.replace(/[ \t]+/g, " ").replace(/ $/, "")).join("\r\n").replace(/(\r\n)*$/, "");
    if (cbody) cbody += "\r\n";
    const bh = b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(cbody)));
    const present = names.filter((n) => fields.some((f) => f.name === n));
    const sigNoB = `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=${domain}; s=t; h=${present.join(":")}; bh=${bh}; b=`;
    let data = "";
    for (const n of present) data += relaxed([...fields].reverse().find((f) => f.name === n)!.raw) + "\r\n";
    data += relaxed(sigNoB);
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(data));
    return `${sigNoB}${b64(sig)}\r\n${text}`;
  }

  return { sign, resolver: async (selector, domain) => (selector === "t" ? record : null) };
}
