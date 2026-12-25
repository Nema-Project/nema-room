import { expect, test } from "vitest";
import { AgentMessageMeta, ENTRY_KINDS, EntryFrontmatter, KIND_DIR, KIND_PREFIX, KIND_STATUSES, UpsertEntryInput, idNumber, isStale, kindFromId, lastConfirmedAt } from "../src/index.js";

const baseDecision = {
  id: "D-1",
  kind: "decision" as const,
  title: "t",
  status: "active" as const,
  businessDate: null,
  related: [] as string[],
  sourceMessages: [] as string[],
  basis: null,
  ingestedAt: null,
  confirmedAt: null,
  quotes: [] as { messageId: string; text: string }[],
};

const baseUpsert = {
  kind: "decision" as const,
  title: "t",
  body: "b",
  reason: "r",
};

test("kindFromId", () => {
  expect(kindFromId("R-7")).toBe("requirement");
  expect(kindFromId("Q-12")).toBe("question");
  expect(kindFromId("R-0")).toBeNull();
  expect(kindFromId("X-1")).toBeNull();
});
test("kind-specific rules", () => {
  const base = { title: "t", body: "b", sourceMessages: ["m_1"], reason: "r" };
  expect(() => UpsertEntryInput.parse({ ...base, kind: "source" })).toThrow();
  expect(() => UpsertEntryInput.parse({ ...base, kind: "source", url: "javascript:alert(1)" })).toThrow();
  expect(UpsertEntryInput.parse({ ...base, kind: "source", url: "https://docs.google.com/x" }).url).toMatch(/^https/);
  expect(() => UpsertEntryInput.parse({ ...base, kind: "question" })).toThrow();
  expect(UpsertEntryInput.parse({ ...base, kind: "decision", sourceMessages: undefined }).sourceMessages).toEqual([]);
  expect(() => UpsertEntryInput.parse({ ...base, kind: "decision", status: "open" })).toThrow();
});
test("every kind accepts dropped", () => {
  const diagram = { repoId: "repo_api", type: "architecture" as const, sourceCommits: {}, nodePaths: {} };
  for (const kind of ENTRY_KINDS) {
    expect(KIND_STATUSES[kind]).toContain("dropped");
    if (kind === "diagram" || kind === "workpackage") continue; // These kinds are persisted through dedicated operations.
    const extra = kind === "source" ? { url: "https://example.com" }
      : kind === "question" ? { priority: 2 }
      : {};
    expect(UpsertEntryInput.safeParse({ kind, title: "t", body: "b", reason: "r", status: "dropped", ...extra }).success, kind).toBe(true);
  }
  expect(EntryFrontmatter.safeParse({ ...baseDecision, id: "G-1", kind: "diagram", status: "dropped", diagram }).success).toBe(true);
  expect(EntryFrontmatter.safeParse({ ...baseDecision, id: "W-1", kind: "workpackage", status: "dropped", workpackage: wpMeta }).success).toBe(true);
});
test("AgentMessageMeta", () => {
  const changes = [{ entryId: "R-7", kind: "requirement" as const, title: "流式输出", op: "add" as const }];
  expect(AgentMessageMeta.parse({ changes, askedQuestion: null }).changes).toHaveLength(1);
  const withQuote = AgentMessageMeta.parse({
    changes,
    askedQuestion: null,
    quote: { messageId: "m_1", role: "user", excerpt: "hi" },
  });
  expect(withQuote.quote).toEqual({ messageId: "m_1", role: "user", excerpt: "hi" });
});
test("idNumber", () => {
  expect(idNumber("D-42")).toBe(42);
});
test("frontmatter accepts basis, times and quotes", () => {
  const fm = EntryFrontmatter.parse({ ...baseDecision, basis: "inferred", ingestedAt: "2026-10-23T01:02:03.000Z", confirmedAt: "2026-10-23T01:02:03.000Z", quotes: [{ messageId: "m_1", text: "先流式" }] });
  expect(fm.basis).toBe("inferred");
});
test("frontmatter rejects an unknown basis", () => {
  expect(EntryFrontmatter.safeParse({ ...baseDecision, basis: "guessed", ingestedAt: null, confirmedAt: null, quotes: [] }).success).toBe(false);
});
test("upsert input rejects a quote longer than 500 characters", () => {
  expect(UpsertEntryInput.safeParse({ ...baseUpsert, quotes: [{ messageId: "m_1", text: "x".repeat(501) }] }).success).toBe(false);
});
test("isStale flags only sources unconfirmed for more than 90 days", () => {
  const now = new Date("2026-10-23T00:00:00Z");
  expect(isStale({ kind: "source", confirmedAt: "2026-07-24T23:59:59Z" }, now)).toBe(true);   // 90 days + 1s
  expect(isStale({ kind: "source", confirmedAt: "2026-07-25T00:00:00Z" }, now)).toBe(false);  // exactly 90 days
  expect(isStale({ kind: "decision", confirmedAt: "2020-01-01T00:00:00Z" }, now)).toBe(false);
  expect(isStale({ kind: "source", confirmedAt: null }, now)).toBe(false);
});
test("diagram frontmatter round-trips and is rejected on other kinds", () => {
  const diagram = {
    repoId: "repo_api",
    type: "architecture" as const,
    sourceCommits: { repo_api: "abc123" },
    nodePaths: { hub: ["apps/hub/src"], web: ["apps/web"] },
  };
  expect(kindFromId("G-3")).toBe("diagram");
  const fm = EntryFrontmatter.parse({ ...baseDecision, id: "G-1", kind: "diagram", diagram });
  expect(fm.diagram).toEqual(diagram);
  expect(EntryFrontmatter.safeParse({ ...baseDecision, id: "G-1", kind: "diagram" }).success).toBe(false);
  expect(EntryFrontmatter.safeParse({ ...baseDecision, diagram }).success).toBe(false);
  expect(EntryFrontmatter.safeParse({ ...baseDecision, id: "G-1", kind: "diagram", diagram: { ...diagram, type: "mindmap" } }).success).toBe(false);
  expect(EntryFrontmatter.safeParse({ ...baseDecision, id: "G-1", kind: "diagram", status: "open", diagram }).success).toBe(false);
  // upsert_entry cannot create or rewrite a diagram; only diagram__save can.
  expect(UpsertEntryInput.safeParse({ ...baseUpsert, kind: "diagram" }).success).toBe(false);
});

test("implementation is accepted only on requirements and round-trips", () => {
  const implementation = {
    status: "reported" as const,
    evidence: { reportMessageId: "m_1", commits: ["abc1234"], inferred: false, note: null, confirmedBy: null },
  };
  const req = EntryFrontmatter.parse({ ...baseDecision, id: "R-1", kind: "requirement", implementation });
  const expected = { ...implementation, evidence: { ...implementation.evidence, acceptanceReview: null, reportEvidence: null } };
  expect(req.implementation).toEqual(expected);
  expect(EntryFrontmatter.parse(JSON.parse(JSON.stringify(req))).implementation).toEqual(expected);
  expect(EntryFrontmatter.safeParse({ ...baseDecision, implementation }).success).toBe(false);
  expect(EntryFrontmatter.safeParse({ ...baseDecision, id: "R-1", kind: "requirement", implementation: { ...implementation, status: "done" } }).success).toBe(false);
  expect(EntryFrontmatter.parse({ ...baseDecision, id: "R-1", kind: "requirement" }).implementation).toBeUndefined();
});

const legacyImplementation = {
  status: "verified" as const,
  evidence: { reportMessageId: "m_1", commits: ["abc1234"], inferred: false, note: null, confirmedBy: "user" as const },
};

test("reads a missing acceptanceReview as null and round-trips linked_check_changed", () => {
  const parse = (implementation: unknown) => EntryFrontmatter.safeParse({ ...baseDecision, id: "R-1", kind: "requirement", implementation });
  const missing = parse(legacyImplementation);
  expect(missing.success && missing.data.implementation?.evidence.acceptanceReview).toBeNull();
  const review = { needed: true, at: "2026-10-28T00:00:00.000Z", reason: "linked_check_changed" };
  const withReview = { ...legacyImplementation, evidence: { ...legacyImplementation.evidence, acceptanceReview: review } };
  const parsed = EntryFrontmatter.parse({ ...baseDecision, id: "R-1", kind: "requirement", implementation: withReview });
  expect(parsed.implementation?.evidence.acceptanceReview).toEqual(review);
  expect(EntryFrontmatter.parse(JSON.parse(JSON.stringify(parsed))).implementation?.evidence.acceptanceReview).toEqual(review);
  expect(parse({ ...legacyImplementation, evidence: { ...legacyImplementation.evidence, acceptanceReview: { ...review, needed: false } } }).success).toBe(false);
  expect(parse({ ...legacyImplementation, evidence: { ...legacyImplementation.evidence, acceptanceReview: { ...review, reason: "other" } } }).success).toBe(false);
});

test("reads a missing reportEvidence as null and round-trips groups", () => {
  const parse = (implementation: unknown) => EntryFrontmatter.parse({ ...baseDecision, id: "R-1", kind: "requirement", implementation });
  expect(parse(legacyImplementation).implementation?.evidence.reportEvidence).toBeNull();
  const groups = [
    { reportMessageId: "m_2", commits: ["bbb2222"] },
    { reportMessageId: "m_1", commits: ["aaa1111", "ccc3333"] },
  ];
  const parsed = parse({ ...legacyImplementation, evidence: { ...legacyImplementation.evidence, reportEvidence: groups } });
  expect(parsed.implementation?.evidence.reportEvidence).toEqual(groups);
  expect(EntryFrontmatter.parse(JSON.parse(JSON.stringify(parsed))).implementation?.evidence.reportEvidence).toEqual(groups);
  expect(parse({ ...legacyImplementation, evidence: { ...legacyImplementation.evidence, reportEvidence: [] } }).implementation?.evidence.reportEvidence).toBeNull();
});

const wpMeta = { requirements: ["R-1"], repos: ["r1"], approvedAt: null, approvedCommit: null, blockedOn: null, tasks: [] };
test("workpackage meta is required on that kind and rejected elsewhere", () => {
  const wp = { ...baseDecision, id: "W-1", kind: "workpackage" as const, status: "draft" as const };
  expect(EntryFrontmatter.safeParse(wp).success).toBe(false);
  expect(EntryFrontmatter.safeParse({ ...wp, workpackage: wpMeta }).success).toBe(true);
  expect(EntryFrontmatter.safeParse({ ...baseDecision, workpackage: wpMeta }).success).toBe(false);
  expect(UpsertEntryInput.safeParse({ ...baseUpsert, kind: "workpackage" }).success).toBe(false);
});
test("W-n parses as workpackage", () => {
  expect(kindFromId("W-3")).toBe("workpackage");
  expect(KIND_PREFIX.workpackage).toBe("W");
  expect(KIND_DIR.workpackage).toBe("workpackages");
});

const snapshot = {
  schemaVersion: 1, provider: "local", resourceId: "doc-1", revision: null,
  fetchedAt: "2026-10-27T00:00:00.000Z", title: "External", canonicalUrl: null,
  contentHash: "a".repeat(64), excerpts: [{ locator: "#p1", text: "Evidence" }],
};
const source = { ...baseDecision, id: "S-1", kind: "source" };
const sourceRef = { sourceEntryId: "S-1", revision: null, snapshotHash: "a".repeat(64) };

test("accepts a schemaVersion 1 snapshot only on source", () => {
  expect(EntryFrontmatter.parse({ ...source, sourceSnapshot: snapshot }).sourceSnapshot).toEqual(snapshot);
  expect(EntryFrontmatter.safeParse({ ...baseDecision, sourceSnapshot: snapshot }).success).toBe(false);
});
test("rejects schemaVersion 2, an empty provider, and a 2001-character excerpt", () => {
  for (const patch of [{ schemaVersion: 2 }, { provider: "" }, { excerpts: [{ locator: "p", text: "x".repeat(2001) }] }]) {
    expect(EntryFrontmatter.safeParse({ ...source, url: "https://example.com", sourceSnapshot: { ...snapshot, ...patch } }).success).toBe(false);
  }
});
test("allows a source snapshot without url when canonicalUrl is null", () => {
  expect(EntryFrontmatter.safeParse({ ...source, sourceSnapshot: snapshot }).success).toBe(true);
});
test("still requires url for a source without a snapshot", () => {
  expect(EntryFrontmatter.safeParse(source).success).toBe(false);
});
test("rejects a source ref without snapshotHash", () => {
  expect(EntryFrontmatter.safeParse({ ...baseDecision, sourceRefs: [{ sourceEntryId: "S-1", revision: null }] }).success).toBe(false);
});
test("defaults legacy evidence fields and restricts confirmedRevision", () => {
  expect(EntryFrontmatter.parse(baseDecision)).toMatchObject({ sourceRefs: [], confirmedRevision: null });
  expect(EntryFrontmatter.safeParse({ ...baseDecision, confirmedRevision: "r1" }).success).toBe(false);
  expect(EntryFrontmatter.safeParse({ ...source, url: "https://example.com", confirmedRevision: "r1" }).success).toBe(false);
  expect(EntryFrontmatter.parse({ ...source, sourceSnapshot: snapshot, confirmedRevision: "r1" }).confirmedRevision).toBe("r1");
});
test("enforces snapshot field boundaries", () => {
  for (const patch of [
    { provider: "Upper" }, { resourceId: " doc" }, { resourceId: "doc\u0000" }, { revision: "" },
    { revision: "r\u007f" }, { canonicalUrl: "https://user:pass@example.com" }, { canonicalUrl: "file:///doc" },
    { contentHash: "A".repeat(64) }, { fetchedAt: "yesterday" }, { excerpts: [] },
    { excerpts: Array.from({ length: 5 }, () => ({ locator: "p", text: "x".repeat(2000) })) },
  ]) expect(EntryFrontmatter.safeParse({ ...source, sourceSnapshot: { ...snapshot, ...patch } }).success).toBe(false);
});
test("validates source refs and exposes only refs through upsert", () => {
  expect(UpsertEntryInput.parse({ ...baseUpsert, sourceRefs: [sourceRef], sourceSnapshot: snapshot, confirmedRevision: "r", confirmationEventId: "ev_1" })).toEqual({ ...baseUpsert, sourceMessages: [], sourceRefs: [sourceRef] });
  expect(UpsertEntryInput.parse(baseUpsert).sourceRefs).toBeUndefined();
  for (const refs of [Array(11).fill(sourceRef), [{ ...sourceRef, sourceEntryId: "D-1" }], [{ ...sourceRef, quote: "Evidence" }], [{ ...sourceRef, locator: "p", quote: "x".repeat(501) }]]) {
    expect(UpsertEntryInput.safeParse({ ...baseUpsert, sourceRefs: refs }).success).toBe(false);
  }
});

test("legacy frontmatter defaults tags to empty", () => {
  expect(EntryFrontmatter.parse(baseDecision).tags).toEqual([]);
});

test("lastConfirmedAt is null until a date later than the added one, except for a diagram (#408)", () => {
  const added = "2026-10-23T01:02:03.000Z", later = "2026-10-24T01:02:03.000Z";
  expect(lastConfirmedAt({ kind: "requirement", ingestedAt: added, confirmedAt: added })).toBeNull();
  expect(lastConfirmedAt({ kind: "requirement", ingestedAt: added, confirmedAt: later })).toBe(later);
  expect(lastConfirmedAt({ kind: "requirement", ingestedAt: null, confirmedAt: later })).toBe(later);
  expect(lastConfirmedAt({ kind: "decision", ingestedAt: null, confirmedAt: null })).toBeNull();
  expect(lastConfirmedAt({ kind: "diagram", ingestedAt: added, confirmedAt: added })).toBe(added);
});
