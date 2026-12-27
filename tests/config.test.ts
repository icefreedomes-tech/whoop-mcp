/**
 * How the switches and secrets of the environment are read. A switch that is read wrong
 * opens a door or leaves one shut without any other sign.
 */

import { describe, expect, it } from "vitest";
import {
  parseConnector,
  parseResourcesDisabled,
  parseTrustProxy,
  shortSecrets,
} from "../src/config.js";

const CONNECTOR = {
  MCP_CONNECTOR_PASSWORD: "a-long-test-password",
  PUBLIC_URL: "https://whoop.example",
  ALLOWED_REDIRECT_URIS: "https://claude.ai/cb",
};

type Read = (env: NodeJS.ProcessEnv) => boolean | undefined;

/** Every switch, how it is read, and what it is when nobody sets it. */
const SWITCHES: Array<[string, Read, boolean]> = [
  ["MCP_TRUST_PROXY", parseTrustProxy, false],
  ["WHOOP_MCP_DISABLE_RESOURCES", parseResourcesDisabled, false],
  ["MCP_DYNAMIC_CLIENTS", (env) => parseConnector({ ...CONNECTOR, ...env })?.dynamicClients, true],
  ["MCP_DEVICE_AUTH", (env) => parseConnector({ ...CONNECTOR, ...env })?.deviceAuth, true],
];

describe.each(SWITCHES)("the switch %s", (name, read, byDefault) => {
  it("keeps its default while it is not set or empty", () => {
    expect(read({})).toBe(byDefault);
    expect(read({ [name]: "" })).toBe(byDefault);
    expect(read({ [name]: "  " })).toBe(byDefault);
  });

  it.each(["1", "true", "True", " true "])("is on for %j", (word) => {
    expect(read({ [name]: word })).toBe(true);
  });

  it.each(["0", "false", "False", "false "])("is off for %j", (word) => {
    expect(read({ [name]: word })).toBe(false);
  });

  it.each(["off", "no", "yes", "2", "flase"])("refuses %j instead of guessing", (word) => {
    expect(() => read({ [name]: word })).toThrow(`Invalid ${name}: "${word}". Must be 1 or 0.`);
  });
});

describe("a short secret", () => {
  const long = "x".repeat(32);

  it("is named, and nothing of it is told", () => {
    expect(shortSecrets({ MCP_AUTH_TOKEN: "x", MCP_JWT_SECRET: "y".repeat(31) })).toEqual([
      "MCP_AUTH_TOKEN",
      "MCP_JWT_SECRET",
    ]);
    expect(shortSecrets({ MCP_AUTH_TOKEN: long, MCP_JWT_SECRET: "y" })).toEqual(["MCP_JWT_SECRET"]);
  });

  it("is none that is not set or long enough", () => {
    expect(shortSecrets({ MCP_AUTH_TOKEN: long })).toEqual([]);
    expect(shortSecrets({ MCP_AUTH_TOKEN: long, MCP_JWT_SECRET: long })).toEqual([]);
  });
});
