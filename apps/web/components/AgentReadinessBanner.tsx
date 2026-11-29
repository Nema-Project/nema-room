"use client";

import type { SettingsTab } from "@/components/AppSettings";
import { currentRow, guideUrl, nextSteps } from "@/lib/agentReadiness";
import { useLocale, useT } from "@/lib/i18n";
import type { AgentReadinessState } from "@/lib/useAgentReadiness";

/**
 * The dismissible one-line banner inside a workspace (#302 task 10; spec D-2 point 2, D-6).
 *
 * Shown only while the overall state is `needs_setup`, the person is known and has no first-run mark, and the
 * current `(runtime, state, reason)` has not been dismissed. `unknown` and an offline daemon never show it.
 * Dismissing remembers only that triple, so any change to it brings the banner back once.
 */

export type BannerReadiness = Pick<AgentReadinessState, "overall" | "reply" | "firstReadyDone" | "dismissed" | "dismiss">;

export function AgentReadinessBanner({
  readiness,
  localHubMode,
  onOpenSettings,
}: {
  readiness: BannerReadiness;
  localHubMode: boolean;
  onOpenSettings: (tab: SettingsTab) => void;
}) {
  const t = useT();
  const [locale] = useLocale();
  const { overall, reply, firstReadyDone, dismissed } = readiness;
  const row = reply ? currentRow(reply) : null;
  if (overall !== "needs_setup" || firstReadyDone !== false || dismissed || !reply || !row) return null;

  const full = reply.access === "full";
  const steps = nextSteps(row, { access: reply.access, localHubMode, settingsAvailable: localHubMode });
  // The settings tab that matches this state (task 8). On the desktop that is task 7's own settings link. Elsewhere
  // only Components helps (its command check runs through the hub in every form); the Model tab cannot act outside
  // the desktop app (D-5), so the other states link to the guide section task 7 chose.
  const settingsTab: SettingsTab | null = !full ? null
    : steps.find((s) => s.kind === "settings-link")?.tab ?? (row.state === "not_installed" ? "components" : null);
  const guideStep = steps.find((s) => s.kind === "guide");
  const guideTopic = guideStep?.kind === "guide" ? guideStep.topic : "models";
  const contact = steps.find((s) => s.kind === "contact-owner");

  return (
    <div className="readiness-banner" role="status" aria-label={t("agentReadiness.banner.label")}>
      <span>
        {t("agentReadiness.banner.text", { runtime: row.runtime, state: t(`agentReadiness.state.${row.state}`) })}
        {contact && <> {t(contact.key)}</>}
      </span>
      {settingsTab
        ? <button type="button" className="link" onClick={() => onOpenSettings(settingsTab)}>{t("agentReadiness.banner.openSettings")}</button>
        : <a href={guideUrl(guideTopic, locale)} target="_blank" rel="noreferrer">{t("agentReadiness.step.guide")}</a>}
      <button type="button" className="link" onClick={readiness.dismiss}>{t("agentReadiness.banner.dismiss")}</button>
    </div>
  );
}
