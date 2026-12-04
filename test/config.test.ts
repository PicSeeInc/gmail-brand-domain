import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import example from "../config.example.yaml?raw";
import singleDomain from "./fixtures/config.single-domain.yaml?raw";
import splitBridge from "./fixtures/config.split-bridge.yaml?raw";
import { ConfigError, findDomain, loadConfig, ownAddresses, parseConfig } from "../src/config";

const minimal = `
domain: brand.example
confirmBaseUrl: https://gbd.brand.example/
users:
  - email: Alice@Gmail.example
    identities: [Service]
`;

describe("parseConfig (multi-domain format)", () => {
  const cfg = parseConfig(example);

  it("reads shared settings", () => {
    expect(cfg.confirmBaseUrl).toBe("https://gbd.brand.example");
    expect(cfg.delaySeconds).toBe(60);
  });

  it("reads every domain with per-domain defaults", () => {
    expect(cfg.domains.map((d) => d.domain)).toEqual(["brand.example", "example.com"]);
    expect(cfg.domains[0].users[0].identities[1]).toEqual({ name: "gina", displayName: "Gina from Brand" });
    expect(cfg.domains[1]).toEqual({
      domain: "example.com",
      bridgeDomain: "example.com",
      bridge: "gbd",
      users: [{ email: "alice@gmail.example", identities: [{ name: "hello" }] }],
    });
  });

  it("rejects a domain listed twice", () => {
    const dup = example.replace("  - domain: example.com", "  - domain: Brand.example");
    expect(() => parseConfig(dup)).toThrow(ConfigError);
  });

  it("rejects a domain without users", () => {
    const empty = `confirmBaseUrl: https://x.y\ndomains:\n  - domain: a.com\n    users: []\n`;
    expect(() => parseConfig(empty)).toThrow(ConfigError);
  });

  it("rejects a config that mixes domains with old top-level domain/users", () => {
    expect(() => parseConfig(example + "domain: brand.example\n")).toThrow(/domains/);
    expect(() => parseConfig(example + "users:\n  - email: a@gmail.example\n    identities: [x]\n")).toThrow(ConfigError);
  });

  it("rejects a config without confirmBaseUrl", () => {
    expect(() => parseConfig(example.replace(/^confirmBaseUrl:.*$/m, ""))).toThrow(ConfigError);
  });
});

describe("parseConfig (single-domain format)", () => {
  it("normalizes the old format into one domain", () => {
    const cfg = parseConfig(singleDomain);
    expect(cfg.confirmBaseUrl).toBe("https://gbd.brand.example");
    expect(cfg.domains).toHaveLength(1);
    expect(cfg.domains[0].domain).toBe("brand.example");
    expect(cfg.domains[0].bridge).toBe("gbd");
    expect(cfg.domains[0]).not.toHaveProperty("notifyFrom"); // legacy key is accepted and ignored
    expect(cfg.domains[0].users[1]).toEqual({ email: "dave@gmail.example", identities: [{ name: "ray" }] });
  });

  it("applies defaults and normalizes case", () => {
    const cfg = parseConfig(minimal);
    expect(cfg.delaySeconds).toBe(60);
    expect(cfg.domains[0].bridge).toBe("gbd");
    expect(cfg.domains[0].users[0].email).toBe("alice@gmail.example");
    expect(cfg.domains[0].users[0].identities[0].name).toBe("service");
  });

  it("rejects a config without domain", () => {
    expect(() => parseConfig(minimal.replace("domain: brand.example", ""))).toThrow(ConfigError);
  });

  it("rejects a user with no identities", () => {
    expect(() => parseConfig(minimal.replace("[Service]", "[]"))).toThrow(ConfigError);
  });

  it("rejects invalid YAML", () => {
    expect(() => parseConfig("domain: [unclosed")).toThrow(ConfigError);
  });
});

describe("bridgeDomain", () => {
  it("defaults to the sending domain", () => {
    expect(parseConfig(example).domains[0].bridgeDomain).toBe("brand.example");
  });

  it("can receive on a different domain than it sends from", () => {
    const cfg = parseConfig(splitBridge);
    expect(cfg.domains[0]).toMatchObject({ domain: "brand.example", bridgeDomain: "relay.example" });
    expect(findDomain(cfg, "gbd+service@Relay.example")?.domain).toBe("brand.example");
    expect(findDomain(cfg, "gbd@brand.example")).toBeUndefined();
  });

  it("rejects two domains that share a bridge domain", () => {
    const clash = example.replace("  - domain: example.com", "  - domain: example.com\n    bridgeDomain: brand.example");
    expect(() => parseConfig(clash)).toThrow(/bridge/);
  });
});

describe("findDomain / ownAddresses", () => {
  const cfg = parseConfig(example);

  it("finds the domain of an address case-insensitively", () => {
    expect(findDomain(cfg, "GBD+x@Example.com")?.domain).toBe("example.com");
  });

  it("returns undefined for an unknown domain", () => {
    expect(findDomain(cfg, "gbd@nowhere.example")).toBeUndefined();
  });

  it("lists the user's Gmail and every identity they have on any domain", () => {
    expect(ownAddresses(cfg, "alice@gmail.example").sort()).toEqual(
      ["gina@brand.example", "hello@example.com", "alice@gmail.example", "service@brand.example"].sort(),
    );
    expect(ownAddresses(cfg, "dave@gmail.example").sort()).toEqual(["dave@gmail.example", "ray@brand.example"]);
  });
});

describe("loadConfig", () => {
  it("reads config.yaml from KV", async () => {
    await env.GBD_CONFIG.put("config.yaml", example);
    expect((await loadConfig(env.GBD_CONFIG)).domains).toHaveLength(2);
  });

  it("throws ConfigError when config.yaml is missing", async () => {
    await env.GBD_CONFIG.delete("config.yaml");
    await expect(loadConfig(env.GBD_CONFIG)).rejects.toThrow(ConfigError);
  });
});

describe("parseConfig timeZone", () => {
  const yaml = (extra: string) => `confirmBaseUrl: https://x.example\n${extra}domains:\n  - domain: example.com\n    users:\n      - email: a@gmail.example\n        identities: [hello]\n`;

  it("defaults to UTC", () => {
    expect(parseConfig(yaml("")).timeZone).toBe("UTC");
  });

  it("accepts an IANA time zone", () => {
    expect(parseConfig(yaml("timeZone: Asia/Taipei\n")).timeZone).toBe("Asia/Taipei");
  });

  it("rejects an unknown time zone", () => {
    expect(() => parseConfig(yaml("timeZone: Mars/Base\n"))).toThrow(/timeZone/);
  });
});
