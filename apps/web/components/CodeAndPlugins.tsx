"use client";

import { useEffect, useRef, useState } from "react";
import { GraphifyEntry } from "@/components/ComponentsSettings";
import { graphifyErrorText } from "@/lib/graphifyText";
import { HubError, listPlugins, listWorkspacePlugins, updateWorkspacePlugin } from "@/lib/hub";
import { useT } from "@/lib/i18n";
import type { PluginCatalogItem, WorkspacePlugin } from "@/lib/types";
import { hubErrorText } from "@/lib/errorText";
import { HUB_ERROR } from "@nema/shared";

type PluginPatch = { enabled?: boolean; disabledFunctions?: string[]; settings?: Record<string, unknown> };
type PluginPatchInput = PluginPatch | ((current: WorkspacePlugin) => PluginPatch);

const EXTRA_RULES_MAX = 2000;

function installText(pluginId: string, catalog: PluginCatalogItem[], t: ReturnType<typeof useT>): string {
  const row = catalog.find((item) => item.id === pluginId);
  if (row?.graphifyError) return graphifyErrorText(row.graphifyError, t);
  const status = t(row?.installed ? "plugins.installed" : "plugins.notInstalled");
  return row?.detail ? `${status} ${row.detail}` : status;
}

export function CodeAndPlugins({ workspaceId, graphOfferSignal }: { workspaceId: string; graphOfferSignal: number }) {
  const t = useT();
  const [plugins, setPluginsState] = useState<WorkspacePlugin[] | null>(null);
  // Mirror of the rendered rows, kept synchronously: a queued PATCH computes its patch from
  // the latest row when it runs, not from the row its click rendered with.
  const pluginsRef = useRef<WorkspacePlugin[] | null>(null);
  const setPlugins = (updater: WorkspacePlugin[] | null | ((list: WorkspacePlugin[] | null) => WorkspacePlugin[] | null)) => {
    const next = typeof updater === "function"
      ? (updater as (list: WorkspacePlugin[] | null) => WorkspacePlugin[] | null)(pluginsRef.current)
      : updater;
    pluginsRef.current = next;
    setPluginsState(next);
  };
  const [catalog, setCatalog] = useState<PluginCatalogItem[] | null>(null);
  const [catalogError, setCatalogError] = useState<{ message: string; graphifyError?: HubError["graphifyError"] } | null>(null);
  const [pluginError, setPluginError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // Bumped whenever a PATCH settles: a list read that started before the settle may carry
  // pre-PATCH rows, so it must not apply them (or clear the PATCH's error) when it lands.
  const patchEpoch = useRef(0);
  const patchesInFlight = useRef(0);
  // Which change's failure pluginError currently shows ("read", or "<plugin>|<change key>"):
  // a successful read clears only a read's error, and a successful PATCH clears only the
  // error of the same change retried or repaired — never another change's failure, whose
  // value remains unsaved even when a different field on the same plugin saves fine.
  const errorOwner = useRef<"read" | string | null>(null);
  // PATCHes for one plugin run one at a time: the hub reads and upserts the whole plugin row,
  // so two overlapping PATCHes for the same plugin would overwrite each other's fields.
  const patchQueues = useRef(new Map<string, Promise<void>>());
  // A read invalidated while a PATCH is in flight does not retry immediately (a stream of
  // retries would flood the hub); one trailing read runs when the last PATCH settles.
  const readQueued = useRef(false);
  const reloadRef = useRef<() => void>(() => {});
  // Why the list last failed to load, kept so a queued change whose row vanished with that
  // failure can surface the same (localized) reason instead of a hard-coded string.
  const lastReadError = useRef<unknown>(null);

  useEffect(() => {
    let cancel = false;
    const message = (err: unknown) => (hubErrorText(err, t));
    const loadPlugins = () => {
      const startedAtEpoch = patchEpoch.current;
      listWorkspacePlugins(workspaceId)
        .then((rows) => {
          if (cancel) return;
          if (patchEpoch.current !== startedAtEpoch || patchesInFlight.current > 0) {
            if (patchesInFlight.current > 0) { readQueued.current = true; return; }
            loadPlugins();
            return;
          }
          setPlugins(rows);
          lastReadError.current = null;
          if (errorOwner.current === "read") { errorOwner.current = null; setPluginError(null); }
        })
        .catch((err: unknown) => {
          if (cancel) return;
          if (patchEpoch.current !== startedAtEpoch || patchesInFlight.current > 0) {
            if (patchesInFlight.current > 0) { readQueued.current = true; return; }
            loadPlugins();
            return;
          }
          setPlugins([]);
          lastReadError.current = err;
          errorOwner.current = "read";
          setPluginError(message(err));
        });
    };
    reloadRef.current = loadPlugins;
    loadPlugins();
    // Install status is a join. A failed catalog must not hide the toggles.
    listPlugins()
      .then((rows) => {
        if (cancel) return;
        setCatalog(rows);
        setCatalogError(null);
      })
      .catch((err: unknown) => {
        if (!cancel) setCatalogError({ message: message(err), graphifyError: err instanceof HubError ? err.graphifyError : undefined });
      });
    return () => {
      cancel = true;
    };
  }, [workspaceId, t]);

  async function doPatchPlugin(pluginId: string, input: PluginPatchInput, changeKey: string) {
    // A functional patch (the function toggles) is computed now, from the latest row: queued
    // behind an earlier PATCH for this plugin, it must build on that PATCH's result, not on
    // the stale row the click rendered with.
    patchesInFlight.current += 1;
    try {
      const patch = typeof input === "function"
        ? (() => {
            const row = pluginsRef.current?.find((r) => r.plugin.id === pluginId);
            if (!row) {
              if (lastReadError.current) throw lastReadError.current;
              throw new HubError(404, `Plugin not found: ${pluginId}`, undefined, { code: HUB_ERROR.pluginNotFound, params: { id: pluginId } });
            }
            return input(row);
          })()
        : input;
      const next = await updateWorkspacePlugin(workspaceId, pluginId, patch);
      setPlugins((list) => list?.map((row) => (row.plugin.id === pluginId ? next : row)) ?? null);
      if (errorOwner.current === "read" || errorOwner.current === `${pluginId}|${changeKey}`) {
        errorOwner.current = null;
        setPluginError(null);
      }
    } catch (err) {
      // A rethrown read failure keeps the read's ownership: a later successful reload must
      // be able to clear it, exactly as if the change had never re-surfaced it.
      errorOwner.current = lastReadError.current !== null && err === lastReadError.current
        ? "read"
        : `${pluginId}|${changeKey}`;
      setPluginError(hubErrorText(err, t));
      throw err;
    } finally {
      patchesInFlight.current -= 1;
      patchEpoch.current += 1;
      if (patchesInFlight.current === 0 && readQueued.current) {
        readQueued.current = false;
        reloadRef.current();
      }
    }
  }

  function patchPlugin(pluginId: string, input: PluginPatchInput, changeKey: string): Promise<void> {
    const previous = patchQueues.current.get(pluginId) ?? Promise.resolve();
    const run = previous.then(() => doPatchPlugin(pluginId, input, changeKey));
    patchQueues.current.set(pluginId, run.then(() => undefined, () => undefined));
    return run;
  }

  return (
    <section className="code-section settings-group" aria-labelledby="workspace-code-heading">
      <h2 className="label" id="workspace-code-heading">{t("code.title")}</h2>

      <GraphifyEntry offerSignal={graphOfferSignal} />

      <h3 className="label">{t("code.plugins")}</h3>
      {(plugins ?? []).map((row) => {
        const open = openId === row.plugin.id;
        return (
          <div key={row.plugin.id} className="plugin-row">
            <div className="plugin-head">
              <label className="check">
                <input type="checkbox" checked={row.enabled} onChange={(e) => void patchPlugin(row.plugin.id, { enabled: e.target.checked }, "enabled").catch(() => {})} />
                <span>{row.plugin.displayName}</span>
              </label>
              <span className={row.plugin.dataFlow === "external" ? "tag red" : "tag"}>
                {t(row.plugin.dataFlow === "external" ? "plugins.external" : "plugins.local")}
              </span>
              <button type="button" aria-expanded={open} aria-label={row.plugin.displayName} onClick={() => setOpenId(open ? null : row.plugin.id)}>
                {open ? "▾" : "▸"}
              </button>
            </div>
            {row.plugin.dataFlow === "external" && <p className="help">{t("plugins.externalNote")}</p>}
            {catalogError ? (
              <p className="error">{catalogError.graphifyError ? graphifyErrorText(catalogError.graphifyError, t) : catalogError.message}</p>
            ) : row.plugin.id === "github" ? null : catalog ? (
              <p className="kmeta">{installText(row.plugin.id, catalog, t)}</p>
            ) : (
              <p className="kmeta">{t("common.loading")}</p>
            )}
            {row.plugin.id === "grill" && <GrillSettings row={row} onSave={(settings) => patchPlugin("grill", { settings }, "settings")} />}
            {row.plugin.id === "github" && (
              <label className="check">
                <input type="checkbox" checked={row.settings?.allowWrites === true} onChange={(e) => void patchPlugin("github", { settings: { allowWrites: e.target.checked } }, "settings").catch(() => {})} />
                <span>{t("github.allowWrites")}</span>
              </label>
            )}
            {open &&
              row.plugin.functions
                .filter((fn) => fn.readOnly)
                .map((fn) => (
                  <label key={fn.name} className="check">
                    <input
                      type="checkbox"
                      checked={!row.disabledFunctions.includes(fn.name)}
                      onChange={() => {
                        // A toggle, resolved against the latest row when the queued PATCH
                        // runs: two rapid clicks on the same function toggle it off and on,
                        // instead of applying one captured intent twice (which persisted
                        // the name twice).
                        void patchPlugin(row.plugin.id, (current) => ({
                          disabledFunctions: current.disabledFunctions.includes(fn.name)
                            ? current.disabledFunctions.filter((name) => name !== fn.name)
                            : [...current.disabledFunctions, fn.name],
                        }), `fn:${fn.name}`).catch(() => {});
                      }}
                    />
                    <span className="kid">{fn.name}</span>
                    <span>{fn.description}</span>
                  </label>
                ))}
          </div>
        );
      })}

      {pluginError && <p className="error" role="alert">{pluginError}</p>}
      <p className="help">{t("code.modelEgress")}</p>
    </section>
  );
}

/** grill-me's two settings: how strict the questioning is, and up to 2000 characters of the workspace's own rules. */
function GrillSettings({ row, onSave }: { row: WorkspacePlugin; onSave: (settings: { strictness: string; extraRules: string }) => Promise<void> }) {
  const t = useT();
  const stored = row.settings ?? {};
  const [strictness, setStrictness] = useState(stored.strictness === "lenient" ? "lenient" : "strict");
  const [extraRules, setExtraRules] = useState(typeof stored.extraRules === "string" ? stored.extraRules : "");
  const [saving, setSaving] = useState(false);
  const length = Array.from(extraRules).length;
  const tooLong = length > EXTRA_RULES_MAX;
  async function save() {
    if (tooLong || saving) return;
    setSaving(true);
    try {
      await onSave({ strictness, extraRules });
    } catch {
      /* the page shows the hub's message */
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="grill-settings">
      <label className="field">
        <span className="label">{t("grill.strictness")}</span>
        <select value={strictness} onChange={(e) => setStrictness(e.target.value)}>
          <option value="strict">{t("grill.strict")}</option>
          <option value="lenient">{t("grill.lenient")}</option>
        </select>
      </label>
      <label className="field">
        <span className="label">{t("grill.extraRules")}</span>
        <textarea rows={5} value={extraRules} onChange={(e) => setExtraRules(e.target.value)} />
      </label>
      <p className={tooLong ? "error" : "kmeta"} data-testid="grill-counter">{t("grill.counter", { n: length })}</p>
      {tooLong && <p className="error" role="alert">{t("grill.tooLong")}</p>}
      <button type="button" className="settings-action" disabled={tooLong || saving} onClick={() => void save()}>{t("wp.save")}</button>
    </div>
  );
}
