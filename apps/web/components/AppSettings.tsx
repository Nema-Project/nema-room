"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { AppReleaseAbout } from "@/components/AppRelease";
import { DaemonsSettings } from "@/components/DaemonsSettings";
import { ComponentsSettings } from "@/components/ComponentsSettings";
import { ModelSettings } from "@/components/ModelSettings";
import { PluginsPage } from "@/components/PluginsPage";
import { clearDrafts } from "@/lib/drafts";
import { LOGIN_PATH, getMe, logout, updateMe } from "@/lib/hub";
import { useT } from "@/lib/i18n";
import { LOCAL_USER_ID, invalidateRosters } from "@/lib/members";
import { pageNavigation } from "@/lib/navigation";
import { SEND_KEYS, setSendKey, useSendKey } from "@/lib/sendKey";
import { recheckAgentReadiness } from "@/lib/useAgentReadiness";

const TABS = ["model", "plugins", "components", "general", "about"] as const;
export type SettingsTab = (typeof TABS)[number];

type LoginItemBridge = {
  get: () => Promise<{ openAtLogin: boolean }>;
  set: (openAtLogin: boolean) => Promise<{ openAtLogin: boolean }>;
};

declare global {
  interface Window {
    nemaLoginItem?: LoginItemBridge;
  }
}

function readLoginItemBridge(): LoginItemBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.nemaLoginItem;
  if (!bridge || typeof bridge.get !== "function" || typeof bridge.set !== "function") return null;
  return bridge;
}

function openAtLoginValue(value: unknown): boolean | null {
  if (!value || typeof value !== "object" || typeof (value as { openAtLogin?: unknown }).openAtLogin !== "boolean") return null;
  return (value as { openAtLogin: boolean }).openAtLogin;
}

type LoginProbe = { bridge: LoginItemBridge | null; ready: boolean };
const LOGIN_PROBE_PENDING: LoginProbe = { bridge: null, ready: false };
let loginProbe: LoginProbe = LOGIN_PROBE_PENDING;
const loginListeners = new Set<() => void>();

function subscribeLoginItem(listener: () => void) {
  loginListeners.add(listener);
  const bridge = readLoginItemBridge();
  if (!loginProbe.ready || loginProbe.bridge !== bridge) loginProbe = { bridge, ready: true };
  return () => {
    loginListeners.delete(listener);
    if (loginListeners.size === 0) loginProbe = LOGIN_PROBE_PENDING;
  };
}

function getLoginProbe() {
  return loginProbe;
}

function getServerLoginProbe() {
  return LOGIN_PROBE_PENDING;
}

function LoginItemSetting() {
  const t = useT();
  const helpId = useId();
  const probe = useSyncExternalStore(subscribeLoginItem, getLoginProbe, getServerLoginProbe);
  const [saved, setSaved] = useState<{ openAtLogin: boolean; error: boolean } | null>(null);

  useEffect(() => {
    if (!probe.ready || !probe.bridge) return;
    const bridge = probe.bridge;
    let live = true;
    void bridge.get().then((value) => {
      if (!live) return;
      const openAtLogin = openAtLoginValue(value);
      setSaved(openAtLogin === null ? { openAtLogin: false, error: true } : { openAtLogin, error: false });
    }).catch(() => {
      if (live) setSaved({ openAtLogin: false, error: true });
    });
    return () => { live = false; };
  }, [probe]);

  async function change(next: boolean) {
    const bridge = readLoginItemBridge();
    if (!bridge || !probe.ready || !probe.bridge || !saved) return;
    const previous = saved.openAtLogin;
    setSaved({ openAtLogin: next, error: false });
    try {
      const openAtLogin = openAtLoginValue(await bridge.set(next));
      if (openAtLogin === null) throw new Error("invalid login item result");
      setSaved({ openAtLogin, error: false });
    } catch {
      setSaved({ openAtLogin: previous, error: true });
    }
  }

  const unavailable = probe.ready && !probe.bridge;
  const pending = !probe.ready || (!unavailable && !saved);
  const checked = saved?.openAtLogin ?? false;
  const help = pending ? "common.loading" : unavailable ? "appSettings.loginItemUnavailable" : "appSettings.loginItemHelp";

  return (
    <section className="app-settings-section" aria-labelledby="app-settings-login-title">
      <h2 id="app-settings-login-title" className="label">{t("appSettings.loginItem")}</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={checked}
          disabled={pending || unavailable}
          aria-describedby={helpId}
          onChange={(event) => { void change(event.target.checked); }}
        />
        {t("appSettings.loginItem")}
      </label>
      <p id={helpId} className="help">{t(help)}</p>
      {saved?.error && <p className="error" role="alert">{t("appSettings.loginItemError")}</p>}
    </section>
  );
}

const DISPLAY_NAME_MAX = 64;

/**
 * The local user's display name (#163 D-3). Empty saves null, which the UI shows as the localized "me". It is
 * not a login: Phase 1 has exactly one local user, and the name reaches a prompt only with two or more members.
 */
function DisplayNameSetting() {
  const t = useT();
  const helpId = useId();
  const inputId = useId();
  const [loaded, setLoaded] = useState(false);
  const [value, setValue] = useState("");
  const [state, setState] = useState<"idle" | "saving" | "saved" | "tooLong" | "error">("idle");

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => getMe()).then((me) => {
      if (!live) return;
      setValue(me?.displayName ?? "");
      setLoaded(true);
    }).catch(() => {
      // An older hub has no /api/me: the field stays disabled rather than offering a save that cannot work.
      if (live) setState("error");
    });
    return () => { live = false; };
  }, []);

  async function save() {
    const trimmed = value.trim();
    if (Array.from(trimmed).length > DISPLAY_NAME_MAX) { setState("tooLong"); return; }
    setState("saving");
    try {
      const me = await updateMe(trimmed === "" ? null : trimmed);
      setValue(me.displayName ?? "");
      invalidateRosters();
      setState("saved");
    } catch {
      setState("error");
    }
  }

  return (
    <section className="app-settings-section" aria-labelledby="app-settings-name-title">
      <h2 id="app-settings-name-title" className="label">{t("appSettings.displayName")}</h2>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <input
          id={inputId}
          type="text"
          value={value}
          placeholder={t("mention.me")}
          disabled={!loaded}
          aria-labelledby="app-settings-name-title"
          aria-describedby={helpId}
          aria-invalid={state === "tooLong" ? true : undefined}
          onChange={(event) => { setValue(event.target.value); if (state !== "saving") setState("idle"); }}
        />
        <button type="submit" disabled={!loaded || state === "saving"}>{t("appSettings.displayNameSave")}</button>
      </form>
      <p id={helpId} className="help">{t("appSettings.displayNameHelp")}</p>
      {state === "saved" && <p className="help" role="status">{t("appSettings.displayNameSaved")}</p>}
      {state === "tooLong" && <p className="error" role="alert">{t("appSettings.displayNameTooLong")}</p>}
      {state === "error" && loaded && <p className="error" role="alert">{t("appSettings.displayNameError")}</p>}
    </section>
  );
}

/** Which key sends in the composer (#405): a preference of this browser or desktop app, like language and theme. */
function SendKeySetting() {
  const t = useT();
  const sendKey = useSendKey();
  return (
    <section className="app-settings-section" aria-labelledby="app-settings-send-key-title">
      <h2 id="app-settings-send-key-title" className="label">{t("appSettings.sendKey")}</h2>
      <div role="radiogroup" aria-labelledby="app-settings-send-key-title">
        {SEND_KEYS.map((key) => (
          <label key={key} className="check">
            <input type="radio" name="sendKey" checked={sendKey === key} onChange={() => setSendKey(key)} />
            {t(`appSettings.sendKey.${key}`)}
          </label>
        ))}
      </div>
    </section>
  );
}

/**
 * The signed-in person and a sign-out button (#167 task 7). Shown only when GET /api/me answers with a real
 * user: the local forms answer usr_local, which has no login, so a single-machine install shows nothing (D-10).
 */
function SessionSetting({ selected }: { selected: boolean }) {
  const t = useT();
  const [me, setMe] = useState<{ userId: string; displayName: string | null } | null>(null);
  const [state, setState] = useState<"idle" | "busy" | "error">("idle");

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => getMe()).then((answer) => {
      if (live && answer && answer.userId !== LOCAL_USER_ID) setMe(answer);
    }).catch(() => {
      /* no answer, no session entry: a 401 already sends the browser to the login page */
    });
    return () => { live = false; };
  }, []);

  if (!me) return null;

  async function signOut() {
    setState("busy");
    try {
      await logout();
      clearDrafts();
      pageNavigation.assign(LOGIN_PATH);
    } catch (error) {
      // A 401 means the session had already ended (expired or revoked elsewhere): the person is signed out.
      if ((error as { status?: unknown }).status === 401) { clearDrafts(); pageNavigation.assign(LOGIN_PATH); }
      else setState("error");
    }
  }

  return (
    <>
      <section className="app-settings-section" aria-labelledby="app-settings-session-title">
        <h2 id="app-settings-session-title" className="label">{t("appSettings.session")}</h2>
        <p className="session-user">{t("appSettings.sessionUser", { name: me.displayName ?? me.userId })}</p>
        <button type="button" disabled={state === "busy"} onClick={() => { void signOut(); }}>{t("appSettings.logout")}</button>
        {state === "error" && <p className="error" role="alert">{t("appSettings.logoutError")}</p>}
      </section>
      {selected && <DaemonsSettings />}
    </>
  );
}

/**
 * @param initialTab The tab shown on open (default "model"), so a readiness hint can link straight to the Model
 *   page or the Components check (#302 task 8, spec D-2).
 */
export function AppSettings({ onClose, initialTab = "model" }: { onClose: () => void; initialTab?: SettingsTab }) {
  const t = useT();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const tabNow = useRef<SettingsTab>(initialTab);
  const rootRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const savedHere = useRef(false);

  useEffect(() => {
    tabRefs.current[TABS.indexOf(tabNow.current)]?.focus();
  }, []);

  // A save inside settings changes what the daemon would report while the window keeps its focus, so readiness
  // is checked after each save, once more when settings close after any save, and once per successful desktop
  // sign-in (spec D-4). Closing covers every way out: the back button, Escape, and the shell unmounting us.
  useEffect(() => () => {
    if (savedHere.current) recheckAgentReadiness();
  }, []);
  const onModelSaved = () => {
    savedHere.current = true;
    recheckAgentReadiness();
  };

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (!rootRef.current?.contains(event.target as Node)) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  function selectTab(next: number) {
    const id = TABS[next];
    if (!id) return;
    tabNow.current = id;
    setTab(id);
    tabRefs.current[next]?.focus();
  }

  function onTabsKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = TABS.indexOf(tabNow.current);
    if (event.key === "ArrowDown" || event.key === "ArrowRight") selectTab((index + 1) % TABS.length);
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") selectTab((index - 1 + TABS.length) % TABS.length);
    else if (event.key === "Home") selectTab(0);
    else if (event.key === "End") selectTab(TABS.length - 1);
    else return;
    event.preventDefault();
  }

  const labels: Record<SettingsTab, string> = {
    model: t("appSettings.tab.model"),
    plugins: t("appSettings.tab.plugins"),
    components: t("appSettings.tab.components"),
    general: t("appSettings.tab.general"),
    about: t("appSettings.tab.about"),
  };

  return (
    <div className="app-settings" ref={rootRef}>
      <div className="bar">
        <h1 id="app-settings-title">{t("appSettings.title")}</h1>
        <button type="button" className="sp settings-action" onClick={onClose}>{t("appSettings.back")}</button>
      </div>
      <div className="app-settings-body">
        <div role="tablist" aria-orientation="vertical" aria-label={t("appSettings.tabs")} className="app-settings-tabs" onKeyDown={onTabsKeyDown}>
          {TABS.map((id, index) => {
            const selected = id === tab;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                id={`app-settings-tab-${id}`}
                aria-selected={selected}
                aria-controls={`app-settings-panel-${id}`}
                tabIndex={selected ? 0 : -1}
                ref={(element) => { tabRefs.current[index] = element; }}
                onClick={() => selectTab(index)}
              >
                {labels[id]}
              </button>
            );
          })}
        </div>
        {TABS.map((id) => {
          const selected = id === tab;
          return (
            <div
              key={id}
              role="tabpanel"
              id={`app-settings-panel-${id}`}
              aria-labelledby={`app-settings-tab-${id}`}
              tabIndex={selected ? 0 : -1}
              hidden={!selected}
              className="app-settings-panel"
            >
              {id === "model" && <ModelSettings embedded onSaved={onModelSaved} onSignedIn={recheckAgentReadiness} />}
              {id === "plugins" && <PluginsPage embedded />}
              {/* Mounted only while selected: its status read and agent check run when the person opens it, not with settings. */}
              {id === "components" && selected && <ComponentsSettings />}
              {id === "general" && (
                <>
                  <SessionSetting selected={selected} />
                  <DisplayNameSetting />
                  <SendKeySetting />
                  <LoginItemSetting />
                </>
              )}
              {id === "about" && (
                <section className="app-settings-section">
                  <AppReleaseAbout />
                </section>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
