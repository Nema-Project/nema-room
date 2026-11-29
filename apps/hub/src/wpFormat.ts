import { HUB_ERROR, MAX_WP_TASKS, type CodeParams, type WpTask } from "@nema/shared";

/**
 * A refused plan: `error` is the text the Agent reads back (it keeps the protocol markers), and `code` plus
 * `params` let the page say the same thing in its own language (#299 batch 4).
 */
export type PlanRefusal = { ok: false; error: string; code: string; params?: CodeParams };
type Result<T> = ({ ok: true } & T) | PlanRefusal;

const SPEC_HEADING = "## 已定的做法";
const MARKER = /\[(?:[RDTQSG]-[1-9]\d*|推断)\]/;
const LIST_ITEM = /^\s*(?:[-*]|\d+\.)\s+/;

/**
 * Only the Agent's `workpackage__save_spec` calls this, and its answer goes back to the model alone (a user's
 * own spec save is not checked), so the refusal is text without a code.
 */
export function checkSpec(md: string): { ok: true } | { ok: false; error: string } {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === SPEC_HEADING);
  if (start < 0) return { ok: false, error: "spec 缺少「## 已定的做法」一节" };
  const bad: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^## /.test(line)) break;
    if (LIST_ITEM.test(line) && !MARKER.test(line)) bad.push(line);
  }
  if (bad.length > 0) {
    return { ok: false, error: `以下做法缺少来源标记（[R-3] 等）或 [推断]：\n${bad.join("\n")}` };
  }
  return { ok: true };
}

type ParsedTask = Omit<WpTask, "status" | "inferred" | "reportMessageId" | "confirmedBy">;

const refuse = (error: string, code: string, params?: CodeParams): PlanRefusal => (params ? { ok: false, error, code, params } : { ok: false, error, code });

/** The last segment of a refused path: the path itself may be absolute, so only this is a param. */
const lastSegment = (p: string): string => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;

export function parsePlan(md: string, repoLabels: string[]): Result<{ tasks: ParsedTask[] }> {
  const lines = md.split(/\r?\n/);
  const heads: { idx: number; n: number; title: string }[] = [];
  lines.forEach((line, idx) => {
    const m = /^###\s+任务\s*(\d+)\s*[：:]\s*(.+?)\s*$/.exec(line);
    if (m) heads.push({ idx, n: Number(m[1]), title: m[2]! });
  });
  if (heads.length > MAX_WP_TASKS) return refuse("任务超过 15 个，请拆成多个开发包", HUB_ERROR.workpackagePlanTooManyTasks, { max: MAX_WP_TASKS });
  if (heads.length === 0) return refuse("plan 中没有「### 任务 <n>：<标题>」", HUB_ERROR.workpackagePlanNoTasks);
  const tasks: ParsedTask[] = [];
  for (let k = 0; k < heads.length; k++) {
    const h = heads[k]!;
    if (h.n !== k + 1) return refuse(`任务编号应为 ${k + 1}，实际为 ${h.n}（编号需从 1 连续递增）`, HUB_ERROR.workpackagePlanTaskNumber, { expected: k + 1, actual: h.n });
    let end = lines.length;
    for (let i = h.idx + 1; i < lines.length; i++) {
      if (/^#{1,3} /.test(lines[i]!)) {
        end = i;
        break;
      }
    }
    const files: ParsedTask["files"] = [];
    let satisfies: string[] | null = null;
    for (const line of lines.slice(h.idx + 1, end)) {
      const f = /^\s*[-*]\s*(修改|新建)\s*[：:]\s*([^\s:：]+?)\s*:\s*(\S+)\s*$/.exec(line);
      if (f) {
        const repo = f[2]!;
        const path = f[3]!;
        if (!repoLabels.includes(repo)) return refuse(`任务 ${h.n}：未知仓库 ${repo}`, HUB_ERROR.workpackagePlanUnknownRepo, { task: h.n, repo });
        if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.split(/[\\/]/).includes("..")) {
          return refuse(`任务 ${h.n}：路径必须是相对路径且不含 ..：${path}`, HUB_ERROR.workpackagePlanPathInvalid, { task: h.n, name: lastSegment(path) });
        }
        files.push({ op: f[1] === "修改" ? "modify" : "create", repo, path });
        continue;
      }
      const s = /^\s*[-*]\s*满足\s*[：:]\s*(.*)$/.exec(line);
      if (s) {
        const items = s[1]!.split(/[,，、\s]+/).filter(Boolean);
        const badItem = items.find((x) => !/^R-[1-9]\d*$/.test(x));
        if (items.length === 0 || badItem) {
          const error = `任务 ${h.n}：「满足」应为 R-n 列表${badItem ? `，无法识别 ${badItem}` : ""}`;
          return badItem
            ? refuse(error, HUB_ERROR.workpackagePlanSatisfiesInvalid, { task: h.n, item: badItem })
            : refuse(error, HUB_ERROR.workpackagePlanSatisfiesEmpty, { task: h.n });
        }
        satisfies = items;
      }
    }
    if (!satisfies) return refuse(`任务 ${h.n}：缺少「- 满足：R-n」一行`, HUB_ERROR.workpackagePlanSatisfiesMissing, { task: h.n });
    if (files.length === 0) return refuse(`任务 ${h.n}：缺少「- 修改：」或「- 新建：」文件行`, HUB_ERROR.workpackagePlanFilesNone, { task: h.n });
    tasks.push({ n: h.n, title: h.title, satisfies, files });
  }
  return { ok: true, tasks };
}
