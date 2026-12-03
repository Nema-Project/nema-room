import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, test } from "vitest";
import { prepareOpencodeLaunch } from "../../src/opencode/launch.js";
import { opencodeSkillsSection, prepareOpencodeSkills, skillFolder } from "../../src/skills/opencodeSkills.js";
import { takeSnapshot, type SnapshotSkill } from "../../src/skills/snapshot.js";
import { COMMIT, managedSkill, skillText } from "./helpers.js";

let root: string;
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); });

function setup() {
  root = realpathSync(mkdtempSync(join(tmpdir(), "nema-opencode-skills-")));
  const nemaHome = join(root, "nema");
  const runDir = join(root, "run");
  mkdirSync(runDir, { recursive: true });
  return { nemaHome, runDir };
}

function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(relative(dir, full).split("\\").join("/"));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

test("enabled Skills are copied under work/skills/<folder>, plugin folders and links left out", async () => {
  const { nemaHome, runDir } = setup();
  const tdd = managedSkill(nemaHome, "tdd", {
    "SKILL.md": skillText("tdd"),
    "references/a.md": "A",
    ".claude-plugin/plugin.json": "{}",
  });
  symlinkSync(join(root, "secret"), join(tdd, "linked.md"));
  writeFileSync(join(root, "secret"), "do not copy");
  managedSkill(nemaHome, "pdf", { "SKILL.md": skillText("pdf") });
  const snapshot = await takeSnapshot({ nemaHome, claudeCodeOk: true });

  const prep = await prepareOpencodeSkills({ nemaHome, runDir, snapshot });

  expect(prep.copied).toEqual(["pdf", "tdd"]);
  expect(prep.skipped).toEqual([]);
  expect(prep.folders.get("tdd")).toBe("tdd");
  expect(prep.folderToId.get("tdd")).toBe("tdd");
  expect(tree(join(runDir, "work"))).toEqual(["skills/pdf/SKILL.md", "skills/tdd/SKILL.md", "skills/tdd/references/a.md"]);
  expect(readFileSync(join(runDir, "work", "skills", "tdd", "references", "a.md"), "utf8")).toBe("A");
  expect(prep.skillDirs.get("tdd")).toBe(join(runDir, "work", "skills", "tdd", "SKILL.md"));
  if (process.platform !== "win32") {
    expect(statSync(join(runDir, "work", "skills", "tdd", "SKILL.md")).mode & 0o777).toBe(0o600);
    expect(statSync(join(runDir, "work", "skills", "tdd", "references")).mode & 0o777).toBe(0o700);
  }
});

test("a Skill over the budget, or changed since the snapshot, is skipped whole", async () => {
  const { nemaHome, runDir } = setup();
  managedSkill(nemaHome, "big", { "SKILL.md": skillText("big"), "data.txt": "x".repeat(4000) });
  const changed = managedSkill(nemaHome, "moved", { "SKILL.md": skillText("moved"), "notes.md": "before" });
  managedSkill(nemaHome, "small", { "SKILL.md": skillText("small") });
  const snapshot = await takeSnapshot({ nemaHome, claudeCodeOk: true });
  writeFileSync(join(changed, "notes.md"), "after");

  const prep = await prepareOpencodeSkills({ nemaHome, runDir, snapshot, budgetBytes: 1000 });

  expect(prep.copied).toEqual(["small"]);
  expect(prep.skipped).toEqual([
    { id: "big", reason: "budget" },
    { id: "moved", reason: "changed" },
  ]);
  expect(tree(join(runDir, "work"))).toEqual(["skills/small/SKILL.md"]);
});

test("repository Skills are folded into a folder name and mapped back", async () => {
  const { nemaHome, runDir } = setup();
  managedSkill(nemaHome, "tdd", { "SKILL.md": skillText("tdd") });
  const base = (await takeSnapshot({ nemaHome, claudeCodeOk: true })).skills[0]!;
  const repoSkill = (slug: string, id: string): SnapshotSkill => ({
    ...base,
    id,
    source: "repo",
    root: null,
    repo: { repoId: "r1", label: "web", slug, path: "/src/web", commit: COMMIT, dir: ".agents/skills/tdd" },
  });
  const files: Record<string, string> = { "SKILL.md": skillText("tdd") };
  const readRepoFile = async (_skill: SnapshotSkill, rel: string) => Buffer.from(files[rel]!);

  const prep = await prepareOpencodeSkills({
    nemaHome,
    runDir,
    snapshot: { skills: [repoSkill("web-abc123", "web-abc123:tdd"), repoSkill("other", "other:tdd")], warnings: [] },
    readRepoFile,
  });

  expect(prep.copied).toEqual(["web-abc123:tdd", "other:tdd"]);
  expect(prep.folders.get("web-abc123:tdd")).toBe("web-abc123-tdd");
  expect(prep.folderToId.get("web-abc123-tdd")).toBe("web-abc123:tdd");
  expect(tree(join(runDir, "work"))).toEqual(["skills/other-tdd/SKILL.md", "skills/web-abc123-tdd/SKILL.md"]);
  expect(tree(root).filter((p) => !p.startsWith("run/") && !p.startsWith("nema/"))).toEqual([]);
});

test("two Skills that fold to the same folder get distinct names", async () => {
  const { nemaHome, runDir } = setup();
  managedSkill(nemaHome, "web-abc123-tdd", { "SKILL.md": skillText("web-abc123-tdd") });
  const base = (await takeSnapshot({ nemaHome, claudeCodeOk: true })).skills[0]!;
  const repo: SnapshotSkill = {
    ...base,
    id: "web-abc123:tdd",
    source: "repo",
    root: null,
    repo: { repoId: "r1", label: "web", slug: "web-abc123", path: "/src/web", commit: COMMIT, dir: ".agents/skills/tdd" },
  };
  const readRepoFile = async () => Buffer.from(skillText("web-abc123-tdd"));
  const snapshot = { skills: [repo, base], warnings: [] };
  const prep = await prepareOpencodeSkills({ nemaHome, runDir, snapshot, readRepoFile });
  expect(prep.folders.get("web-abc123:tdd")).toBe("web-abc123-tdd");
  expect(prep.folders.get("web-abc123-tdd")).toBe("web-abc123-tdd-2");
  expect(prep.folderToId.get("web-abc123-tdd-2")).toBe("web-abc123-tdd");
  // The managed Skill's frontmatter name is the repo Skill's folder; the folder mapping must win,
  // or an activation under that name would be attributed to the wrong Skill.
  expect(prep.folderToId.get("web-abc123-tdd")).toBe("web-abc123:tdd");
});

test("a frontmatter alias that names another Skill's folder does not steal its mapping", async () => {
  const { nemaHome, runDir } = setup();
  managedSkill(nemaHome, "aaa", { "SKILL.md": skillText("aaa") });
  managedSkill(nemaHome, "zzz", { "SKILL.md": skillText("aaa") });
  const snapshot = await takeSnapshot({ nemaHome, claudeCodeOk: true });
  const prep = await prepareOpencodeSkills({ nemaHome, runDir, snapshot });
  expect([...prep.copied].sort()).toEqual(["aaa", "zzz"]);
  expect(prep.folders.get("aaa")).toBe("aaa");
  expect(prep.folders.get("zzz")).toBe("zzz");
  // "zzz" is named "aaa" in its frontmatter, but "aaa" is already the other Skill's folder.
  expect(prep.folderToId.get("aaa")).toBe("aaa");
  expect(prep.folderToId.get("zzz")).toBe("zzz");
});

test("a frontmatter name shared by two copied Skills maps to neither, while a unique alias still maps", async () => {
  const { nemaHome, runDir } = setup();
  managedSkill(nemaHome, "tdd", { "SKILL.md": skillText("tdd") });
  managedSkill(nemaHome, "solo", { "SKILL.md": skillText("lone") });
  const snapshot = await takeSnapshot({ nemaHome, claudeCodeOk: true });
  // The repo Skills reuse the "tdd" manifest, so their SKILL.md must hash-match it.
  const base = snapshot.skills.find((s) => s.id === "tdd")!;
  const solo = snapshot.skills.find((s) => s.id === "solo")!;
  const repoSkill = (slug: string, id: string): SnapshotSkill => ({
    ...base,
    id,
    source: "repo",
    root: null,
    repo: { repoId: "r1", label: "web", slug, path: "/src/web", commit: COMMIT, dir: ".agents/skills/tdd" },
  });
  const readRepoFile = async () => Buffer.from(skillText("tdd"));

  const prep = await prepareOpencodeSkills({
    nemaHome,
    runDir,
    snapshot: { skills: [repoSkill("web-abc123", "web-abc123:tdd"), repoSkill("other", "other:tdd"), solo], warnings: [] },
    readRepoFile,
  });

  expect(prep.copied).toEqual(["web-abc123:tdd", "other:tdd", "solo"]);
  // Both repo Skills are named "tdd" in their frontmatter: the name is ambiguous, so it maps to neither.
  expect(prep.folderToId.get("tdd")).toBeUndefined();
  expect(prep.folderToId.get("web-abc123-tdd")).toBe("web-abc123:tdd");
  expect(prep.folderToId.get("other-tdd")).toBe("other:tdd");
  // "solo" is the only Skill named "lone", so the alias still maps.
  expect(prep.folderToId.get("lone")).toBe("solo");
  expect(prep.folderToId.get("solo")).toBe("solo");
});

test("skillFolder always yields a legal folder name", () => {
  expect(skillFolder("Web App:Deploy")).toBe("web-app-deploy");
  expect(skillFolder("--x--")).toBe("x");
  expect(skillFolder("")).toBe("skill");
  expect(skillFolder("a".repeat(100))).toHaveLength(64);
});

test("after prepareOpencodeLaunch the copies stay; a missing run dir throws", async () => {
  const { nemaHome } = setup();
  managedSkill(nemaHome, "tdd", { "SKILL.md": skillText("tdd") });
  const snapshot = await takeSnapshot({ nemaHome, claudeCodeOk: true });
  await expect(prepareOpencodeSkills({ nemaHome, runDir: join(nemaHome, "run", "t1"), snapshot })).rejects.toThrow(/run dir/);

  const launch = prepareOpencodeLaunch({
    nemaHome, taskId: "t1", hubUrl: "http://hub", runToken: "rt", cliEntry: "/cli.js", execPath: "/node", parentEnv: {},
  });
  const prep = await prepareOpencodeSkills({ nemaHome, runDir: launch.runDir, snapshot });
  expect(existsSync(join(launch.runDir, "work", "skills", "tdd", "SKILL.md"))).toBe(true);
  expect(existsSync(launch.configPath)).toBe(true);
  expect(prep.copied).toEqual(["tdd"]);
});

test("the prompt section names the skills tool, the read-only rule and any gaps", async () => {
  const { nemaHome } = setup();
  managedSkill(nemaHome, "tdd", { "SKILL.md": skillText("tdd"), "scripts/run.sh": "echo hi" });
  const snapshot = await takeSnapshot({ nemaHome, claudeCodeOk: true });
  const section = opencodeSkillsSection(snapshot.skills);
  expect(section).toContain("skill 工具");
  expect(section).toContain("不能执行脚本");
  expect(section).toContain("tdd：执行脚本");
});
