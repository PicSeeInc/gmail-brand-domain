import type { Identity, UserConfig } from "./config";

/** Picks the sending identity from the bridge address's subaddress (gbd+<identity>@…). */
export function resolveIdentity(user: UserConfig, envelopeTo: string): Identity {
  const local = envelopeTo.slice(0, envelopeTo.lastIndexOf("@")).toLowerCase();
  const plus = local.indexOf("+");
  const tag = plus === -1 ? "" : local.slice(plus + 1);
  return user.identities.find((i) => i.name === tag) ?? user.identities[0];
}
