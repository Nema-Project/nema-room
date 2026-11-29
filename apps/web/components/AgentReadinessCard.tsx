"use client";

import type { DaemonStatusSnapshot } from "@nema/shared";
import type { SettingsTab } from "@/components/AppSettings";
import { alternative, currentRow, guideUrl, nextSteps, type NextStep, type ReadinessRow } from "@/lib/agentReadiness";
import { useLocale, useT } from "@/lib/i18n";
import type { AgentReadinessState } from "@/lib/useAgentReadiness";

/**
 * The first-run checklist on the empty home page (#302 task 9; spec D-2 point 1, D-6, D-8).
 *
 * Step 0 is the daemon connection. Without a confirmed daemon identity the card draws no readiness conclusion.
 * The runtime row says when the daemon checked and what it did and did not check: "configured" is not "verified".
 * Next steps come from `nextSteps` (task 7). Once the runtime is ready, the first-run mark exists, or the person
 * chose "don't show again", the card only reports the status: no advice and no actions, even if the state later
 * degrades.
 */

export type CardReadiness = Pick<AgentReadinessState, "overall" | "reply" | "failure" | "checking" | "firstReadyDone" | "recheck" | "dismissForever">;

/**
 * The command that starts the host daemon against this hub (D-8). It is versioned with the hub's release, never an
 * unversioned `npx`; without a known version it names the installed `nema` command. The desktop app (an empty hub
 * address, `LOCAL_HUB_MODE`) runs its daemon itself, so there is no command to give.
 */
export function daemonStartCommand(hubVersion: string | null, hubAddress: string): string | null {
  if (!hubAddress) return null;
  return hubVersion ? `npx @nema-project/nema@${hubVersion} daemon --hub ${hubAddress}` : `nema daemon --hub ${hubAddress}`;
}

type Connection = "connected" | "offline" | "unconfirmed";

function connectionOf(status: DaemonStatusSnapshot | null): Connection {
  if (!status) return "unconfirmed";
  if (!status.connected) return "offline";
  return status.daemonId ? "connected" : "unconfirmed";
}

export function AgentReadinessCard({
  status,
  readiness,
  startCommand,
  localHubMode,
  onOpenSettings,
}: {
  status: DaemonStatusSnapshot | null;
  readiness: CardReadiness;
  /** From `daemonStartCommand`; null on the desktop. */
  startCommand: string | null;
  localHubMode: boolean;
  onOpenSettings: (tab: SettingsTab) => void;
}) {
  const t = useT();
  const [locale] = useLocale();
  const connection = connectionOf(status);
  const retired = readiness.overall === "ready" || readiness.firstReadyDone === true;
  const row = connection === "connected" && readiness.reply ? currentRow(readiness.reply) : null;

  let steps: NextStep[] = [];
  if (!retired && row && readiness.reply) {
    steps = nextSteps(row, {
      access: readiness.reply.access,
      localHubMode,
      // The desktop gateway serves `/_nema/settings` in the desktop app only.
      settingsAvailable: localHubMode,
      alternative: alternative(readiness.reply),
    });
  }

  return (
    <section className="readiness-card" aria-labelledby="readiness-card-title">
      <h2 id="readiness-card-title">{t("agentReadiness.card.title")}</h2>
      <ol className="readiness-checklist">
        <li data-step="daemon" data-state={connection}>
          {connection === "connected" ? t("agentReadiness.card.daemon.connected")
            : connection === "offline" ? t("agentReadiness.card.daemon.offline")
            : t("agentReadiness.card.daemon.unconfirmed")}
        </li>
        <li data-step="runtime">
          <RuntimeLine connection={connection} row={row} readiness={readiness} locale={locale} />
        </li>
      </ol>
      {!retired && connection === "offline" && (
        <div className="readiness-steps">
          {startCommand && (
            <p>
              {t("agentReadiness.card.startDaemon")} <code>{startCommand}</code>
            </p>
          )}
          {localHubMode && <p>{t("agentReadiness.card.startDesktop")}</p>}
          <p>
            <a href={guideUrl(localHubMode ? "desktop" : "source-installation", locale)} target="_blank" rel="noreferrer">{t("agentReadiness.step.guide")}</a>
          </p>
        </div>
      )}
      {steps.length > 0 && (
        <ul className="readiness-steps">
          {steps.map((step, i) => <li key={`${step.kind}-${i}`}><Step step={step} locale={locale} onOpenSettings={onOpenSettings} /></li>)}
        </ul>
      )}
      {!retired && (
        <div className="readiness-actions">
          <button type="button" onClick={readiness.recheck} disabled={readiness.checking}>{t("agentReadiness.card.recheck")}</button>
          <button type="button" className="link" onClick={readiness.dismissForever}>{t("agentReadiness.card.dismissForever")}</button>
        </div>
      )}
    </section>
  );
}

function RuntimeLine({ connection, row, readiness, locale }: { connection: Connection; row: ReadinessRow | null; readiness: CardReadiness; locale: string }) {
  const t = useT();
  if (connection === "offline") return <>{t("agentReadiness.card.runtime.offline")}</>;
  if (connection === "unconfirmed") return <>{t("agentReadiness.card.runtime.unconfirmed")}</>;
  if (row && readiness.reply) {
    const time = new Date(readiness.reply.checkedAt);
    return (
      <>
        <p>{t("agentReadiness.card.runtime.row", { runtime: row.runtime, state: t(`agentReadiness.state.${row.state}`) })}</p>
        <p className="muted">
          {t("agentReadiness.card.checkedAt", { time: Number.isNaN(time.getTime()) ? readiness.reply.checkedAt : time.toLocaleString(locale) })}{" "}
          {t("agentReadiness.card.scope")}
        </p>
      </>
    );
  }
  if (readiness.checking) return <>{t("agentReadiness.card.runtime.checking")}</>;
  return (
    <>
      <p>{t("agentReadiness.card.runtime.unknown")}</p>
      {readiness.failure && <p className="muted">{t(`agentReadiness.failure.${readiness.failure.kind}`)}</p>}
    </>
  );
}

function Step({ step, locale, onOpenSettings }: { step: NextStep; locale: string; onOpenSettings: (tab: SettingsTab) => void }) {
  const t = useT();
  switch (step.kind) {
    case "settings-link":
      return <button type="button" className="link" onClick={() => onOpenSettings(step.tab)}>{t(step.key)}</button>;
    case "install-link":
      return (
        <>
          {t(step.key, { command: step.command })}{" "}
          <a href={step.url} target="_blank" rel="noreferrer">{t("agentReadiness.card.installLink")}</a>
        </>
      );
    case "command":
      return <>{t(step.key)} <code>{step.command}</code></>;
    case "guide":
      return (
        <>
          {step.note && <>{t(step.note)} </>}
          <a href={guideUrl(step.topic, locale)} target="_blank" rel="noreferrer">{t(step.key)}</a>
        </>
      );
    case "contact-owner":
      return <>{t(step.key)}</>;
    case "switch-runtime":
      return step.command
        ? <>{t(step.key, { runtime: step.runtime })} <code>{step.command}</code></>
        : <button type="button" className="link" onClick={() => onOpenSettings("model")}>{t(step.key, { runtime: step.runtime })}</button>;
  }
}
