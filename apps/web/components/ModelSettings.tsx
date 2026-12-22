"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ModelSettingsError, modelSettingsApi, validateByokBaseUrl, type AuthJob, type ModelConfig, type ModelSettingsDto, type ModelsCatalog, type SettingMode, type SettingsPatch } from "@/lib/modelSettings";
import { AccountSettings } from "@/components/AccountSettings";
import { LOCAL_HUB_MODE } from "@/lib/hubMode";
import { useT } from "@/lib/i18n";

const JOB_POLL_MS = 800;
const CLAUDE_MODEL_ALIASES = ["sonnet", "opus", "haiku", "fable", "best", "opusplan"] as const;

function modeFor(settings: ModelSettingsDto): SettingMode {
  if (settings.config.adapter === "claude-code") return "claude";
  if (settings.config.adapter === "opencode") return "opencode";
  return settings.config.authMode;
}

/** The adapter a mode saves as. OpenCode is its own adapter, not a flavour of the direct runtime. */
function adapterForMode(mode: SettingMode): ModelSettingsDto["config"]["adapter"] {
  return mode === "claude" ? "claude-code" : mode === "opencode" ? "opencode" : "codex-direct";
}

function errorKey(error: unknown): string {
  const code = error instanceof ModelSettingsError ? error.code : "service_unavailable";
  return `model.error.${code}`;
}

/**
 * Only the desktop gateway serves `/_nema/*`; a web build answers it from Next.js with a plain 404. So a 404
 * outside the desktop build means this form has no settings service at all, not that it is down for now.
 */
function notProvidedHere(error: unknown): boolean {
  return !LOCAL_HUB_MODE && error instanceof ModelSettingsError && error.status === 404;
}

function credentialKind(mode: SettingMode): "siwc" | "compat" | "byok" | "claude" | "opencode" {
  return mode === "claude" ? "claude" : mode;
}

function credentialState(settings: ModelSettingsDto, mode: SettingMode): "connected" | "missing" | "unusable" {
  // Nema holds no OpenCode credential — its sign-in is the CLI's own — so there is no state to report;
  // the readiness view is where OpenCode's sign-in shows.
  if (mode === "opencode") return "missing";
  const recorded = settings.credentials?.[credentialKind(mode)];
  if (recorded) return recorded;
  return modeFor(settings) === mode ? settings.auth.state : "missing";
}

/**
 * Sign-in jobs already counted, by instance id, for the life of the page: settings can be closed and reopened,
 * and a restored job that already succeeded must not count again (#302 task 8, spec D-4).
 */
const countedSignIns = new Set<string>();

export function ModelSettings({ onClose, embedded = false, onSaved, onSignedIn }: {
  onClose?: () => void;
  embedded?: boolean;
  /** After a model, provider, credential or account change was saved. */
  onSaved?: () => void;
  /** The first time a given sign-in job is seen to have succeeded, including one restored when the page opens. */
  onSignedIn?: () => void;
}) {
  const t = useT();
  const callbacks = useRef({ onSaved, onSignedIn });
  useEffect(() => {
    callbacks.current = { onSaved, onSignedIn };
  });
  const saved = () => callbacks.current.onSaved?.();
  const observeJob = (nextJob: AuthJob) => {
    // A gateway before #302 sends no id; without one a success cannot be told from the next, so it is not counted.
    if (nextJob.kind !== "login" || nextJob.state !== "succeeded" || !nextJob.id || countedSignIns.has(nextJob.id)) return;
    countedSignIns.add(nextJob.id);
    callbacks.current.onSignedIn?.();
  };
  const [settings, setSettings] = useState<ModelSettingsDto | null>(null);
  const [mode, setMode] = useState<SettingMode>("siwc");
  const [model, setModel] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [modelsUnavailable, setModelsUnavailable] = useState<ModelsCatalog["unavailable"]>(undefined);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [effort, setEffort] = useState<"low" | "medium" | "high">("medium");
  const [baseUrl, setBaseUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [quotaConfirmed, setQuotaConfirmed] = useState(false);
  const [job, setJob] = useState<AuthJob | null>(null);
  const [authStatusLoaded, setAuthStatusLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notProvided, setNotProvided] = useState(false);
  /** Bumped by Retry so the first read runs again after it failed. */
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [savingModel, setSavingModel] = useState(false);
  const refreshController = useRef<AbortController | null>(null);
  const pollFailures = useRef(0);

  async function refreshSettings() {
    refreshController.current?.abort();
    const controller = new AbortController();
    refreshController.current = controller;
    try {
      setSettings(await modelSettingsApi.read(controller.signal));
    } catch (e: unknown) {
      if (!controller.signal.aborted) setError(errorKey(e));
    }
  }

  useEffect(() => () => refreshController.current?.abort(), []);

  /**
   * Adopt the config a successful PATCH returned as the saved state (#336). The read-back that follows is
   * only a reconciliation for the parts the PATCH response does not carry: without this, a failed read
   * leaves the old provider as the saved one — the UI shows it as saved while the daemon runs the new one,
   * re-selecting it skips the next PATCH as "unchanged", and a model save can write into the wrong adapter.
   *
   * The PATCH response carries no auth state, so a provider change also retires the previous
   * provider's auth until the read-back reconciles it: keeping it would show the old provider's
   * "connected" for the new one, and enable the model picker or offer logout on a sign-in that
   * is not there. A model-only write changes neither the provider nor the address, so it leaves
   * auth alone and does not sync the BYOK address either: the address input stays editable during
   * a model save, and syncing would discard an edit made while the PATCH was in flight.
   */
  function applyWrittenConfig(written: ModelConfig, opts?: { syncBaseUrl?: boolean }) {
    setSettings((prev) => {
      if (!prev) return prev;
      const providerChanged = prev.config.adapter !== written.adapter || prev.config.authMode !== written.authMode;
      return {
        ...prev,
        config: written,
        auth: providerChanged
          ? { mode: written.authMode, credential: credentialKind(modeFor({ ...prev, config: written })), state: "missing", adapter: written.adapter }
          : prev.auth,
      };
    });
    setEffort(written.reasoningEffort);
    if (opts?.syncBaseUrl !== false) setBaseUrl(written.byokBaseUrl ?? "");
  }

  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    let retryTimer: number | undefined;
    let failures = 0;
    void modelSettingsApi.read(controller.signal).then((value) => {
      if (!live) return;
      setSettings(value);
      setMode(modeFor(value));
      setEffort(value.config.reasoningEffort);
      setBaseUrl(value.config.byokBaseUrl ?? "");
      if (value.config.adapter !== "codex-direct") setModel(value.config.model ?? "");

      const loadStatus = () => {
        void modelSettingsApi.status(controller.signal).then((nextJob) => {
          if (!live) return;
          failures = 0;
          setStatusError(null);
          setJob(nextJob);
          setAuthStatusLoaded(true);
          observeJob(nextJob);
          if (nextJob.state === "succeeded") void refreshSettings();
        }).catch((e: unknown) => {
          if (!live || controller.signal.aborted) return;
          setStatusError(errorKey(e));
          failures += 1;
          retryTimer = window.setTimeout(loadStatus, Math.min(JOB_POLL_MS * 2 ** failures, 8_000));
        });
      };
      loadStatus();
    }).catch((e: unknown) => {
      if (controller.signal.aborted) return;
      if (notProvidedHere(e)) setNotProvided(true);
      else setError(errorKey(e));
    });
    return () => {
      live = false;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      controller.abort();
    };
  }, [loadAttempt]);

  const catalogKey = settings && settings.config.adapter === "codex-direct" && settings.auth.state === "connected"
    ? `${settings.config.authMode}\n${settings.config.byokBaseUrl ?? ""}`
    : "";
  const [catalogSeen, setCatalogSeen] = useState(catalogKey);
  if (catalogKey !== catalogSeen) {
    setCatalogSeen(catalogKey);
    setModels([]);
    setModelsUnavailable(undefined);
    setModelsLoaded(false);
    setModel(settings && settings.config.adapter !== "codex-direct" ? (settings.config.model ?? "") : "");
  }

  useEffect(() => {
    if (!catalogKey || !settings) return;
    const controller = new AbortController();
    const savedModel = settings.config.model ?? "";
    void modelSettingsApi.models(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      const list = Array.isArray(result.models) ? result.models.filter((id) => id !== "") : [];
      setModels(list);
      setModelsUnavailable(result.unavailable);
      setModelsLoaded(true);
      setModel(list.includes(savedModel) ? savedModel : "");
    }).catch(() => {
      if (controller.signal.aborted) return;
      setModels([]);
      setModelsUnavailable("list_failed");
      setModelsLoaded(true);
      setModel("");
    });
    return () => controller.abort();
  }, [catalogKey, settings]);

  useEffect(() => {
    if (!job || (job.state !== "running" && job.state !== "cancelling")) return;
    const controller = new AbortController();
    let retryTimer: number | undefined;
    const timer = window.setTimeout(() => {
      void modelSettingsApi.status(controller.signal).then(async (nextJob) => {
        pollFailures.current = 0;
        setStatusError(null);
        setJob(nextJob);
        observeJob(nextJob);
        if (nextJob.state === "succeeded") void refreshSettings();
      }).catch((e: unknown) => {
        if (!controller.signal.aborted) {
          setStatusError(errorKey(e));
          pollFailures.current += 1;
          const delay = Math.min(JOB_POLL_MS * 2 ** pollFailures.current, 8_000);
          retryTimer = window.setTimeout(() => setJob((current) => current ? { ...current } : current), delay);
        }
      });
    }, JOB_POLL_MS);
    return () => {
      window.clearTimeout(timer);
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      controller.abort();
    };
  }, [job, authStatusLoaded]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    setNotice(null);
    if (mode === "byok" && !validateByokBaseUrl(baseUrl)) {
      setError("model.error.invalidBaseUrl");
      return;
    }
    const patch: SettingsPatch = {
      adapter: adapterForMode(mode),
      authMode: mode === "claude" || mode === "opencode" ? settings.config.authMode : mode,
      byokBaseUrl: mode === "byok" ? baseUrl.trim() || null : settings.config.byokBaseUrl ?? null,
    };
    setSaving(true);
    try {
      const patched = await modelSettingsApi.patch(patch);
      // The PATCH response is the authority on what is saved (#336); the read-back below only reconciles.
      applyWrittenConfig(patched.config);
      if (patched.config.adapter !== "codex-direct" && patched.config.adapter !== settings.config.adapter) setModel(patched.config.model ?? "");
      // The write is what changes readiness (#302 task 8); reading it back below may still fail on its own.
      setNotice("model.saved");
      saved();
      const next = await modelSettingsApi.read();
      setSettings(next);
      setMode(modeFor(next));
      setEffort(next.config.reasoningEffort);
      setBaseUrl(next.config.byokBaseUrl ?? "");
      // The provider form does not carry a model, so a switch that leaves the catalog key unchanged
      // would otherwise leave the input empty while a model is stored — and a later model save would
      // then clear it. Sync from the refreshed configuration, but only when the adapter actually
      // changed: a provider-only save must not discard an unsaved model edit.
      if (next.config.adapter !== "codex-direct" && next.config.adapter !== settings.config.adapter) setModel(next.config.model ?? "");
    } catch (e: unknown) {
      setError(errorKey(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveModel(e: FormEvent) {
    e.preventDefault();
    if (!settings || !providerSaved) return;
    setError(null);
    setNotice(null);
    const patch: SettingsPatch = { reasoningEffort: effort };
    if (settings.config.adapter !== "codex-direct") {
      if ((model || null) !== (settings.config.model ?? null)) patch.model = model || null;
    } else if (model) {
      patch.model = model;
    }
    setSavingModel(true);
    try {
      const patched = await modelSettingsApi.patch(patch);
      // As in save(): the written config is the saved state at once (#336); the read only reconciles.
      // This is what keeps a model save on the right adapter when the read-back of a provider switch
      // failed: the form sees the adapter the PATCH actually wrote, not the one from before it.
      // No address sync: a model write does not change it, and the input stays editable while saving.
      applyWrittenConfig(patched.config, { syncBaseUrl: false });
      if (patched.config.adapter !== "codex-direct") setModel(patched.config.model ?? "");
      setNotice("model.modelSaved");
      saved();
      const next = await modelSettingsApi.read();
      setSettings(next);
      setEffort(next.config.reasoningEffort);
      if (next.config.adapter !== "codex-direct") setModel(next.config.model ?? "");
    } catch (e: unknown) {
      setError(errorKey(e));
    } finally {
      setSavingModel(false);
    }
  }

  async function applyProvider(next: SettingMode) {
    setMode(next);
    setSecret("");
    setQuotaConfirmed(false);
    setError(null);
    setNotice(null);
    if (!settings || saving || savingModel || isBusy) return;
    if (modeFor(settings) === next && (next !== "byok" || baseUrl.trim() === (settings.config.byokBaseUrl ?? ""))) return;
    const patch: SettingsPatch = {
      adapter: adapterForMode(next),
      authMode: next === "claude" || next === "opencode" ? settings.config.authMode : next,
      byokBaseUrl: next === "byok"
        ? (validateByokBaseUrl(baseUrl) && baseUrl.trim() !== "" ? baseUrl.trim() : settings.config.byokBaseUrl ?? null)
        : settings.config.byokBaseUrl ?? null,
    };
    setSaving(true);
    let written = false;
    try {
      const patched = await modelSettingsApi.patch(patch);
      written = true;
      // #336: adopt the written config before the read-back, so a failed read cannot leave the old
      // provider as the saved one: the dropdown would read as saved while the daemon runs the new
      // provider, and re-selecting the old one would skip its PATCH as "unchanged".
      applyWrittenConfig(patched.config);
      if (patched.config.adapter !== "codex-direct" && patched.config.adapter !== settings.config.adapter) setModel(patched.config.model ?? "");
      saved();
      const refreshed = await modelSettingsApi.read();
      setSettings(refreshed);
      setMode(modeFor(refreshed));
      setEffort(refreshed.config.reasoningEffort);
      setBaseUrl(refreshed.config.byokBaseUrl ?? "");
      // Same as save(): without this a provider switch that leaves the catalog key unchanged leaves
      // the model input empty while a model is stored, and a later model save would clear it.
      // Only when the adapter actually changed; a provider-only save keeps an unsaved model edit.
      if (refreshed.config.adapter !== "codex-direct" && refreshed.config.adapter !== settings.config.adapter) setModel(refreshed.config.model ?? "");
    } catch (e: unknown) {
      // Only a refused write goes back to the saved provider; after a written one the choice stands,
      // on the config the PATCH response carried (#336) — the failed read was reconciliation only.
      if (!written) setMode(modeFor(settings));
      setError(errorKey(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveSecret(kind: "byok" | "claude") {
    const value = secret;
    setSecret("");
    setError(null);
    setNotice(null);
    try {
      await modelSettingsApi.saveSecret(kind, value);
      if (settings) {
        setSettings({ ...settings, auth: { ...settings.auth, state: "connected" } });
      }
      setNotice("model.secretSaved");
      saved();
    } catch (e: unknown) {
      setError(errorKey(e));
    } finally {
      setSecret("");
    }
  }

  async function startLogin() {
    setError(null);
    setNotice(null);
    try {
      await modelSettingsApi.login();
      setJob({ state: "running", error: null });
    } catch (e: unknown) {
      setError(errorKey(e));
    }
  }

  async function cancelLogin() {
    setError(null);
    try {
      const nextJob = await modelSettingsApi.cancel();
      if (nextJob.state === "succeeded" && !nextJob.id) {
        // The cancel lost the race to a sign-in that had already finished, and this gateway's reply names no job.
        // It cannot be counted (no id), but it must not end the poll either: the status route still holds the
        // same success with its id, and the next poll reads and counts it.
        setJob((current) => current && (current.state === "running" || current.state === "cancelling") ? { ...current } : nextJob);
        return;
      }
      setJob(nextJob);
      observeJob(nextJob);
      if (nextJob.state === "succeeded") void refreshSettings();
    } catch (e: unknown) {
      setError(errorKey(e));
    }
  }

  async function probe() {
    setError(null);
    setNotice(null);
    try {
      await modelSettingsApi.probe();
      setJob({ state: "running", error: null });
    } catch (e: unknown) {
      setError(errorKey(e));
    }
  }

  async function logout() {
    if (!settings) return;
    setError(null);
    setNotice(null);
    try {
      const kind = credentialKind(mode);
      const { loggedOut } = await modelSettingsApi.logout(kind);
      if (loggedOut) {
        setSettings({
          ...settings,
          credentials: { ...settings.credentials, [kind]: "missing" },
          auth: settings.auth.credential === kind ? { ...settings.auth, state: "missing" } : settings.auth,
        });
      }
      setNotice(loggedOut ? "model.loggedOut" : "model.compatLogoutNoop");
      if (loggedOut) saved();
    } catch (e: unknown) {
      setError(errorKey(e));
    }
  }

  const isBusy = job?.state === "running" || job?.state === "cancelling";
  const secretKind = mode === "byok" ? "byok" : "claude";
  const secretLabel = mode === "byok" ? "model.byokKey" : "model.claudeToken";
  const canLogin = mode === "siwc" || mode === "compat";
  const modeSaved = !!settings && modeFor(settings) === mode;
  const providerSaved = modeSaved && !!settings
    && (mode !== "byok" || baseUrl.trim() === (settings.config.byokBaseUrl ?? ""));
  const providerReady = providerSaved && !saving && !isBusy;
  const addressDirty = !!settings && mode === "byok" && baseUrl.trim() !== (settings.config.byokBaseUrl ?? "");
  const selectedAuth = settings ? credentialState(settings, mode) : "missing";
  const savedModel = settings?.config.model ?? "";
  const claudeSaved = !!settings && settings.config.adapter === "claude-code";
  const opencodeSaved = !!settings && settings.config.adapter === "opencode";
  const modelDirty = !!settings && (
    effort !== settings.config.reasoningEffort
    || (claudeSaved || opencodeSaved ? model !== savedModel : model !== "" && model !== savedModel)
  );
  const showModelList = !!settings && settings.config.adapter === "codex-direct";
  const modelsLoading = showModelList && providerSaved && settings?.auth.state === "connected" && !modelsLoaded;
  const claudeModels = savedModel && !CLAUDE_MODEL_ALIASES.includes(savedModel as typeof CLAUDE_MODEL_ALIASES[number])
    ? [savedModel, ...CLAUDE_MODEL_ALIASES]
    : [...CLAUDE_MODEL_ALIASES];
  const modelHelp = !providerSaved
    ? "model.models.saveProvider"
    : settings?.config.adapter === "claude-code" || settings?.config.adapter === "opencode"
      ? null
      : settings?.auth.state !== "connected"
        ? "model.models.connectFirst"
        : modelsUnavailable === "list_failed" || modelsUnavailable === "not_applicable"
          ? "model.models.listFailed"
          : modelsUnavailable === "not_connected"
            ? "model.models.connectFirst"
            : !modelsLoaded
              ? "model.models.loading"
              : models.length === 0
                ? "model.models.empty"
                : savedModel && !models.includes(savedModel)
                  ? "model.modelNotListed"
                  : null;
  const jobMessage = job?.state === "running" ? "model.job.running"
    : job?.state === "cancelling" ? "model.job.cancelling"
      : job?.state === "cancelled" ? "model.job.cancelled"
        : job?.state === "failed" ? (job.error === "probe_failed" ? "model.job.probeFailed" : "model.job.loginFailed")
          : job?.state === "succeeded" ? "model.job.succeeded" : null;

  return (
    <aside className={embedded ? "drawer model-settings embedded" : "drawer model-settings"} {...(embedded ? {} : { role: "dialog" as const, "aria-label": t("model.title") })}>
      {!embedded && (
        <div className="bar">
          <h1>{t("model.title")}</h1>
          {onClose && <button type="button" className="sp settings-action" onClick={onClose}>{t("common.close")}</button>}
        </div>
      )}
      <div className="drawer-body">
        {notProvided && <p className="help">{t("model.notProvided")}</p>}
        {error && <p className="error" role="alert">{t(error)}</p>}
        {!settings && error && (
          <button type="button" className="sp" onClick={() => { setError(null); setLoadAttempt((n) => n + 1); }}>{t("model.retry")}</button>
        )}
        {statusError && <p className="error" role="alert">{t(statusError)}</p>}
        {notice && <p className="notice" role="status">{t(notice)}</p>}
        {!settings && !error && !statusError && !notProvided && <p className="kmeta">{t("common.loading")}</p>}
        {settings && <>
          <form className="editform model-group" onSubmit={saveModel}>
            <h2 className="label">{t("model.modelChoice")}</h2>
            {showModelList && <label className="field">
              <select aria-label={t("model.modelChoice")} aria-busy={modelsLoading} value={model} disabled={!providerSaved || settings.auth.state !== "connected" || modelsLoading || models.length === 0 || saving || savingModel || isBusy} onChange={(e) => setModel(e.target.value)}>
                <option value="" disabled>{modelsLoading ? t("model.models.loading") : t("model.modelPick")}</option>
                {models.map((id) => <option key={id} value={id}>{id}</option>)}
              </select>
            </label>}
            {claudeSaved && <label className="field">
              <select aria-label={t("model.modelChoice")} value={model} disabled={!providerSaved || saving || savingModel || isBusy} onChange={(e) => setModel(e.target.value)}>
                <option value="">{t("model.claude.default")}</option>
                {claudeModels.map((id) => <option key={id} value={id}>{id}</option>)}
              </select>
            </label>}
            {opencodeSaved && <label className="field">
              <input aria-label={t("model.modelChoice")} type="text" value={model} disabled={!providerSaved || saving || savingModel || isBusy} onChange={(e) => setModel(e.target.value)} placeholder={t("model.opencodeModelHint")} />
            </label>}
            {modelHelp && <p className="help">{modelHelp === "model.modelNotListed" ? t(modelHelp, { id: savedModel }) : t(modelHelp)}</p>}
            <label className="field"><span className="label">{t("model.reasoning")}</span>
              <select aria-label={t("model.reasoning")} disabled={!providerSaved || saving || savingModel || isBusy} value={effort} onChange={(e) => setEffort(e.target.value as "low" | "medium" | "high")}>
                <option value="low">{t("model.effort.low")}</option>
                <option value="medium">{t("model.effort.medium")}</option>
                <option value="high">{t("model.effort.high")}</option>
              </select>
            </label>
            <button type="submit" disabled={!providerSaved || !modelDirty || saving || savingModel || isBusy}>{savingModel ? t("model.savingModel") : t("model.saveModel")}</button>
          </form>

          <form className="editform model-block model-group" onSubmit={save}>
            <h2 className="label">{t("model.provider")}</h2>
            <label className="field"><span className="label">{t("model.service")}</span>
              <select aria-label={t("model.service")} value={mode === "claude" ? "claude" : mode === "byok" ? "api" : mode === "opencode" ? "opencode" : "chatgpt"} disabled={saving || savingModel || isBusy} onChange={(e) => void applyProvider(e.target.value === "claude" ? "claude" : e.target.value === "api" ? "byok" : e.target.value === "opencode" ? "opencode" : "siwc")}>
                <option value="chatgpt">{t("model.service.chatgpt")}</option>
                <option value="claude">{t("model.service.claude")}</option>
                <option value="api">{t("model.service.api")}</option>
                <option value="opencode">{t("model.service.opencode")}</option>
              </select>
            </label>
            {(mode === "siwc" || mode === "compat") && <label className="field"><span className="label">{t("model.signin")}</span>
              <select aria-label={t("model.signin")} value={mode === "compat" ? "codex" : "browser"} disabled={saving || savingModel || isBusy} onChange={(e) => void applyProvider(e.target.value === "codex" ? "compat" : "siwc")}>
                <option value="browser">{t("model.signin.browser")}</option><option value="codex">{t("model.signin.codex")}</option>
              </select>
            </label>}
            {mode === "compat" && <p className="help">{t("model.compatHelp")}</p>}
            {mode === "claude" && <p className="help">{settings.tools.claude.available ? t("model.claudeAvailable") : t("model.claudeUnavailable")}</p>}
            {mode === "opencode" && <p className="help">{t("model.opencodeNote")}</p>}
            {mode === "byok" && <label className="field"><span className="label">{t("model.baseUrl")}</span>
              <input aria-label={t("model.baseUrl")} type="text" inputMode="url" value={baseUrl} disabled={saving || isBusy} onChange={(e) => setBaseUrl(e.target.value)} aria-invalid={error === "model.error.invalidBaseUrl"} />
              <span className="help">{t("model.baseUrlHelp")}</span>
            </label>}
            <button type="submit" className="primary" disabled={saving || savingModel || isBusy}>{saving ? t("model.saving") : t("model.save")}</button>
          </form>

          <section className="model-block model-group" aria-label={t("model.authentication")}>
            <h2 className="label">{t("model.authentication")}</h2>
            <p className="kmeta" role="status">{t(`model.auth.${selectedAuth}`)}</p>
            <p className="help">{t("model.auth.independent")}</p>
            {addressDirty && <p className="help">{t("model.saveBeforeAuth")}</p>}
            {canLogin &&
              <button type="button" onClick={() => void startLogin()} disabled={!authStatusLoaded || !providerReady || addressDirty || isBusy}>{t("model.login")}</button>
            }
            {isBusy && <button type="button" onClick={() => void cancelLogin()}>{t("model.cancelTask")}</button>}
            {mode === "byok" || mode === "claude" ? <div className="field">
              <label className="label" htmlFor="model-secret">{t(secretLabel)}</label>
              <input id="model-secret" type="password" autoComplete="new-password" disabled={saving || savingModel || isBusy} value={secret} onChange={(e) => setSecret(e.target.value)} />
              <button type="button" disabled={!secret || saving || savingModel || isBusy} onClick={() => void saveSecret(secretKind)}>{t("model.saveSecret")}</button>
            </div> : null}
            {selectedAuth === "connected" && <button type="button" disabled={saving || savingModel || isBusy} onClick={() => void logout()}>{t("model.logout")}</button>}
            {mode === "claude" && <p className="help">{t("model.claudeProbeUnsupported")}</p>}
            {mode !== "claude" && mode !== "opencode" && <div className="field">
              <label className="check"><input type="checkbox" checked={quotaConfirmed} disabled={saving} onChange={(e) => setQuotaConfirmed(e.target.checked)} />{t("model.quotaConfirm")}</label>
              <p className="help">{t("model.quotaHelp")}</p>
              <button type="button" disabled={!authStatusLoaded || !quotaConfirmed || !providerReady || addressDirty || isBusy} onClick={() => void probe()}>{t("model.probe")}</button>
            </div>}
            {jobMessage && <p role="status">{t(jobMessage)}</p>}
          </section>

          {/* Last on the page, under the model groups: it is a per-machine list, not a model choice. It
              renders nothing when the daemon has no accounts route, which leaves this page as 0.2.0 had it. */}
          <AccountSettings onChanged={() => { void refreshSettings(); saved(); }} />
        </>}
      </div>
    </aside>
  );
}
