"use client";

import { createContext } from "react";
import type { ReadinessOverall } from "@/lib/agentReadiness";

/**
 * What the Composer's in-place hint needs from the shell's `useAgentReadiness` (#302 task 11). The shell owns the
 * one readiness state of the page; a composer rendered outside it (no provider) shows no hint, which is the same
 * quiet degradation as an unknown state.
 */
export type AgentReadinessHint = { overall: ReadinessOverall; firstReadyDone: boolean | null };

export const AgentReadinessHintContext = createContext<AgentReadinessHint | null>(null);
