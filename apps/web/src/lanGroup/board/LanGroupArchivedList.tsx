import {
  type LanGroupCommand,
  type LanGroupId,
  type LanGroupMemberId,
  lanGroupRequirementArchived,
  lanGroupRequirementPath,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArchiveRestoreIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { sendLanGroupCommand } from "../client/hooks";
import {
  archivedEntries,
  canEditRequirement,
  canEditTask,
  type TaskById,
} from "./lanGroupBoard.logic";

/** What was archived off the group board, each with a way back, as the personal board lists it. */
export function LanGroupArchivedList({
  groupId,
  byId,
  me,
  ownerId,
  onBack,
}: {
  readonly groupId: LanGroupId;
  readonly byId: TaskById;
  readonly me: LanGroupMemberId;
  readonly ownerId: LanGroupMemberId;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const [failure, setFailure] = useState<string | null>(null);
  const { requirements, tasks } = archivedEntries(byId);
  const rows = [
    ...requirements.map((entry) => ({
      id: entry.id,
      title: lanGroupRequirementPath(entry.id, byId) ?? entry.title,
      kind:
        entry.parentId === null
          ? gt("Requirement", { $context: "a group requirement" })
          : gt("Sub-requirement"),
      parentArchived: entry.parentId !== null && lanGroupRequirementArchived(entry.parentId, byId),
      editable: canEditRequirement(entry, me, ownerId, byId),
      restore: { type: "requirement.restore", requirementId: entry.id } satisfies LanGroupCommand,
    })),
    ...tasks.map((task) => ({
      id: task.id,
      title: task.title,
      kind: gt("Task", { $context: "plan column" }),
      parentArchived: false,
      editable: canEditTask(task, me, ownerId, byId),
      restore: { type: "task.restore", taskId: task.id } satisfies LanGroupCommand,
    })),
  ];

  const restore = async (command: LanGroupCommand) => {
    setFailure(null);
    setFailure(
      await sendLanGroupCommand(groupId, command).then(
        () => null,
        (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
      ),
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">
          {gt("Archived", { $context: "group board list" })}
        </span>
        <span className="flex-1" />
        <Button size="xs" variant="ghost" onClick={onBack}>
          {gt("Back to board")}
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">{gt("Nothing archived.")}</p>
      ) : (
        rows.map((row) => (
          <div
            key={row.id}
            className="flex items-center gap-2 rounded-lg border border-border px-2.5 py-1.5"
          >
            <span className="min-w-0 flex-1 truncate text-sm">{row.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{row.kind}</span>
            {row.parentArchived ? (
              <span className="text-xs text-muted-foreground">
                {gt("Restores with its parent requirement")}
              </span>
            ) : row.editable ? (
              <Button size="xs" variant="ghost" onClick={() => void restore(row.restore)}>
                <ArchiveRestoreIcon />
                {gt("Restore")}
              </Button>
            ) : null}
          </div>
        ))
      )}
      {failure !== null ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {failure}
        </p>
      ) : null}
    </div>
  );
}
