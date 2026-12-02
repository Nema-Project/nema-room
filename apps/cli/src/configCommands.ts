import { configTerminalError, configValueTerminalError, loadConfig, proxyEnvMode, saveConfig, type NemaConfig } from "./config.js";
import { isSecretAclError, secretTerminalError } from "./secrets/terminalError.js";
import type { Out } from "./direct/authCommands.js";

// `nema config get|set` over ~/.nema/config.json. Only these keys exist; values are validated before anything is written.

export const CONFIG_KEYS = ["adapter", "model", "reasoningEffort", "authMode", "byokBaseUrl", "proxyEnv"] as const;
type ConfigKey = (typeof CONFIG_KEYS)[number];

const ENUMS: Partial<Record<ConfigKey, readonly string[]>> = {
  proxyEnv: ["off", "forward"],
  adapter: ["codex-direct", "claude-code", "opencode"],
  reasoningEffort: ["low", "medium", "high"],
  authMode: ["siwc", "compat", "byok"],
};

const isKey = (k: string): k is ConfigKey => (CONFIG_KEYS as readonly string[]).includes(k);
const unknownKey = (k: string) => `Unknown config key ${JSON.stringify(k)}; available: ${CONFIG_KEYS.join(", ")}`;

export function configGet(o: { nemaHome: string; out: Out; key?: string }): number {
  if (o.key !== undefined && !isKey(o.key)) {
    o.out.error(unknownKey(o.key));
    return 1;
  }
  let config: NemaConfig;
  try {
    config = loadConfig(o.nemaHome);
  } catch (e) {
    o.out.error(configTerminalError(e));
    return 1;
  }
  if (o.key !== undefined) {
    o.out.log(String(o.key === "proxyEnv" ? proxyEnvMode(config) : config[o.key as ConfigKey] ?? ""));
    return 0;
  }
  for (const k of CONFIG_KEYS) o.out.log(`${k}=${k === "proxyEnv" ? proxyEnvMode(config) : config[k] ?? ""}`);
  return 0;
}

export function configSet(o: { nemaHome: string; out: Out; key: string; value: string }): number {
  if (!isKey(o.key)) {
    o.out.error(unknownKey(o.key));
    return 1;
  }
  if (o.key === "adapter" && (o.value === "codex-cli" || o.value === "codex")) {
    o.out.error("The codex-cli adapter has been removed; this project no longer starts the Codex CLI. Keep adapter=codex-direct and use nema config set authMode compat to read the existing Codex login.");
    return 1;
  }
  const allowed = ENUMS[o.key];
  if (allowed && !allowed.includes(o.value)) {
    o.out.error(`${o.key} must be ${allowed.join(" | ")} (got ${JSON.stringify(o.value)})`);
    return 1;
  }
  if (o.key === "model" && o.value.trim() === "") {
    o.out.error("model cannot be empty");
    return 1;
  }
  try {
    loadConfig(o.nemaHome);
  } catch (e) {
    o.out.error(configTerminalError(e));
    return 1;
  }
  try {
    saveConfig(o.nemaHome, { [o.key]: o.key === "proxyEnv" && o.value === "off" ? undefined : o.value } as Partial<NemaConfig>);
  } catch (e) {
    o.out.error(`Cannot save config: ${isSecretAclError(e) ? secretTerminalError(e) : configValueTerminalError(e)}`);
    return 1;
  }
  o.out.log(`Set ${o.key}=${o.value}`);
  return 0;
}
