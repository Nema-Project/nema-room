import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startGateway } from "../src/gateway.js";
import { holdPublicPort } from "../src/publicPort.js";
import { startLocalRuntime } from "../src/runtime.js";
import { SessionManager } from "../src/session.js";

const dirs: string[] = [];
const servers: net.Server[] = [];
const tempDir = () => dirs[dirs.push(mkdtempSync(join(tmpdir(), "nema-port-"))) - 1]!;
async function hold(dir: string) {
  const held = await holdPublicPort(dir);
  servers.push(held.listener);
  return held;
}
const stored = (dir: string) => readFileSync(join(dir, "public-port"), "utf8").trim();
afterEach(async () => {
  vi.unstubAllEnvs().restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("uses the stored port again, also right after a connection the server closed (TIME_WAIT)", async () => {
  const dir = tempDir();
  const first = await hold(dir);
  await once(net.connect(first.port, "127.0.0.1").on("error", () => {}).resume(), "close");
  await once(first.listener.close(), "close");
  expect((await hold(dir)).port).toBe(first.port);
});

it.each(["127.0.0.1", "::1", "0.0.0.0", "::"])("moves to a new port and stores it when %s has a listener", async (host) => {
  const dir = tempDir();
  const first = await hold(dir);
  await once(first.listener.close(), "close");
  servers.push(net.createServer().listen(first.port, host));
  await once(servers.at(-1)!, "listening");
  // The probe misses this one, as if the listener came right after it: only the bind fails.
  if (host === "127.0.0.1") vi.spyOn(net, "connect").mockImplementation(() => new net.Socket().destroy(new Error("refused")));
  const next = await hold(dir);
  expect(next.port).not.toBe(first.port);
  expect(stored(dir)).toBe(String(next.port));
});

it.each(["", "garbage", "80", "70000", "4000 5000"])("replaces the stored value %j", async (value) => {
  const dir = tempDir();
  writeFileSync(join(dir, "public-port"), value);
  const { port } = await hold(dir);
  expect(stored(dir)).toBe(String(port));
});

it.each([["0.0.0.0", 0], ["127.0.0.1", 1]])("the gateway refuses a listener on %s with its port off by %i", async (host, offset) => {
  const listener = net.createServer((socket) => socket.end("caller"));
  servers.push(listener.listen(0, host));
  await once(listener, "listening");
  const { port } = listener.address() as net.AddressInfo;
  const target = "http://127.0.0.1:1";
  await expect(startGateway({
    webTarget: target, hubTarget: target, session: new SessionManager(), port: port - offset, listener, privateGatewayCredential: "a".repeat(64),
  })).rejects.toThrow("Gateway listener must be bound to 127.0.0.1");
  // Still the caller's socket: no gateway answers on it.
  const [data] = await once(net.connect(port, "127.0.0.1"), "data");
  expect(String(data)).toBe("caller");
});

it("gives a second home another port when both stored the same one, even if it cannot store it", async () => {
  const [a, b] = [tempDir(), tempDir()];
  const first = await hold(a);
  writeFileSync(join(b, "public-port"), String(first.port));
  chmodSync(b, 0o500);
  expect((await hold(b)).port).not.toBe(first.port);
  chmodSync(b, 0o700);
});

// Windows needs the built guardian; the cases above cover the port there.
it.skipIf(process.platform === "win32")("keeps the address over a core restart and never stores an explicit port", async () => {
  const [home, assetsDir] = [tempDir(), tempDir()];
  cpSync("apps/local/test/fixtures", join(assetsDir, "fixtures"), { recursive: true });
  const { version } = JSON.parse(readFileSync("apps/cli/package.json", "utf8")) as { version: string };
  writeFileSync(join(assetsDir, "runtime-manifest.json"), JSON.stringify({
    schemaVersion: 1, version, platform: process.platform, arch: process.arch, licenses: "fixtures",
    coreEntry: "fixtures/core-child.mjs", cliEntry: "fixtures/fake-cli.mjs", webEntry: "fixtures/fake-web.mjs",
  }));
  vi.stubEnv("ELECTRON_RUN_AS_NODE", "1"); // no bundled Node in the payload: children use this one
  vi.stubEnv("CODEX_HOME", join(home, "codex"));
  const run = async (webPort?: number) => {
    const runtime = await startLocalRuntime({ home, assetsDir, webPort });
    expect((await fetch(runtime.origin).finally(() => runtime.close())).status).toBe(401);
    return runtime.origin;
  };
  const first = await run();
  expect(await run(0)).not.toBe(first);
  expect(await run()).toBe(first);
}, 60_000);
