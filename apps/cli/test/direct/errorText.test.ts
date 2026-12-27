import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { TaskAssign } from "@nema/shared";
import { saveConfig, type NemaConfig } from "../../src/config.js";
import { Runner, type AgentAdapter, type AgentResult } from "../../src/daemon/runner.js";
import { CodexDirectAdapter } from "../../src/direct/adapter.js";
import { saveByokKey } from "../../src/direct/byok.js";
import { BYOK_PROFILE } from "../../src/direct/transport.js";
import { withoutSecrets } from "../../src/secrets/errorText.js";
import { json, sse, startFakeResponsesServer, type FakeResponsesServer, type Reply } from "../fixtures/fake-responses-server.js";

const KEY = "made-up/0123456789+abcdefghij\"klmnop";
const config: NemaConfig = { adapter: "codex-direct", reasoningEffort: "medium", authMode: "byok", model: "m" };
const task: TaskAssign = { type: "task.assign", taskId: "t", workspaceId: "w", adapter: "auto", confidential: true, prompt: "p", runToken: "r", hubUrl: "http://127.0.0.1:9", pluginTools: [] };
const run = (a: AgentAdapter) => new Promise<AgentResult>((done) => new Runner([a], () => config).enqueue(task, () => {}, done));
const text = (status: number, body: string): Reply => (res) => void res.writeHead(status).end(body);

const direct = () => new CodexDirectAdapter({ nemaHome: home, version: "1", profile: { ...BYOK_PROFILE, baseUrl: server.baseUrl } });

let home: string;
let server: FakeResponsesServer;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "nema-error-text-"));
  saveConfig(home, config);
  saveByokKey(home, KEY);
  server = await startFakeResponsesServer();
});
afterEach(async () => {
  await server.close();
  rmSync(home, { recursive: true, force: true });
});

test.each<[string, Reply, string]>([
  ["400 JSON", json(400, { error: { message: `bad key ${KEY}`, code: "bad" } }), "HTTP 400 bad: bad key [redacted]"],
  ["403 JSON", json(403, { error: { message: `Bearer ${KEY} refused` } }), "HTTP 403: Bearer [redacted] refused"],
  ["400 text", text(400, `bad key ${KEY}`), "HTTP 400: bad key [redacted]"],
  ["403 long text cut inside", text(403, `${"-".repeat(290)}${KEY}${"-".repeat(9000)}`), `HTTP 403: ${"-".repeat(290)}[redacted]`],
  ["failed stream", sse([{ type: "response.failed", response: { error: { code: "bad", message: KEY } } }]), "bad: [redacted]"],
])("keeps the account's own credential out of a provider's error text: %s", async (_name, reply, detail) => {
  server.responses(reply);
  expect(await run(direct())).toMatchObject({ ok: false, error: `模型接口错误：${detail}`, code: "model.api-error", params: { detail } });
});

test("the runner reads the stored credential for a text the transport passed on", async () => {
  const reply = sse([{ type: "response.incomplete", response: { incomplete_details: { reason: KEY } } }]);
  server.responses(reply, reply, reply, reply);
  expect(await run(direct())).toMatchObject({ code: "run.incomplete", error: expect.stringContaining("（[redacted]）") });
});

test("the runner cleans the failure of any adapter that names its credential, and leaves a reply alone", async () => {
  const adapter = (result: AgentResult): AgentAdapter => ({ name: "codex-direct", run: async (_t, _e, _s, _o, onCredential) => (onCredential?.(() => [KEY]), result) });
  expect(await run(adapter({ ok: false, error: `x ${KEY}`, code: "c", params: { detail: KEY, n: 1 } }))).toEqual({ ok: false, error: "x [redacted]", code: "c", params: { detail: "[redacted]", n: 1 } });
  expect(await run(adapter({ ok: true, reply: KEY }))).toEqual({ ok: true, reply: KEY });
});

test("knows the written forms of a credential, and no others", () => {
  const url = encodeURIComponent(KEY);
  for (const form of [JSON.stringify(KEY).slice(1, -1), url, url.toLowerCase(), Buffer.from(KEY).toString("base64").replace(/=+$/, "")]) expect(withoutSecrets(`a ${form} b`, [KEY])).toBe("a [redacted] b");
  expect(withoutSecrets("made...klmnop made-up/0123456789... xxxxxlmnop", [KEY])).toBe("made...[redacted] [redacted]... xxxx[redacted]");
  for (const same of ["made...mnop", "made-up ****mnop", "an ordinary text"]) expect(withoutSecrets(same, [KEY, "", "ordinar"])).toBe(same);
});
