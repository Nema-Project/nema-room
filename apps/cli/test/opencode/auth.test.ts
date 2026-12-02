import { describe, expect, test, vi } from "vitest";
import { judgeOpencodeAuth, readOpencodeAuthState } from "../../src/opencode/auth.js";

describe("OpenCode sign-in probe", () => {
  test("the CLI's own signed-out sentence means signed_out", () => {
    expect(judgeOpencodeAuth({ ok: true, stdout: "No authenticated integrations\n" })).toBe("signed_out");
    expect(judgeOpencodeAuth({ ok: true, stdout: "  \n" })).toBe("signed_out");
  });

  test("any listed integration means signed_in, without reading its name", () => {
    expect(judgeOpencodeAuth({ ok: true, stdout: "OpenCode Go  OpenCode Go  stored\n" })).toBe("signed_in");
  });

  test("a failed command is an error, not a sign-out", () => {
    expect(judgeOpencodeAuth({ ok: false, stdout: "" })).toBe("error");
  });

  test("a runner that throws is an error", async () => {
    expect(await readOpencodeAuthState({ bin: "opencode", run: async () => { throw new Error("boom"); } })).toBe("error");
  });

  test("passes the configured binary to the runner", async () => {
    const run = vi.fn(async () => ({ ok: true, stdout: "OpenCode Go  OpenCode Go  stored" }));
    expect(await readOpencodeAuthState({ bin: "/opt/opencode", run })).toBe("signed_in");
    expect(run).toHaveBeenCalledWith("/opt/opencode");
  });
});
