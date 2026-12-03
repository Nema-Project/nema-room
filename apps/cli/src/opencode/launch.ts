import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProxyEnvMode } from "../config.js";
import { windowsRuntimeEnv, withElectronNode } from "../platform.js";

/**
 * The Room MCP server OpenCode starts, and the permissions that keep a task to it.
 *
 * OpenCode's own `execute` sandbox is the one way to call an MCP tool: the server's tools appear as
 * `tools.room.*` inside it. So `execute` is allowed, and every MCP action (`<server>_<tool>`) is allowed;
 * everything else — shell, edit, webfetch, other MCP servers — is denied. Skills and `read` start denied
 * too: `scopeOpencodeConfig` adds an allow per copied Skill once the task's snapshot is known, so a Skill
 * OpenCode discovers on its own (the user's global ones, an ancestor folder's) is never available to a task.
 */
export const OPENCODE_ROOM_PERMISSIONS = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "execute", resource: "*", effect: "allow" },
  { action: "room_*", resource: "*", effect: "allow" },
] as const;

export type OpencodePermissionRule = { action: string; resource: string; effect: "allow" | "deny" };

/**
 * Narrows a prepared task config to the Skills the task actually copied: one `skill` allow per copied
 * Skill (under both its folder name and its own name — OpenCode's id for a Skill is one of the two) and a
 * `read` allow for that folder only, in relative and absolute form. With no copied Skills the config keeps
 * no Skill or read allow at all. The rest of the prepared config is left untouched.
 */
export function scopeOpencodeConfig(configPath: string, workDir: string, allowed: readonly { folder: string; name?: string }[]): void {
  const config = JSON.parse(readFileSync(configPath, "utf8")) as { permissions?: unknown };
  const rules: OpencodePermissionRule[] = [
    { action: "*", resource: "*", effect: "deny" },
    { action: "execute", resource: "*", effect: "allow" },
  ];
  for (const skill of allowed) {
    rules.push({ action: "skill", resource: skill.folder, effect: "allow" });
    if (skill.name !== undefined && skill.name !== skill.folder) rules.push({ action: "skill", resource: skill.name, effect: "allow" });
    rules.push({ action: "read", resource: `skills/${skill.folder}/*`, effect: "allow" });
    rules.push({ action: "read", resource: `${workDir}/skills/${skill.folder}/*`, effect: "allow" });
  }
  rules.push({ action: "room_*", resource: "*", effect: "allow" });
  config.permissions = rules;
  writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
}

/** The proxy variables a forwarded run passes through, the same eight the Claude Code launch uses. */
export const OPENCODE_PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"] as const;

export type OpencodeLaunch = {
  proxyEnv: ProxyEnvMode;
  args: string[];
  env: NodeJS.ProcessEnv;
  runDir: string;
  workDir: string;
  configPath: string;
  /** The Room MCP server the config starts, exposed so the adapter can pre-flight it before the run. */
  mcp: { command: string[]; env: NodeJS.ProcessEnv };
};

export type OpencodeConfig = {
  $schema: string;
  permissions: typeof OPENCODE_ROOM_PERMISSIONS;
  skills: string[];
  mcp: {
    servers: {
      room: {
        type: "local";
        command: string[];
        environment: NodeJS.ProcessEnv;
      };
    };
  };
};

/**
 * Prepares one task's run directory: `work/opencode.json` (Room MCP + permissions + Skill folder) and an
 * environment that keeps the user's own OpenCode data — their sign-in lives there, and Nema never copies it.
 */
export function prepareOpencodeLaunch(o: {
  nemaHome: string;
  taskId: string;
  hubUrl: string;
  runToken: string;
  model?: string;
  cliEntry: string;
  execPath: string;
  parentEnv: NodeJS.ProcessEnv;
  proxyEnv?: ProxyEnvMode;
}): OpencodeLaunch {
  if (!/^[A-Za-z0-9_-]+$/.test(o.taskId)) throw new Error("unsafe task id");
  const runDir = path.join(o.nemaHome, "run", o.taskId);
  const workDir = path.join(runDir, "work");
  const configPath = path.join(workDir, "opencode.json");

  rmSync(runDir, { recursive: true, force: true });
  mkdirSync(path.join(workDir, "skills"), { recursive: true, mode: 0o700 });

  const roomServer = {
    type: "local" as const,
    command: [o.execPath, o.cliEntry, "mcp"],
    environment: withElectronNode({ NEMA_HUB_URL: o.hubUrl, NEMA_RUN_TOKEN: o.runToken }),
  };
  const config: OpencodeConfig = {
    $schema: "https://opencode.ai/config.json",
    permissions: OPENCODE_ROOM_PERMISSIONS,
    skills: ["./skills"],
    mcp: { servers: { room: roomServer } },
  };
  writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });

  const env: NodeJS.ProcessEnv = windowsRuntimeEnv(o.parentEnv);
  for (const key of ["PATH", "LANG", "LC_ALL", "TERM", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "OPENCODE_DB"] as const) {
    if (o.parentEnv[key] !== undefined) env[key] = o.parentEnv[key];
  }
  const proxyEnv = o.proxyEnv ?? "off";
  if (proxyEnv === "forward") {
    for (const [key, value] of Object.entries(o.parentEnv)) {
      const name = process.platform === "win32" ? key.toUpperCase() : key;
      if (value !== undefined && (OPENCODE_PROXY_ENV_KEYS as readonly string[]).includes(name)) env[key] = value;
    }
  }
  env.TMPDIR = tmpdir();

  const args = ["run", "--format", "json", "--archived", "--standalone"];
  if (o.model !== undefined) args.push("--model", o.model);

  return { args, env, runDir, workDir, configPath, proxyEnv, mcp: { command: roomServer.command, env: roomServer.environment } };
}

/** Adds one `--file` per attachment, in the order the task listed them. */
export function withAttachmentArgs(args: readonly string[], files: readonly string[]): string[] {
  const out = [...args];
  for (const file of files) out.push("--file", file);
  return out;
}
