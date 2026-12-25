"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { HistoryTab } from "@/components/HistoryTab";
import { Markdown } from "@/components/Markdown";
import { approveWorkPackage, confirmWorkPackageTask, dropWorkPackage, getHistory, getWorkPackage, regenerateWorkPackage, restoreEntry, saveWorkPackageDoc } from "@/lib/hub";
import { editDrafts, useKeepDraft } from "@/lib/editDrafts";
import { useT } from "@/lib/i18n";
import type { HistoryItem, WorkPackage, WpTask, WpTaskView } from "@/lib/types";
import { hubErrorText } from "@/lib/errorText";
import { useEscapeLayer, useFocusAfter } from "@/lib/useEscapeLayer";
import { useHubEvents } from "@/lib/useHubEvents";

type Tab = "overview" | "spec" | "plan" | "history";
type Props = {
  workspaceId: string;
  entryId: string;
  onClose: () => void;
  onJumpToMessage: (messageId: string) => void;
  /** Opens another entry in the knowledge column; requirements and `[R-3]`-style markers link to it. */
  onOpenEntry?: (entryId: string) => void;
  /** Bumped by the parent when this entry changes; without it (thread windows) the page listens for changes itself. */
  refreshKey?: number;
  initialTab?: "overview" | "history";
};

/**
 * A task's status, in the same tag style as a requirement's implementation status. A task the user confirmed
 * reads "task marked done by you", never requirement acceptance. A `verified` task reads "commits checked" only
 * when its own report's check passed; otherwise it has no verified label.
 */
export function TaskTag({ task }: { task: WpTask }) {
  const t = useT();
  const { reportPassed } = task as WpTaskView;
  if (task.status === "verified") {
    if (task.confirmedBy === "user") return <span className="itag verified" data-testid="task-tag">{t("impl.taskConfirmed")}</span>;
    if (!task.inferred && reportPassed === true) return <span className="itag verified" data-testid="task-tag">{t("impl.verified")}</span>;
    return null;
  }
  const inferred = task.status === "reported" && task.inferred;
  const cls = task.status === "mismatch" ? "itag red" : inferred ? "itag inferred" : "itag";
  const label = task.status === "pending" ? t("wp.task.pending") : t(inferred ? "impl.reportedInferred" : `impl.${task.status}`);
  return <span className={cls} data-testid="task-tag">{label}</span>;
}

export function WorkPackageDetail({ workspaceId, entryId, onClose, onJumpToMessage, onOpenEntry, refreshKey, initialTab = "overview" }: Props) {
  const t = useT();
  const [wp, setWp] = useState<WorkPackage | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [editing, setEditing] = useState<"spec" | "plan" | null>(null);
  const [draft, setDraft] = useState("");
  const [base, setBase] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const draftKey = (which: "spec" | "plan" | null) => `${workspaceId}:${entryId}:${which}`;
  useKeepDraft(draftKey(editing), editing !== null, base, draft);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [restore, setRestore] = useState<"done" | "failed" | "outdated" | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<"regenerate" | "drop" | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const seq = useRef(0);
  useEscapeLayer(root, () => { titleRef.current?.focus(); setEditing(null); }, editing !== null && tab === editing);
  const canApprove = wp?.entry.status === "draft" && !!wp.spec && !!wp.plan;
  useFocusAfter(editing !== null, titleRef);
  useFocusAfter(canApprove, titleRef);
  useFocusAfter(wp?.entry.workpackage?.tasks.filter((x) => x.status === "reported" || x.status === "mismatch").length ?? 0, titleRef);

  // Same pattern as the delete-workspace confirm in Sidebar: focus Cancel, Esc closes, focus returns to the opener.
  useEffect(() => {
    if (!confirming) return;
    const title = titleRef.current;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirming(null);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      // After a confirmed action the opener is disabled while busy, or gone once dropped: fall back to the title.
      const o = opener.current as HTMLButtonElement | null;
      (o?.isConnected && !o.disabled ? o : title)?.focus();
    };
  }, [confirming]);

  const load = useCallback(async () => {
    const mine = ++seq.current; // only the latest request may write state
    try {
      const [p, h] = await Promise.all([getWorkPackage(workspaceId, entryId), getHistory(workspaceId, entryId)]);
      if (mine === seq.current) {
        setWp(p);
        setHistory(h);
        setError(null);
      }
      return p;
    } catch (e) {
      if (mine === seq.current) setError(hubErrorText(e, t));
    }
  }, [workspaceId, entryId, t]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount and refresh: state is set once the requests resolve
    void load();
  }, [load, refreshKey]);
  useHubEvents(refreshKey === undefined ? workspaceId : null, (e) => {
    if (e.type === "knowledge.changed" && e.entryId === entryId) void load();
  }, () => void load());

  const dropped = wp?.entry.status === "dropped";
  useEffect(() => {
    if (!dropped) return;
    const title = titleRef.current;
    // Restore goes away with the dropped state, here or from another client; if it had focus, the title takes it.
    return () => {
      if (document.activeElement === document.body) title?.focus();
      setRestore((r) => (r === "done" ? r : null));
    };
  }, [dropped]);

  if (!wp) {
    return (
      <div className="detail">
        <div className="detail-head"><button type="button" className="x" aria-label={t("common.close")} onClick={onClose}>✕</button></div>
        {error ? <p className="error" role="alert">{t("wp.loadFailed", { message: error })}</p> : <p className="placeholder">{t("common.loading")}</p>}
      </div>
    );
  }

  const { entry, spec, plan } = wp;
  const meta = entry.workpackage!;
  const act = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setRestore(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setActionError(hubErrorText(e, t));
    } finally {
      setBusy(false);
    }
  };
  const runRestore = async () => {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setRestore(null);
    let failed: "failed" | "outdated" | null = null;
    try {
      const restored = await restoreEntry(workspaceId, entryId);
      setWp((p) => p && { ...p, entry: restored });
    } catch (e) {
      failed = (e as { code?: unknown }).code === "hub.outdated" ? "outdated" : "failed";
    }
    // Reread after a failure too: a 409 means someone else already restored it, and the page shows that state.
    const now = await load();
    setRestore(failed && (!now || now.entry.status === "dropped") ? failed : "done");
    setBusy(false);
  };
  const saveDoc = async () => {
    if (!editing) return;
    const which = editing;
    await act(async () => {
      await saveWorkPackageDoc(workspaceId, entryId, which, draft);
      editDrafts.delete(draftKey(which));
      setEditing(null);
    });
  };
  const canRegenerate = !dropped;
  // A refresh can show the package dropped (e.g. by another client) while the dialog is open: close it unsent.
  if (confirming && !canRegenerate) setConfirming(null);
  const ask = (which: "regenerate" | "drop", e: React.MouseEvent<HTMLButtonElement>) => {
    opener.current = e.currentTarget;
    setConfirming(which);
  };
  const runConfirmed = () => {
    const which = confirming;
    setConfirming(null);
    if (!canRegenerate) return;
    if (which === "regenerate") void act(() => regenerateWorkPackage(workspaceId, entryId));
    if (which === "drop") {
      setEditing(null);
      void act(() => dropWorkPackage(workspaceId, entryId));
    }
  };
  const dialogKeys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation(); // a floating thread window closes on Escape; only the dialog should
      setConfirming(null);
      return;
    }
    if (e.key !== "Tab") return;
    const first = cancelRef.current;
    const last = okRef.current;
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  const doc = (which: "spec" | "plan", text: string | null) =>
    editing === which ? (
      <form className="editform" onSubmit={(ev) => { ev.preventDefault(); void saveDoc(); }}>
        {base !== (text ?? "") && <p className="notice" role="status">{t("edit.staleNotice")}</p>}
        <textarea className="mono" rows={20} aria-label={t(`wp.tab.${which}`)} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <div className="actions">
          <button type="submit" className="primary" aria-disabled={busy}>{t("wp.save")}</button>
          <button type="button" onClick={() => { editDrafts.delete(draftKey(which)); setEditing(null); }}>{t("wp.cancel")}</button>
        </div>
      </form>
    ) : (
      <>
        {text ? <Markdown source={text} onOpenEntry={onOpenEntry} /> : <p className="placeholder">{t("wp.noDoc")}</p>}
        {entry.status !== "dropped" && (
          <div className="actions">
            <button type="button" className="editbtn" onClick={() => { const kept = editDrafts.get(draftKey(which)); setBase(kept?.base ?? text ?? ""); setDraft(kept?.value ?? text ?? ""); setEditing(which); }}>{t(editDrafts.has(draftKey(which)) ? "edit.resume" : "wp.edit")}</button>
          </div>
        )}
      </>
    );

  return (
    <div className="detail" ref={root}>
      <div className="detail-head">
        <div className="crumb">
          <span>{t("know.title")}</span> / <span>{t("know.workpackages")}</span> / <span>{entry.id}</span>
          <button type="button" className="x" aria-label={t("common.close")} onClick={onClose}>✕</button>
        </div>
        <div className="detail-id">
          <span className="kid">{entry.id}</span>
          <span className="stag">{t(`wp.status.${entry.status}`)}</span>
          {meta.blockedOn && (
            <button type="button" className="atag rlink" onClick={() => onOpenEntry?.(meta.blockedOn!)}>{t("wp.blocked")} {meta.blockedOn}</button>
          )}
        </div>
        <h2 className="detail-title" ref={titleRef} tabIndex={-1}>{entry.title}</h2>
        <div className="tabs" role="tablist">
          {(["overview", "spec", "plan", "history"] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
              {t(`wp.tab.${k}`)}
            </button>
          ))}
        </div>
        <div className="actions wp-actions">
          {canApprove && <button type="button" className="primary" aria-disabled={busy} onClick={() => void act(() => approveWorkPackage(workspaceId, entryId))}>{t("wp.approve")}</button>}
          {canRegenerate && <button type="button" className="editbtn" disabled={busy} onClick={(e) => ask("regenerate", e)}>{t("wp.regenerate")}</button>}
          {canRegenerate && <button type="button" className="editbtn" disabled={busy} onClick={(e) => ask("drop", e)}>{t("wp.drop")}</button>}
          {/* aria-disabled, not disabled: a disabled button drops keyboard focus while the request runs. */}
          {dropped && <button type="button" className="editbtn" aria-disabled={busy} onClick={() => void runRestore()}>{t("chip.restore")}</button>}
        </div>
      </div>
      {confirming && (
        <div className="scrim" onMouseDown={() => setConfirming(null)}>
          <div className="confirm" role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby="wp-confirm-title" onMouseDown={(e) => e.stopPropagation()} onKeyDown={dialogKeys}>
            <h2 id="wp-confirm-title">{t(`wp.${confirming}Title`, { id: entry.id })}</h2>
            <p>{t(`wp.${confirming}Body`)}</p>
            <div className="actions">
              <button type="button" ref={cancelRef} onClick={() => setConfirming(null)}>{t("wp.cancel")}</button>
              <button type="button" ref={okRef} className={confirming === "drop" ? "danger" : undefined} onClick={runConfirmed}>{t(`wp.${confirming}`)}</button>
            </div>
          </div>
        </div>
      )}
      <div className="detail-body">
        {actionError && <p className="error" role="alert">{actionError}</p>}
        {restore !== null && restore !== "done" && <p className="error" role="alert">{t(restore === "outdated" ? "error.hub.outdated" : "chip.restoreFailed")}</p>}
        {restore === "done" && entry.status === "draft" && <p className="notice" role="status">{t("chip.restoredDraft")}</p>}
        {tab === "overview" && (
          <>
            <dl className="defs">
              <dt>{t("edit.status")}</dt>
              <dd>{t(`wp.status.${entry.status}`)}</dd>
              <dt>{t("wp.requirements")}</dt>
              <dd>
                {meta.requirements.length === 0
                  ? t("detail.noValue")
                  : meta.requirements.map((id) => (
                      <button key={id} type="button" className="rtag rlink" onClick={() => onOpenEntry?.(id)}>{id}</button>
                    ))}
              </dd>
            </dl>
            <h3>{t("wp.tasks")}</h3>
            {meta.tasks.length === 0 ? (
              <p className="placeholder">{t("wp.noTasks")}</p>
            ) : (
              <ul className="wp-tasks">
                {meta.tasks.map((task) => (
                  <li key={task.n} data-testid="task-row">
                    <span className="kid">{t("wp.taskLabel", { n: task.n })}</span>
                    <span className="wp-task-title">{task.title}</span>
                    <TaskTag task={task} />
                    {task.reportMessageId && (
                      <button type="button" className="link" onClick={() => onJumpToMessage(task.reportMessageId!)}>{t("impl.reportLink")}</button>
                    )}
                    {(task.status === "reported" || task.status === "mismatch") && (
                      <button type="button" className="editbtn" aria-disabled={busy} aria-label={`${t("impl.confirm")} ${task.n}`} onClick={() => void act(() => confirmWorkPackageTask(workspaceId, entryId, task.n))}>
                        {t("impl.confirm")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {tab === "spec" && doc("spec", spec)}
        {tab === "plan" && doc("plan", plan)}
        {tab === "history" && <HistoryTab workspaceId={workspaceId} entryId={entryId} history={history} current={entry} />}
      </div>
    </div>
  );
}
