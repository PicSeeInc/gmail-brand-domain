import { describe, expect, it } from "vitest";
import example from "../config.example.yaml?raw";
import { parseConfig } from "../src/config";
import { resolveIdentity } from "../src/identity";

const user = parseConfig(example).domains[0].users[0];

describe("resolveIdentity", () => {
  it("uses the subaddress when it is one of the user's identities", () => {
    expect(resolveIdentity(user, "gbd+gina@brand.example")).toEqual({ name: "gina", displayName: "Gina from Brand" });
  });

  it("matches the subaddress case-insensitively", () => {
    expect(resolveIdentity(user, "GBD+Gina@brand.example").name).toBe("gina");
  });

  it("falls back to the first identity for an unknown subaddress", () => {
    expect(resolveIdentity(user, "gbd+ray@brand.example").name).toBe("service");
  });

  it("falls back to the first identity without a subaddress", () => {
    expect(resolveIdentity(user, "gbd@brand.example").name).toBe("service");
  });
});
