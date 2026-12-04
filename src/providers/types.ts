import type { Recipients } from "../recipients";

export interface Address {
  email: string;
  name?: string;
}

export interface OutgoingAttachment {
  filename: string;
  mimeType: string;
  contentBase64: string;
  disposition: "attachment" | "inline";
  contentId?: string;
}

/** Provider-neutral outgoing mail. Adapters translate this into their own API. */
export interface OutgoingMail {
  from: Address;
  recipients: Recipients;
  subject: string;
  text?: string;
  html?: string;
  attachments: OutgoingAttachment[];
  headers: Record<string, string>;
}

export interface MailProvider {
  /** Sends the mail or throws ProviderError. */
  send(mail: OutgoingMail): Promise<void>;
}

export class ProviderError extends Error {
  override name = "ProviderError";
  constructor(message: string, public status?: number) {
    super(message);
  }
}
