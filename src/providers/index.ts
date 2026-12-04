import type { Env } from "../env";
import { SendGridProvider } from "./sendgrid";
import type { MailProvider } from "./types";

export function createProvider(env: Env): MailProvider {
  return new SendGridProvider(env.SENDGRID_API_KEY);
}
