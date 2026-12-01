import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test, vi } from "vitest";
import { startMcpServer } from "../src/mcp/server.js";

const unavailable = "Service temporarily unavailable (HTTP 503)";

test.each<{ error: string; status: number; terminalMessage: string; plainText?: boolean }>([
  { error: "daemon 未连接", status: 503, terminalMessage: unavailable },
  { error: "daemon 已断开", status: 503, terminalMessage: unavailable },
  { error: "daemon 响应超时", status: 503, terminalMessage: unavailable },
  { error: "Scheduled proxy maintenance", status: 503, terminalMessage: unavailable, plainText: true },
  { error: "other hub error", status: 502, terminalMessage: "other hub error" },
])("renders plugin-list startup stderr and preserves tool-result text ($error)", async ({ error, status, terminalMessage, plainText }) => {
  const fetch = vi.fn(async () => plainText ? new Response(error, { status }) : Response.json({ error }, { status }));
  vi.stubGlobal("fetch", fetch);
  const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  try {
    await startMcpServer({ hubUrl: "http://hub.test", runToken: "test-token" }, serverTransport);
    await client.connect(clientTransport);
    expect(fetch).toHaveBeenCalledWith("http://hub.test/room/plugins", expect.objectContaining({ method: "GET" }));
    expect(stderr).toHaveBeenCalledExactlyOnceWith(`Cannot list plugin functions: ${terminalMessage}`);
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
