import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProxyEnvMode } from "../config.js";
import { windowsRuntimeEnv, withElectronNode } from "../platform.js";

/**
 * The Room MCP server OpenCode starts, and the permissions that keep a task to it.
 *
 * OpenCode's own `execute` sandbox is the one way to call an MCP tool: the server's tools appear as
 * `tools.room.*` inside it. So `execute` is allowed, and every MCP action (`<server>_<tool>`) is allowed;
 * everything else — shell, edit, webfetch, other MCP servers — is denied. `read` is narrowed to the task's
 * copied Skills, which the model may read when a Skill tells it to.
 */
export const OPENCODE_ROOM_PERMISSIONS = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "execute", resource: "*", effect: "allow" },
  { action: "skill", resource: "*", effect: "allow" },
  { action: "read", resource: "skills/*", effect: "allow" },
  { action: "room_*", resource: "*", effect: "allow" },
] as const;

/** The proxy variables a forwarded run passes through, the same eight the Claude Code launch uses. */
export const OPENCODE_PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"] as const;

export type OpencodeLaunch = {
  proxyEnv: ProxyEnvMode;
  args: string[];
  env: NodeJS.ProcessEnv;
  runDir: string;
  workDir: string;
  configPath: string;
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

  const config: OpencodeConfig = {
    $schema: "https://opencode.ai/config.json",
    permissions: OPENCODE_ROOM_PERMISSIONS,
    skills: ["./skills"],
    mcp: {
      servers: {
        room: {
          type: "local",
          command: [o.execPath, o.cliEntry, "mcp"],
          environment: withElectronNode({ NEMA_HUB_URL: o.hubUrl, NEMA_RUN_TOKEN: o.runToken }),
        },
      },
    },
  };
  writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });

  const env: NodeJS.ProcessEnv = windowsRuntimeEnv(o.parentEnv);
  for (const key of ["PATH", "LANG", "LC_ALL", "TERM", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"] as const) {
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

  return { args, env, runDir, workDir, configPath, proxyEnv };
}

/** Adds one `--file` per attachment, in the order the task listed them. */
export function withAttachmentArgs(args: readonly string[], files: readonly string[]): string[] {
  const out = [...args];
  for (const file of files) out.push("--file", file);
  return out;
}
