import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test, vi } from "vitest";
import WebSocket from "ws";
import type { GraphifyError } from "@nema/shared";
import type { DaemonRpc, DaemonTarget } from "../src/daemonRpc.js";
import { DaemonRpcError } from "../src/daemonRpc.js";
import { attachDaemonSocket } from "../src/daemonSocket.js";
import { EventBus, type HubEvent } from "../src/events.js";
import { PluginError, setPluginState } from "../src/plugins.js";
import { RepoError, applyRepoMoved, bindRepo, findRepoForWorkspace, getRepo, indexFailedText, indexReadyText, listRepos, previewRepo, storedFetchError, syncBoundRepos, unbindRepo, updateRepo } from "../src/repos.js";
import { createWorkspace, deleteWorkspace, updateWorkspace } from "../src/workspaces.js";
import { listMessages } from "../src/messages.js";
import { listQueuedTasks } from "../src/tasks.js";
import { cleanupHubDeps, makeHubDeps } from "./helpers.js";

afterEach(cleanupHubDeps);

const inspected = {
  root: "/real/a",
  gitCommonDir: "/real/a/.git",
  defaultBranch: "main",
  hasOrigin: true,
  remoteUrl: "https://example.com/a.git",
};

function daemonOf(handlers: Record<string, (params: unknown) => Promise<unknown> | unknown>): { daemon: DaemonRpc; calls: { method: string; params: unknown; timeoutMs?: number }[]; targets: { method: string; target: DaemonTarget | undefined }[] } {
  const calls: { method: string; params: unknown; timeoutMs?: number }[] = [];
  const targets: { method: string; target: DaemonTarget | undefined }[] = [];
  return {
    calls,
    targets,
    daemon: {
      async call(method, params, timeoutMs, target) {
        calls.push({ method, params, timeoutMs });
        targets.push({ method, target });
        const handler = handlers[method] ?? (method === "repos.sync" ? () => ({ ok: true }) : undefined);
        if (!handler) throw new Error(`unexpected ${method}`);
        return handler(params);
      },
    },
  };
}

test("preview names the folder, reports a taken label, and does not index", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const { daemon, calls } = daemonOf({
    "repo.inspect": () => ({ ...inspected, root: "/real/a", defaultBranch: "develop" }),
    "repo.index": () => ({ sha: "" }),
  });
  await expect(previewRepo(db, daemon, ws.id, "/a/x")).resolves.toEqual({
    root: "/real/a",
    defaultBranch: "develop",
    hasOrigin: true,
    remoteUrl: "https://example.com/a.git",
    label: "a",
    labelTaken: false,
  });
  await bindRepo(db, daemon, ws.id, { path: "/a/x", label: "a" });
  calls.length = 0;
  await expect(previewRepo(db, daemon, ws.id, "/a/x")).resolves.toMatchObject({ label: "a", labelTaken: true });
  expect(calls.map((call) => call.method)).toEqual(["repo.inspect"]);
});

test("binding stores the inspected repo and fires repo.index", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  let rejectIndex: (err: Error) => void = () => {};
  const indexHung = new Promise((_resolve, reject) => {
    rejectIndex = reject;
  });
  const { daemon, calls } = daemonOf({
    "repo.inspect": () => inspected,
    "repo.index": () => indexHung,
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});

  const pending = bindRepo(db, daemon, ws.id, { path: "/a/x", label: "API", mainBranch: "develop" });
  const result = await Promise.race([
    pending.then((repo) => ({ done: true as const, repo })),
    new Promise<{ done: false }>((resolve) => setTimeout(() => resolve({ done: false }), 1000)),
  ]);

  expect(result.done).toBe(true);
  if (!result.done) return;
  expect(result.repo).toMatchObject({
    workspaceId: ws.id,
    path: "/real/a",
    gitCommonDir: "/real/a/.git",
    label: "API",
    mainBranch: "develop",
    hasOrigin: true,
    remoteUrl: "https://example.com/a.git",
    lastMainSha: null,
    lastFetchAt: null,
    lastFetchError: null,
  });
  expect(result.repo.id).toMatch(/^repo_[A-Za-z0-9_-]+$/);
  expect(calls.map((c) => c.method)).toEqual(["repo.inspect", "repo.index", "repos.sync"]);
  expect(calls[1]!.timeoutMs).toBe(300_000);
  expect(calls[0]?.params).toEqual({ path: "/a/x" });
  expect(calls[1]?.params).toEqual({
    workspaceId: ws.id,
    repoId: result.repo.id,
    path: "/real/a",
    mainBranch: "develop",
  });
  expect(await listRepos(db, ws.id)).toEqual([result.repo]);
  expect(await getRepo(db, result.repo.id)).toEqual(result.repo);

  rejectIndex(new Error("index failed"));
  await new Promise((resolve) => setImmediate(resolve));
  expect(errors.mock.calls.some((args) => args.join(" ").includes("index failed"))).toBe(true);
  errors.mockRestore();
});

test("binding the same git common dir twice is 409 even through a different path spelling", async () => {
  const { db, dataDir } = await makeHubDeps();
  const alpha = await createWorkspace(db, dataDir, "Alpha");
  const beta = await createWorkspace(db, dataDir, "Beta");
  const { daemon } = daemonOf({
    "repo.inspect": (params) => {
      const requestPath = (params as { path: string }).path;
      expect(["/a/x", "/a/x/"]).toContain(requestPath);
      return { ...inspected, root: "/real/a", gitCommonDir: "/real/common" };
    },
    "repo.index": () => Promise.resolve({ sha: "abc" }),
  });

  await bindRepo(db, daemon, alpha.id, { path: "/a/x", label: "API" });
  const second = bindRepo(db, daemon, beta.id, { path: "/a/x/", label: "API" });
  await expect(second).rejects.toBeInstanceOf(RepoError);
  await expect(second).rejects.toMatchObject({ status: 409, message: "该仓库已绑定到 workspace Alpha" });
  expect(await listRepos(db, beta.id)).toEqual([]);
});

test("binding without a daemon is 503 daemon 未连接", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const daemon: DaemonRpc = {
    call: () => Promise.reject(new DaemonRpcError("daemon 未连接")),
  };
  const pending = bindRepo(db, daemon, ws.id, { path: "/a/x", label: "API" });
  await expect(pending).rejects.toBeInstanceOf(RepoError);
  await expect(pending).rejects.toMatchObject({ status: 503, message: "daemon 未连接" });
  expect(await listRepos(db, ws.id)).toEqual([]);
});

test("unbinding fires repo.forget and deleting the workspace removes its repos", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const other = await createWorkspace(db, dataDir, "Beta");
  const { daemon, calls, targets } = daemonOf({
    "repo.inspect": (params) => {
      const requestPath = (params as { path: string }).path;
      return { ...inspected, root: requestPath, gitCommonDir: `${requestPath}/.git` };
    },
    // Never resolves, so the indexed sha does not change the rows compared below.
    "repo.index": () => new Promise(() => {}),
    "repo.forget": () => {
      const rejected = Promise.reject(new Error("forget failed"));
      rejected.catch(() => {});
      return rejected;
    },
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const kept = await bindRepo(db, daemon, ws.id, { path: "/keep", label: "Keep" });
  const gone = await bindRepo(db, daemon, ws.id, { path: "/gone", label: "Gone" });
  const elsewhere = await bindRepo(db, daemon, other.id, { path: "/else", label: "Else" });

  await unbindRepo(db, daemon, gone.id);
  expect(await getRepo(db, gone.id)).toBeNull();
  expect(calls.filter((c) => c.method === "repo.forget").map((c) => c.params)).toEqual([
    { workspaceId: ws.id, repoId: gone.id, path: "/gone", mainBranch: "main" },
  ]);
  // The forget reaches every daemon that may hold the snapshot, not only the routed one.
  expect(targets.filter((t) => t.method === "repo.forget")).toEqual([{ method: "repo.forget", target: { workspaceId: ws.id, all: true } }]);
  await new Promise((resolve) => setImmediate(resolve));
  expect(errors.mock.calls.some((args) => args.join(" ").includes("forget failed"))).toBe(true);
  errors.mockRestore();

  await deleteWorkspace(db, dataDir, ws.id);
  expect(await listRepos(db, ws.id)).toEqual([]);
  expect(await getRepo(db, kept.id)).toBeNull();
  expect(await getRepo(db, elsewhere.id)).toEqual(elsewhere);
});

test("findRepoForWorkspace matches id or label and never another workspace's repo", async () => {
  const { db, dataDir } = await makeHubDeps();
  const alpha = await createWorkspace(db, dataDir, "Alpha");
  const beta = await createWorkspace(db, dataDir, "Beta");
  const { daemon } = daemonOf({
    "repo.inspect": (params) => {
      const requestPath = (params as { path: string }).path;
      return { ...inspected, root: requestPath, gitCommonDir: `${requestPath}/.git`, defaultBranch: "trunk" };
    },
    "repo.index": () => new Promise(() => {}),
  });
  const api = await bindRepo(db, daemon, alpha.id, { path: "/api", label: "API" });
  const web = await bindRepo(db, daemon, alpha.id, { path: "/web", label: "Web" });
  const other = await bindRepo(db, daemon, beta.id, { path: "/beta-api", label: "API" });

  expect(api.mainBranch).toBe("trunk");
  expect(await findRepoForWorkspace(db, alpha.id, api.id)).toEqual(api);
  expect(await findRepoForWorkspace(db, alpha.id, "API")).toEqual(api);
  expect(await findRepoForWorkspace(db, alpha.id, "Web")).toEqual(web);
  expect(await findRepoForWorkspace(db, alpha.id, "api")).toBeNull();
  expect(await findRepoForWorkspace(db, alpha.id, other.id)).toBeNull();
  expect(await findRepoForWorkspace(db, alpha.id, "missing")).toBeNull();
  expect(await findRepoForWorkspace(db, beta.id, "API")).toEqual(other);
  expect(await findRepoForWorkspace(db, beta.id, api.id)).toBeNull();
});

test("binding stores the indexed sha as lastMainSha, re-syncs it, and unbinding drops the repo", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  let finishIndex: (value: { sha: string }) => void = () => {};
  const indexed = new Promise<{ sha: string }>((resolve) => {
    finishIndex = resolve;
  });
  const { daemon, calls } = daemonOf({
    "repo.inspect": () => inspected,
    "repo.index": () => indexed,
    "repo.forget": () => ({ ok: true }),
    "repos.sync": () => ({ ok: true }),
  });

  const repo = await bindRepo(db, daemon, ws.id, { path: "/a/x", label: "API", mainBranch: "develop" });
  expect(calls.map((call) => call.method)).toEqual(["repo.inspect", "repo.index", "repos.sync"]);
  expect(calls[2]?.params).toEqual({
    repos: [
      {
        workspaceId: ws.id,
        repoId: repo.id,
        path: "/real/a",
        mainBranch: "develop",
        lastMainSha: null,
      },
    ],
  });

  finishIndex({ sha: "abc" });
  await until(async () => (await getRepo(db, repo.id))?.lastMainSha === "abc");
  await until(async () => calls.length === 4);
  expect(calls.at(-1)).toEqual({
    method: "repos.sync",
    params: { repos: [{ workspaceId: ws.id, repoId: repo.id, path: "/real/a", mainBranch: "develop", lastMainSha: "abc" }] },
  });

  await updateRepo(db, repo.id, { mainBranch: "trunk" }, daemon);
  expect(calls.at(-1)).toEqual({
    method: "repos.sync",
    params: {
      repos: [
        {
          workspaceId: ws.id,
          repoId: repo.id,
          path: "/real/a",
          mainBranch: "trunk",
          lastMainSha: "abc",
        },
      ],
    },
  });

  await unbindRepo(db, daemon, repo.id);
  expect(calls.at(-1)).toEqual({ method: "repos.sync", params: { repos: [] } });
});

test("welcome sends repos.sync with the stored lastMainSha", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  await db.query(
    `insert into workspace_repos (id, workspace_id, path, git_common_dir, label, main_branch, has_origin, remote_url, last_main_sha)
     values ('repo_sync', $1, '/real/a', '/real/a/.git', 'API', 'main', true, 'https://example.com/a.git', 'abc1234')`,
    [ws.id],
  );
  const events = new EventBus();
  const server = http.createServer();
  attachDaemonSocket(server, { db, dataDir, events, daemonToken: "tok", hubUrl: "http://hub.test" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/daemon`;
  const client = await connectDaemon(url);
  try {
    expect((await client.next("welcome")).type).toBe("welcome");
    const sync = await client.next("rpc.request");
    expect(sync).toMatchObject({
      type: "rpc.request",
      method: "repos.sync",
      params: {
        repos: [
          {
            workspaceId: ws.id,
            repoId: "repo_sync",
            path: "/real/a",
            mainBranch: "main",
            lastMainSha: "abc1234",
          },
        ],
      },
    });
    client.send({ type: "rpc.response", id: sync.id, ok: true, result: { ok: true } });
    await db.query("delete from workspace_repos where id = 'repo_sync'");
    events.emit(ws.id, { type: "workspace.deleted", workspaceId: ws.id });
    const again = await client.next("rpc.request");
    expect(again).toMatchObject({ method: "repos.sync", params: { repos: [] } });
    client.send({ type: "rpc.response", id: again.id, ok: true, result: { ok: true } });
  } finally {
    client.ws.terminate();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("storedFetchError: JSON for a well-formed code, the plain text otherwise, and the same string on every re-report (#299 batch 6)", () => {
  const failure = { error: "没有 origin", code: "repo.no-origin" };
  const stored = storedFetchError(failure);
  expect(stored).toBe(JSON.stringify({ code: "repo.no-origin", text: "没有 origin" }));
  // The watcher reports the same failure every tick; each write must store the identical value.
  expect(storedFetchError({ ...failure })).toBe(stored);
  expect(storedFetchError({ error: "x", code: "repo.label-taken", params: { label: "web", bad: { n: 1 } } }))
    .toBe(JSON.stringify({ code: "repo.label-taken", params: { label: "web" }, text: "x" }));
  // An older daemon, or a failure with no code: unchanged from before batch 6.
  expect(storedFetchError({ error: "fatal: could not read from remote" })).toBe("fatal: could not read from remote");
  expect(storedFetchError({ error: "x", code: "Bad Code" })).toBe("x");
  expect(storedFetchError({})).toBeNull();
});

test("repo.moved updates last_main_sha; a failed repo.fetched keeps the last successful last_fetch_at", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  await db.query(
    `insert into workspace_repos (id, workspace_id, path, git_common_dir, label, main_branch, has_origin, remote_url)
     values ('repo_moved', $1, '/real/a', '/real/a/.git', 'API', 'main', true, 'https://example.com/a.git')`,
    [ws.id],
  );
  const events = new EventBus();
  const seen: HubEvent[] = [];
  events.subscribeAll((_workspaceId, event) => {
    if (event.type === "repo.moved") seen.push(event);
  });
  const server = http.createServer();
  attachDaemonSocket(server, { db, dataDir, events, daemonToken: "tok", hubUrl: "http://hub.test" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/daemon`;
  const client = await connectDaemon(url);
  try {
    await client.next("welcome");
    client.send({ type: "repo.moved", repoId: "repo_moved", mainRef: "origin/main", from: "oldsha1", to: "newsha1" });
    await until(async () => (await getRepo(db, "repo_moved"))?.lastMainSha === "newsha1");
    expect(seen).toEqual([
      { type: "repo.moved", repoId: "repo_moved", mainRef: "origin/main", from: "oldsha1", to: "newsha1" },
    ]);

    const okAt = "2026-10-23T03:04:05.000Z";
    client.send({ type: "repo.fetched", repoId: "repo_moved", ok: true, at: okAt });
    await until(async () => (await getRepo(db, "repo_moved"))?.lastFetchAt === okAt);

    client.send({ type: "repo.fetched", repoId: "repo_moved", ok: false, error: "fetch failed", at: "2026-10-23T04:05:06.000Z" });
    await until(async () => (await getRepo(db, "repo_moved"))?.lastFetchError === "fetch failed");
    const failed = await getRepo(db, "repo_moved");
    expect(failed?.lastFetchAt).toBe(okAt);
    expect(failed?.lastMainSha).toBe("newsha1");

    // #299 batch 6: a daemon that sends a code gets the JSON of { code, text } in the same column; last_fetch_at stays.
    const coded = JSON.stringify({ code: "repo.no-origin", text: "没有 origin" });
    client.send({ type: "repo.fetched", repoId: "repo_moved", ok: false, error: "没有 origin", code: "repo.no-origin", at: "2026-10-23T04:10:00.000Z" });
    await until(async () => (await getRepo(db, "repo_moved"))?.lastFetchError === coded);
    expect((await getRepo(db, "repo_moved"))?.lastFetchAt).toBe(okAt);
    // An older daemon (no code) still stores its plain text.
    client.send({ type: "repo.fetched", repoId: "repo_moved", ok: false, error: "没有 origin", at: "2026-10-23T04:20:00.000Z" });
    await until(async () => (await getRepo(db, "repo_moved"))?.lastFetchError === "没有 origin");

    const laterAt = "2026-10-23T05:06:07.000Z";
    client.send({ type: "repo.fetched", repoId: "repo_moved", ok: true, at: laterAt });
    await until(async () => (await getRepo(db, "repo_moved"))?.lastFetchError === null);
    const ok = await getRepo(db, "repo_moved");
    expect(ok?.lastFetchAt).toBe(laterAt);
    expect(ok?.lastMainSha).toBe("newsha1");
  } finally {
    client.ws.terminate();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function until(predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timed out");
}

function connectDaemon(url: string): Promise<{ ws: WebSocket; next(type?: string): Promise<Record<string, unknown>>; send(message: unknown): void }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue: Record<string, unknown>[] = [];
    const waiters: Array<() => void> = [];
    ws.on("message", (data) => {
      queue.push(JSON.parse(String(data)) as Record<string, unknown>);
      waiters.shift()?.();
    });
    const client = {
      ws,
      send: (message: unknown) => ws.send(JSON.stringify(message)),
      async next(type?: string) {
        const deadline = Date.now() + 3000;
        for (;;) {
          const index = queue.findIndex((message) => !type || message.type === type);
          if (index >= 0) return queue.splice(index, 1)[0]!;
          if (Date.now() > deadline) throw new Error(`timeout waiting for ${type ?? "message"}`);
          await new Promise<void>((done) => {
            waiters.push(done);
            setTimeout(done, 50);
          });
        }
      },
    };
    ws.on("error", reject);
    ws.on("open", () => {
      client.send({ type: "hello", token: "tok", version: "0", adapters: ["codex-direct"] });
      resolve(client);
    });
  });
}

test("binding to an archived workspace is 409 and never calls the daemon", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  await updateWorkspace(db, ws.id, { archived: true });
  const { daemon, calls } = daemonOf({ "repo.inspect": () => inspected });

  const err = await bindRepo(db, daemon, ws.id, { path: "/real/a", label: "API" }).catch((e: unknown) => e);

  expect(err).toBeInstanceOf(RepoError);
  expect(err).toMatchObject({ status: 409, message: "workspace 已归档，取消归档后才能绑定仓库" });
  expect(calls).toEqual([]);
});

test("repo errors carry a code the page can localise, and the daemon's code passes through (#299 batch 1)", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const refused = daemonOf({
    "repo.inspect": () => { throw new DaemonRpcError("不是 git 仓库的根目录", undefined, { code: "repo.not-git-root" }); },
  });
  await expect(previewRepo(db, refused.daemon, ws.id, "/a/x")).rejects.toMatchObject({ status: 400, message: "不是 git 仓库的根目录", coded: { code: "repo.not-git-root" } });
  await expect(bindRepo(db, refused.daemon, ws.id, { path: "/a/x", label: "API" })).rejects.toMatchObject({ status: 400, coded: { code: "repo.not-git-root" } });

  // An older daemon sends no code; the text is all there is.
  const old = daemonOf({ "repo.inspect": () => { throw new DaemonRpcError("不是 git 仓库的根目录"); } });
  const plain = await previewRepo(db, old.daemon, ws.id, "/a/x").catch((e: unknown) => e) as RepoError;
  expect(plain.coded?.code).toBeUndefined();

  const offline = daemonOf({ "repo.inspect": () => { throw new DaemonRpcError("daemon 未连接"); } });
  await expect(previewRepo(db, offline.daemon, ws.id, "/a/x")).rejects.toMatchObject({ status: 503, coded: { code: "daemon.not-connected" } });

  await expect(bindRepo(db, refused.daemon, ws.id, { path: "/a/x", label: "" })).rejects.toMatchObject({ coded: { code: "repo.label-invalid" } });
  await expect(previewRepo(db, refused.daemon, "ws_missing", "/a/x")).rejects.toMatchObject({ coded: { code: "workspace.not-found", params: { id: "ws_missing" } } });
});

test("binding to a missing workspace is 404 and never calls the daemon", async () => {
  const { db } = await makeHubDeps();
  const { daemon, calls } = daemonOf({ "repo.inspect": () => inspected });

  const err = await bindRepo(db, daemon, "ws_missing", { path: "/real/a", label: "API" }).catch((e: unknown) => e);

  expect(err).toMatchObject({ status: 404, message: "找不到 workspace：ws_missing" });
  expect(calls).toEqual([]);
});

test("repos.sync leaves out repos of archived workspaces", async () => {
  const { db, dataDir } = await makeHubDeps();
  const live = await createWorkspace(db, dataDir, "Live");
  const parked = await createWorkspace(db, dataDir, "Parked");
  await db.query(
    `insert into workspace_repos (id, workspace_id, path, git_common_dir, label, main_branch, has_origin)
     values ('repo_live', $1, '/real/live', '/real/live/.git', 'L', 'main', false),
            ('repo_parked', $2, '/real/parked', '/real/parked/.git', 'P', 'main', false)`,
    [live.id, parked.id],
  );
  await updateWorkspace(db, parked.id, { archived: true });
  const { daemon, calls } = daemonOf({});

  await syncBoundRepos(db, daemon);

  const sync = calls.find((c) => c.method === "repos.sync")!;
  expect((sync.params as { repos: { repoId: string }[] }).repos.map((r) => r.repoId)).toEqual(["repo_live"]);
});

test("setting plugin state for a missing workspace is 404", async () => {
  const { db } = await makeHubDeps();

  const err = await setPluginState(db, "ws_missing", "code", { enabled: false }).catch((e: unknown) => e);

  expect(err).toBeInstanceOf(PluginError);
  expect(err).toMatchObject({ status: 404, message: "找不到 workspace：ws_missing" });
});

test("binding a second repo with the same label is 409", async () => {
  const { db, dataDir } = await makeHubDeps();
  const alpha = await createWorkspace(db, dataDir, "Alpha");
  const beta = await createWorkspace(db, dataDir, "Beta");
  let n = 0;
  const { daemon } = daemonOf({
    "repo.inspect": () => {
      n += 1;
      return { ...inspected, root: `/real/${n}`, gitCommonDir: `/real/${n}/.git` };
    },
    "repo.index": () => Promise.resolve({ sha: "abc" }),
  });

  const first = await bindRepo(db, daemon, alpha.id, { path: "/a/1", label: "API" });
  const second = bindRepo(db, daemon, alpha.id, { path: "/a/2", label: "API" });
  await expect(second).rejects.toMatchObject({ status: 409, message: "本 workspace 已有用途为 API 的仓库" });
  expect((await listRepos(db, alpha.id)).map((r) => r.id)).toEqual([first.id]);

  await expect(bindRepo(db, daemon, beta.id, { path: "/a/3", label: "API" })).resolves.toMatchObject({ label: "API" });
  const other = await bindRepo(db, daemon, alpha.id, { path: "/a/4", label: "Web" });
  await expect(updateRepo(db, other.id, { label: "API" }, daemon)).rejects.toMatchObject({
    status: 409,
    message: "本 workspace 已有用途为 API 的仓库",
  });
});

test("labels must be 1-40 characters without control characters", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const { daemon, calls } = daemonOf({
    "repo.inspect": () => inspected,
    "repo.index": () => Promise.resolve({ sha: "abc" }),
  });
  for (const label of ["", "x".repeat(41), "a\nb", "a\u0000b"]) {
    await expect(bindRepo(db, daemon, ws.id, { path: "/a/x", label })).rejects.toMatchObject({
      status: 400,
      message: "用途说明需为 1–40 个字符",
    });
  }
  expect(calls).toEqual([]);
  const repo = await bindRepo(db, daemon, ws.id, { path: "/a/x", label: "用".repeat(40) });
  await expect(updateRepo(db, repo.id, { label: "a\tb" }, daemon)).rejects.toMatchObject({ status: 400, message: "用途说明需为 1–40 个字符" });
});

test("an invalid defaultBranch from repo.inspect is stored as main", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const { daemon } = daemonOf({
    "repo.inspect": () => ({ ...inspected, defaultBranch: "a..b" }),
    "repo.index": () => Promise.resolve({ sha: "abc" }),
  });
  await expect(bindRepo(db, daemon, ws.id, { path: "/a/x", label: "API" })).resolves.toMatchObject({ mainBranch: "main" });
});

test("repo.moved for an unknown repo is ignored without a broadcast", async () => {
  const { db } = await makeHubDeps();
  const events = new EventBus();
  const seen: HubEvent[] = [];
  events.subscribeAll((_workspaceId, event) => seen.push(event));
  await applyRepoMoved(db, events, { repoId: "repo_gone", mainRef: "origin/main", from: "a", to: "b" });
  expect(seen).toEqual([]);
});

test("#299 batch 5: the bind request's locale reaches the architecture task's meta; none keeps the old meta", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const finishers: Array<(value: { sha: string }) => void> = [];
  const { daemon } = daemonOf({
    "repo.inspect": (params) => {
      const requestPath = (params as { path: string }).path;
      return { ...inspected, root: requestPath, gitCommonDir: `${requestPath}/.git` };
    },
    "repo.index": () => new Promise<{ sha: string }>((resolve) => { finishers.push(resolve); }),
  });
  const taskMetas = async () => {
    const tasks = await listQueuedTasks(db, ws.id);
    return (await listMessages(db, ws.id)).filter((m) => tasks.some((t) => t.messageId === m.id)).map((m) => m.meta);
  };
  const api = await bindRepo(db, daemon, ws.id, { path: "/api", label: "API", locale: "ja" });
  finishers[0]!({ sha: "abc" });
  await until(async () => (await taskMetas()).length === 1);
  expect(await taskMetas()).toEqual([{ notice: { code: "system.task.diagram", params: { label: "API", repoId: api.id } }, locale: "ja" }]);
  const web = await bindRepo(db, daemon, ws.id, { path: "/web", label: "Web" });
  finishers[1]!({ sha: "def" });
  await until(async () => (await taskMetas()).length === 2);
  expect((await taskMetas())[1]).toEqual({ notice: { code: "system.task.diagram", params: { label: "Web", repoId: web.id } } });
});

test("binding a repo queues one architecture task after its index succeeds", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const finishers: Array<(value: { sha: string }) => void> = [];
  const { daemon } = daemonOf({
    "repo.inspect": (params) => {
      const requestPath = (params as { path: string }).path;
      return { ...inspected, root: requestPath, gitCommonDir: `${requestPath}/.git` };
    },
    "repo.index": () => new Promise<{ sha: string }>((resolve) => { finishers.push(resolve); }),
    "repo.forget": () => ({ ok: true }),
  });
  const events = new EventBus();
  const seen: HubEvent[] = [];
  events.subscribe(ws.id, (e) => seen.push(e));
  const architectureTasks = async () => {
    const messages = await listMessages(db, ws.id);
    const tasks = await listQueuedTasks(db, ws.id);
    return messages
      .filter((m) => m.role === "system")
      .map((m) => ({ content: m.content, meta: m.meta, queued: tasks.filter((t) => t.messageId === m.id).length }));
  };

  const api = await bindRepo(db, daemon, ws.id, { path: "/api", label: "API" }, events);
  expect(await architectureTasks()).toEqual([]);
  expect(seen).toEqual([{ type: "repo.index", repoId: api.id, label: "API", status: "running" }]);

  finishers[0]!({ sha: "abc" });
  await until(async () => (await architectureTasks()).length === 2);
  expect(await architectureTasks()).toEqual([
    { content: indexReadyText("API"), meta: { notice: { code: "repo.index.ready", params: { label: "API" } } }, queued: 0 },
    // The instruction stays the model's text; the chat shows the notice (#299 batch 2).
    {
      content: `为仓库 API（${api.id}）画架构图：用 code__ 函数读代码，用 diagram__save 保存，type 为 architecture。`,
      meta: { notice: { code: "system.task.diagram", params: { label: "API", repoId: api.id } } },
      queued: 1,
    },
  ]);
  // The fallback text is English (D2).
  expect(indexReadyText("API")).toBe("The code index for repository API is ready. You can now ask about the codebase.");
  expect(seen.map((e) => e.type)).toEqual(["repo.index", "repo.index", "message.created", "message.created", "task.updated"]);

  const web = await bindRepo(db, daemon, ws.id, { path: "/web", label: "Web" }, events);
  expect(await architectureTasks()).toHaveLength(2);
  finishers[1]!({ sha: "def" });
  await until(async () => (await architectureTasks()).length === 4);
  let list = await architectureTasks();
  expect(list[2]!.content).toBe(indexReadyText("Web"));
  expect(list[3]!.content).toContain(`为仓库 Web（${web.id}）`);
  expect(list[3]!.queued).toBe(1);

  await unbindRepo(db, daemon, web.id);
  expect(await architectureTasks()).toHaveLength(4);
  const again = await bindRepo(db, daemon, ws.id, { path: "/web", label: "Web" }, events);
  finishers[2]!({ sha: "ghi" });
  await until(async () => (await architectureTasks()).length === 6);
  list = await architectureTasks();
  expect(list[4]!.content).toBe(indexReadyText("Web"));
  expect(list[5]!.content).toContain(`为仓库 Web（${again.id}）`);
  expect(list[5]!.queued).toBe(1);
});

test("a failed Graphify index publishes and stores the structured failure for chat", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const events = new EventBus();
  const seen: HubEvent[] = [];
  events.subscribe(ws.id, (event) => seen.push(event));
  const error: GraphifyError = { code: "graphify-interrupted" };
  const { daemon } = daemonOf({
    "repo.inspect": () => inspected,
    "repo.index": () => { throw new DaemonRpcError("graphify 已中断", error); },
  });

  const repo = await bindRepo(db, daemon, ws.id, { path: "/a", label: "API" }, events);
  const indexMessage = {
    role: "system",
    content: indexFailedText("API"),
    meta: { repoIndexFailure: { label: "API", error }, notice: { code: "repo.index.failed", params: { label: "API" } } },
  };
  await until(async () => seen.some((event) => event.type === "message.created"));
  expect(seen).toContainEqual({ type: "repo.index", repoId: repo.id, label: "API", status: "failed" });
  expect(seen).toContainEqual({ type: "message.created", message: expect.objectContaining(indexMessage) });
  expect(await listMessages(db, ws.id)).toEqual([expect.objectContaining(indexMessage)]);
});

test("chat meta for a failed index drops the raw failure detail but keeps local facts", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  const events = new EventBus();
  const seen: HubEvent[] = [];
  events.subscribe(ws.id, (event) => seen.push(event));
  const secret = "http://user:pass@proxy.internal:8080";
  const networkError: GraphifyError = {
    code: "graphify-unavailable", state: "failed",
    status: { state: "failed", reason: "proxy", detail: `fetch via ${secret} refused` },
  };
  const { daemon } = daemonOf({
    "repo.inspect": () => inspected,
    "repo.index": () => { throw new DaemonRpcError("graphify 不可用", networkError); },
  });

  await bindRepo(db, daemon, ws.id, { path: "/a", label: "API" }, events);
  await until(async () => seen.some((event) => event.type === "message.created"));
  const stored = (await listMessages(db, ws.id)).find((m) => m.content === indexFailedText("API"));
  const storedError = (stored?.meta as { repoIndexFailure: { error: GraphifyError } }).repoIndexFailure.error;
  expect(storedError).toEqual({
    code: "graphify-unavailable", state: "failed",
    status: { state: "failed", reason: "proxy", detail: "" },
  });
  expect(JSON.stringify(stored?.meta)).not.toContain(secret);
  const emitted = seen.find((event) => event.type === "message.created");
  expect(JSON.stringify(emitted)).not.toContain(secret);

  const platformError: GraphifyError = {
    code: "graphify-unavailable", state: "failed",
    status: { state: "failed", reason: "unsupported-platform", detail: "freebsd/arm64" },
  };
  const second = daemonOf({
    "repo.inspect": (params) => {
      const requestPath = (params as { path: string }).path;
      return { ...inspected, root: requestPath, gitCommonDir: `${requestPath}/.git` };
    },
    "repo.index": () => { throw new DaemonRpcError("graphify 不可用", platformError); },
  });
  await bindRepo(db, second.daemon, ws.id, { path: "/b", label: "Web" }, events);
  await until(async () => (await listMessages(db, ws.id)).some((m) => m.content === indexFailedText("Web")));
  const storedWeb = (await listMessages(db, ws.id)).find((m) => m.content === indexFailedText("Web"));
  const webError = (storedWeb?.meta as { repoIndexFailure: { error: GraphifyError } }).repoIndexFailure.error;
  expect(webError).toEqual(platformError);
});

test("a failed or empty index queues no architecture task", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  let rejectIndex: (err: Error) => void = () => {};
  const { daemon } = daemonOf({
    "repo.inspect": (params) => {
      const requestPath = (params as { path: string }).path;
      return { ...inspected, root: requestPath, gitCommonDir: `${requestPath}/.git` };
    },
    "repo.index": () => new Promise((_resolve, reject) => { rejectIndex = reject; }),
  });
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  await bindRepo(db, daemon, ws.id, { path: "/api", label: "API" });
  rejectIndex(new Error("index failed"));
  await until(async () => (await listMessages(db, ws.id)).some((m) => m.content === indexFailedText("API")));
  expect(await listQueuedTasks(db, ws.id)).toEqual([]);

  const { daemon: emptyDaemon } = daemonOf({
    "repo.inspect": () => ({ ...inspected, root: "/web", gitCommonDir: "/web/.git" }),
    "repo.index": () => Promise.resolve({ sha: "" }),
  });
  await bindRepo(db, emptyDaemon, ws.id, { path: "/web", label: "Web" });
  await until(async () => (await listMessages(db, ws.id)).some((m) => m.content === indexFailedText("Web")));
  expect((await listMessages(db, ws.id)).filter((m) => m.role === "system").map((m) => m.content)).toEqual([
    indexFailedText("API"),
    indexFailedText("Web"),
  ]);
  // Without a graphify error there is no repoIndexFailure, only the notice (#299 batch 2).
  expect((await listMessages(db, ws.id)).filter((m) => m.role === "system").map((m) => m.meta)).toEqual([
    { notice: { code: "repo.index.failed", params: { label: "API" } } },
    { notice: { code: "repo.index.failed", params: { label: "Web" } } },
  ]);
  expect(indexFailedText("API")).toBe("The code index for repository API did not finish. You cannot ask about the codebase yet.");
  expect(await listQueuedTasks(db, ws.id)).toEqual([]);
  errors.mockRestore();
});

test("a failed bind queues no architecture task", async () => {
  const { db, dataDir } = await makeHubDeps();
  const ws = await createWorkspace(db, dataDir, "Alpha");
  let finishIndex: (value: { sha: string }) => void = () => {};
  const { daemon } = daemonOf({
    "repo.inspect": () => inspected,
    "repo.index": () => new Promise<{ sha: string }>((resolve) => { finishIndex = resolve; }),
  });
  await bindRepo(db, daemon, ws.id, { path: "/a", label: "A" });
  finishIndex({ sha: "abc" });
  await until(async () => (await listMessages(db, ws.id)).filter((m) => m.role === "system").length === 2);
  await expect(bindRepo(db, daemon, ws.id, { path: "/a", label: "B" })).rejects.toThrow(RepoError);
  expect((await listMessages(db, ws.id)).filter((m) => m.role === "system")).toHaveLength(2);
});
