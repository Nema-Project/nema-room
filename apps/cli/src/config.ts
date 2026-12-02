import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { CodedError, DAEMON_ERROR, MIRROR_URL_ERROR, TASK_ERROR } from "@nema/shared";
import { protectPrivatePath } from "./secrets/permissions.js";

export const DEFAULT_BYOK_BASE_URL = "https://api.openai.com/v1";
const BYOK_BASE_URL_ERROR = "byokBaseUrl 只允许 https，或 http://127.0.0.1 与 http://localhost（可带端口）";

export function normalizeByokBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(BYOK_BASE_URL_ERROR);
  }
  const localHttp = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  if (
    (url.protocol !== "https:" && !localHttp)
    || url.username !== ""
    || url.password !== ""
    || raw.includes("?")
    || raw.includes("#")
    || raw !== raw.trim()
  ) {
    throw new Error(BYOK_BASE_URL_ERROR);
  }
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

/** A component mirror base: an http(s) URL without credentials, query or fragment; trailing slashes are dropped. */
export function normalizeMirrorUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CodedError(DAEMON_ERROR.mirrorUrlInvalid, MIRROR_URL_ERROR);
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username !== "" || url.password !== "" || raw.includes("?") || raw.includes("#") || raw !== raw.trim()) {
    throw new CodedError(DAEMON_ERROR.mirrorUrlInvalid, MIRROR_URL_ERROR);
  }
  return raw.replace(/\/+$/, "");
}

const MirrorUrl = z.string().transform(normalizeMirrorUrl);

/**
 * Optional components. `offline: true` forbids every component download (as NEMA_GRAPHIFY_OFFLINE=1 does).
 * `pythonMirror` / `pypiBase` are the settings-page form of NEMA_GRAPHIFY_PYTHON_MIRROR / NEMA_GRAPHIFY_PYPI_BASE;
 * a set environment variable wins over them.
 */
export const ComponentsConfigSchema = z
  .object({ offline: z.boolean().optional(), pythonMirror: MirrorUrl.optional(), pypiBase: MirrorUrl.optional() })
  .strict();

const ConfigSchema = z
  .object({
    adapter: z.enum(["codex-direct", "claude-code", "opencode"]),
    model: z.string().min(1).optional(),
    reasoningEffort: z.enum(["low", "medium", "high"]),
    authMode: z.enum(["siwc", "compat", "byok"]),
    proxyEnv: z.enum(["off", "forward"]).optional(),
    byokBaseUrl: z.string().transform(normalizeByokBaseUrl).optional(),
    components: ComponentsConfigSchema.optional(),
  })
  .strict();

export type NemaConfig = z.infer<typeof ConfigSchema>;
export type ProxyEnvMode = "off" | "forward";
export const proxyEnvMode = (c: Pick<NemaConfig, "proxyEnv">): ProxyEnvMode => c.proxyEnv ?? "off";

/** The one default config: used by loadConfig and by the Runner when no config getter is given. */
export const DEFAULT_CONFIG: Readonly<NemaConfig> = Object.freeze({ adapter: "codex-direct", reasoningEffort: "medium", authMode: "siwc" });

/** A user-facing Chinese message for an unreadable config.json (bad JSON or schema), without zod/stack noise. */
export function configErrorMessage(e: unknown): string {
  return configError(e).message;
}

/**
 * The same failure as a coded error (#299 batch 3a): the message is `configErrorMessage`'s fallback text, and
 * the code and params let a task failure show it in the user's language. The params never carry the Chinese
 * wording: a schema problem is its path and zod's own (English) message, and the Chinese sentences this
 * module writes into an issue (the BYOK base URL rule, the mirror URL rule) have codes of their own. Bad
 * JSON is a fixed phrase, never the parser's message: V8 quotes a window of the input in some of its
 * messages, and the params are stored and broadcast by the hub.
 */
export function configError(e: unknown): CodedError {
  let detail: string;
  const issues = e instanceof z.ZodError ? e.issues : [];
  if (e instanceof z.ZodError) detail = issues.map((i) => `${i.path.join(".") || "(根)"}：${i.message}`).join("；");
  else if (e instanceof SyntaxError) detail = `不是合法的 JSON`;
  else detail = e instanceof Error ? e.message : String(e);
  const message = `配置文件 ~/.nema/config.json 无法读取：${detail}`;
  // A transform that throws may surface as the raw error or as a zod issue carrying its message.
  const byokUrl = (e instanceof Error && e.message === BYOK_BASE_URL_ERROR) || issues.some((i) => i.message === BYOK_BASE_URL_ERROR);
  const cause = { cause: e };
  if (byokUrl) return new CodedError(TASK_ERROR.configByokBaseUrl, message, undefined, cause);
  // The mirror rule throws its own coded error, which a zod transform surfaces as an issue carrying its
  // sentence: keep that code instead of folding the failure into configInvalid (which would also show
  // the Chinese sentence inside the localized template's {detail}).
  if (issues.some((i) => i.message === MIRROR_URL_ERROR)) return new CodedError(DAEMON_ERROR.mirrorUrlInvalid, message, undefined, cause);
  if (e instanceof z.ZodError) {
    const issueList = issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    return new CodedError(TASK_ERROR.configInvalid, message, { detail: issueList }, cause);
  }
  if (e instanceof SyntaxError) return new CodedError(TASK_ERROR.configInvalidJson, message, undefined, cause);
  return new CodedError(TASK_ERROR.configUnreadable, message, { detail: e instanceof Error ? e.message : String(e) }, cause);
}

const BYOK_BASE_URL_TERMINAL_ERROR = "byokBaseUrl must use HTTPS, or HTTP with 127.0.0.1 or localhost (optional port), and cannot include credentials, a query, or a fragment";
const MIRROR_URL_TERMINAL_ERROR = "The mirror address must be an HTTP or HTTPS URL without credentials, a query, or a fragment";

export function configValueTerminalError(error: unknown): string {
  if (error instanceof CodedError && error.code === DAEMON_ERROR.mirrorUrlInvalid) {
    return MIRROR_URL_TERMINAL_ERROR;
  }
  if (error instanceof Error && error.message === BYOK_BASE_URL_ERROR) return BYOK_BASE_URL_TERMINAL_ERROR;
  return error instanceof Error ? error.message : String(error);
}

export function configTerminalError(error: unknown): string {
  const { code, params } = configError(error);
  const detail = code === TASK_ERROR.configByokBaseUrl ? BYOK_BASE_URL_TERMINAL_ERROR
    : code === DAEMON_ERROR.mirrorUrlInvalid ? MIRROR_URL_TERMINAL_ERROR
    : code === TASK_ERROR.configInvalidJson ? `Invalid JSON`
    : code === TASK_ERROR.configInvalid ? params?.detail
    : configValueTerminalError(error);
  return `Cannot read config file ~/.nema/config.json: ${detail}`;
}

const configFile = (nemaHome: string) => path.join(nemaHome, "config.json");

/**
 * `codex` / `codex-cli` are the retired CLI adapter. Loading them means "run codex-direct against the
 * existing Codex login file" (spec 6.7 §6, 2026-10-23). A stored authMode is replaced because the CLI
 * never used SIWC; it used ~/.codex/auth.json.
 */
function migrateRetiredCli(stored: Record<string, unknown>): Record<string, unknown> {
  if (stored.adapter !== "codex" && stored.adapter !== "codex-cli") return stored;
  return { ...stored, adapter: "codex-direct", authMode: "compat" };
}

export function loadConfig(nemaHome: string): NemaConfig {
  let raw: string;
  try {
    raw = readFileSync(configFile(nemaHome), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_CONFIG };
    throw e;
  }
  const stored = z.object({}).passthrough().parse(JSON.parse(raw)) as Record<string, unknown>;
  return ConfigSchema.parse({ ...DEFAULT_CONFIG, ...migrateRetiredCli(stored) });
}

export function saveConfig(nemaHome: string, patch: Partial<NemaConfig>): NemaConfig {
  const next = ConfigSchema.parse({ ...loadConfig(nemaHome), ...patch });
  mkdirSync(nemaHome, { recursive: true });
  protectPrivatePath(nemaHome, 0o700);
  const file = configFile(nemaHome);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  protectPrivatePath(tmp);
  renameSync(tmp, file);
  return next;
}
