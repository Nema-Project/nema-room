// The hub passes component status, a confirmed install, cancel and settings through to the daemon, and keeps
// nothing itself. The daemon here is a fake that records every call.
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { Hono } from "hono";
import { componentHttpStatus, componentRoutes } from "../src/components.js";
import { COMPONENT_RPC_TIMEOUT_MS, DaemonRpcError, type DaemonRpc } from "../src/daemonRpc.js";
import { createApp } from "../src/app.js";
import { EventBus } from "../src/events.js";
import { cleanupHubDeps, makeHubDeps } from "./helpers.js";
import { expectNonAdminRefused, hostAdminHubs, type HostRoute } from "./hostAdminFixture.js";

const HUB = "http://127.0.0.1:4400";
const LOCK_HASH = "a".repeat(64);

const calls: { method: string; params: unknown; timeoutMs?: number }[] = [];
let answer: (method: string, params: unknown) => Promise<unknown>;
const daemon: DaemonRpc = {
  call(method, params, timeoutMs) {
    calls.push({ method, params, timeoutMs });
    return answer(method, params);
  },
};

const view = (state: string, progress?: unknown) => ({
  components: [
    {
      name: "graphify",
      status: { state, name: "graphify", lockHash: LOCK_HASH, ...(progress ? { progress } : {}) },
      offer: { lockHash: LOCK_HASH, totalBytes: 123_456, location: "/home/u/.nema/runtime/graphify", hosts: ["github.com", "files.pythonhosted.org"] },
      settings: {},
    },
  ],
});

let app: Hono;
beforeEach(() => {
  calls.length = 0;
  answer = async () => view("not-installed");
  app = new Hono().route("/api", componentRoutes({ daemon }));
});
afterAll(cleanupHubDeps);

const req = (target: Hono, method: string, path: string, body?: unknown) =>
  target.request(`${HUB}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

describe("component routes", () => {
  test("GET /api/components passes the daemon's status, offer and progress through unchanged", async () => {
    const installing = view("installing", { phase: "download", downloadedBytes: 1000, totalBytes: 123_456, file: "cpython.tar.gz" });
    answer = async () => installing;
    const response = await req(app, "GET", "/api/components");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(installing);
    expect(calls).toEqual([{ method: "components.status", params: {}, timeoutMs: COMPONENT_RPC_TIMEOUT_MS }]);
  });

  test("a repair install forwards force: true to the daemon; a plain install sends no force flag", async () => {
    answer = async () => view("installed");
    const plain = await req(app, "POST", "/api/components/graphify/install", { confirmed: true, lockHash: LOCK_HASH });
    expect(plain.status).toBe(200);
    expect(calls).toEqual([{ method: "components.install", params: { name: "graphify", confirmed: true, lockHash: LOCK_HASH }, timeoutMs: COMPONENT_RPC_TIMEOUT_MS }]);

    calls.length = 0;
    const repair = await req(app, "POST", "/api/components/graphify/install", { confirmed: true, lockHash: LOCK_HASH, force: true });
    expect(repair.status).toBe(200);
    expect(calls).toEqual([{ method: "components.install", params: { name: "graphify", confirmed: true, lockHash: LOCK_HASH, force: true }, timeoutMs: COMPONENT_RPC_TIMEOUT_MS }]);
  });

  test("an install reaches the daemon only with confirmed: true and the offered lock-hash", async () => {
    expect((await req(app, "POST", "/api/components/graphify/install", {})).status).toBe(400);
    expect((await req(app, "POST", "/api/components/graphify/install", { confirmed: false, lockHash: LOCK_HASH })).status).toBe(400);
    expect((await req(app, "POST", "/api/components/graphify/install", { confirmed: true })).status).toBe(400);
    expect((await req(app, "POST", "/api/components/graphify/install", { confirmed: true, lockHash: "nope" })).status).toBe(400);
    expect((await req(app, "POST", "/api/components/other/install", { confirmed: true, lockHash: LOCK_HASH })).status).toBe(404);
    expect(calls).toEqual([]);
    answer = async () => view("installing", { phase: "download", downloadedBytes: 0, totalBytes: 123_456, file: null });
    const response = await req(app, "POST", "/api/components/graphify/install", { confirmed: true, lockHash: LOCK_HASH });
    expect(response.status).toBe(200);
    expect(calls).toEqual([{ method: "components.install", params: { name: "graphify", confirmed: true, lockHash: LOCK_HASH }, timeoutMs: COMPONENT_RPC_TIMEOUT_MS }]);
  });

  test("upgrade names the offered version; revert and check pass through", async () => {
    answer = async () => view("installed");
    expect((await req(app, "POST", "/api/components/graphify/upgrade", { confirmed: true, version: "0.9.118" })).status).toBe(200);
    expect((await req(app, "POST", "/api/components/graphify/revert", {})).status).toBe(200);
    answer = async () => view("installed");
    expect((await req(app, "POST", "/api/components/graphify/check", {})).status).toBe(200);
    expect(calls.map((call) => [call.method, call.params])).toEqual([
      ["components.upgrade", { name: "graphify", confirmed: true, version: "0.9.118" }],
      ["components.revert", { name: "graphify" }],
      ["components.check", { name: "graphify" }],
    ]);
    // An upgrade without a confirmation or a version, an unknown component, and a version
    // that is too long never reach the daemon.
    calls.length = 0;
    expect((await req(app, "POST", "/api/components/graphify/upgrade", { version: "0.9.118" })).status).toBe(400);
    expect((await req(app, "POST", "/api/components/graphify/upgrade", { confirmed: true })).status).toBe(400);
    expect((await req(app, "POST", "/api/components/graphify/upgrade", { confirmed: true, version: "x".repeat(65) })).status).toBe(400);
    expect((await req(app, "POST", "/api/components/other/upgrade", { confirmed: true, version: "0.9.118" })).status).toBe(404);
    expect((await req(app, "POST", "/api/components/other/revert", {})).status).toBe(404);
    expect((await req(app, "POST", "/api/components/other/check", {})).status).toBe(404);
    expect(calls).toEqual([]);
  });

  test("cancel and settings pass through; unknown settings fields are refused", async () => {
    expect((await req(app, "POST", "/api/components/graphify/cancel", {})).status).toBe(200);
    expect((await req(app, "PATCH", "/api/components/graphify/settings", { pythonMirror: "https://m.example", pypiBase: null, offline: true })).status).toBe(200);
    expect((await req(app, "PATCH", "/api/components/graphify/settings", { proxy: "http://p" })).status).toBe(400);
    expect(calls.map((call) => [call.method, call.params])).toEqual([
      ["components.cancel", { name: "graphify" }],
      ["components.configure", { name: "graphify", pythonMirror: "https://m.example", pypiBase: null, offline: true }],
    ]);
  });

  test("deleting one stale candidate names it; a malformed hash never reaches the daemon", async () => {
    answer = async () => view("installed");
    expect((await req(app, "DELETE", `/api/components/graphify/candidates/${LOCK_HASH}`, {})).status).toBe(200);
    expect(calls).toEqual([{ method: "components.deleteCandidate", params: { name: "graphify", lockHash: LOCK_HASH }, timeoutMs: COMPONENT_RPC_TIMEOUT_MS }]);
    calls.length = 0;
    expect((await req(app, "DELETE", "/api/components/graphify/candidates/not-a-hash", {})).status).toBe(400);
    expect((await req(app, "DELETE", `/api/components/other/candidates/${LOCK_HASH}`, {})).status).toBe(404);
    expect(calls).toEqual([]);
  });

  test("GET /api/agent-clis passes the detection result through", async () => {
    answer = async () => ({ agents: [{ id: "codex", installed: false, version: null, installUrl: "https://developers.openai.com/codex/cli" }] });
    const response = await req(app, "GET", "/api/agent-clis");
    expect(await response.json()).toEqual({ agents: [{ id: "codex", installed: false, version: null, installUrl: "https://developers.openai.com/codex/cli" }] });
    expect(calls[0]?.method).toBe("agents.detect");
  });

  test("daemon refusals map to 4xx, an offline daemon to 503", async () => {
    answer = async () => {
      throw new DaemonRpcError("the component offer changed; confirm again");
    };
    expect((await req(app, "POST", "/api/components/graphify/install", { confirmed: true, lockHash: LOCK_HASH })).status).toBe(409);
    answer = async () => {
      throw new DaemonRpcError("daemon 未连接");
    };
    const offline = await req(app, "GET", "/api/components");
    expect(offline.status).toBe(503);
    // The hub's offline text carries its code (#299 batch 1); the text stays as the fallback.
    expect(await offline.json()).toEqual({ error: "daemon 未连接", code: "daemon.not-connected" });
    // A daemon refusal with a code: the code reaches the page next to the text, and the status is unchanged.
    answer = async () => {
      throw new DaemonRpcError("镜像地址只允许 http(s) URL，且不能带账号、查询串或片段", undefined, { code: "components.mirror-url-invalid" });
    };
    const mirror = await req(app, "PATCH", "/api/components/graphify/settings", { pythonMirror: "ftp://x" });
    expect(mirror.status).toBe(400);
    expect(await mirror.json()).toEqual({ error: "镜像地址只允许 http(s) URL，且不能带账号、查询串或片段", code: "components.mirror-url-invalid" });
    expect(componentHttpStatus("镜像地址只允许 http(s) URL，且不能带账号、查询串或片段")).toBe(400);
    expect(componentHttpStatus("component install needs the user's confirmation")).toBe(400);
    expect(componentHttpStatus("graphify must be installed before it can be upgraded")).toBe(400);
    expect(componentHttpStatus("graphify must be installed before it can be reverted")).toBe(400);
    expect(componentHttpStatus("that candidate is not a removable stale candidate")).toBe(400);
    expect(componentHttpStatus("a component install is running; try again when it finishes")).toBe(400);
    expect(componentHttpStatus("graphifyy 0.9.90 is not newer than the installed 0.9.95")).toBe(400);
    expect(componentHttpStatus("component downloads are turned off (offline mode)")).toBe(400);
    expect(componentHttpStatus("something else")).toBe(502);
  });

  test("the routes are mounted under /api behind the hub's JSON guard", async () => {
    const deps = await makeHubDeps();
    const hub = createApp({ db: deps.db, dataDir: deps.dataDir, events: new EventBus(), daemonStatus: () => true, daemon });
    expect((await req(hub, "GET", "/api/components")).status).toBe(200);
    const plain = await hub.request(`${HUB}/api/components/graphify/install`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    expect(plain.status).toBe(415);
    expect(calls.map((call) => call.method)).toEqual(["components.status"]);
  });
});

// #167 deviation 2: components act on the daemon's machine, so the remote form allows only the hub
// administrator; the local form's usr_local is unchanged.
describe("component routes are host-level: hub administrator only in the remote form", () => {
  const routes: HostRoute[] = [
    { method: "GET", path: "/api/components" },
    { method: "POST", path: "/api/components/graphify/install", body: { confirmed: true, lockHash: LOCK_HASH } },
    { method: "POST", path: "/api/components/graphify/cancel", body: {} },
    { method: "PATCH", path: "/api/components/graphify/settings", body: { offline: true } },
  ];

  test("remote admin 200, remote non-admin 403 on every method, usr_local 200, anonymous 401", async () => {
    const hubs = await hostAdminHubs(daemon);
    await expectNonAdminRefused(hubs, routes);
    for (const who of ["admin", "local"] as const) {
      for (const { method, path, body } of routes) {
        expect((await hubs.send(who, method, path, body)).status, `${method} ${path} as ${who}`).toBe(200);
      }
    }
    expect(hubs.calls).toEqual([
      "components.status", "components.install", "components.cancel", "components.configure",
      "components.status", "components.install", "components.cancel", "components.configure",
    ]);
  });

  // Cui 2026-11-25: /agent-clis detects the CLIs installed on the daemon's machine, so it joins the
  // host-level family and is hub-administrator only in the remote form.
  test("/agent-clis is host-level: remote admin 200, remote non-admin 403, usr_local 200, anonymous 401", async () => {
    answer = async () => ({ agents: [] });
    const hubs = await hostAdminHubs(daemon);
    await expectNonAdminRefused(hubs, [{ method: "GET", path: "/api/agent-clis" }]);
    for (const who of ["admin", "local"] as const) {
      const res = await hubs.send(who, "GET", "/api/agent-clis");
      expect(res.status, who).toBe(200);
      expect(await res.json()).toEqual({ agents: [] });
    }
    expect(hubs.calls).toEqual(["agents.detect", "agents.detect"]);
  });
});
