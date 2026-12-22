"use client";

import { AgentAvatar } from "@/components/MessageItem";
import { StopTaskButton } from "@/components/StopTaskButton";
import { useT } from "@/lib/i18n";

type Props = { progress: string; drawingDiagram?: boolean; workspaceId?: string; taskId?: string };

export function WorkingMessage({ progress, drawingDiagram = false, workspaceId, taskId }: Props) {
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
          {workspaceId && taskId && <StopTaskButton key={taskId} workspaceId={workspaceId} taskId={taskId} />}
        </div>
      </div>
    </div>
  );
}
