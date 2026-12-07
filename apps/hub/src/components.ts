// Optional components (Graphify) live with the host daemon: the hub only passes the page's questions and its
// confirmed install through. The daemon owns the store, the lock and the download; the hub keeps nothing.
import { Hono, type Context } from "hono";
import { z } from "zod";
import { MIRROR_URL_ERROR } from "@nema/shared";
import { COMPONENT_RPC_TIMEOUT_MS, DaemonRpcError, daemonErrorBody, type DaemonRpc } from "./daemonRpc.js";
import { daemonHttpStatus } from "./plugins.js";

const COMPONENT = z.enum(["graphify"]);
const LOCK_HASH = z.string().regex(/^[a-f0-9]{64}$/);

/** `confirmed` must be the literal true: the page sends it only after the person accepted the shown size. */
const InstallBody = z.object({ confirmed: z.literal(true), lockHash: LOCK_HASH, force: z.boolean().optional() }).strict();
/** The upgrade names the version the page showed; the daemon re-binds it to its check and source. */
const UpgradeBody = z.object({ confirmed: z.literal(true), version: z.string().min(1).max(64) }).strict();
const SettingsBody = z
  .object({
    pythonMirror: z.string().max(2048).nullable().optional(),
    pypiBase: z.string().max(2048).nullable().optional(),
    offline: z.boolean().optional(),
  })
  .strict();

/**
 * The daemon refuses a request that is the caller's fault (no confirmation, a changed offer, a bad mirror
 * address, an unknown component) with a message; those are 4xx. Everything else is a gateway problem.
 */
export function componentHttpStatus(message: string): 400 | 409 | 502 | 503 {
  if (/confirm again/.test(message)) return 409;
  if (message.includes(MIRROR_URL_ERROR)) return 400;
  if (/needs the user's confirmation|must be installed before it can be (upgraded|reverted)|downloads are turned off|is not newer than|Unknown component|invalid (pythonMirror|pypiBase|offline)|invalid candidate lock hash|not a removable stale candidate|component install is running/.test(message)) return 400;
  return daemonHttpStatus(message);
}

async function json<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false, response: c.json({ error: "request body must be valid JSON" }, 400) };
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data };
  const detail = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(body)"}: ${issue.message}`).join("; ");
  return { ok: false, response: c.json({ error: `invalid request: ${detail}` }, 400) };
}

export function componentRoutes(deps: { daemon: DaemonRpc }): Hono {
  const app = new Hono();

  async function pass(c: Context, method: string, params: unknown) {
    try {
      const result = await deps.daemon.call(method, params, COMPONENT_RPC_TIMEOUT_MS);
      if (!result || typeof result !== "object" || Array.isArray(result)) return c.json({ error: `${method} returned an invalid result` }, 502);
      return c.json(result as Record<string, unknown>);
    } catch (error) {
      if (error instanceof DaemonRpcError) return c.json(daemonErrorBody(error), componentHttpStatus(error.message));
      throw error;
    }
  }

  app.get("/components", (c) => pass(c, "components.status", {}));

  app.post("/components/:name/install", async (c) => {
    const name = COMPONENT.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "unknown component" }, 404);
    const body = await json(c, InstallBody);
    if (!body.ok) return body.response;
    return pass(c, "components.install", { name: name.data, confirmed: true, lockHash: body.data.lockHash, ...(body.data.force === true ? { force: true } : {}) });
  });

  app.post("/components/:name/upgrade", async (c) => {
    const name = COMPONENT.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "unknown component" }, 404);
    const body = await json(c, UpgradeBody);
    if (!body.ok) return body.response;
    return pass(c, "components.upgrade", { name: name.data, confirmed: true, version: body.data.version });
  });

  app.post("/components/:name/revert", async (c) => {
    const name = COMPONENT.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "unknown component" }, 404);
    return pass(c, "components.revert", { name: name.data });
  });

  app.post("/components/:name/check", async (c) => {
    const name = COMPONENT.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "unknown component" }, 404);
    return pass(c, "components.check", { name: name.data });
  });

  app.delete("/components/:name/candidates/:lockHash", async (c) => {
    const name = COMPONENT.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "unknown component" }, 404);
    const lockHash = LOCK_HASH.safeParse(c.req.param("lockHash"));
    if (!lockHash.success) return c.json({ error: "invalid candidate lock hash" }, 400);
    return pass(c, "components.deleteCandidate", { name: name.data, lockHash: lockHash.data });
  });

  app.post("/components/:name/cancel", async (c) => {
    const name = COMPONENT.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "unknown component" }, 404);
    return pass(c, "components.cancel", { name: name.data });
  });

  app.patch("/components/:name/settings", async (c) => {
    const name = COMPONENT.safeParse(c.req.param("name"));
    if (!name.success) return c.json({ error: "unknown component" }, 404);
    const body = await json(c, SettingsBody);
    if (!body.ok) return body.response;
    return pass(c, "components.configure", { name: name.data, ...body.data });
  });

  app.get("/agent-clis", (c) => pass(c, "agents.detect", {}));

  return app;
}
