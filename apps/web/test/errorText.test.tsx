import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAEMON_ERROR, EXCLUSION_REASONS, HUB_ERROR, PROGRESS, SKILL_WARNING, TASK_ERROR } from "@nema/shared";
import { ERROR_KEY, hubErrorText, progressText, storedErrorText, type ProgressLine } from "@/lib/errorText";
import { cancelTask, HubError, listRepos, restoreEntry, retryTask } from "@/lib/hub";
import { I18nProvider, useT } from "@/lib/i18n";

const LOCALES = ["en", "ja", "zh"] as const;
const catalog = (locale: string) =>
  JSON.parse(readFileSync(resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8")) as Record<string, string>;

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

function Show({ error, line }: { error?: unknown; line?: ProgressLine }) {
  const t = useT();
  return <p data-testid="out">{error !== undefined ? hubErrorText(error, t) : progressText(line!, t)}</p>;
}

async function shown(locale: string, props: { error?: unknown; line?: ProgressLine }): Promise<string> {
  localStorage.setItem("nema.locale", locale);
  const { unmount } = render(<I18nProvider><Show {...props} /></I18nProvider>);
  // The provider settles the stored locale in an effect; wait for its rendered language.
  await vi.waitFor(() => expect(document.documentElement.lang).toBe(locale));
  const text = screen.getByTestId("out").textContent ?? "";
  unmount();
  return text;
}

function ShowStored({ stored }: { stored: string }) {
  const t = useT();
  return <p data-testid="out">{storedErrorText(stored, t)}</p>;
}

describe("a coded error kept in a text column (#299 batch 6)", () => {
  async function stored(locale: string, value: string): Promise<string> {
    localStorage.setItem("nema.locale", locale);
    const { unmount } = render(<I18nProvider><ShowStored stored={value} /></I18nProvider>);
    await vi.waitFor(() => expect(document.documentElement.lang).toBe(locale));
    const text = screen.getByTestId("out").textContent ?? "";
    unmount();
    return text;
  }

  it("a stored code is shown in each language; plain, foreign or unknown values show their text", async () => {
    const noOrigin = JSON.stringify({ code: DAEMON_ERROR.repoNoOrigin, text: "没有 origin" });
    for (const locale of LOCALES) expect(await stored(locale, noOrigin)).toBe(catalog(locale)["code.noOrigin"]);
    const branch = JSON.stringify({ code: HUB_ERROR.repoBranchInvalid, text: "主分支名称无效" });
    expect(await stored("ja", branch)).toBe(catalog("ja")["error.repo.branch-invalid"]);
    expect(await stored("en", "fatal: could not read from remote")).toBe("fatal: could not read from remote");
    expect(await stored("zh", JSON.stringify({ code: "repo.some-future-code", text: "fallback" }))).toBe("fallback");
    expect(await stored("en", "{broken")).toBe("{broken");
  });
});

describe("error and progress codes (#299 batch 1)", () => {
  it("every code the hub, daemon and progress lines send has a message in all three catalogs", () => {
    for (const locale of LOCALES) {
      const copy = catalog(locale);
      for (const code of [...Object.values(HUB_ERROR), ...Object.values(DAEMON_ERROR)]) {
        const key = ERROR_KEY[code] ?? `error.${code}`;
        expect(copy[key], `${locale} ${key}`).toBeTruthy();
      }
      for (const code of [...Object.values(PROGRESS), ...Object.values(SKILL_WARNING)]) expect(copy[`progress.${code}`], `${locale} progress.${code}`).toBeTruthy();
    }
  });

  it("every task failure code, exclusion reason and attachment kind has a message in all three catalogs (#299 batch 3a)", () => {
    for (const locale of LOCALES) {
      const copy = catalog(locale);
      for (const code of Object.values(TASK_ERROR)) expect(copy[`error.${code}`], `${locale} error.${code}`).toBeTruthy();
      for (const reason of EXCLUSION_REASONS) expect(copy[`route.exclusion.${reason}`], `${locale} route.exclusion.${reason}`).toContain("{accounts}");
      for (const key of ["route.need.image", "route.need.pdf", "route.need.separator"]) expect(copy[key], `${locale} ${key}`).toBeTruthy();
    }
  });

  it("the commands and config keys a task failure names are kept verbatim in every language", () => {
    const verbatim: Record<string, string[]> = {
      [TASK_ERROR.authNotLoggedIn]: ["nema auth login"],
      [TASK_ERROR.authReloginRequired]: ["nema auth login"],
      [TASK_ERROR.authLoginFileUnusable]: ["nema auth login"],
      [TASK_ERROR.byokKeyMissing]: ["nema auth byok"],
      [TASK_ERROR.byokKeyInvalid]: ["nema auth byok"],
      [TASK_ERROR.byokModelRequired]: ["nema config set model <名称>"],
      [TASK_ERROR.claudeTokenMissing]: ["claude setup-token", "nema auth claude"],
      [TASK_ERROR.codexLoginMissing]: ["codex login"],
      [TASK_ERROR.codexLoginNoTokens]: ["codex login"],
      [TASK_ERROR.codexLoginRejected]: ["~/.codex/auth.json"],
      [TASK_ERROR.configByokBaseUrl]: ["byokBaseUrl", "http://127.0.0.1", "http://localhost"],
      [TASK_ERROR.accountsFileUnusable]: ["accounts.json"],
      // #299 batch 3b: the adapter names an attachment refusal suggests switching to.
      [TASK_ERROR.attachmentUnsupportedImage]: ["claude-code", "codex-direct", "{adapter}", "{names}"],
      [TASK_ERROR.attachmentSupportUnknownImage]: ["claude-code", "codex-direct", "{adapter}", "{names}"],
      [TASK_ERROR.attachmentUnsupportedPdf]: ["codex-direct", "{adapter}", "{names}"],
      [TASK_ERROR.attachmentSupportUnknownPdf]: ["codex-direct", "{adapter}", "{names}"],
      [TASK_ERROR.attachmentRejectedPdf]: ["{name}", "{detail}"],
      [TASK_ERROR.attachmentRejectedImage]: ["{name}", "{detail}"],
      [TASK_ERROR.attachmentRejectedUnspecified]: ["{names}", "{detail}"],
    };
    for (const locale of LOCALES) {
      const copy = catalog(locale);
      for (const [code, parts] of Object.entries(verbatim)) {
        for (const part of parts) expect(copy[`error.${code}`], `${locale} error.${code}`).toContain(part);
      }
    }
  });

  it("a coded hub error is shown in the page's language, with its params", async () => {
    const error = new HubError(409, "本 workspace 已有用途为 web 的仓库", undefined, { code: "repo.label-taken", params: { label: "web" } });
    expect(await shown("en", { error })).toBe("This workspace already has a repository labelled web.");
    expect(await shown("ja", { error })).toBe(catalog("ja")["error.repo.label-taken"]!.replace("{label}", "web"));
  });

  it("an uncoded error, or a code the catalog does not know, keeps the hub's text", async () => {
    expect(await shown("en", { error: new HubError(400, "旧 hub 的原文") })).toBe("旧 hub 的原文");
    expect(await shown("en", { error: new HubError(400, "未知代码的原文", undefined, { code: "repo.not-yet-known" }) })).toBe("未知代码的原文");
    expect(await shown("en", { error: new Error("plain") })).toBe("plain");
  });

  it("a changed component offer reuses the component copy from #297", async () => {
    const error = new HubError(400, "the component offer changed; confirm again", undefined, { code: "components.offer-changed" });
    for (const locale of LOCALES) expect(await shown(locale, { error })).toBe(catalog(locale)["components.reason.offerChanged"]);
  });

  it("a failed update re-check is shown as the check failing, not as a changed offer (#367)", async () => {
    const error = new HubError(400, "the update check failed; try again later", undefined, { code: "components.update-check-failed" });
    for (const locale of LOCALES) {
      expect(await shown(locale, { error })).toBe(catalog(locale)["components.reason.updateCheckFailed"]);
      expect(await shown(locale, { error })).not.toBe(catalog(locale)["components.reason.offerChanged"]);
    }
  });

  it("an error class of another client is read by shape, and a Node code is not a UI code", async () => {
    expect(await shown("en", { error: Object.assign(new Error("gone"), { code: "ENOENT" }) })).toBe("gone");
    expect(await shown("en", { error: Object.assign(new Error("x"), { code: "repo.label-invalid" }) })).toBe(catalog("en")["error.repo.label-invalid"]);
  });

  it("Graphify facts still win over the plain text", async () => {
    const error = new HubError(503, "graphify 未安装", { code: "graphify-interrupted" }, { code: "daemon.timed-out" });
    expect(await shown("en", { error })).toBe(catalog("en")["components.state.interrupted"]);
  });

  it("the hub client reads code and params from the error body and drops malformed ones", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "不是 git 仓库的根目录", code: "repo.not-git-root", params: { path: "/x", bad: { n: 1 } } }), { status: 400 })));
    const coded = await listRepos("ws").catch((e: unknown) => e);
    expect(coded).toBeInstanceOf(HubError);
    expect(coded).toMatchObject({ message: "不是 git 仓库的根目录", code: "repo.not-git-root", params: { path: "/x" } });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "x", code: "<b>", params: { a: "1" } }), { status: 400 })));
    const malformed = await listRepos("ws").catch((e: unknown) => e) as HubError;
    expect(malformed.code).toBeUndefined();
    expect(malformed.params).toBeUndefined();
  });

  it("an action the older hub has no route for says to upgrade the hub; a missing task does not (#445)", async () => {
    const answer = (body: string, type: string) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 404, headers: { "content-type": type } })));
    const failure = (call: Promise<unknown>) => call.then(() => null, (e: unknown) => e);
    answer("404 Not Found", "text/plain; charset=UTF-8");
    for (const call of [cancelTask, retryTask]) {
      const error = await failure(call("ws", "t1"));
      for (const locale of LOCALES) expect(await shown(locale, { error })).toBe(catalog(locale)["error.hub.outdated"]);
    }
    answer("<h1>404</h1>", "text/html"); // a proxy's page says nothing about the hub
    expect(await shown("en", { error: await failure(cancelTask("ws", "t1")) })).toBe("hub request failed (404)");
    answer(JSON.stringify({ error: "task not found: t1" }), "application/json");
    expect(await shown("en", { error: await failure(retryTask("ws", "t1")) })).toBe("task not found: t1");
    // v0.3.8 restores diagrams only.
    answer(JSON.stringify({ error: "diagram R-1 not found" }), "application/json");
    expect(await shown("en", { error: await failure(restoreEntry("ws", "R-1")) })).toBe(catalog("en")["error.hub.outdated"]);
    answer(JSON.stringify({ error: "diagram G-1 not found" }), "application/json");
    expect(await shown("en", { error: await failure(restoreEntry("ws", "G-1")) })).toBe("diagram G-1 not found");
  });

  it("an account switch reuses the route failure phrases", async () => {
    const line: ProgressLine = { text: "a 被限流，改用 b", code: "route.switch", params: { from: "a", to: "b", reason: "rate_limit" } };
    expect(await shown("en", { line: { ...line, params: { ...line.params, from: "默认账户" } } })).toContain("Default account was");
    expect(await shown("en", { line })).toBe("a was rate limited; switching to b");
    const unknownReason: ProgressLine = { ...line, params: { from: "a", to: "b", reason: "weird" } };
    expect(await shown("en", { line: unknownReason })).toBe(`a ${catalog("en")["route.failure.unknown"]}; switching to b`);
  });

  it("a list line localises each item and keeps an uncoded item's text", async () => {
    const line: ProgressLine = {
      text: "部分 Skill 未载入：…",
      code: "skills.not-loaded",
      items: [{ text: "web：仓库位置已不是绑定时的那个仓库", code: "skill.repo-moved", params: { repo: "web" } }, { text: "x: EACCES" }],
    };
    expect(await shown("en", { line })).toBe("Some Skills were not loaded: web: the folder is no longer the repository that was bound; its Skills are skipped; x: EACCES");
  });

  it("an uncoded line, or one with an unknown code, is shown as the daemon wrote it", async () => {
    expect(await shown("en", { line: { text: "调用 foo" } })).toBe("调用 foo");
    expect(await shown("en", { line: { text: "未来的进度", code: "future.thing" } })).toBe("未来的进度");
  });
});
