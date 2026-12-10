import type {
  LanGroupAiActionItem,
  LanGroupStoredAiOperation as LanGroupAiOperation,
  LanGroupBoardIndex,
  LanGroupCommandResult,
  LanGroupDocLinkTarget,
  LanGroupMemberId,
  LanGroupRequirementId,
  LanGroupTaskId,
} from "@t3tools/contracts";

import { canEditRequirement, canEditTask } from "../board/rules.ts";

/** What an operation changes: the requirement or task, or for a new one what it goes under. */
export function operationTarget(operation: LanGroupAiOperation): LanGroupDocLinkTarget | null {
  switch (operation.type) {
    case "requirement.create":
      return operation.parentId === null
        ? null
        : { type: "requirement", requirementId: operation.parentId };
    case "requirement.update":
    case "requirement.reorder":
    case "requirement.archive":
    case "requirement.restore":
      return { type: "requirement", requirementId: operation.requirementId };
    case "task.create":
      return operation.requirementId == null
        ? null
        : { type: "requirement", requirementId: operation.requirementId };
    case "task.update":
    case "task.move":
    case "task.reorder":
    case "task.setWaitsOn":
    case "task.setReview":
    case "task.delete":
    case "task.restore":
    case "task.retry":
      return { type: "task", taskId: operation.taskId };
    case "docLink.add":
    case "docLink.remove":
      return operation.target;
  }
}

/** Archiving, or changing more than one thing, waits for the sender to confirm the exact list. */
export const needsConfirmation = (operations: ReadonlyArray<LanGroupAiOperation>) =>
  operations.length > 1 ||
  operations.some(
    (operation) => operation.type === "task.delete" || operation.type === "requirement.archive",
  );

/**
 * Whether the board would let this member run the operation, by its edit rules: the group owner,
 * who asked for the item or owns its requirement, and for a retry the AI's owner. The board
 * checks again when it runs; this only picks who a proposal goes to.
 */
export function mayRun(
  operation: LanGroupAiOperation,
  member: { readonly memberId: LanGroupMemberId; readonly isOwner: boolean },
  index: LanGroupBoardIndex,
): boolean {
  if (member.isOwner) return true;
  const target = operationTarget(operation);
  if (target === null) return true;
  if (target.type === "task") {
    const task = index.tasks.get(target.taskId);
    if (task === undefined) return false;
    if (
      operation.type === "task.retry" &&
      task.assignee.type === "member-ai" &&
      task.assignee.memberId === member.memberId
    ) {
      return true;
    }
    if (
      operation.type === "task.move" &&
      operation.requirementId !== null &&
      operation.requirementId !== task.requirementId
    ) {
      const destination = index.requirements.get(operation.requirementId);
      if (!destination || !canEditRequirement(destination, member, index)) return false;
    }
    return canEditTask(task, member, index);
  }
  const requirement = index.requirements.get(target.requirementId);
  if (!requirement) return false;
  if (operation.type === "requirement.reorder") {
    if (requirement.parentId === null) return true;
    const parent = index.requirements.get(requirement.parentId);
    return parent !== undefined && canEditRequirement(parent, member, index);
  }
  return canEditRequirement(requirement, member, index);
}

/** The item right before this one among its siblings, for putting it back after a reorder. */
function previousSibling<T extends { readonly id: string; readonly order: number }>(
  siblings: ReadonlyArray<T>,
  id: string,
): T | null {
  const sorted = siblings.toSorted((a, b) => a.order - b.order);
  const at = sorted.findIndex((entry) => entry.id === id);
  return at > 0 ? sorted[at - 1]! : null;
}

/**
 * The operations that reverse one that just ran, from the board as it was before it, and what it
 * returned (the ids of what it created). Null when it cannot be reversed, like a retry.
 */
export function inverseOf(
  operation: LanGroupAiOperation,
  before: LanGroupBoardIndex,
  result: LanGroupCommandResult,
  after?: LanGroupBoardIndex,
): ReadonlyArray<LanGroupAiOperation> | null {
  const one = (inverse: LanGroupAiOperation | null) => (inverse === null ? null : [inverse]);
  const task = (taskId: LanGroupTaskId) => before.tasks.get(taskId) ?? null;
  const requirement = (requirementId: LanGroupRequirementId) =>
    before.requirements.get(requirementId) ?? null;
  switch (operation.type) {
    case "task.create": {
      const taskId = result.taskIds?.[0];
      return one(taskId === undefined ? null : { type: "task.delete", taskId });
    }
    case "requirement.create": {
      const requirementId = result.requirementId;
      return one(
        requirementId === undefined ? null : { type: "requirement.archive", requirementId },
      );
    }
    case "docLink.add": {
      const target = operation.target;
      const links = (index: LanGroupBoardIndex) =>
        target.type === "task"
          ? index.tasks.get(target.taskId)?.docLinks
          : index.requirements.get(target.requirementId)?.docLinks;
      const existing = new Set(links(before)?.map((link) => link.id));
      const docLinkId =
        result.docLinkId ?? (after && links(after)?.find((link) => !existing.has(link.id))?.id);
      return one(
        docLinkId === undefined
          ? null
          : { type: "docLink.remove", target: operation.target, docLinkId },
      );
    }
    case "docLink.remove": {
      const target = operation.target;
      const owner =
        target.type === "task" ? task(target.taskId) : requirement(target.requirementId);
      const link = owner?.docLinks.find((entry) => entry.id === operation.docLinkId);
      return one(
        link === undefined
          ? null
          : {
              type: "docLink.add",
              target,
              title: link.title,
              url: link.url,
              maintainerId: link.maintainerId,
            },
      );
    }
    case "task.retry":
      return null;
    case "task.delete":
      return one({ type: "task.restore", taskId: operation.taskId });
    case "task.restore":
      if (task(operation.taskId)?.archivedAt == null) return [];
      return one({ type: "task.delete", taskId: operation.taskId });
    case "requirement.archive":
      return one({ type: "requirement.restore", requirementId: operation.requirementId });
    case "requirement.restore":
      if (requirement(operation.requirementId)?.archivedAt == null) return [];
      return one({ type: "requirement.archive", requirementId: operation.requirementId });
    case "task.update": {
      const was = task(operation.taskId);
      return one(
        was === null
          ? null
          : {
              type: "task.update",
              taskId: was.id,
              ...(operation.title === undefined ? {} : { title: was.title }),
              ...(operation.details === undefined ? {} : { details: was.details }),
              ...(operation.acceptanceCriteria === undefined &&
              operation.appendAcceptanceCriteria === undefined
                ? {}
                : { acceptanceCriteria: was.acceptanceCriteria }),
              ...(operation.assignee === undefined ? {} : { assignee: was.assignee }),
            },
      );
    }
    case "task.move": {
      const was = task(operation.taskId);
      if (was === null) return null;
      if (was.requirementId === operation.requirementId) return [];
      const siblings = [...before.tasks.values()].filter(
        (other) => other.requirementId === was.requirementId && other.archivedAt == null,
      );
      return [
        { type: "task.move", taskId: was.id, requirementId: was.requirementId },
        { type: "task.setReview", taskId: was.id, review: was.review },
        {
          type: "task.reorder",
          taskId: was.id,
          afterId: previousSibling(siblings, was.id)?.id ?? null,
        },
      ];
    }
    case "task.reorder": {
      const was = task(operation.taskId);
      if (was === null) return null;
      const siblings = [...before.tasks.values()].filter(
        (entry) => entry.requirementId === was.requirementId && entry.archivedAt == null,
      );
      const afterId = previousSibling(siblings, was.id);
      return one({ type: "task.reorder", taskId: was.id, afterId: afterId?.id ?? null });
    }
    case "task.setWaitsOn": {
      const was = task(operation.taskId);
      return one(
        was === null ? null : { type: "task.setWaitsOn", taskId: was.id, waitsOn: was.waitsOn },
      );
    }
    case "task.setReview": {
      const was = task(operation.taskId);
      return one(
        was === null ? null : { type: "task.setReview", taskId: was.id, review: was.review },
      );
    }
    case "requirement.update": {
      const was = requirement(operation.requirementId);
      return one(
        was === null
          ? null
          : {
              type: "requirement.update",
              requirementId: was.id,
              ...(operation.title === undefined ? {} : { title: was.title }),
              ...(operation.details === undefined ? {} : { details: was.details }),
              ...(operation.ownerId === undefined ? {} : { ownerId: was.ownerId }),
              ...(operation.defaultAssignee === undefined
                ? {}
                : { defaultAssignee: was.defaultAssignee }),
              ...(operation.reviewer === undefined ? {} : { reviewer: was.reviewer }),
              ...(operation.waitsOn === undefined ? {} : { waitsOn: was.waitsOn }),
            },
      );
    }
    case "requirement.reorder": {
      const was = requirement(operation.requirementId);
      if (was === null) return null;
      const siblings = [...before.requirements.values()].filter(
        (entry) => entry.parentId === was.parentId && entry.archivedAt === null,
      );
      const afterId = previousSibling(siblings, was.id);
      return one({
        type: "requirement.reorder",
        requirementId: was.id,
        afterId: afterId?.id ?? null,
      });
    }
  }
}

export const targetKey = (target: LanGroupDocLinkTarget) =>
  target.type === "task" ? `task:${target.taskId}` : `requirement:${target.requirementId}`;

/** The requirements and tasks the operations touch, as they are on the board now. */
export function itemsOf(
  operations: ReadonlyArray<LanGroupAiOperation>,
  index: LanGroupBoardIndex,
): Array<LanGroupAiActionItem> {
  const items = new Map<string, LanGroupAiActionItem>();
  for (const operation of operations) {
    const target = operationTarget(operation);
    if (target === null || items.has(targetKey(target))) continue;
    const entry =
      target.type === "task"
        ? index.tasks.get(target.taskId)
        : index.requirements.get(target.requirementId);
    if (entry !== undefined) {
      items.set(targetKey(target), { target, title: entry.title, updatedAt: entry.updatedAt });
    }
  }
  return [...items.values()];
}

/** The items someone changed (or removed) since they were written down. */
export function changedItems(
  items: ReadonlyArray<LanGroupAiActionItem>,
  index: LanGroupBoardIndex,
): Array<LanGroupAiActionItem> {
  return items.filter((item) => {
    const entry =
      item.target.type === "task"
        ? index.tasks.get(item.target.taskId)
        : index.requirements.get(item.target.requirementId);
    return entry?.updatedAt !== item.updatedAt;
  });
}
