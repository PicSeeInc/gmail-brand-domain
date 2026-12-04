import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { htmlToText } from "./body";
import { errorMail } from "./notify";
import { createProvider } from "./providers";
import type { MailProvider, OutgoingMail } from "./providers/types";
import type { Recipients } from "./recipients";

export type PendingStatus = "pending" | "sending" | "sent" | "cancelled" | "failed";

export interface PendingRecord {
  id: string;
  status: PendingStatus;
  deadline: number;
  userEmail: string;
  /** Sender of failure notices: the identity the mail goes out as. */
  notifyAddress: string;
  notifyName?: string;
  fromAddress: string;
  subject: string;
  recipients: Recipients;
  inReplyTo?: string;
  error?: string;
  /** The countdown is paused while the user edits the recipients. */
  held?: boolean;
  /** Auto-send delay, used when the countdown restarts after an edit. */
  delayMs?: number;
}

const DEFAULT_DELAY_MS = 60_000;

export const payloadKey = (id: string) => `pending/${id}.json`;

let providerFactory: ((env: Env) => MailProvider) | null = null;

/** Test seam: override how the provider is built (null restores the default). */
export function setProviderFactory(f: ((env: Env) => MailProvider) | null): void {
  providerFactory = f;
}

export function getProvider(env: Env): MailProvider {
  return providerFactory ? providerFactory(env) : createProvider(env);
}

const RECORD_KEY = "record";

/** One pending outgoing mail: pending → sending → sent | failed, or pending → cancelled. */
export class PendingMail extends DurableObject<Env> {
  private async read(): Promise<PendingRecord | null> {
    return (await this.ctx.storage.get<PendingRecord>(RECORD_KEY)) ?? null;
  }

  private async write(record: PendingRecord): Promise<void> {
    await this.ctx.storage.put(RECORD_KEY, record);
  }

  /** Atomically moves a pending record to `next`; returns the record and whether it moved. */
  private transition(next: PendingStatus): Promise<{ record: PendingRecord | null; moved: boolean }> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const record = await this.read();
      if (!record || record.status !== "pending") return { record, moved: false };
      const updated = { ...record, status: next };
      await this.write(updated);
      return { record: updated, moved: true };
    });
  }

  /** Runs `change` on a pending record atomically; returns the (possibly unchanged) record. */
  private update(change: (record: PendingRecord) => Promise<PendingRecord | null>): Promise<PendingRecord> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const record = await this.read();
      if (!record) throw new Error("pending mail not found");
      if (record.status !== "pending") return record;
      const next = await change(record);
      if (!next) return record;
      await this.write(next);
      return next;
    });
  }

  private async restartCountdown(record: PendingRecord): Promise<PendingRecord> {
    const deadline = Date.now() + (record.delayMs ?? DEFAULT_DELAY_MS);
    await this.ctx.storage.setAlarm(deadline);
    return { ...record, held: false, deadline };
  }

  /** Pauses the countdown while the user edits; nothing is sent until saved, resumed or sent. */
  hold(): Promise<PendingRecord> {
    return this.update(async (record) => {
      if (record.held) return null;
      await this.ctx.storage.deleteAlarm();
      return { ...record, held: true };
    });
  }

  /** Restarts the full countdown after a hold without changes. */
  resume(): Promise<PendingRecord> {
    return this.update(async (record) => (record.held ? this.restartCountdown(record) : null));
  }

  /** Replaces the recipients (already validated) and restarts the full countdown. */
  updateRecipients(recipients: Recipients): Promise<PendingRecord> {
    return this.update(async (record) => {
      const object = await this.env.GBD_PENDING.get(payloadKey(record.id));
      if (!object) throw new Error("payload missing");
      const mail = (await object.json()) as OutgoingMail;
      mail.recipients = recipients;
      // Same rule as when composing: never let Bcc recipients be visible in the html part.
      if (mail.html && recipients.bcc.length) {
        const visible = htmlToText(mail.html).toLowerCase();
        if (recipients.bcc.some((a) => visible.includes(a))) {
          mail.text ??= htmlToText(mail.html);
          delete mail.html;
        }
      }
      await this.env.GBD_PENDING.put(payloadKey(record.id), JSON.stringify(mail));
      return this.restartCountdown({ ...record, recipients });
    });
  }

  async create(record: Omit<PendingRecord, "status">): Promise<void> {
    await this.write({ ...record, status: "pending" });
    await this.ctx.storage.setAlarm(record.deadline);
  }

  /**
   * Used on a separate instance named "seen:<Message-ID>": true the first time only, so a
   * redelivered message is not queued twice.
   */
  async claimOnce(): Promise<boolean> {
    return this.ctx.blockConcurrencyWhile(async () => {
      if (await this.ctx.storage.get("claimed")) return false;
      await this.ctx.storage.put("claimed", Date.now());
      return true;
    });
  }

  async getRecord(): Promise<PendingRecord | null> {
    return this.read();
  }

  async sendNow(): Promise<PendingRecord> {
    const { record, moved } = await this.transition("sending");
    if (!record) throw new Error("pending mail not found");
    if (!moved) return record;

    await this.ctx.storage.deleteAlarm();
    let final: PendingRecord;
    try {
      const object = await this.env.GBD_PENDING.get(payloadKey(record.id));
      if (!object) throw new Error("payload missing");
      const mail = (await object.json()) as OutgoingMail;
      await getProvider(this.env).send(mail);
      final = { ...record, status: "sent" };
    } catch (err) {
      final = { ...record, status: "failed", error: (err as Error).message };
      await this.notifyFailure(final);
    }
    await this.write(final);
    await this.env.GBD_PENDING.delete(payloadKey(record.id));
    return final;
  }

  async cancel(): Promise<PendingRecord> {
    const { record, moved } = await this.transition("cancelled");
    if (!record) throw new Error("pending mail not found");
    if (moved) {
      await this.ctx.storage.deleteAlarm();
      await this.env.GBD_PENDING.delete(payloadKey(record.id));
    }
    return record;
  }

  override async alarm(): Promise<void> {
    try {
      await this.sendNow();
    } catch (err) {
      console.error("PendingMail alarm failed", err);
    }
  }

  private async notifyFailure(record: PendingRecord): Promise<void> {
    try {
      await getProvider(this.env).send(
        errorMail({
          from: { email: record.notifyAddress, name: record.notifyName },
          userEmail: record.userEmail,
          subject: record.subject,
          reason: `Sending failed: ${record.error}`,
          inReplyTo: record.inReplyTo,
        }),
      );
    } catch (err) {
      console.error("PendingMail could not notify failure", err);
    }
  }
}
