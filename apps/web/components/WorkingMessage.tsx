"use client";

import { AgentAvatar } from "@/components/MessageItem";
import { StopTaskButton, type StopTask } from "@/components/StopTaskButton";
import { useT } from "@/lib/i18n";

type Props = { progress: string; drawingDiagram?: boolean; stopTask: StopTask; taskId: string };

export function WorkingMessage({ progress, drawingDiagram = false, stopTask, taskId }: Props) {
  const t = useT();
  const label = t(drawingDiagram && !progress ? "chat.drawingDiagram" : "chat.working");
  return (
    <div className="msg">
      <AgentAvatar />
      <div>
        <div className="who">Nema</div>
        <div className="working">
          <span className="bar2" />
          {progress ? `${label} · ${progress}` : label}
          <StopTaskButton stopTask={stopTask} taskId={taskId} />
        </div>
      </div>
    </div>
  );
}
