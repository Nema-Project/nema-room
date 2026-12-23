import { readFileSync, renameSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

/** The public port this home used last. Anything but one unprivileged TCP port counts as no port. */
function readStoredPort(file: string): number | null {
  let text: string;
  try { text = readFileSync(file, "utf8").trim(); } catch { return null; }
  return /^\d{4,5}$/.test(text) && Number(text) >= 1024 && Number(text) <= 65535 ? Number(text) : null;
}

/**
 * A 127.0.0.1 bind can succeed next to a listener on ::1 or on all addresses, so ask both loopbacks first.
 * No answer in time counts as free: Windows retries a refused loopback connection for about two seconds.
 */
function answers(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value: boolean) => { socket.destroy(); resolve(value); };
    socket.once("connect", () => done(true)).once("error", () => done(false)).setTimeout(250, () => done(false));
  });
}

function listen(port: number): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    // Until the gateway takes this socket over, an early connection is dropped instead of left waiting.
    const server = net.createServer((socket) => socket.destroy());
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => { server.off("error", reject); resolve(server); });
  });
}

/**
 * Browser storage belongs to an origin, so a home keeps its public port across restarts (#462).
 * Returns a listener that already holds the port: checking first and binding later would leave a gap.
 * A port that cannot be used is replaced at once by a free one; a port that cannot be stored never stops startup.
 */
export async function holdPublicPort(dataDir: string): Promise<{ port: number; listener: net.Server }> {
  const file = join(dataDir, "public-port");
  const stored = readStoredPort(file);
  let listener: net.Server | undefined;
  if (stored !== null && !(await Promise.all([answers(stored, "127.0.0.1"), answers(stored, "::1")])).includes(true)) {
    listener = await listen(stored).catch(() => undefined);
  }
  listener ??= await listen(0);
  const { port } = listener.address() as net.AddressInfo;
  if (port !== stored) {
    try {
      writeFileSync(`${file}.tmp`, `${port}\n`, { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch { /* the next start picks a free port again */ }
  }
  return { port, listener };
}
