import WebSocket from "ws";
import { secretTerminalError } from "../secrets/terminalError.js";
import { DAEMON_CREDENTIAL_REVOKED_MESSAGE, nemaCliSpec, parseHubToDaemon, parseVersionSkew } from "@nema/shared";
import { DAEMON_FEATURES } from "../attachments/capabilities.js";
import { cliVersion } from "../direct/siwc.js";
import { reportTokenHash } from "../report/token.js";
import { reconcileWorkspaceDirs, removeWorkspaceDir } from "./cleanup.js";
import type { RpcRouter } from "./rpc.js";
import type { Runner } from "./runner.js";

export type DaemonOpts = {
  hubUrl: string;
  token: string;
  runner: Runner;
  reconnectMs?: number;
  /** `~/.nema`: when set, isolation dirs of deleted workspaces (`<nemaHome>/ws/<id>`) are removed. */
  nemaHome?: string;
  /** Whose `report-token` the hello registers; defaults to `nemaHome`. The desktop app points it at the user-level `~/.nema` its hooks use. */
  reportTokenHome?: string;
  /** Reported in `hello` (defaults to apps/cli/package.json's version). */
  version?: string;
  /** Current normalized remote URLs this daemon holds (D-6); read at hello time, refreshed by `holdings`. */
  heldRepos?: () => string[];
  /** When set, `rpc.request` is answered immediately and does not wait for the task runner. */
  rpc?: RpcRouter;
  /** Called with the live socket send, and with null when that socket closes. */
  bindSend?: (send: ((message: unknown) => boolean) | null) => void;
};

export const VERSION_SKEW_ERROR = "hub 与 nema CLI 版本不一致，请同时更新（重新构建 compose 并重启 nema daemon）";

/** Install guidance for a hub version-skew refusal (stops reconnecting); null for any other hub error. */
export function skewGuidance(message: string): string | null {
  const skew = parseVersionSkew(message);
  if (!skew) return null;
  if (skew.installVersion) return `run: npm i -g ${nemaCliSpec(skew.installVersion)}`;
  return `run: npm i -g ${nemaCliSpec("<hub version>")}\nCheck the running hub's version first`;
}

export function connectDaemon(opts: DaemonOpts): { close(): Promise<void> } {
  const reconnectMs = opts.reconnectMs ?? 3000;
  const url = opts.hubUrl.replace(/^http/, "ws").replace(/\/+$/, "") + "/daemon";
  let ws: WebSocket | null = null;
  let timer: NodeJS.Timeout | null = null;
  let closed = false;
  let stop = false;
  let closePromise: Promise<void> | undefined;
  const rpcInflight = new Set<Promise<unknown>>();

  const open = () => {
    if (closed) return;
    const sock = new WebSocket(url);
    ws = sock;
    const send = (m: unknown): boolean => {
      if (closed) return false;
      if (sock.readyState !== WebSocket.OPEN) return false;
      try {
        sock.send(JSON.stringify(m));
        return true;
      } catch {
        return false;
      }
    };
    sock.on("open", () => {
      if (closed) return;
      opts.bindSend?.(send);
      let hash: string | null = null;
      try {
        const tokenHome = opts.reportTokenHome ?? opts.nemaHome;
        hash = tokenHome ? reportTokenHash(tokenHome) : null;
      } catch (e) {
        console.error(`[nema] report token not sent: ${secretTerminalError(e)}`);
      }
      send({
        type: "hello",
        token: opts.token,
        version: opts.version ?? cliVersion(),
        adapters: opts.runner.adapterNames,
        features: [...DAEMON_FEATURES],
        ...(hash ? { reportTokenHash: hash } : {}),
        ...(opts.heldRepos ? { heldRepos: opts.heldRepos() } : {}),
      });
    });
    sock.on("message", (d) => {
      if (closed) return;
      let m;
      let rawMsg: unknown;
      try {
        rawMsg = JSON.parse(String(d));
        m = parseHubToDaemon(rawMsg);
      } catch (e) {
        const r = rawMsg as { type?: unknown; taskId?: unknown } | null;
        if (r && typeof r === "object" && r.type === "task.assign" && typeof r.taskId === "string") {
          // A schema mismatch (e.g. a newer hub): fail the task instead of leaving it running forever.
          console.error(`[nema] cannot parse task.assign ${r.taskId}: ${e instanceof Error ? e.message : String(e)}`);
          send({ type: "task.finished", taskId: r.taskId, ok: false, error: VERSION_SKEW_ERROR });
        } else {
          console.error("[nema] ignoring unparseable hub message:", e instanceof Error ? e.message : String(e));
        }
        return;
      }
      const nemaHome = opts.nemaHome;
      if (m.type === "error") {
        console.error(`[nema] hub: ${m.message}`);
        const guidance = skewGuidance(m.message);
        if (guidance) {
          console.error(guidance);
          stop = true;
        } else if (m.message === DAEMON_CREDENTIAL_REVOKED_MESSAGE) {
          // Retrying a revoked credential can only be refused again; wait for a restart with a new one.
          console.error("[nema] stopped reconnecting: run nema daemon register --hub <url>, then restart this daemon");
          stop = true;
        }
      } else if (m.type === "welcome") {
        console.log(`[nema] daemon connected to ${opts.hubUrl}`);
        const ids = m.workspaceIds;
        if (nemaHome && ids) {
          // Queued behind any task still running, so a dir is never removed under a live agent.
          void opts.runner.exclusive(async () => {
            try {
              const removed = await reconcileWorkspaceDirs(nemaHome, ids);
              if (removed.length > 0) console.log(`[nema] removed isolation dirs of deleted workspaces: ${removed.join(", ")}`);
            } catch (e) {
              console.error("[nema] isolation dir cleanup failed", e);
            }
          });
        }
      } else if (m.type === "workspace.deleted") {
        const id = m.workspaceId;
        if (nemaHome) {
          void opts.runner.exclusive(async () => {
            try {
              await removeWorkspaceDir(nemaHome, id);
            } catch (e) {
              console.error(`[nema] failed to remove isolation dir of ${id}`, e);
            }
          });
        }
      } else if (m.type === "task.assign") {
        const taskId = m.taskId;
        opts.runner.enqueue(
          m,
          (event) => send({ type: "task.event", taskId, event }),
          (r) => send({
            type: "task.finished",
            taskId,
            // The code travels beside the text (#299 batch 3a); a result without one is sent exactly as before.
            ...(r.ok
              ? { ok: true, reply: r.reply }
              : { ok: false, error: r.error, ...(r.code ? { errorCode: r.code } : {}), ...(r.code && r.params ? { errorParams: r.params } : {}) }),
            // Only when the adapter actually routed; an adapter that does not know about accounts sends none.
            ...(r.route ? { route: r.route } : {}),
          }),
          (fragment) => send({ type: "task.output", taskId, ...fragment }),
        );
      } else if (m.type === "task.cancel") {
        // The stopped task still finishes through its task.finished above; an unknown id has already finished.
        if (!opts.runner.cancel(m.taskId)) console.log(`[nema] task ${m.taskId} is not running here; nothing to stop`);
      } else if (m.type === "rpc.request" && opts.rpc) {
        // A running agent waits on this response, so it must not join the task queue.
        const router = opts.rpc;
        const request = router.handle(m).then((res) => { if (!closed) send(res); });
        rpcInflight.add(request);
        void request.then(() => rpcInflight.delete(request), () => rpcInflight.delete(request));
      }
    });
    sock.on("error", () => {});
    sock.on("close", () => {
      if (ws === sock) {
        ws = null;
        opts.bindSend?.(null);
      }
      if (!closed && !stop) timer = setTimeout(open, reconnectMs);
    });
  };
  open();

  return {
    close() {
      if (closePromise) return closePromise;
      closed = true;
      if (timer) clearTimeout(timer);
      opts.bindSend?.(null);
      const socket = ws;
      const socketClosed = !socket || socket.readyState === WebSocket.CLOSED
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            socket.once("close", () => resolve());
            try { socket.terminate(); } catch { resolve(); }
          });
      closePromise = Promise.all([...rpcInflight, socketClosed]).then(() => {});
      return closePromise;
    },
  };
}
