import { parse } from "yaml";

export interface Identity {
  name: string;
  displayName?: string;
}

export interface UserConfig {
  email: string;
  identities: Identity[];
}

export interface DomainConfig {
  /** Domain mail is sent from (identities, notify address). */
  domain: string;
  /** Domain the bridge mailbox receives on; defaults to `domain`. */
  bridgeDomain: string;
  bridge: string;
  users: UserConfig[];
}

export interface GbdConfig {
  confirmBaseUrl: string;
  delaySeconds: number;
  /** IANA time zone used to show times in notification mails. */
  timeZone: string;
  domains: DomainConfig[];
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

const CONFIG_KEY = "config.yaml";

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ConfigError(`config: "${field}" is required`);
  }
  return value.trim();
}

function parseIdentity(raw: unknown, userEmail: string): Identity {
  if (typeof raw === "string" && raw.trim() !== "") {
    return { name: raw.trim().toLowerCase() };
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const identity: Identity = { name: requireString(obj.name, `users[${userEmail}].identities[].name`).toLowerCase() };
    if (typeof obj.displayName === "string" && obj.displayName.trim() !== "") {
      identity.displayName = obj.displayName.trim();
    }
    return identity;
  }
  throw new ConfigError(`config: invalid identity for ${userEmail}`);
}

function parseUser(raw: unknown, index: number): UserConfig {
  if (!raw || typeof raw !== "object") {
    throw new ConfigError(`config: users[${index}] must be an object`);
  }
  const obj = raw as Record<string, unknown>;
  const email = requireString(obj.email, `users[${index}].email`).toLowerCase();
  if (!Array.isArray(obj.identities) || obj.identities.length === 0) {
    throw new ConfigError(`config: users[${index}] (${email}) needs at least one identity`);
  }
  return { email, identities: obj.identities.map((i) => parseIdentity(i, email)) };
}

function parseDomain(raw: unknown, label: string): DomainConfig {
  if (!raw || typeof raw !== "object") {
    throw new ConfigError(`config: ${label} must be an object`);
  }
  const obj = raw as Record<string, unknown>;
  const domain = requireString(obj.domain, `${label}.domain`).toLowerCase();
  if (!Array.isArray(obj.users) || obj.users.length === 0) {
    throw new ConfigError(`config: ${domain} must list at least one user`);
  }
  return {
    domain,
    bridgeDomain: (obj.bridgeDomain === undefined ? domain : requireString(obj.bridgeDomain, `${domain}.bridgeDomain`)).toLowerCase(),
    bridge: (obj.bridge === undefined ? "gbd" : requireString(obj.bridge, `${domain}.bridge`)).toLowerCase(),
    users: obj.users.map(parseUser),
  };
}

/**
 * Parses the YAML config. Accepts the multi-domain format (`domains: [...]`) and the
 * original single-domain format (top-level `domain`, `bridge`, `users`). The retired
 * `notifyFrom` key is accepted and ignored: notices now come from the sending identity.
 */
export function parseConfig(yamlText: string): GbdConfig {
  let doc: unknown;
  try {
    doc = parse(yamlText);
  } catch (err) {
    throw new ConfigError(`config: invalid YAML: ${(err as Error).message}`);
  }
  if (!doc || typeof doc !== "object") {
    throw new ConfigError("config: expected a YAML mapping");
  }
  const obj = doc as Record<string, unknown>;
  const delay = obj.delaySeconds ?? 60;
  if (typeof delay !== "number" || !Number.isFinite(delay) || delay < 0) {
    throw new ConfigError('config: "delaySeconds" must be a non-negative number');
  }

  const timeZone = obj.timeZone === undefined ? "UTC" : requireString(obj.timeZone, "timeZone");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new ConfigError(`config: unknown timeZone "${timeZone}"`);
  }

  let domains: DomainConfig[];
  if (obj.domains !== undefined) {
    // A half-migrated config would silently stop serving the old domain; refuse it.
    const leftovers = ["domain", "bridgeDomain", "users", "bridge", "notifyFrom"].filter((k) => obj[k] !== undefined);
    if (leftovers.length) {
      throw new ConfigError(`config: move top-level ${leftovers.join(", ")} into "domains" (both formats were mixed)`);
    }
    if (!Array.isArray(obj.domains) || obj.domains.length === 0) {
      throw new ConfigError('config: "domains" must list at least one domain');
    }
    domains = obj.domains.map((d, i) => parseDomain(d, `domains[${i}]`));
  } else {
    domains = [parseDomain(obj, "config")];
  }
  const seen = new Set<string>();
  const bridges = new Set<string>();
  for (const d of domains) {
    if (seen.has(d.domain)) throw new ConfigError(`config: domain ${d.domain} is listed twice`);
    if (bridges.has(d.bridgeDomain)) throw new ConfigError(`config: bridge domain ${d.bridgeDomain} is used by two domains`);
    seen.add(d.domain);
    bridges.add(d.bridgeDomain);
  }

  return {
    confirmBaseUrl: requireString(obj.confirmBaseUrl, "confirmBaseUrl").replace(/\/+$/, ""),
    delaySeconds: delay,
    timeZone,
    domains,
  };
}

/** The configured domain whose bridge receives on this address's domain (e.g. the address a mail was delivered to). */
export function findDomain(cfg: GbdConfig, address: string): DomainConfig | undefined {
  const domain = address.slice(address.lastIndexOf("@") + 1).trim().toLowerCase();
  return cfg.domains.find((d) => d.bridgeDomain === domain);
}

/** The user's Gmail address and every address they may send as, on any domain. Never a recipient. */
export function ownAddresses(cfg: GbdConfig, userEmail: string): string[] {
  const email = userEmail.trim().toLowerCase();
  const own = new Set([email]);
  for (const d of cfg.domains) {
    for (const u of d.users) {
      if (u.email === email) for (const i of u.identities) own.add(`${i.name}@${d.domain}`);
    }
  }
  return [...own];
}

export async function loadConfig(kv: KVNamespace): Promise<GbdConfig> {
  const text = await kv.get(CONFIG_KEY);
  if (text === null) {
    throw new ConfigError(`config: KV key "${CONFIG_KEY}" not found`);
  }
  return parseConfig(text);
}
