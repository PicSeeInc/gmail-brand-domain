import type { PendingMail } from "./pending";

export interface Env {
  GBD_CONFIG: KVNamespace;
  GBD_PENDING: R2Bucket;
  PENDING_MAIL: DurableObjectNamespace<PendingMail>;
  SENDGRID_API_KEY: string;
}
