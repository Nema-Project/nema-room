"use client";

// The optional Graphify component, as people meet it: a confirm dialog that names the size, place and sources
// before anything downloads; the graph entry in the code section; and the Settings → Components section with
// mirrors and the agent CLI check. A failure only greys the graph entry; nothing here raises a global error.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  cancelGraphifyInstall,
  checkGraphifyUpdates,
  deleteGraphifyCandidate,
  formatMiB,
  refreshComponents,
  rememberDeclined,
  revertGraphify,
  saveGraphifySettings,
  shouldOfferOnGraphAction,
  startGraphifyInstall,
  startGraphifyUpgrade,
  useComponents,
} from "@/lib/components";
import { repairFailureText, statusText, updateFailureText } from "@/lib/graphifyText";
import { getAgentClis } from "@/lib/hub";
import { useT } from "@/lib/i18n";
import type { AgentCliStatus, ComponentFailureReason, ComponentStatus, ComponentView } from "@/lib/types";
import { hubErrorText } from "@/lib/errorText";

/** A next step per cause, so network, proxy and checksum failures read differently. */
const HINT_KEY: Partial<Record<ComponentFailureReason, string>> = {
  network: "components.hint.network",
  proxy: "components.hint.proxy",
  "hash-mismatch": "components.hint.hashMismatch",
  "self-check": "components.hint.selfCheck",
  "disk-space": "components.hint.diskSpace",
};

const PHASE_KEY = {
  download: "components.progress.download",
  verify: "components.progress.verify",
  extract: "components.progress.extract",
  "self-check": "components.progress.selfCheck",
  activate: "components.progress.activate",
} as const;

/** Retry and import are the exits after a failure; install is the way in otherwise. Platform and lock problems have none. Repair re-downloads the installed version over itself. With downloads turned off, import is the only way in or out. */
function actionsFor(view: ComponentView): { install: boolean; retry: boolean; import: boolean; cancel: boolean; repair: boolean } {
  const status = view.status;
  const canDownload = view.offer !== null && !view.settings.offline.value && !(status.state === "failed" && (status.reason === "offline" || status.reason === "unsupported-platform" || status.reason === "lock-unreadable"));
  return {
    install: canDownload && (status.state === "not-installed" || status.state === "lock-mismatch"),
    retry: canDownload && status.state === "failed",
    import: status.state === "failed" ? status.reason !== "unsupported-platform" && status.reason !== "lock-unreadable" : status.state !== "installing" && (status.state !== "installed" || view.settings.offline.value),
    cancel: status.state === "installing",
    repair: canDownload && status.state === "installed",
  };
}

function ImportHelp() {
  const t = useT();
  return (
    <div className="component-import">
      <p className="help">{t("components.importHelp")}</p>
      <pre className="kid">nema components import &lt;file&gt;</pre>
    </div>
  );
}

function FailureDetail({ status }: { status: Extract<ComponentStatus, { state: "failed" }> }) {
  const t = useT();
  const hint = HINT_KEY[status.reason];
  return (
    <>
      {hint && <p className="help">{t(hint)}</p>}
      {status.detail && status.reason !== "unsupported-platform" && status.reason !== "lock-unreadable" && <p className="kmeta">{status.detail}</p>}
    </>
  );
}

/**
 * The offer, then the download it starts. Opens on the confirm step unless an install is already running.
 * "Not now" remembers the decline for this lock, so the same version is not offered again unasked.
 * With `force` the dialog is a repair: it re-downloads the installed version over itself, and declining
 * it remembers nothing (the component is already installed; there is no offer to suppress).
 */
export function GraphifyInstallDialog({ onClose, force = false }: { onClose: () => void; force?: boolean }) {
  const t = useT();
  const titleId = useId();
  const { graphify, error } = useComponents();
  const [step, setStep] = useState<"confirm" | "follow">(graphify?.status.state === "installing" ? "follow" : "confirm");
  const [showImport, setShowImport] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** How this dialog's cancel ended: really cancelled, completed anyway, or unknown (the daemon had no job left to stop). Null until this dialog cancels. */
  const [cancelOutcome, setCancelOutcome] = useState<"cancelled" | "completed" | "unknown" | null>(null);
  /** The lock the person last confirmed in this dialog: a direct Retry is only for that offer. */
  const confirmedLockHash = useRef<string | null>(null);
  /** The forced-repair intent a Retry hands to the confirm step when it redirects there. */
  const pendingRepair = useRef<boolean | undefined>(undefined);
  const firstButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    firstButton.current?.focus();
  }, [step]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const offer = graphify?.offer ?? null;
  const status = graphify?.status ?? null;

  async function confirm(repairOverride?: boolean) {
    if (!offer) return;
    confirmedLockHash.current = offer.lockHash;
    setBusy(true);
    setRequestError(null);
    try {
      // A retry after a failed repair is a repair again, even if this dialog opened as a plain install.
      // The cancelled-outcome Retry passes its intent explicitly: over an installed copy an unforced
      // install is a no-op, so only a forced one is a retry of the repair. First-install retries
      // stay unforced. A Retry that redirected to the confirm step leaves its intent here.
      const repair = repairOverride ?? pendingRepair.current ?? (force || (status?.state === "installed" && status.lastFailure !== undefined));
      pendingRepair.current = undefined;
      await startGraphifyInstall(offer.lockHash, { force: repair });
      // The cancel outcome is cleared only now: a rejected retry keeps the panel it was
      // retried from, so its error shows there instead of falling through to "done".
      setCancelOutcome(null);
      setStep("follow");
    } catch (err) {
      setRequestError(hubErrorText(err, t));
    } finally {
      setBusy(false);
    }
  }

  /** A Retry over an installed copy: when the person confirmed an offer in this dialog and the current offer is not it, show the replacement offer first — the same check as the failed panel's Retry. The cancelled and unknown outcomes carry their explicit forced-repair intent through the confirm step. When nothing was confirmed in this dialog (it only followed an install started elsewhere), the Retry is for the offer shown and goes directly. An unverified offer (a status read failed, so the snapshot carries an error) also goes through the confirm step, which blocks confirmation until a fresh read succeeds. */
  function retryInstalled(forceRepair?: boolean) {
    if (error !== null || (confirmedLockHash.current !== null && offer?.lockHash !== confirmedLockHash.current)) {
      pendingRepair.current = forceRepair;
      setStep("confirm");
    } else {
      void confirm(forceRepair);
    }
  }

  function decline() {
    if (offer && !force) rememberDeclined(offer.lockHash);
    onClose();
  }

  async function cancel() {
    // A retry of the cancel starts clean: an earlier attempt's error must not sit next to
    // this attempt's confirmed outcome. A failure of this attempt sets its own error below.
    setRequestError(null);
    setBusy(true);
    try {
      // The daemon says whether the attempt really stopped: a cancel that landed after the
      // install completed answers `cancelled: false`, and the finished install is what shows.
      // An absent field means the daemon had no job left to stop (another client stopped it
      // first): the outcome is unknown, which is not a completion either.
      const view = await cancelGraphifyInstall();
      setCancelOutcome(view.cancelled === true ? "cancelled" : view.cancelled === false ? "completed" : "unknown");
    } catch (err) {
      setRequestError(hubErrorText(err, t));
    } finally {
      setBusy(false);
    }
  }

  let body: ReactNode;
  if (!graphify) {
    body = <p className={error ? "error" : "kmeta"}>{error ? t("components.state.unknown", { error }) : t("common.loading")}</p>;
  } else if (step === "confirm" && status?.state !== "installing") {
    body = offer ? (
      <>
        <h2 id={titleId}>{t(force ? "components.offer.reinstallTitle" : "components.offer.title")}</h2>
        <p>{t(force ? "components.offer.reinstallBody" : "components.offer.body")}</p>
        <dl className="component-offer-facts">
          <dt>{t("components.offer.component")}</dt>
          <dd>{t("components.graphify.name")}</dd>
          <dt>{t("components.offer.size")}</dt>
          <dd data-testid="component-offer-size">{formatMiB(offer.totalBytes)}</dd>
          <dt>{t("components.offer.location")}</dt>
          <dd className="kid">{`${offer.location.replace(/[\\/]+$/, "")}/`}</dd>
          <dt>{t("components.offer.sources")}</dt>
          <dd className="kid">{offer.hosts.join(", ")}</dd>
        </dl>
        <p className="help">{t("components.offer.declineNote")}</p>
        {error && <p className="error" role="alert">{t("components.state.unknown", { error })}</p>}
        {requestError && <p className="error" role="alert">{requestError}</p>}
        <div className="actions">
          <button type="button" ref={firstButton} onClick={decline}>{t("components.offer.decline")}</button>
          {error && <button type="button" disabled={busy} onClick={() => void refreshComponents()}>{t("components.retry")}</button>}
          <button type="button" disabled={busy || error !== null} onClick={() => void confirm()}>{t("components.offer.confirm")}</button>
        </div>
      </>
    ) : (
      <>
        <h2 id={titleId}>{t("components.graphify.name")}</h2>
        <p>{status ? statusText(status, t, graphify.update) : ""}</p>
        {graphify.offerError && <p className="kmeta">{t("components.offerUnavailable", { error: graphify.offerError })}</p>}
        <div className="actions">
          <button type="button" ref={firstButton} onClick={onClose}>{t("components.close")}</button>
        </div>
      </>
    );
  } else if (status?.state === "installing") {
    const { progress } = status;
    body = (
      <>
        <h2 id={titleId}>{t("components.progress.title")}</h2>
        <progress value={progress.downloadedBytes} max={Math.max(progress.totalBytes, 1)} aria-label={t("components.progress.title")} />
        <p role="status">
          {t(PHASE_KEY[progress.phase])} {t("components.progress.bytes", { done: formatMiB(progress.downloadedBytes), total: formatMiB(progress.totalBytes) })}
        </p>
        {progress.file && <p className="kmeta">{t("components.progress.file", { file: progress.file })}</p>}
        {requestError && <p className="error" role="alert">{requestError}</p>}
        <div className="actions">
          <button type="button" ref={firstButton} disabled={busy} onClick={() => void cancel()}>{t("components.cancel")}</button>
        </div>
      </>
    );
  } else if (status?.state === "installed") {
    body = (
      <>
        <h2 id={titleId}>{t("components.graphify.name")}</h2>
        {cancelOutcome === "cancelled" ? (
          <>
            <p role="status">{t("components.state.repairCancelled")}</p>
            {error && <p className="error" role="alert">{t("components.state.unknown", { error })}</p>}
            {requestError && <p className="error" role="alert">{requestError}</p>}
            <div className="actions">
              <button type="button" ref={firstButton} onClick={onClose}>{t("components.close")}</button>
              {actionsFor(graphify).repair && <button type="button" disabled={busy} onClick={() => retryInstalled(true)}>{t("components.retry")}</button>}
            </div>
          </>
        ) : status.lastFailure ? (
          <>
            <p role="alert">{repairFailureText(status.lastFailure.reason, t)}</p>
            {error && <p className="error" role="alert">{t("components.state.unknown", { error })}</p>}
            {requestError && <p className="error" role="alert">{requestError}</p>}
            <div className="actions">
              <button type="button" ref={firstButton} onClick={onClose}>{t("components.close")}</button>
              {actionsFor(graphify).repair && <button type="button" disabled={busy} onClick={() => retryInstalled()}>{t("components.retry")}</button>}
            </div>
          </>
        ) : cancelOutcome === "unknown" ? (
          <>
            <p>{statusText(status, t, graphify.update)}</p>
            {error && <p className="error" role="alert">{t("components.state.unknown", { error })}</p>}
            {requestError && <p className="error" role="alert">{requestError}</p>}
            <div className="actions">
              <button type="button" ref={firstButton} onClick={onClose}>{t("components.close")}</button>
              {actionsFor(graphify).repair && <button type="button" disabled={busy} onClick={() => retryInstalled(true)}>{t("components.retry")}</button>}
            </div>
          </>
        ) : (
          <>
            <p role="status">{t("components.done")}</p>
            {requestError && <p className="error" role="alert">{requestError}</p>}
            <div className="actions">
              <button type="button" ref={firstButton} onClick={onClose}>{t("components.close")}</button>
            </div>
          </>
        )}
      </>
    );
  } else if (status?.state === "failed") {
    const actions = actionsFor(graphify);
    body = (
      <>
        <h2 id={titleId}>{t("components.failed.title")}</h2>
        <p role="alert">{statusText(status, t, graphify.update)}</p>
        <FailureDetail status={status} />
        {showImport && <ImportHelp />}
        {error && <p className="error" role="alert">{t("components.state.unknown", { error })}</p>}
        {requestError && <p className="error" role="alert">{requestError}</p>}
        <div className="actions">
          <button type="button" ref={firstButton} onClick={onClose}>{t("components.close")}</button>
          {actions.import && <button type="button" onClick={() => setShowImport(true)}>{t("components.import")}</button>}
          {/* The replacement offer has to be shown and confirmed before anything downloads — not only when the daemon refused with offer-changed, but whenever the current offer is not the one the person confirmed: a concurrent installer may have recorded a failure for a different lock, and the dialog must not retry that lock sight unseen. An unverified offer (a status read failed, so the snapshot carries an error) goes through the confirm step the same way: it shows the error and blocks confirmation until a fresh read succeeds. When nothing was confirmed in this dialog, the Retry is for the offer shown and goes directly. Other failures are for the offer already confirmed, so they retry directly. */}
          {actions.retry && <button type="button" disabled={busy} onClick={() => (status.reason === "offer-changed" || error !== null || (confirmedLockHash.current !== null && offer?.lockHash !== confirmedLockHash.current) ? setStep("confirm") : void confirm())}>{t("components.retry")}</button>}
        </div>
      </>
    );
  } else {
    // Cancelled: back to where it was before, with the way in.
    body = (
      <>
        <h2 id={titleId}>{t("components.graphify.name")}</h2>
        <p>{status ? statusText(status, t, graphify.update) : ""}</p>
        <div className="actions">
          <button type="button" ref={firstButton} onClick={onClose}>{t("components.close")}</button>
          {offer && <button type="button" disabled={busy} onClick={() => setStep("confirm")}>{t("components.install")}</button>}
        </div>
      </>
    );
  }

  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="confirm component-offer" role="dialog" aria-modal="true" aria-labelledby={titleId} onMouseDown={(event) => event.stopPropagation()}>
        {body}
      </div>
    </div>
  );
}

/** Status line plus its way in or out, shared by the graph entry and the settings section. */
function GraphifyStatusRow({ view, onOpen, compact }: { view: ComponentView; onOpen: (force: boolean) => void; compact?: boolean }) {
  const t = useT();
  const [showImport, setShowImport] = useState(false);
  const actions = actionsFor(view);
  const status = view.status;
  // Failed, offline, unsupported: the graph features are unavailable, so the entry reads as such.
  const unavailable = status.state !== "installed" && status.state !== "installing";
  return (
    <div className={unavailable ? "component-entry unavailable" : "component-entry"} data-state={status.state} aria-disabled={unavailable || undefined}>
      <p className="kmeta">{statusText(status, t, view.update)}</p>
      {status.state === "failed" && !compact && <FailureDetail status={status} />}
      {status.state === "installing" && <progress value={status.progress.downloadedBytes} max={Math.max(status.progress.totalBytes, 1)} aria-label={t("components.progress.title")} />}
      <div className="component-actions">
        {actions.install && <button type="button" className="settings-action" onClick={() => onOpen(false)}>{t("components.install")}</button>}
        {actions.retry && <button type="button" className="settings-action" onClick={() => onOpen(false)}>{t("components.retry")}</button>}
        {actions.cancel && <button type="button" className="settings-action" onClick={() => onOpen(false)}>{t("components.showProgress")}</button>}
        {actions.repair && <button type="button" className="settings-action" onClick={() => onOpen(true)}>{t("components.reinstall")}</button>}
        {actions.import && <button type="button" className="settings-action" onClick={() => setShowImport((open) => !open)} aria-expanded={showImport}>{t("components.import")}</button>}
      </div>
      {showImport && <ImportHelp />}
    </div>
  );
}

/**
 * The graph entry in the code section. `offerSignal` changes when the person starts a graph feature (binding a
 * repository starts its graph build); that, or the install button, is the only thing that opens the offer.
 */
export function GraphifyEntry({ offerSignal = 0 }: { offerSignal?: number }) {
  const t = useT();
  const { graphify, error, loaded } = useComponents();
  const [dialog, setDialog] = useState<null | "install" | "repair">(null);
  const handled = useRef(offerSignal);

  useEffect(() => {
    if (offerSignal === handled.current) return;
    handled.current = offerSignal;
    let live = true;
    void refreshComponents().then((next) => {
      if (live && shouldOfferOnGraphAction(next.graphify)) setDialog("install");
    });
    return () => {
      live = false;
    };
  }, [offerSignal]);

  // A daemon that reports no Graphify row (an older one) leaves the entry out rather than showing it stuck.
  if (loaded && !graphify && !error) return null;
  return (
    <div className="graph-entry">
      <h3 className="label">{t("components.graphEntry")}</h3>
      {graphify ? (
        <GraphifyStatusRow view={graphify} onOpen={(force) => setDialog(force ? "repair" : "install")} compact />
      ) : (
        <p className="kmeta">{error ? t("components.state.unknown", { error }) : t("components.state.checking")}</p>
      )}
      {dialog && <GraphifyInstallDialog force={dialog === "repair"} onClose={() => setDialog(null)} />}
    </div>
  );
}

function MirrorSettings({ view }: { view: ComponentView }) {
  const t = useT();
  const pythonId = useId();
  const pypiId = useId();
  const [python, setPython] = useState(view.settings.pythonMirror.config ?? "");
  const [pypi, setPypi] = useState(view.settings.pypiBase.config ?? "");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);

  async function save() {
    setState("saving");
    setSaveError(null);
    try {
      await saveGraphifySettings({ pythonMirror: python.trim() === "" ? null : python.trim(), pypiBase: pypi.trim() === "" ? null : pypi.trim() });
      setState("saved");
    } catch (err) {
      setSaveError(hubErrorText(err, t));
      setState("error");
    }
  }

  async function setOffline(offline: boolean) {
    setSaveError(null);
    try {
      await saveGraphifySettings({ offline });
    } catch (err) {
      setSaveError(hubErrorText(err, t));
    }
  }

  const envNote = (setting: ComponentView["settings"]["pythonMirror"], name: string) =>
    setting.source === "env" ? <p className="help">{t("components.mirror.fromEnv", { name, value: setting.value ?? "" })}</p> : null;

  return (
    <div className="component-mirrors">
      <h3 className="label">{t("components.mirrors")}</h3>
      <p className="help">{t("components.mirror.help", { pythonEnv: "NEMA_GRAPHIFY_PYTHON_MIRROR", pypiEnv: "NEMA_GRAPHIFY_PYPI_BASE" })}</p>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label className="field" htmlFor={pythonId}>
          <span className="label">{t("components.mirror.python")}</span>
          <input id={pythonId} type="url" value={python} placeholder="https://github.com/astral-sh/python-build-standalone/releases/download" disabled={view.settings.pythonMirror.source === "env"} onChange={(event) => { setPython(event.target.value); setState("idle"); }} />
        </label>
        {envNote(view.settings.pythonMirror, "NEMA_GRAPHIFY_PYTHON_MIRROR")}
        <label className="field" htmlFor={pypiId}>
          <span className="label">{t("components.mirror.pypi")}</span>
          <input id={pypiId} type="url" value={pypi} placeholder="https://files.pythonhosted.org" disabled={view.settings.pypiBase.source === "env"} onChange={(event) => { setPypi(event.target.value); setState("idle"); }} />
        </label>
        {envNote(view.settings.pypiBase, "NEMA_GRAPHIFY_PYPI_BASE")}
        <button type="submit" className="settings-action" disabled={state === "saving"}>{t("components.mirror.save")}</button>
        {state === "saved" && <p className="help" role="status">{t("components.mirror.saved")}</p>}
      </form>
      <label className="check">
        <input type="checkbox" checked={view.settings.offline.value} disabled={view.settings.offline.source === "env"} onChange={(event) => void setOffline(event.target.checked)} />
        <span>{t("components.offline")}</span>
      </label>
      {view.settings.offline.source === "env" && <p className="help">{t("components.offlineEnv")}</p>}
      {saveError && <p className="error" role="alert">{saveError}</p>}
    </div>
  );
}

const AGENT_NAME: Record<AgentCliStatus["id"], string> = { codex: "components.agents.codex", "claude-code": "components.agents.claude", opencode: "components.agents.opencode" };

/** D-6: detection and guidance only. Nema links to the vendor's instructions and never runs an installer. */
function AgentClis() {
  const t = useT();
  const [agents, setAgents] = useState<AgentCliStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getAgentClis()
      .then((body) => {
        if (!live) return;
        setAgents(body.agents);
        setError(null);
      })
      .catch((err: unknown) => {
        if (live) setError(hubErrorText(err, t));
      });
    return () => {
      live = false;
    };
  }, [t]);

  return (
    <div className="agent-clis">
      <h3 className="label">{t("components.agents")}</h3>
      <p className="help">{t("components.agents.note")}</p>
      {error && <p className="kmeta">{t("components.agents.error", { error })}</p>}
      {!agents && !error && <p className="kmeta">{t("common.loading")}</p>}
      {agents?.map((agent) => (
        <div key={agent.id} className="agent-cli" data-agent={agent.id}>
          <span className="label">{t(AGENT_NAME[agent.id])}</span>{" "}
          {agent.installed ? (
            <span className="kmeta">{t("components.agents.installed", { version: agent.version ?? agent.command })}</span>
          ) : (
            <span className="kmeta">
              {t("components.agents.missing", { command: agent.command })}{" "}
              <a href={agent.installUrl} target="_blank" rel="noreferrer noopener">{t("components.agents.installLink")}</a>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * #280 §7: the update block. `unknown`/`disabled` add no banner; `available` offers Upgrade and an
 * active candidate offers Revert. A failed check or upgrade stays quiet or surfaces as the
 * installer's normal failure state (D4); only a refused user action gets an inline message.
 */
function GraphifyUpdate({ view }: { view: ComponentView }) {
  const t = useT();
  const [busy, setBusy] = useState<"upgrade" | "revert" | "check" | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const update = view.update;
  const disabled = update.state === "disabled";
  const updating = busy !== null || update.checking || view.status.state === "installing";

  async function run(kind: "upgrade" | "revert" | "check") {
    setBusy(kind);
    setRequestError(null);
    try {
      if (kind === "upgrade" && update.latestVersion) await startGraphifyUpgrade(update.latestVersion);
      else if (kind === "revert") await revertGraphify();
      else await checkGraphifyUpdates();
    } catch (error) {
      // D4: a failed check is silent; only a refused upgrade/revert action gets an inline message.
      if (kind !== "check") {
        setRequestError(hubErrorText(error, t));
        // A refused offer means the view the person acted on is stale: fetch the current one.
        void refreshComponents();
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="component-update" data-update-state={update.state}>
      {!disabled && view.status.state === "installed" && update.state === "available" && update.latestVersion && (
        <div className="component-update-available">
          <p className="kmeta">{t("components.update.available", { version: update.latestVersion, installed: update.installedVersion })}</p>
          <button type="button" className="settings-action" disabled={updating} onClick={() => void run("upgrade")}>{t("components.update.upgrade")}</button>
        </div>
      )}
      {update.upgraded && (
        <div className="component-update-revert">
          <p className="kmeta">{t("components.update.upgraded", { version: update.installedVersion, bundled: update.bundledVersion })}</p>
          <button type="button" className="settings-action" disabled={updating} onClick={() => void run("revert")}>{t("components.update.revert", { version: update.bundledVersion })}</button>
        </div>
      )}
      {update.lastError && (
        <p className="error" role="alert">{updateFailureText(update.lastError.reason, t)} {update.lastError.detail}</p>
      )}
      {!disabled && (
        <div className="component-actions">
          <button type="button" className="settings-action" disabled={updating} onClick={() => void run("check")}>
            {update.checking || busy === "check" ? t("components.update.checking") : t("components.update.checkNow")}
          </button>
          {update.checkedAt && <span className="kmeta">{t("components.update.checkedAt", { time: new Date(update.checkedAt).toLocaleString() })}</span>}
        </div>
      )}
      <StaleCandidates view={view} busy={busy !== null} />
      {requestError && <p className="error" role="alert">{requestError}</p>}
    </div>
  );
}

/**
 * #280 §6: candidate records this build can no longer use are never deleted silently; the page
 * offers to delete each one. The daemon lists them whatever the component's state, so the offer is
 * shown inside the update block when it is mounted and on its own otherwise (#367). `busy` is the
 * update block's own request in flight.
 */
function StaleCandidates({ view, busy = false }: { view: ComponentView; busy?: boolean }) {
  const t = useT();
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const updating = busy || view.update.checking || view.status.state === "installing";

  async function removeCandidate(lockHash: string) {
    setDeleting(lockHash);
    setDeleteError(null);
    try {
      await deleteGraphifyCandidate(lockHash);
    } catch (error) {
      setDeleteError(hubErrorText(error, t));
      void refreshComponents();
    } finally {
      setDeleting(null);
    }
  }

  if (!view.staleCandidates?.length && !deleteError) return null;
  return (
    <>
      {view.staleCandidates?.map((row) => (
        <div key={row.lockHash} className="component-update-stale">
          <p className="kmeta">{t("components.update.staleCandidate", { version: row.graphifyy })}</p>
          <button type="button" className="settings-action" disabled={updating || deleting !== null} onClick={() => void removeCandidate(row.lockHash)}>
            {deleting === row.lockHash ? t("components.update.deleting") : t("components.update.deleteStale")}
          </button>
        </div>
      ))}
      {deleteError && <p className="error" role="alert">{deleteError}</p>}
    </>
  );
}

/** Settings → Components: Graphify's state with install / retry / import, the mirror fields, and the agent CLI check. */
export function ComponentsSettings() {
  const t = useT();
  const { graphify, error, loaded } = useComponents();
  const [dialog, setDialog] = useState<null | "install" | "repair">(null);

  return (
    <section className="app-settings-section components-settings" aria-labelledby="app-settings-components-title">
      <h2 id="app-settings-components-title" className="label">{t("components.title")}</h2>
      <h3 className="label">{t("components.graphify.name")}</h3>
      <p className="help">{t("components.graphify.purpose")}</p>
      {graphify ? (
        <>
          <GraphifyStatusRow view={graphify} onOpen={(force) => setDialog(force ? "repair" : "install")} />
          {graphify.status.state === "installed" || graphify.update.upgraded ? <GraphifyUpdate view={graphify} /> : <StaleCandidates view={graphify} />}
          {error && <p className="error" role="alert">{t("components.state.unknown", { error })}</p>}
          {graphify.offer && <p className="kmeta">{t("components.offer.location")}: <span className="kid">{`${graphify.offer.location.replace(/[\\/]+$/, "")}/`}</span></p>}
          {graphify.offerError && <p className="kmeta">{t("components.offerUnavailable", { error: graphify.offerError })}</p>}
          <MirrorSettings key={`${graphify.settings.pythonMirror.config ?? ""}|${graphify.settings.pypiBase.config ?? ""}`} view={graphify} />
        </>
      ) : error ? (
        <p className="kmeta">{t("components.state.unknown", { error })}</p>
      ) : (
        !loaded && <p className="kmeta">{t("common.loading")}</p>
      )}
      <AgentClis />
      {dialog && <GraphifyInstallDialog force={dialog === "repair"} onClose={() => setDialog(null)} />}
    </section>
  );
}
