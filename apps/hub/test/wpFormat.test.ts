import { describe, expect, test } from "vitest";
import { checkSpec, parsePlan } from "../src/wpFormat.js";

const goodSpec = `# 规格

## 背景
- 随便写

## 已定的做法
- 用 Hono 提供接口 [D-1]
* 失败时返回 409 [R-3][T-2]
1. 超时 30 秒 [推断]

## 其他
- 无标记也可以
`;

describe("checkSpec", () => {
  test("passes a marked spec", () => {
    expect(checkSpec(goodSpec)).toEqual({ ok: true });
  });
  test("missing section", () => {
    const r = checkSpec("# x\n- a [R-1]\n");
    expect(r).toEqual({ ok: false, error: "spec 缺少「## 已定的做法」一节" });
  });
  test("lists unmarked lines only", () => {
    const r = checkSpec("## 已定的做法\n- 有 [R-1]\n- 没有来源\n- 也没有\n\n## 后面\n- 不检查\n");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toBe("以下做法缺少来源标记（[R-3] 等）或 [推断]：\n- 没有来源\n- 也没有");
    }
  });
  test("accepts 推断", () => {
    expect(checkSpec("## 已定的做法\n- 猜的 [推断]\n")).toEqual({ ok: true });
  });
});

const task = (n: number, extra = "") =>
  `### 任务 ${n}：做第 ${n} 件事\n- 修改：api:src/a${n}.ts\n- 新建：web:src/b${n}.ts\n- 满足：R-3、R-5\n${extra}\n`;

describe("parsePlan", () => {
  const labels = ["api", "web"];
  test("parses two tasks", () => {
    const r = parsePlan(`# 计划\n\n${task(1)}${task(2)}`, labels);
    expect(r).toEqual({
      ok: true,
      tasks: [
        {
          n: 1,
          title: "做第 1 件事",
          satisfies: ["R-3", "R-5"],
          files: [
            { op: "modify", repo: "api", path: "src/a1.ts" },
            { op: "create", repo: "web", path: "src/b1.ts" },
          ],
        },
        {
          n: 2,
          title: "做第 2 件事",
          satisfies: ["R-3", "R-5"],
          files: [
            { op: "modify", repo: "api", path: "src/a2.ts" },
            { op: "create", repo: "web", path: "src/b2.ts" },
          ],
        },
      ],
    });
  });
  test("numbering gap", () => {
    const r = parsePlan(task(1) + task(3), labels);
    expect(r.ok).toBe(false);
  });
  test("numbering repeat", () => {
    expect(parsePlan(task(1) + task(1), labels).ok).toBe(false);
  });
  test("16 tasks", () => {
    const md = Array.from({ length: 16 }, (_, i) => task(i + 1)).join("");
    expect(parsePlan(md, labels)).toEqual({ ok: false, error: "任务超过 15 个，请拆成多个开发包", code: "workpackage.plan.too-many-tasks", params: { max: 15 } });
  });
  test("15 tasks ok", () => {
    const md = Array.from({ length: 15 }, (_, i) => task(i + 1)).join("");
    expect(parsePlan(md, labels).ok).toBe(true);
  });
  test("unknown repo label", () => {
    const r = parsePlan("### 任务 1：x\n- 修改：nope:src/a.ts\n- 满足：R-1\n", labels);
    expect(r).toEqual({ ok: false, error: "任务 1：未知仓库 nope", code: "workpackage.plan.unknown-repo", params: { task: 1, repo: "nope" } });
  });
  test("rejects .. and absolute paths", () => {
    expect(parsePlan("### 任务 1：x\n- 修改：api:../a.ts\n- 满足：R-1\n", labels).ok).toBe(false);
    expect(parsePlan("### 任务 1：x\n- 修改：api:/etc/a\n- 满足：R-1\n", labels).ok).toBe(false);
  });
  test("missing 满足 line", () => {
    const r = parsePlan("### 任务 1：x\n- 修改：api:src/a.ts\n", labels);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("任务 1");
  });
  test("missing file lines", () => {
    const r = parsePlan("### 任务 1：x\n- 满足：R-1\n", labels);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("任务 1");
  });
});

describe("parsePlan refusal codes (#299 batch 4)", () => {
  const labels = ["api", "web"];
  const refusal = (md: string) => {
    const r = parsePlan(md, labels);
    if (r.ok) throw new Error("expected a refusal");
    return r;
  };

  test("each refusal keeps its text for the Agent and adds a code with fixed params", () => {
    const cases: Array<[string, string, string, Record<string, string | number> | undefined]> = [
      ["# 只有标题\n", "plan 中没有「### 任务 <n>：<标题>」", "workpackage.plan.no-tasks", undefined],
      [task(1) + task(3), "任务编号应为 2，实际为 3（编号需从 1 连续递增）", "workpackage.plan.task-number", { expected: 2, actual: 3 }],
      ["### 任务 1：x\n- 修改：api:src/a.ts\n- 满足：R-1、X-2\n", "任务 1：「满足」应为 R-n 列表，无法识别 X-2", "workpackage.plan.satisfies-invalid", { task: 1, item: "X-2" }],
      ["### 任务 1：x\n- 修改：api:src/a.ts\n- 满足：\n", "任务 1：「满足」应为 R-n 列表", "workpackage.plan.satisfies-empty", { task: 1 }],
      ["### 任务 1：x\n- 修改：api:src/a.ts\n", "任务 1：缺少「- 满足：R-n」一行", "workpackage.plan.satisfies-missing", { task: 1 }],
      ["### 任务 1：x\n- 满足：R-1\n", "任务 1：缺少「- 修改：」或「- 新建：」文件行", "workpackage.plan.files-none", { task: 1 }],
    ];
    for (const [md, error, code, params] of cases) {
      expect(refusal(md), code).toEqual(params ? { ok: false, error, code, params } : { ok: false, error, code });
    }
  });

  test("a refused path keeps the whole path in the text but only its last segment as a param", () => {
    expect(refusal("### 任务 1：x\n- 修改：api:/home/someone/secret/a.ts\n- 满足：R-1\n")).toEqual({
      ok: false,
      error: "任务 1：路径必须是相对路径且不含 ..：/home/someone/secret/a.ts",
      code: "workpackage.plan.path-invalid",
      params: { task: 1, name: "a.ts" },
    });
    expect(refusal("### 任务 1：x\n- 修改：api:C:\\Users\\x\\b.ts\n- 满足：R-1\n").params).toEqual({ task: 1, name: "b.ts" });
    expect(refusal("### 任务 1：x\n- 修改：api:src/../c.ts\n- 满足：R-1\n").params).toEqual({ task: 1, name: "c.ts" });
  });

  test("the protocol markers are still the ones accepted: 修改/新建, 满足 with Chinese separators", () => {
    const r = parsePlan("### 任务 1：x\n- 修改：api:src/a.ts\n- 新建：api:src/b.ts\n- 满足：R-1，R-2、R-3 R-4\n", labels);
    expect(r).toMatchObject({ ok: true, tasks: [{ satisfies: ["R-1", "R-2", "R-3", "R-4"] }] });
  });
});

describe("checkSpec stays Agent-only text", () => {
  test("its refusals carry no code", () => {
    expect(Object.keys(checkSpec("# x\n"))).toEqual(["ok", "error"]);
    expect(Object.keys(checkSpec("## 已定的做法\n- 没有\n"))).toEqual(["ok", "error"]);
  });
});
