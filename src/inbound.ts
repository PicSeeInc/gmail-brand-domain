import PostalMime, { type Address } from "postal-mime";
import { addressedToBridge, authorize, untrustedHeaders } from "./auth";
import { htmlToText } from "./body";
import { composeOutgoing } from "./compose";
import { findDomain, loadConfig, ownAddresses, type GbdConfig } from "./config";
import { dohKeyResolver, verifyDkim, type DkimKeyResolver } from "./dkim";
import type { Env } from "./env";
import { resolveIdentity } from "./identity";
import { confirmationMail, errorMail, type NoticeSender } from "./notify";
import { getProvider, payloadKey } from "./pending";
import type { MailProvider } from "./providers/types";
import { resolveRecipients } from "./recipients";

/** Larger messages are refused before parsing to stay well inside Worker memory. */
export const MAX_RAW_SIZE = 20 * 1024 * 1024;

export type InboundOutcome =
  | { kind: "ignored"; reason: string }
  | { kind: "rejected"; reason: string }
  | { kind: "queued"; id: string };

export interface InboundInput {
  raw: ArrayBuffer | string;
  envelopeFrom: string;
  envelopeTo: string;
  rawSize?: number;
}

export interface InboundDeps {
  provider?: MailProvider;
  now?: () => number;
  newId?: () => string;
  resolveDkimKey?: DkimKeyResolver;
}

export function newPendingId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function flatten(list: Address[] | undefined): string[] {
  return (list ?? []).flatMap((a) => (a.group ? a.group.map((m) => m.address) : [a.address])).filter(Boolean) as string[];
}

export async function handleInbound(input: InboundInput, env: Env, deps: InboundDeps = {}): Promise<InboundOutcome> {
  const provider = deps.provider ?? getProvider(env);
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? newPendingId;

  let cfg: GbdConfig;
  try {
    cfg = await loadConfig(env.GBD_CONFIG);
  } catch (err) {
    return { kind: "ignored", reason: `cannot load config: ${(err as Error).message}` };
  }

  // The bridge address the mail was sent to decides the sending domain.
  const dom = findDomain(cfg, input.envelopeTo);
  if (!dom) return { kind: "ignored", reason: `unconfigured domain ${input.envelopeTo}` };
  // Notices come from the identity the mail would go out as, so no extra sender address is needed.
  const noticeFrom = (user: (typeof dom.users)[number]): NoticeSender => {
    const identity = resolveIdentity(user, input.envelopeTo);
    const email = `${identity.name}@${dom.domain}`;
    return identity.displayName ? { email, name: identity.displayName } : { email };
  };

  // Cheap check first: mail from anyone not on the list is dropped before parsing or DNS lookups.
  const listed = dom.users.find((u) => u.email === input.envelopeFrom.trim().toLowerCase());
  if (!listed) return { kind: "ignored", reason: `unauthorized sender ${input.envelopeFrom}` };

  if ((input.rawSize ?? 0) > MAX_RAW_SIZE) {
    const user = listed;
    // Not authenticated yet, so a forged sender could trigger this notice: send at most one an hour.
    const bucket = Math.floor(now() / 3_600_000);
    if (!(await env.PENDING_MAIL.getByName(`oversize:${user.email}:${bucket}`).claimOnce())) {
      return { kind: "ignored", reason: "oversized message (notice already sent this hour)" };
    }
    const reason = `The mail is larger than ${MAX_RAW_SIZE / 1024 / 1024} MB. Share large attachments as a cloud link instead.`;
    await provider.send(errorMail({ from: noticeFrom(user), userEmail: user.email, subject: "(large mail)", reason })).catch((err) => console.error(err));
    return { kind: "rejected", reason };
  }

  let parsed: Awaited<ReturnType<typeof PostalMime.parse>>;
  let dkim: Awaited<ReturnType<typeof verifyDkim>>;
  try {
    [parsed, dkim] = await Promise.all([
      PostalMime.parse(input.raw),
      verifyDkim(input.raw, deps.resolveDkimKey ?? dohKeyResolver, now()),
    ]);
  } catch (err) {
    return { kind: "ignored", reason: `cannot parse: ${(err as Error).message}` };
  }

  const auth = authorize(dom, {
    envelopeFrom: input.envelopeFrom,
    headerFrom: parsed.from?.address,
    fromHeaderCount: parsed.headers.filter((h) => h.key === "from").length,
    dkim,
  });
  if (!auth) return { kind: "ignored", reason: `unauthorized sender ${input.envelopeFrom}` };
  const { user, signature } = auth;

  const problem = untrustedHeaders(
    parsed.headers.map((h) => h.key),
    signature,
  );
  if (problem) return { kind: "ignored", reason: `untrusted headers: ${problem}` };
  const from = noticeFrom(user);

  if (!(await env.PENDING_MAIL.getByName(`seen:${parsed.messageId}`).claimOnce())) {
    return { kind: "ignored", reason: `duplicate delivery of ${parsed.messageId}` };
  }

  const subject = parsed.subject ?? "";
  const reject = async (reason: string): Promise<InboundOutcome> => {
    try {
      await provider.send(errorMail({ from, userEmail: user.email, subject, reason, inReplyTo: parsed.messageId }));
    } catch (err) {
      console.error("could not send error mail", err);
    }
    return { kind: "rejected", reason };
  };

  const headerCount = (key: string) => parsed.headers.filter((h) => h.key === key).length;
  const addresses = { to: flatten(parsed.to), cc: flatten(parsed.cc), toCount: headerCount("to"), ccCount: headerCount("cc") };
  if (!addressedToBridge(dom, input.envelopeTo, addresses, signature)) {
    return reject(`Put ${dom.bridge}@${dom.bridgeDomain} (or ${dom.bridge}+identity@${dom.bridgeDomain}) in To or Cc, not Bcc, and use only one To and one Cc field.`);
  }

  try {
    const identity = resolveIdentity(user, input.envelopeTo);
    const bodyText = parsed.text ?? (parsed.html ? htmlToText(parsed.html) : "");
    const result = resolveRecipients(bodyText, cfg, ownAddresses(cfg, user.email));
    if (!result.ok) return await reject(result.reason);

    const outgoing = composeOutgoing(parsed, identity, dom, result.recipients, { asReply: result.source === "forward" });
    const id = newId();
    const deadline = now() + cfg.delaySeconds * 1000;
    await env.GBD_PENDING.put(payloadKey(id), JSON.stringify(outgoing));
    const pending = env.PENDING_MAIL.getByName(id);
    await pending.create({
      id,
      deadline,
      userEmail: user.email,
      notifyAddress: from.email,
      ...(from.name ? { notifyName: from.name } : {}),
      fromAddress: outgoing.from.email,
      recipients: result.recipients,
      subject: outgoing.subject,
      inReplyTo: parsed.messageId,
      delayMs: cfg.delaySeconds * 1000,
    });
    try {
      await provider.send(
        confirmationMail({
          from,
          delaySeconds: cfg.delaySeconds,
          timeZone: cfg.timeZone,
          userEmail: user.email,
          fromAddress: outgoing.from.email,
          recipients: result.recipients,
          subject,
          mailSubject: outgoing.subject,
          confirmUrl: `${cfg.confirmBaseUrl}/c/${id}`,
          deadline,
          inReplyTo: parsed.messageId,
        }),
      );
    } catch (err) {
      // Without the confirmation the user cannot cancel, so never let it auto-send.
      await pending.cancel();
      throw err;
    }
    return { kind: "queued", id };
  } catch (err) {
    return reject(`Something went wrong while processing the mail: ${(err as Error).message}`);
  }
}
