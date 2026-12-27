import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { MAX_PARAM_LENGTH, type TaskAssign } from "@nema/shared";
import { saveConfig, type NemaConfig } from "../../src/config.js";
import { CodexDirectAdapter } from "../../src/direct/adapter.js";
import { ByokTokenSource, saveByokKey } from "../../src/direct/byok.js";
import { BYOK_PROFILE, listModels, ModelQuotaError, streamResponse } from "../../src/direct/transport.js";
import { attachmentRejection } from "../../src/direct/attachmentErrors.js";
import { AuthStore } from "../../src/direct/authStore.js";
import { storedSecrets } from "../../src/routing/accountAuth.js";
import { classifyFailure } from "../../src/routing/errors.js";
import { startWithoutSecrets, withoutSecrets } from "../../src/secrets/errorText.js";
import { json, sse, startFakeResponsesServer, type FakeResponsesServer, type Reply } from "../fixtures/fake-responses-server.js";

const KEY = "made-up/0123456789+abcdefghij\"klmnop";
const config: NemaConfig = { adapter: "codex-direct", reasoningEffort: "medium", authMode: "byok", model: "m" };
const task: TaskAssign = { type: "task.assign", taskId: "t", workspaceId: "w", adapter: "auto", confidential: true, prompt: "p", runToken: "r", hubUrl: "http://127.0.0.1:9", pluginTools: [] };
const text = (status: number, body: string): Reply => (res) => void res.writeHead(status).end(body);

const profile = () => ({ ...BYOK_PROFILE, baseUrl: server.baseUrl });
const ctx = () => ({ auth: new ByokTokenSource(home), profile: profile(), version: "1", signal: new AbortController().signal });
const call = () => streamResponse({ model: "m", instructions: "", input: [], tools: [], reasoning: { effort: "low", summary: "auto" }, sessionId: "s" }, ctx());

let home: string;
let server: FakeResponsesServer;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "nema-error-text-"));
  saveConfig(home, config);
  saveByokKey(home, KEY);
  server = await startFakeResponsesServer();
});
afterEach(async () => {
  vi.unstubAllGlobals();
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
  expect(await new CodexDirectAdapter({ nemaHome: home, version: "1", profile: profile() }).run(task, () => {})).toMatchObject({ ok: false, error: `模型接口错误：${detail}`, code: "model.api-error", params: { detail } });
});

test("cleans the other texts of an answer with the key its request used, also after that key was replaced", async () => {
  server.responses((res) => { saveByokKey(home, "another-made-up-key"); return sse([{ type: "response.incomplete", response: { incomplete_details: { reason: KEY } } }])(res); });
  expect(await call()).toMatchObject({ incompleteReason: "[redacted]" });
  saveByokKey(home, KEY);
  vi.stubGlobal("fetch", async () => new Response(new ReadableStream({ start: (c) => c.error(new Error(`lost ${KEY}`)) })));
  await expect(call()).rejects.toThrow("模型事件流中断：lost [redacted]");
  saveByokKey(home, "made-up-key-0123"); // The parser quotes a body whole only when it is this short.
  vi.stubGlobal("fetch", async () => new Response("made-up-key-0123"));
  await expect(listModels(ctx())).rejects.toThrow(/不是 JSON.*\[redacted\]/);
});

test("the provider's own words decide what kind of failure it is, whatever the key contains", async () => {
  saveByokKey(home, "made-up-context_length_exceeded-insufficient_quota-subscription_sharing_unsupported_capability");
  server.responses(json(400, { error: { code: "context_length_exceeded" } }), json(429, { error: { code: "insufficient_quota" } }), sse([{ type: "error", code: "subscription_sharing_unsupported_capability" }]));
  const context = await call().catch((e: unknown) => e);
  expect(context).toMatchObject({ message: "HTTP 400 [redacted]" });
  expect(classifyFailure(context, { startedOutput: false })).toBe("context");
  await expect(call()).rejects.toBeInstanceOf(ModelQuotaError);
  await expect(call()).rejects.toMatchObject({ status: 400 });
});

test("the provider's own words decide whether it refused an attached file, whatever the key contains", async () => {
  saveByokKey(home, "made-up-unsupported input_file here-param=input[0].content[3]");
  const refs = (["pdf", "image"] as const).map((kind) => ({ id: kind, kind, mime: "", name: `a.${kind}`, size: 1, sha256: "", messageId: "m" }));
  const blocks = [null, null, null, refs[1]!];
  server.responses(json(400, { error: { message: "unsupported input_file here" } }), json(400, { error: { message: "Invalid value", param: "input[0].content[3]" } }));
  const refused = await call().catch((e: unknown) => e);
  expect(attachmentRejection(refused, refs.slice(0, 1))).toMatchObject({ code: "attachment.rejected.pdf", params: { detail: "HTTP 400: [redacted]" } });
  const pointed = await call().catch((e: unknown) => e);
  expect(attachmentRejection(pointed, refs, blocks)).toMatchObject({ code: "attachment.rejected.image", params: { name: "a.image", detail: "HTTP 400: Invalid value; param=[redacted]" } });
  expect(JSON.stringify(pointed)).not.toContain("content[3]");
});

test("shortens a very long message, and still decides on all of it", async () => {
  const long = `bad key ${KEY} ${"-".repeat(1_000_000)}`;
  server.responses(json(400, { error: { message: `${long} maximum context`, code: "bad" } }), sse([{ type: "error", code: "bad", message: `${long} input_file` }]));
  const answer = await call().catch((e: unknown) => e as Error);
  expect((answer as Error).message).toMatch(/^HTTP 400 bad: bad key \[redacted\] -{3000,4000}…$/);
  expect((answer as Error).message.length).toBeLessThan(MAX_PARAM_LENGTH);
  expect(classifyFailure(answer, { startedOutput: false })).toBe("context");
  await expect(call()).rejects.toMatchObject({ message: expect.stringMatching(/-…$/), namesContent: true });
});

test("leaves no part of a credential where a long text is cut", () => {
  for (let before = 3750; before <= 3810; before++) {
    const kept = startWithoutSecrets(`${" ".repeat(before)}${KEY}${" ".repeat(100)}`, [KEY]);
    expect(kept).toMatch(/^ +(\[redacted\]? *|\[[a-z]*)?…$/);
  }
  expect(startWithoutSecrets("-".repeat(3800), [KEY])).toBe("-".repeat(3800));
  expect(startWithoutSecrets(`-${"😀".repeat(3000)}`, [KEY])).toMatch(/^-(😀)+…$/u);
  expect(startWithoutSecrets(`${"😀".repeat(3000)}`, [KEY])).toMatch(/^(😀)+…$/u);
});

test("names the stored credential to the runner without refreshing a login", async () => {
  server.responses(json(400, {}));
  const reads: Parameters<NonNullable<Parameters<CodexDirectAdapter["run"]>[4]>>[0][] = [];
  await new CodexDirectAdapter({ nemaHome: home, version: "1", profile: profile() }).run(task, () => {}, undefined, undefined, (read) => reads.push(read));
  expect(await reads[0]!()).toContain(KEY);
  const refresher = vi.fn();
  const login = new AuthStore(home, refresher);
  expect(await storedSecrets(login)).toEqual([]);
  login.save({ version: 1, mode: "siwc", clientId: "c", tokens: { access_token: "expired-access", refresh_token: "made-up-refresh" }, lastRefresh: "" });
  expect(await storedSecrets(login)).toEqual(["expired-access", "made-up-refresh"]);
  expect(refresher).not.toHaveBeenCalled();
});

test("knows the written forms of a credential, and no others", () => {
  const url = encodeURIComponent(KEY);
  for (const form of [JSON.stringify(KEY).slice(1, -1), url, url.toLowerCase(), Buffer.from(KEY).toString("base64").replace(/=+$/, "")]) expect(withoutSecrets(`a ${form} b`, [KEY])).toBe("a [redacted] b");
  expect(withoutSecrets("made...klmnop made-up/0123456789... xxxxxlmnop", [KEY])).toBe("made...[redacted] [redacted]... xxxx[redacted]");
  for (const same of ["made...mnop", "made-up ****mnop", "an ordinary text"]) expect(withoutSecrets(same, [KEY, "", "ordinar"])).toBe(same);
  expect(withoutSecrets("a made-up-key\ud800-0123 b", ["made-up-key\ud800-0123"])).toBe("a [redacted] b"); // has no URL form
});
