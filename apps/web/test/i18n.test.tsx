import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, act } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { ENTRY_KINDS, type ComponentFailureReason, type GraphifyError, type GraphifyUnavailableStatus } from "@nema/shared";
import { graphifyErrorText } from "@/lib/graphifyText";
import { I18nProvider, detectLocale, useLocale, useT } from "@/lib/i18n";

function Probe() {
  const t = useT();
  const [locale, setLocale] = useLocale();
  return (
    <div>
      <span data-testid="locale">{locale}</span>
      <span data-testid="a">{t("a")}</span>
      <span data-testid="b">{t("b", { n: 3 })}</span>
      <span data-testid="c">{t("missing.key")}</span>
      <button onClick={() => setLocale("zh")}>zh</button>
    </div>
  );
}

const messages = { en: { a: "A-en", b: "B-en {n}" }, ja: { a: "A-ja" }, zh: { a: "A-zh", b: "B-zh {n}" } };

beforeEach(() => {
  localStorage.clear();
  document.documentElement.lang = "";
});

it.each(["en", "zh", "ja"])("%s has a word for every entry kind (#473)", (locale) => {
  const catalog = JSON.parse(readFileSync(resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8")) as Record<string, string>;
  expect(ENTRY_KINDS.filter((kind) => !catalog[`kind.${kind}`])).toEqual([]);
});

describe("detectLocale", () => {
  it("maps languages", () => {
    expect(detectLocale(["ja-JP", "en"])).toBe("ja");
    expect(detectLocale(["zh-TW"])).toBe("zh");
    expect(detectLocale(["fr"])).toBe("en");
    expect(detectLocale([])).toBe("en");
  });
});

describe("I18nProvider", () => {
  it("falls back to en for keys missing in the active locale, then to the key", async () => {
    localStorage.setItem("nema.locale", "ja");
    render(
      <I18nProvider messages={messages}>
        <Probe />
      </I18nProvider>,
    );
    expect(await screen.findByText("A-ja")).toBeTruthy();
    expect(screen.getByTestId("b").textContent).toBe("B-en 3");
    expect(screen.getByTestId("c").textContent).toBe("missing.key");
    expect(document.documentElement.lang).toBe("ja");
  });

  it("persists the chosen locale and updates <html lang>", async () => {
    render(
      <I18nProvider messages={messages}>
        <Probe />
      </I18nProvider>,
    );
    await act(async () => screen.getByText("zh").click());
    expect(localStorage.getItem("nema.locale")).toBe("zh");
    expect(screen.getByTestId("locale").textContent).toBe("zh");
    expect(document.documentElement.lang).toBe("zh");
  });

  it("ignores an invalid stored locale", async () => {
    localStorage.setItem("nema.locale", "xx");
    render(
      <I18nProvider messages={messages}>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId("locale").textContent).toBe("en");
  });
});

describe("plural forms", () => {
  function Replies({ n }: { n: number }) {
    const t = useT();
    return <p>{t("thread.replyCount", { n })} | {t("thread.replies", { n })}</p>;
  }

  it.each([
    ["en", 0, "0 replies"],
    ["en", 1, "1 reply"],
    ["en", 2, "2 replies"],
    ["ja", 1, "返信 1 件"],
    ["ja", 2, "返信 2 件"],
    ["zh", 1, "1 条回复"],
    ["zh", 2, "2 条回复"],
  ])("%s: %i reads %s", async (locale, n, text) => {
    localStorage.setItem("nema.locale", locale);
    render(<I18nProvider><Replies n={n} /></I18nProvider>);
    expect(await screen.findByText(`${text} | ${text}`)).toBeTruthy();
  });

  function Counts({ n }: { n: number }) {
    const t = useT();
    return <p>{t("wp.card", { n })} | {t("sidebar.openQuestions", { n })}</p>;
  }

  it.each([
    ["en", 0, "0 tasks | 0 open questions"],
    ["en", 1, "1 task | 1 open question"],
    ["en", 2, "2 tasks | 2 open questions"],
    ["ja", 1, "1 件のタスク | 未確認の質問 1 件"],
    ["zh", 1, "1 个任务 | 1 个待确认问题"],
  ])("%s: %i reads %s (#448)", async (locale, n, text) => {
    localStorage.setItem("nema.locale", locale);
    render(<I18nProvider><Counts n={n} /></I18nProvider>);
    expect(await screen.findByText(text)).toBeTruthy();
  });
});

describe("message files", () => {
  const load = (l: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, `../messages/${l}.json`), "utf8")) as Record<string, string>;
  const exact: Record<string, { zh: string; ja: string; en: string }> = {
    "basis.stated": { zh: "用户说过", ja: "発言あり", en: "Stated" },
    "basis.decided": { zh: "用户决定", ja: "決定済み", en: "Decided" },
    "basis.inferred": { zh: "推断", ja: "推測", en: "Inferred" },
    "know.stale": { zh: "可能过时", ja: "古い可能性", en: "May be outdated" },
    "detail.basis": { zh: "依据", ja: "根拠", en: "Basis" },
    "detail.ingestedAt": { zh: "进库时间", ja: "登録日時", en: "Added" },
    "detail.confirmedAt": { zh: "最后确认", ja: "最終確認", en: "Last confirmed" },
    "detail.confirm": { zh: "确认仍有效", ja: "有効と確認", en: "Confirm still valid" },
    "detail.confirmFirst": { zh: "确认此条目", ja: "この項目を確認", en: "Confirm this entry" },
    "detail.quotes": { zh: "原文摘录", ja: "原文の抜粋", en: "Quotes" },
    "author.system": { zh: "系统", ja: "システム", en: "System" },
  };
  it("have identical key sets", () => {
    const en = load("en");
    const ja = load("ja");
    const zh = load("zh");
    expect(Object.keys(ja).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
    for (const [key, value] of Object.entries(exact)) {
      expect(en[key]).toBe(value.en);
      expect(ja[key]).toBe(value.ja);
      expect(zh[key]).toBe(value.zh);
    }
  });

  it("every new key exists in ja, en and zh", () => {
    const en = load("en");
    const ja = load("ja");
    const zh = load("zh");
    const keys: Record<string, { zh: string; ja: string; en: string }> = {
      "know.workpackages": { zh: "开发包", ja: "開発パッケージ", en: "Work packages" },
      "wp.generate": { zh: "生成开发包", ja: "開発パッケージを作成", en: "Generate work package" },
      "wp.select": { zh: "选需求生成开发包", ja: "要件を選んで開発パッケージを作成", en: "Pick requirements for a work package" },
      "wp.generateSelected": { zh: "为所选需求生成开发包", ja: "選択した要件で作成", en: "Generate for selected" },
      "wp.blocked": { zh: "待澄清", ja: "確認待ち", en: "Needs answers" },
      "wp.status.draft": { zh: "草稿", ja: "下書き", en: "Draft" },
      "wp.status.approved": { zh: "已批准", ja: "承認済み", en: "Approved" },
      "wp.status.in_progress": { zh: "进行中", ja: "進行中", en: "In progress" },
      "wp.status.done": { zh: "已完成", ja: "完了", en: "Done" },
      "wp.status.dropped": { zh: "已放弃", ja: "中止", en: "Dropped" },
      "wp.tab.overview": { zh: "概览", ja: "概要", en: "Overview" },
      "wp.tab.spec": { zh: "Spec", ja: "Spec", en: "Spec" },
      "wp.tab.plan": { zh: "Plan", ja: "Plan", en: "Plan" },
      "wp.tab.history": { zh: "历史", ja: "履歴", en: "History" },
      "wp.approve": { zh: "批准", ja: "承認", en: "Approve" },
      "wp.regenerate": { zh: "重新生成", ja: "再生成", en: "Regenerate" },
      "wp.drop": { zh: "放弃", ja: "中止", en: "Drop" },
      "wp.edit": { zh: "编辑", ja: "編集", en: "Edit" },
      "wp.save": { zh: "保存", ja: "保存", en: "Save" },
      "grill.strict": { zh: "严格：影响实现的问题都先问", ja: "厳格：実装に影響する点はすべて先に確認", en: "Strict: ask everything that affects implementation" },
      "grill.lenient": { zh: "宽松：只在决策冲突时停下", ja: "緩め：決定が矛盾するときだけ止まる", en: "Lenient: stop only on conflicting decisions" },
      "grill.extraRules": { zh: "补充追问规则", ja: "追加の確認ルール", en: "Extra questioning rules" },
      "sidebar.appSettings": { zh: "应用设置", ja: "アプリ設定", en: "App settings" },
      "appSettings.title": { zh: "应用设置", ja: "アプリ設定", en: "App settings" },
      "appSettings.back": { zh: "返回对话", ja: "会話に戻る", en: "Back to conversation" },
      "appSettings.tabs": { zh: "设置分类", ja: "設定の項目", en: "Settings sections" },
      "appSettings.tab.model": { zh: "模型", ja: "モデル", en: "Model" },
      "appSettings.tab.plugins": { zh: "插件", ja: "プラグイン", en: "Plugins" },
      "appSettings.tab.general": { zh: "通用", ja: "一般", en: "General" },
      "appSettings.tab.about": { zh: "关于", ja: "情報", en: "About" },
      "appSettings.loginItem": { zh: "开机自启动", ja: "ログイン時に起動", en: "Open at login" },
      "appSettings.loginItemHelp": {
        zh: "登录这台电脑时打开 Nema Room。",
        ja: "このコンピューターへのログイン時に Nema Room を開きます。",
        en: "Open Nema Room when you sign in on this computer.",
      },
      "appSettings.loginItemUnavailable": {
        zh: "开机自启动只在桌面应用里可用。这个浏览器会话不能修改它。",
        ja: "ログイン時の起動はデスクトップアプリだけで使えます。このブラウザーセッションでは変更できません。",
        en: "Open at login is available in the desktop app. This browser session cannot change it.",
      },
      "appSettings.loginItemError": {
        zh: "开机自启动没有保存成功。",
        ja: "ログイン時の起動設定を保存できませんでした。",
        en: "The login setting could not be saved.",
      },
      "appSettings.aboutUnavailable": {
        zh: "这个会话里没有版本信息。",
        ja: "このセッションではバージョンを表示できません。",
        en: "Version details are not available in this session.",
      },
      "plugins.title": { zh: "扩展管理", ja: "拡張管理", en: "Extensions" },
      "extensions.provision.bundled": { zh: "随应用提供", ja: "アプリに同梱", en: "Bundled with the app" },
      "extensions.provision.managed": { zh: "由 Nema 安装", ja: "Nema がインストール", en: "Installed by Nema" },
      "extensions.provision.external": { zh: "在 Nema 外发现", ja: "Nema の外で発見", en: "Found outside Nema" },
      "extensions.install.absent": { zh: "未安装", ja: "未インストール", en: "Not installed" },
      "extensions.install.installing": { zh: "安装中", ja: "インストール中", en: "Installing" },
      "extensions.install.installed": { zh: "已安装", ja: "インストール済み", en: "Installed" },
      "extensions.install.updating": { zh: "更新中", ja: "更新中", en: "Updating" },
      "extensions.install.removing": { zh: "卸载中", ja: "削除中", en: "Removing" },
      "extensions.install.failed": { zh: "失败", ja: "失敗", en: "Failed" },
      "extensions.use.enabled": { zh: "启用", ja: "有効", en: "Enabled" },
      "extensions.use.disabled": { zh: "停用", ja: "停止", en: "Disabled" },
      "extensions.action.remove": { zh: "卸载", ja: "アンインストール", en: "Uninstall" },
      "extensions.action.detach": { zh: "移出列表", ja: "一覧から外す", en: "Remove from list" },
      "extensions.action.confirm-remove": { zh: "确认卸载", ja: "アンインストールする", en: "Confirm uninstall" },
      "extensions.action.confirm-detach": { zh: "确认移出", ja: "一覧から外す", en: "Confirm removal" },
      "extensions.action.cancel": { zh: "取消", ja: "キャンセル", en: "Cancel" },
      "extensions.note.remove": {
        zh: "卸载会删除 Nema 安装的这个扩展目录。",
        ja: "アンインストールすると、Nema がインストールしたこの拡張のディレクトリが削除されます。",
        en: "Uninstalling deletes the extension directory Nema installed.",
      },
      "extensions.note.detach": {
        zh: "只从列表移出，Nema 之外的文件保持原样。",
        ja: "一覧から外すだけで、Nema の外にあるファイルはそのまま残ります。",
        en: "Only the list entry goes away; the files outside Nema stay exactly as they are.",
      },
      "extensions.error.bundled-runtime-missing": {
        zh: "Graphify 组件未安装。请在应用设置 → 组件里安装，或运行 `nema components install graphify`。",
        ja: "Graphify コンポーネントがインストールされていません。アプリ設定 → コンポーネントでインストールするか、`nema components install graphify` を実行してください。",
        en: "The Graphify component is not installed. Install it from App settings → Components, or run `nema components install graphify`.",
      },
      "plugins.local": { zh: "仅本机", ja: "ローカルのみ", en: "Local only" },
      "plugins.external": { zh: "会外发", ja: "外部送信あり", en: "Sends data out" },
      "plugins.installed": { zh: "已安装", ja: "インストール済み", en: "Installed" },
      "plugins.notInstalled": { zh: "未安装", ja: "未インストール", en: "Not installed" },
      "plugins.externalNote": {
        zh: "打开后，调用内容会发送到外部服务",
        ja: "有効にすると呼び出し内容が外部サービスに送信されます",
        en: "When on, call contents are sent to an external service",
      },
      "know.diagrams": { zh: "代码图", ja: "コード図", en: "Code diagrams" },
      "diagram.open": { zh: "在新窗口打开", ja: "新しいウィンドウで開く", en: "Open in new window" },
      "diagram.update": { zh: "更新", ja: "更新", en: "Update" },
      "diagram.updateQueued": { zh: "已排队更新", ja: "更新をキューに追加しました", en: "Update queued" },
      "diagram.sourceCommit": { zh: "画图时的提交", ja: "作図時のコミット", en: "Drawn from commit" },
      "settings.repositories": { zh: "仓库", ja: "リポジトリ", en: "Repositories" },
      "code.title": { zh: "代码与插件", ja: "コードとプラグイン", en: "Code & plugins" },
      "code.repos": { zh: "绑定的仓库", ja: "連携リポジトリ", en: "Linked repositories" },
      "code.addRepo": { zh: "添加仓库", ja: "リポジトリを追加", en: "Add repository" },
      "code.path": { zh: "本地路径", ja: "ローカルパス", en: "Local path" },
      "code.label": { zh: "用途", ja: "用途", en: "Label" },
      "code.mainBranch": { zh: "主分支", ja: "メインブランチ", en: "Main branch" },
      "code.fetchedAt": { zh: "最后同步", ja: "最終同期", en: "Last fetched" },
      "code.fetchFailed": { zh: "同步失败", ja: "同期失敗", en: "Fetch failed" },
      "code.noOrigin": { zh: "没有 origin，使用本地分支", ja: "origin がないためローカルブランチを使用", en: "No origin; using the local branch" },
      "report.label": { zh: "coding agent 上报", ja: "coding agent の報告", en: "Coding agent report" },
      "report.commitsExist": { zh: "提交存在", ja: "コミットあり", en: "Commits exist" },
      "report.onMain": { zh: "已合入主分支", ja: "メインブランチに反映済み", en: "On main" },
      "report.notYet": { zh: "尚未合入主分支", ja: "まだメインブランチに未反映", en: "Not on main yet" },
      "report.filesOk": { zh: "文件相符", ja: "ファイル一致", en: "Files match" },
      "report.untouched": { zh: "未改动的文件", ja: "変更されていないファイル", en: "Files not touched" },
      "report.checkSkipped": {
        zh: "进行中上报还没有提交，这次没有做提交核对。",
        ja: "進行中の報告にはまだコミットがありません。今回はコミット照合をしていません。",
        en: "This in-progress report has no commits, so no commit check was run.",
      },
      "impl.reported": { zh: "已上报", ja: "報告済み", en: "Reported" },
      "impl.reportedInferred": { zh: "已上报（代码推断）", ja: "報告済み（コードから推測）", en: "Reported (inferred from code)" },
      "impl.verified": { zh: "提交已核对", ja: "コミットは照合済み", en: "Commits checked" },
      "impl.accepted": { zh: "验收已确认", ja: "受け入れ確認済み", en: "Accepted" },
      "impl.checkedScope": { zh: "只这些提交：它们存在、在主分支上（或 patch-id 相同）、上报声称的文件被它们改过。不是需求的全部验收条件，也不是「需求已经实现」。", ja: "これらのコミットだけを指します。それらが存在し、main 上にある（または patch-id が同じ）こと、および報告が変更したと主張したファイルを変更したことです。要件の受け入れ条件を満たしたことでも、「要件が実装済み」でもありません。", en: "Only these commits: they exist, are on the main branch (or have the same patch-id), and they touch the files the report claimed. This is not the requirement's acceptance criteria, and it is not \"the requirement is implemented.\"" },
      "impl.stillAccept": { zh: "仍确认", ja: "引き続き受け入れる", en: "Still accept" },
      "impl.reviewNeeded": { zh: "所引上报的核对已变，验收仍在，需要复审", ja: "引用した報告の照合が変わりました。受け入れは残っており、再確認が必要です。", en: "The cited report's check changed. Acceptance remains and needs review." },
      "impl.taskConfirmed": { zh: "任务已完成并确认", ja: "タスク完了を確認済み", en: "Task marked done by you" },
      "report.claim": { zh: "Agent 声称", ja: "エージェントの主張", en: "Agent claim" },
      "report.hubCheck": { zh: "hub 核实", ja: "hub の照合", en: "Hub check" },
      "report.agentNote": { zh: "这是上报里的名字，不是已认证的身份", ja: "これは報告に書かれた名前であり、認証された身元ではありません。", en: "This is the name in the report, not an authenticated identity." },
      "report.claimVerified": { zh: "Agent 声称已验证", ja: "エージェントは検証したと主張しています", en: "Agent claims this was verified" },
      "report.claimNotVerified": { zh: "Agent 声称未验证", ja: "エージェントは未検証と述べています", en: "Agent says this was not verified" },
      "report.claimCi": { zh: "Agent 声称的 CI", ja: "エージェントが主張する CI", en: "CI the agent claims" },
      "report.claimBlockers": { zh: "Agent 声称的阻塞", ja: "エージェントが主張するブロッカー", en: "Blockers the agent claims" },
      "report.claimBranch": { zh: "分支", ja: "ブランチ", en: "Branch" },
      "report.claimHead": { zh: "head", ja: "head", en: "Head" },
      "report.authors": { zh: "提交作者", ja: "コミットの作成者", en: "Commit authors" },
      "report.author": { zh: "作者", ja: "作成者", en: "Author" },
      "report.committer": { zh: "提交者", ja: "コミッター", en: "Committer" },
      "report.authorsNote": { zh: "这是提交元数据，不是允许或拒绝。", ja: "これはコミットのメタデータであり、許可または拒否ではありません。", en: "This is commit metadata, not an allow or deny decision." },
      "report.authorsMissing": { zh: "读不到的提交", ja: "見つからないコミット", en: "Commits not found" },
      "report.noRecord": { zh: "这条上报没有这份 hub 记录", ja: "この報告には、この hub 記録がありません。", en: "This report has no hub record of this kind." },
      "report.history": { zh: "历史", ja: "履歴", en: "History" },
      "report.github": { zh: "GitHub PR #{pr}", ja: "GitHub PR #{pr}", en: "GitHub PR #{pr}" },
      "report.githubHead.match": { zh: "PR head 与声称一致", ja: "PR head は主張と一致", en: "PR head matches the claim" },
      "report.githubHead.mismatch": { zh: "PR head 与声称不一致", ja: "PR head は主張と不一致", en: "PR head differs from the claim" },
      "report.githubHead.not_comparable": { zh: "没有可比较的 head", ja: "比較できる head がありません", en: "No head to compare" },
      "report.githubNotRequested": { zh: "上报没有声称 PR，hub 没有读取 GitHub。", ja: "報告に PR の主張がないため、hub は GitHub を読み取っていません。", en: "The report claims no PR, so the hub did not read GitHub." },
      "report.githubReason": { zh: "原因：{code}", ja: "理由：{code}", en: "Reason: {code}" },
      "report.githubTruncated": { zh: "只读到第一页 check run", ja: "check run は最初のページだけ読みました", en: "Only the first page of check runs was read" },
      "report.checkRunsRead": { zh: "已读到这些 check run。v1 不据此得出测试已通过。", ja: "これらの check run を読みました。v1 はこれをもってテスト通過とは結論しません。", en: "These check runs were read. v1 does not conclude that tests passed." },
      "report.checkRunsEmpty": { zh: "这次读取没有 check run。没有测试通过的结论。", ja: "この読み取りに check run はありません。テスト通過の結論はありません。", en: "This read returned no check runs. There is no conclusion that tests passed." },
      "report.checkRunsNone": { zh: "没有这次读取的 check run。没有测试通过的结论。", ja: "この読み取りの check run はありません。テスト通過の結論はありません。", en: "There are no check runs from this read. There is no conclusion that tests passed." },
      "report.entryMissing": { zh: "本工作区没有条目 {id}", ja: "このワークスペースに項目 {id} はありません", en: "No entry {id} in this workspace" },
      "impl.mismatch": { zh: "有出入", ja: "不一致", en: "Mismatch" },
      "impl.confirm": { zh: "确认已实现", ja: "実装済みと確認", en: "Confirm implemented" },
      "impl.confirmedByUser": { zh: "由用户确认", ja: "ユーザーが確認", en: "Confirmed by user" },
      "github.connected": { zh: "GitHub 连接可用。", ja: "GitHub 接続を利用できます。", en: "GitHub connection is available." },
      "github.notConnected": { zh: "GitHub 连接不可用。", ja: "GitHub 接続を利用できません。", en: "GitHub connection is not available." },
      "github.localConnectionHelp": {
        zh: "GitHub 访问可使用已登录的本地 gh 命令，或在其他位置配置的 MCP 连接。",
        ja: "GitHub へのアクセスには、認証済みのローカル gh コマンドまたは別途設定した MCP 接続を利用できます。",
        en: "GitHub access can use an already authenticated local gh command or an MCP connection configured elsewhere.",
      },
      "github.noRemote": { zh: "没有 GitHub 远端", ja: "GitHub リモートなし", en: "No GitHub remote" },
      "code.plugins": { zh: "本工作区的插件", ja: "このワークスペースのプラグイン", en: "Plugins for this workspace" },
      "code.modelEgress": {
        zh: "Agent 读到的代码片段会随请求发送给模型服务商（OpenAI / Anthropic）。",
        ja: "エージェントが読んだコード片はリクエストとともにモデル提供者（OpenAI / Anthropic）に送信されます。",
        en: "Code the Agent reads is sent to the model provider (OpenAI / Anthropic) with each request.",
      },
    };
    for (const [key, value] of Object.entries(keys)) {
      expect(en[key]).toBe(value.en);
      expect(ja[key]).toBe(value.ja);
      expect(zh[key]).toBe(value.zh);
    }
  });
});

describe("interface terms (#406)", () => {
  // Placeholders, a folder name, and the coding agents outside Nema keep the English word.
  const allowed = /\{(?:workspace|agent)\}|\.agents\/skills|coding agent/g;
  it.each([
    ["zh", /workspace|\bagents?\b/i, /\bAgent\b/g],
    ["ja", /workspace|\bagents?\b|デーモン/i, /エージェント/g],
  ])("keeps replaced words out of the %s catalog", (locale, replaced, term) => {
    const catalog = JSON.parse(readFileSync(resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8")) as Record<string, string>;
    expect(Object.entries(catalog).filter(([, text]) => replaced.test(text.replace(allowed, "").replace(term, "")))).toEqual([]);
  });
  // コンピューター and 电脑 stay for the user's own computer, so no word list can check them.
  it.each([
    ["zh", /线程|账号|Daemon|\bthreads?\b|\bunknown\b/],
    ["ja", /知識|エントリ|トピック|デーモン|Daemon|\bthreads?\b|\bunknown\b/],
  ])("keeps the words replaced in #519 out of the %s catalog", (locale, replaced) => {
    const catalog = JSON.parse(readFileSync(resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8")) as Record<string, string>;
    // Only the /thread command keeps the English word.
    expect(Object.entries(catalog).filter(([, text]) => replaced.test(text.replace(/\/thread\b/g, "")))).toEqual([]);
  });
});

describe("Graphify errors", () => {
  const localeCases = ["en", "zh", "ja"] as const;
  const reasonKeys: Record<ComponentFailureReason, string> = {
    network: "components.reason.network",
    proxy: "components.reason.proxy",
    "hash-mismatch": "components.reason.hashMismatch",
    "self-check": "components.reason.selfCheck",
    "disk-space": "components.reason.diskSpace",
    offline: "components.state.offline",
    "unsupported-platform": "components.state.unsupported",
    "lock-unreadable": "components.state.lockUnreadable",
    "offer-changed": "components.reason.offerChanged",
  };
  const detail = "ENOENT /tmp/component";
  const unavailable = (status: GraphifyUnavailableStatus): GraphifyError =>
    ({ code: "graphify-unavailable", state: status.state, status });

  function ErrorList({ errors }: { errors: GraphifyError[] }) {
    const t = useT();
    return <ul>{errors.map((error, i) => <li key={i}>{graphifyErrorText(error, t)}</li>)}</ul>;
  }

  it.each(localeCases)("renders every unavailable state and reason plus interruptions in %s", async (locale) => {
    localStorage.setItem("nema.locale", locale);
    const copy = JSON.parse(readFileSync(resolve(import.meta.dirname, `../messages/${locale}.json`), "utf8")) as Record<string, string>;
    const mixedCases: [GraphifyError, string][] = [
      [unavailable({ state: "not-installed" }), copy["components.state.notInstalled"]!],
      [unavailable({ state: "lock-mismatch", installedLockHash: "old" }), copy["components.state.lockMismatch"]!],
      [
        unavailable({ state: "installing", progress: { downloadedBytes: 1048576, totalBytes: 2097152 } }),
        copy["components.state.installing"]!.replace("{done}", "1.0 MiB").replace("{total}", "2.0 MiB"),
      ],
      [{ code: "graphify-interrupted" }, copy["components.state.interrupted"]!],
    ];
    for (const [reason, key] of Object.entries(reasonKeys) as [ComponentFailureReason, string][]) {
      const error = unavailable({ state: "failed", reason, detail, installedLockHash: "old" });
      const text = key.startsWith("components.state.")
        ? copy[key]!.replace("{detail}", detail)
        : `${copy["components.state.failed"]!.replace("{reason}", copy[key]!)} ${copy["components.state.failedDisabled"]} ${detail}`;
      mixedCases.push([error, text]);
    }
    mixedCases.push([
      unavailable({ state: "failed", reason: "proxy", detail: "" }),
      copy["components.state.failed"]!.replace("{reason}", copy["components.reason.proxy"]!),
    ]);
    render(<I18nProvider><ErrorList errors={mixedCases.map(([error]) => error)} /></I18nProvider>);
    await screen.findByText(mixedCases[0]![1]);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(mixedCases.map(([, expected]) => expected));
  });

  // Independent literals, not read from the locale files: if a locale file were
  // copied from another language, this test fails where the one above cannot.
  const literalCases: [string, string[]][] = [
    ["en", [
      "Graphify is not installed. Repository indexing and code search need it. Install it from Settings, or run nema components install graphify.",
      "Graphify was interrupted.",
      "Graphify is not installed (last attempt failed: proxy error). Retry: nema components install graphify. The previously installed version is turned off.",
    ]],
    ["ja", [
      "Graphify はインストールされていません。リポジトリのインデックスとコード検索に必要です。設定ページからインストールするか、nema components install graphify を実行してください。",
      "Graphify の処理が中断されました。",
      "Graphify はインストールされていません（前回の試行が失敗：プロキシエラー）。再試行：nema components install graphify。 以前インストールしたバージョンは無効になっています。",
    ]],
    ["zh", [
      "Graphify 未安装。仓库索引与代码检索需要它。请在设置页安装，或运行 nema components install graphify。",
      "Graphify 已中断。",
      "Graphify 未安装（上次尝试失败：代理错误）。重试：nema components install graphify。 之前安装的版本已停用。",
    ]],
  ];
  it.each(literalCases)("renders literal expected copy in %s", async (locale, expected) => {
    localStorage.setItem("nema.locale", locale);
    const errors: GraphifyError[] = [
      unavailable({ state: "not-installed" }),
      { code: "graphify-interrupted" },
      unavailable({ state: "failed", reason: "proxy", detail: "", installedLockHash: "old" }),
    ];
    render(<I18nProvider><ErrorList errors={errors} /></I18nProvider>);
    await screen.findByText(expected[0]!);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(expected);
  });
});
