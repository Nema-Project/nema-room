import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test, vi } from "vitest";
import { startMcpServer } from "../src/mcp/server.js";

test.each([
  ["daemon 未连接", 503, "The daemon is not connected"],
  ["daemon 已断开", 503, "The daemon is not connected"],
  ["daemon 响应超时", 503, "The daemon is not connected"],
  ["other hub error", 502, "other hub error"],
])("renders plugin-list 503 at startup and preserves tool-result text (%s)", async (error, status, terminalMessage) => {
  const fetch = vi.fn(async () => Response.json({ error }, { status }));
  vi.stubGlobal("fetch", fetch);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  try {
    await startMcpServer({ hubUrl: "http://hub.test", runToken: "test-token" }, serverTransport);
    await client.connect(clientTransport);
    expect(fetch).toHaveBeenCalledWith("http://hub.test/room/plugins", expect.objectContaining({ method: "GET" }));
    expect(stderr).toHaveBeenCalledWith(`Cannot list plugin functions: ${terminalMessage}`);
    expect(await client.callTool({ name: "list_entries", arguments: {} })).toMatchObject({
      isError: true,
      content: [{ type: "text", text: error }],
    });
  } finally {
    await client.close();
    stderr.mockRestore();
    vi.unstubAllGlobals();
  }
});
