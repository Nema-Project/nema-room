import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  OPENCODE_PROXY_ENV_KEYS,
  OPENCODE_ROOM_PERMISSIONS,
  prepareOpencodeLaunch,
  scopeOpencodeConfig,
  withAttachmentArgs,
} from "../../src/opencode/launch.js";

let root: string;
let nemaHome: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nema-opencode-launch-test-"));
  nemaHome = join(root, "nema");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const options = (model?: string) => ({
  nemaHome,
  taskId: "task-123",
  hubUrl: "http://127.0.0.1:4010",
  runToken: "task-run-token",
  model,
  cliEntry: "/opt/nema/dist/index.js",
  execPath: "/usr/local/bin/node",
  parentEnv: {
    PATH: "/usr/local/bin:/usr/bin",
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
    TERM: "xterm-256color",
    HOME: "/home/someone",
    AWS_SECRET_ACCESS_KEY: "sekret",
    NEMA_RUN_TOKEN: "leak",
  },
});

describe("OpenCode launch", () => {
  test("writes the project config with the Room MCP server, permissions and skills folder", () => {
    const launch = prepareOpencodeLaunch(options());
    expect(launch.runDir).toBe(join(nemaHome, "run", "task-123"));
    expect(launch.workDir).toBe(join(launch.runDir, "work"));
    expect(launch.configPath).toBe(join(launch.workDir, "opencode.json"));
    expect(readdirSync(join(launch.workDir, "skills"))).toEqual([]);

    expect(JSON.parse(readFileSync(launch.configPath, "utf8"))).toEqual({
      $schema: "https://opencode.ai/config.json",
      permissions: [...OPENCODE_ROOM_PERMISSIONS],
      skills: ["./skills"],
      mcp: {
        servers: {
          room: {
            type: "local",
            command: ["/usr/local/bin/node", "/opt/nema/dist/index.js", "mcp"],
            environment: { NEMA_HUB_URL: "http://127.0.0.1:4010", NEMA_RUN_TOKEN: "task-run-token" },
          },
        },
      },
    });
    // Windows reports synthetic modes and this module sets no DACL there.
    if (process.platform !== "win32") {
      expect(lstatSync(launch.configPath).mode & 0o777).toBe(0o600);
      expect(lstatSync(launch.workDir).mode & 0o777).toBe(0o700);
    }
  });

  test("denies everything first, then allows only the execute sandbox and Room tools", () => {
    // Skill and read allows are not in the prepared config: the adapter scopes them to the task's copied
    // Skills afterwards, so a Skill OpenCode discovers on its own starts out denied like everything else.
    expect([...OPENCODE_ROOM_PERMISSIONS]).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "execute", resource: "*", effect: "allow" },
      { action: "room_*", resource: "*", effect: "allow" },
    ]);
  });

  test("scopeOpencodeConfig allows only the copied Skills, by folder and by name", () => {
    const launch = prepareOpencodeLaunch(options());
    scopeOpencodeConfig(launch.configPath, launch.workDir, [{ folder: "web-tdd", name: "tdd" }]);
    const config = JSON.parse(readFileSync(launch.configPath, "utf8")) as { permissions: unknown; mcp: unknown };
    expect(config.permissions).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "execute", resource: "*", effect: "allow" },
      { action: "skill", resource: "web-tdd", effect: "allow" },
      { action: "skill", resource: "tdd", effect: "allow" },
      { action: "read", resource: "skills/web-tdd/*", effect: "allow" },
      { action: "read", resource: `${launch.workDir}/skills/web-tdd/*`, effect: "allow" },
      { action: "room_*", resource: "*", effect: "allow" },
    ]);
    expect(config.mcp).toBeDefined();
  });

  test("scopeOpencodeConfig with no copied Skills leaves no Skill or read allow", () => {
    const launch = prepareOpencodeLaunch(options());
    scopeOpencodeConfig(launch.configPath, launch.workDir, []);
    const config = JSON.parse(readFileSync(launch.configPath, "utf8")) as { permissions: Array<{ action: string }> };
    expect(config.permissions.map((r) => r.action)).toEqual(["*", "execute", "room_*"]);
  });

  test("forwards OPENCODE_DB so the run reads the same store the sign-in probe read", () => {
    const launch = prepareOpencodeLaunch({ ...options(), parentEnv: { ...options().parentEnv, OPENCODE_DB: "/db/oc.db" } });
    expect(launch.env.OPENCODE_DB).toBe("/db/oc.db");
  });

  test("runs non-interactively and adds --model only when configured", () => {
    expect(prepareOpencodeLaunch(options()).args).toEqual(["run", "--format", "json", "--archived", "--standalone"]);
    expect(prepareOpencodeLaunch(options("opencode-go/kimi")).args).toEqual([
      "run", "--format", "json", "--archived", "--standalone", "--model", "opencode-go/kimi",
    ]);
  });

  test("keeps the user's own OpenCode data directory so its sign-in still applies", () => {
    const launch = prepareOpencodeLaunch({ ...options(), parentEnv: { ...options().parentEnv, XDG_DATA_HOME: "/data" } });
    expect(launch.env.HOME).toBe("/home/someone");
    expect(launch.env.XDG_DATA_HOME).toBe("/data");
    expect(launch.env.TMPDIR).toBe(tmpdir());
  });

  test("drops unrelated secrets from the environment", () => {
    const launch = prepareOpencodeLaunch(options());
    expect(launch.env).not.toHaveProperty("AWS_SECRET_ACCESS_KEY");
    expect(launch.env).not.toHaveProperty("NEMA_RUN_TOKEN");
    expect(launch.env.PATH).toBe("/usr/local/bin:/usr/bin");
  });

  test("rejects task ids that escape the run directory", () => {
    mkdirSync(nemaHome, { recursive: true });
    const sentinel = join(nemaHome, "sentinel");
    writeFileSync(sentinel, "keep");
    for (const taskId of ["..", "../x"]) {
      expect(() => prepareOpencodeLaunch({ ...options(), taskId })).toThrow(/unsafe task id/);
      expect(readFileSync(sentinel, "utf8")).toBe("keep");
    }
  });

  test("withAttachmentArgs adds one --file per attachment in order", () => {
    expect(withAttachmentArgs(["run"], ["/a.png", "/b.png"])).toEqual(["run", "--file", "/a.png", "--file", "/b.png"]);
    expect(withAttachmentArgs(["run"], [])).toEqual(["run"]);
  });
});

const proxyNames = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"];
const proxyParent = () => ({
  ...options().parentEnv,
  ...Object.fromEntries(proxyNames.map((key) => [key, "value-" + key])),
  SSL_CERT_FILE: "ca", NODE_EXTRA_CA_CERTS: "ca", FOO: "decoy", HTTP_PROXY_EXTRA: "decoy",
});

test("forward copies exactly the eight proxy names", () => {
  expect([...OPENCODE_PROXY_ENV_KEYS]).toEqual(proxyNames);
  const launch = prepareOpencodeLaunch({ ...options(), parentEnv: proxyParent(), proxyEnv: "forward" });
  for (const key of proxyNames) expect(launch.env[key]).toBe("value-" + key);
  for (const key of ["SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "FOO", "HTTP_PROXY_EXTRA"]) expect(launch.env).not.toHaveProperty(key);
  expect(launch.proxyEnv).toBe("forward");
});

test("off and omitted proxyEnv produce identical scrubbed environments", () => {
  const o = { ...options(), parentEnv: proxyParent() };
  const off = prepareOpencodeLaunch({ ...o, proxyEnv: "off" });
  const omitted = prepareOpencodeLaunch(o);
  for (const key of proxyNames) expect(off.env).not.toHaveProperty(key);
  expect(omitted.env).toEqual(off.env);
  expect(off.proxyEnv).toBe("off");
  expect(omitted.proxyEnv).toBe("off");
});

test("forward adds only proxy names defined in the parent", () => {
  const launch = prepareOpencodeLaunch({ ...options(), parentEnv: { https_proxy: "only", HTTP_PROXY: undefined }, proxyEnv: "forward" });
  expect(proxyNames.filter((key) => launch.env[key] !== undefined)).toEqual(["https_proxy"]);
  expect(launch.env.https_proxy).toBe("only");
});

test.runIf(process.platform === "win32")("forward preserves mixed-case Windows proxy names", () => {
  const launch = prepareOpencodeLaunch({ ...options(), parentEnv: { Http_Proxy: "mixed" }, proxyEnv: "forward" });
  expect(launch.env.Http_Proxy).toBe("mixed");
});

test.runIf(process.platform !== "win32")("forward matches proxy names exactly on POSIX", () => {
  const launch = prepareOpencodeLaunch({ ...options(), parentEnv: { Http_Proxy: "mixed" }, proxyEnv: "forward" });
  expect(launch.env).not.toHaveProperty("Http_Proxy");
});
