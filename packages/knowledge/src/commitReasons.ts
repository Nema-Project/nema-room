import type { KnowledgeLanguage } from "@nema/shared";

/**
 * The generated `Reason:` texts of knowledge git commits (#299 D8). Commit messages default to
 * English; a workspace whose `knowledgeLanguage` is explicitly `ja` or `zh` gets that language.
 * `follow` and an unset language mean English. Reasons already written into git history are never
 * rewritten: `parseCommitMessage` keeps parsing the old Chinese trailers.
 *
 * Only fixed, system-generated reasons live here. A reason a user typed in the web UI or an agent
 * wrote stays verbatim user content and is committed as given.
 */
export type CommitReasons = {
  /** `recoverUncommitted`: entry files left dirty by a crash, committed at hub start. */
  recovered: string;
  /** `withdraw`: the user dropped an entry. */
  withdrew: string;
  /** `restoreDiagram`: the user restored a dropped diagram. */
  restored: string;
  /** `confirm`: the user confirmed an entry is still valid. */
  confirmedStillValid: string;
  /** `confirmImplementation`: the user accepted a requirement's implementation. */
  confirmedImplemented: string;
  /** `writeDiagram`: suffix appended to the caller's reason when a redraw reactivates a dropped diagram. */
  diagramReactivated: (reason: string) => string;
  /** hub `diagram__save`. */
  drawDiagram: (title: string) => string;
  /** hub `workpackage__request`: a new draft package. */
  startWorkPackage: (title: string) => string;
  /** hub `retryBlockedPackages`: a resolved question unblocks a draft package. */
  questionResolvedRegenerate: (questionId: string, wpId: string) => string;
  /** hub `workpackage__save_spec`. */
  writeWorkPackageSpec: (title: string) => string;
  /** hub `workpackage__save_plan`. */
  writeWorkPackagePlan: (title: string) => string;
  /** hub UI: the user saved a spec or plan by hand. */
  userEditedWorkPackageDoc: (which: "spec" | "plan", title: string) => string;
  /** hub UI: the user approved a package. */
  userApprovedWorkPackage: (id: string) => string;
  /** hub UI: the user dropped a package. */
  userDroppedWorkPackage: (id: string) => string;
  /** hub `workpackage__block`: a package waits on an open question. */
  workPackageWaitsOnQuestion: (wpId: string, questionId: string) => string;
  /** hub `workpackage__mark_task_inferred`. */
  inferredTaskDone: (n: number, commits: string) => string;
  /** hub rollup: every task of a package has a passing git check. The matching
   * `implementation.evidence.note` is a separate, stored channel and keeps its own text. */
  commitsChecked: (wpId: string) => string;
  /** hub report handling: all tasks verified but the package is still open; retry the requirement writes. */
  reportRetryRequirementMarking: (messageId: string, wpId: string) => string;
  /** hub report handling: a report moved one task's status. */
  reportTaskStatus: (messageId: string, n: number, status: string) => string;
  /** hub UI: the user confirmed a reported or mismatched task as done. */
  userConfirmedTaskDone: (n: number) => string;
  /** hub report recheck: a cited check changed, so a user acceptance needs review. */
  reportCheckChanged: (messageId: string) => string;
  /** hub `sourceImport`: a source snapshot was imported. */
  importSourceSnapshot: string;
};

const EN: CommitReasons = {
  recovered: "Uncommitted changes found at hub start (crash recovery)",
  withdrew: "User withdrew",
  restored: "User restored",
  confirmedStillValid: "User confirmed still valid",
  confirmedImplemented: "User confirmed implemented",
  diagramReactivated: (reason) => `${reason} (restored to active)`,
  drawDiagram: (title) => `Draw diagram: ${title}`,
  startWorkPackage: (title) => `Start work package: ${title}`,
  questionResolvedRegenerate: (questionId, wpId) => `Question ${questionId} resolved; regenerate work package ${wpId}`,
  writeWorkPackageSpec: (title) => `Write work package spec: ${title}`,
  writeWorkPackagePlan: (title) => `Write work package plan: ${title}`,
  userEditedWorkPackageDoc: (which, title) => `User edited work package ${which}: ${title}`,
  userApprovedWorkPackage: (id) => `User approved work package ${id}`,
  userDroppedWorkPackage: (id) => `User dropped work package ${id}`,
  workPackageWaitsOnQuestion: (wpId, questionId) => `Work package ${wpId} waits on question ${questionId}`,
  inferredTaskDone: (n, commits) => `Code-inferred task ${n} done (${commits})`,
  commitsChecked: (wpId) => `Commits of work package ${wpId} checked`,
  reportRetryRequirementMarking: (messageId, wpId) => `Report ${messageId} → retry requirement marking of work package ${wpId}`,
  reportTaskStatus: (messageId, n, status) => `Report ${messageId} → task ${n}: ${status}`,
  userConfirmedTaskDone: (n) => `User confirmed task ${n} done`,
  reportCheckChanged: (messageId) => `Report ${messageId} check changed; acceptance needs review`,
  importSourceSnapshot: "Import source snapshot",
};

const JA: CommitReasons = {
  recovered: "hub 起動時に見つかった未コミットの変更（クラッシュ後の復旧）",
  withdrew: "ユーザーが撤回",
  restored: "ユーザーが復元",
  confirmedStillValid: "ユーザーが引き続き有効と確認",
  confirmedImplemented: "ユーザーが実装済みと確認",
  diagramReactivated: (reason) => `${reason}（active に復帰）`,
  drawDiagram: (title) => `作図：${title}`,
  startWorkPackage: (title) => `開発パッケージを開始：${title}`,
  questionResolvedRegenerate: (questionId, wpId) => `質問 ${questionId} が解決し、開発パッケージ ${wpId} を再生成`,
  writeWorkPackageSpec: (title) => `開発パッケージ spec を作成：${title}`,
  writeWorkPackagePlan: (title) => `開発パッケージ plan を作成：${title}`,
  userEditedWorkPackageDoc: (which, title) => `ユーザーが開発パッケージの ${which} を編集：${title}`,
  userApprovedWorkPackage: (id) => `ユーザーが開発パッケージ ${id} を承認`,
  userDroppedWorkPackage: (id) => `ユーザーが開発パッケージ ${id} を放棄`,
  workPackageWaitsOnQuestion: (wpId, questionId) => `開発パッケージ ${wpId} は質問 ${questionId} の解決を待機`,
  inferredTaskDone: (n, commits) => `コードから推測したタスク ${n} が完了（${commits}）`,
  commitsChecked: (wpId) => `開発パッケージ ${wpId} のコミットは照合済み`,
  reportRetryRequirementMarking: (messageId, wpId) => `報告 ${messageId} → 開発パッケージ ${wpId} の要件マーキングを再試行`,
  reportTaskStatus: (messageId, n, status) => `報告 ${messageId} → タスク ${n}：${status}`,
  userConfirmedTaskDone: (n) => `ユーザーがタスク ${n} の完了を確認`,
  reportCheckChanged: (messageId) => `報告 ${messageId} の照合が変わり、受け入れの再確認が必要`,
  importSourceSnapshot: "ソーススナップショットをインポート",
};

// The strings every reason had before #299 D8; a `zh` workspace keeps writing them unchanged.
// `importSourceSnapshot` had no Chinese text before (its literal was already English), so it is translated here.
const ZH: CommitReasons = {
  recovered: "hub 启动时发现的未提交改动（崩溃后恢复）",
  withdrew: "用户撤回",
  restored: "用户恢复",
  confirmedStillValid: "用户确认仍然有效",
  confirmedImplemented: "用户确认已实现",
  diagramReactivated: (reason) => `${reason}（恢复为 active）`,
  drawDiagram: (title) => `画图：${title}`,
  startWorkPackage: (title) => `发起开发包：${title}`,
  questionResolvedRegenerate: (questionId, wpId) => `问题 ${questionId} 已解决，重新生成开发包 ${wpId}`,
  writeWorkPackageSpec: (title) => `写开发包 spec：${title}`,
  writeWorkPackagePlan: (title) => `写开发包 plan：${title}`,
  userEditedWorkPackageDoc: (which, title) => `用户修改开发包 ${which}：${title}`,
  userApprovedWorkPackage: (id) => `用户批准开发包 ${id}`,
  userDroppedWorkPackage: (id) => `用户放弃开发包 ${id}`,
  workPackageWaitsOnQuestion: (wpId, questionId) => `开发包 ${wpId} 等待问题 ${questionId}`,
  inferredTaskDone: (n, commits) => `代码推断任务 ${n} 已完成（${commits}）`,
  commitsChecked: (wpId) => `开发包 ${wpId} 的提交已核对`,
  reportRetryRequirementMarking: (messageId, wpId) => `上报 ${messageId} → 重试开发包 ${wpId} 的需求标记`,
  reportTaskStatus: (messageId, n, status) => `上报 ${messageId} → 任务 ${n}：${status}`,
  userConfirmedTaskDone: (n) => `用户确认任务 ${n} 已完成`,
  reportCheckChanged: (messageId) => `上报 ${messageId} 的核对已变，验收需要复审`,
  importSourceSnapshot: "导入来源快照",
};

/** The reason texts for a workspace's `knowledgeLanguage`: only an explicit `ja`/`zh` changes the default English. */
export function commitReasons(language?: KnowledgeLanguage | null): CommitReasons {
  return language === "ja" ? JA : language === "zh" ? ZH : EN;
}
