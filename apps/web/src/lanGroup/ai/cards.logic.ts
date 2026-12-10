import type {
  LanGroupAiAction,
  LanGroupAssignee,
  LanGroupChecksState,
  LanGroupDocLinkTarget,
  LanGroupDraft,
  LanGroupDraftContent,
  LanGroupDraftSubRequirement,
  LanGroupDraftTask,
  LanGroupMember,
  LanGroupMemberId,
  LanGroupMessageCard,
  LanGroupRequirementId,
  LanGroupSnapshot,
  LanGroupTask,
  LanGroupTaskId,
  LanGroupTaskReview,
} from "@t3tools/contracts";

/** The steps a progress card shows, in order. */
export const PROGRESS_STEPS = ["started", "pr-opened", "awaiting-review"] as const;
export type ProgressStep = (typeof PROGRESS_STEPS)[number];

export type ProgressCardStatus =
  | "waiting"
  | "waiting-approval"
  | "returned"
  | ProgressStep
  | "declined"
  | "failed"
  | "done";

export interface ProgressCardView {
  readonly status: ProgressCardStatus;
  /** Steps reached, 0 to 3; a done task has them all. */
  readonly stepsReached: number;
  readonly round: number;
  /** Why the reviewer sent the task back, on a later round. */
  readonly returnReason: string | null;
  readonly prUrl: string | null;
  readonly prTitle: string | null;
  readonly checks: LanGroupChecksState;
  readonly summary: string | null;
}

/** A task's one progress card, from its current round's progress. */
export function progressCardView(task: LanGroupTask): ProgressCardView {
  const progress = task.progress?.round === task.round ? task.progress : null;
  const returnReason = task.round > 0 ? task.returnReason : null;
  const status: ProgressCardStatus =
    task.column === "done"
      ? "done"
      : progress === null || progress.stage === "offered"
        ? returnReason === null
          ? "waiting"
          : "returned"
        : progress.stage;
  const stepsReached =
    status === "done" ? PROGRESS_STEPS.length : PROGRESS_STEPS.indexOf(status as ProgressStep) + 1;
  // The pull request of an earlier round is the one the next round updates.
  const pr = task.progress?.prUrl == null ? null : task.progress;
  return {
    status,
    stepsReached,
    round: task.round,
    returnReason,
    prUrl: pr?.prUrl ?? null,
    prTitle: pr?.prTitle ?? null,
    checks: pr?.checks ?? "none",
    summary: progress?.summary ?? null,
  };
}

export type AssigneeName =
  | { readonly kind: "group-ai" }
  | { readonly kind: "member-ai"; readonly name: string | null }
  | { readonly kind: "member"; readonly name: string | null };

export function assigneeName(
  assignee: LanGroupAssignee,
  members: ReadonlyArray<LanGroupMember>,
): AssigneeName {
  if (assignee.type === "group-ai") return { kind: "group-ai" };
  return { kind: assignee.type, name: memberName(members, assignee.memberId) };
}

export function memberName(
  members: ReadonlyArray<LanGroupMember>,
  memberId: LanGroupMemberId,
): string | null {
  return members.find((member) => member.id === memberId)?.name ?? null;
}

/**
 * Who a join or leave line is about. A member who left is no longer in the list, so the line's
 * own text, written by the host when it happened, stands in for it.
 */
export function memberEventLine(
  snapshot: LanGroupSnapshot,
  card: Extract<LanGroupMessageCard, { readonly type: "member-event" }>,
): { readonly name: string } | { readonly text: string } | null {
  const name = memberName(snapshot.members, card.memberId);
  if (name !== null) return { name };
  const text =
    snapshot.messages
      .find(
        (message) =>
          message.card?.type === "member-event" &&
          message.card.memberId === card.memberId &&
          message.card.event === card.event,
      )
      ?.text.trim() ?? "";
  return text === "" ? null : { text };
}

/** Who can do or review work in the group: the group AI, each member, and each AI on offer. */
export function assigneeChoices(members: ReadonlyArray<LanGroupMember>): Array<LanGroupAssignee> {
  return [
    { type: "group-ai" },
    ...members.flatMap((member): Array<LanGroupAssignee> => [
      { type: "member", memberId: member.id },
      ...(member.ai === null ? [] : [{ type: "member-ai" as const, memberId: member.id }]),
    ]),
  ];
}

export type DraftCardRow =
  | {
      readonly kind: "sub";
      readonly sub: LanGroupDraftSubRequirement;
      /** How many of the draft's tasks sit in it. */
      readonly count: number;
      /** The titles of the sub-requirements it waits for. */
      readonly after: ReadonlyArray<string>;
    }
  | {
      readonly kind: "task";
      /** Its place in the draft, from 1, as "第 1 项" counts. */
      readonly number: number;
      readonly task: LanGroupDraftTask;
      /** The numbers of the tasks it waits for. */
      readonly after: ReadonlyArray<number>;
    };

/**
 * The draft card's rows: each group of tasks in the order the draft first names it, a
 * sub-requirement's header before its tasks. Numbers stay the draft's own.
 */
export function draftCardRows(draft: LanGroupDraft): ReadonlyArray<DraftCardRow> {
  const numberOf = new Map(draft.tasks.map((task, index) => [task.ref, index + 1]));
  const groups = [
    ...new Set<string | null>([
      ...draft.tasks.map((task) => task.subRequirement),
      ...draft.subRequirements.map((sub) => sub.ref),
    ]),
  ];
  const titleOf = (ref: string) =>
    draft.subRequirements.find((sub) => sub.ref === ref)?.title ?? ref;
  return groups.flatMap((group): Array<DraftCardRow> => {
    const tasks = draft.tasks.filter((task) => task.subRequirement === group);
    const sub = draft.subRequirements.find((entry) => entry.ref === group);
    return [
      ...(sub === undefined
        ? []
        : [{ kind: "sub" as const, sub, count: tasks.length, after: sub.waitsOn.map(titleOf) }]),
      ...tasks.map((task) => ({
        kind: "task" as const,
        number: numberOf.get(task.ref) ?? 0,
        task,
        after: task.waitsOn.flatMap((ref) => numberOf.get(ref) ?? []),
      })),
    ];
  });
}

/** Whether I can change, confirm or drop the draft: its requester or the owner, while pending. */
export function canDecideDraft(snapshot: LanGroupSnapshot, draft: LanGroupDraft): boolean {
  return (
    draft.status === "pending" &&
    (snapshot.me === snapshot.group.ownerMemberId || snapshot.me === draft.requestedBy)
  );
}

/** How many people the draft still leaves for someone to pick before it can be confirmed. */
export function draftUnpicked(draft: LanGroupDraft): number {
  return (
    draft.subRequirements.filter((sub) => sub.reviewer === null).length +
    draft.tasks.filter((task) => task.assignee === null).length +
    draft.tasks.filter((task) => task.review.mode === "reviewer" && task.review.reviewer === null)
      .length
  );
}

/** The draft with one task changed, as `draft.update` takes it. */
export const withDraftTask = (
  draft: LanGroupDraft,
  ref: string,
  patch: Partial<Pick<LanGroupDraftTask, "assignee" | "review">>,
): LanGroupDraftContent => ({
  title: draft.title,
  subRequirements: draft.subRequirements,
  tasks: draft.tasks.map((task) => (task.ref === ref ? { ...task, ...patch } : task)),
});

/** The draft with one sub-requirement's reviewer changed. */
export const withDraftReviewer = (
  draft: LanGroupDraft,
  ref: string,
  reviewer: LanGroupAssignee,
): LanGroupDraftContent => ({
  title: draft.title,
  subRequirements: draft.subRequirements.map((sub) =>
    sub.ref === ref ? { ...sub, reviewer } : sub,
  ),
  tasks: draft.tasks,
});

/** A confirmed draft as its one line: what went out, who confirmed it, and a task to open. */
export function confirmedDraft(
  snapshot: LanGroupSnapshot,
  draft: LanGroupDraft,
): { readonly count: number; readonly openTaskId: LanGroupTaskId | null } {
  const requirements = new Set<string>(
    snapshot.requirements.filter((entry) => entry.draftId === draft.id).map((entry) => entry.id),
  );
  const tasks = snapshot.tasks.filter(
    (task) => task.requirementId !== null && requirements.has(task.requirementId),
  );
  return { count: tasks.length || draft.tasks.length, openTaskId: tasks[0]?.id ?? null };
}

/** One change a group AI card makes, for its list. Titles are as the card saw them. */
export type ActionLine =
  | { readonly kind: "rename"; readonly title: string; readonly to: string }
  | {
      readonly kind:
        | "details"
        | "criteria"
        | "archive"
        | "restore"
        | "retry"
        | "doc-remove"
        | "changed";
      readonly title: string;
    }
  | {
      readonly kind: "assignee" | "reviewer";
      readonly title: string;
      readonly who: LanGroupAssignee;
    }
  | { readonly kind: "reorder"; readonly title: string; readonly after: string | null }
  | { readonly kind: "move"; readonly title: string; readonly to: string | null }
  | { readonly kind: "waits"; readonly title: string; readonly on: ReadonlyArray<string> }
  | { readonly kind: "review"; readonly title: string; readonly review: LanGroupTaskReview }
  | { readonly kind: "create-task" | "create-requirement"; readonly title: string }
  | { readonly kind: "doc-add"; readonly title: string; readonly doc: string };

/** What each operation of a card's option changes, in words the card can show. */
export function actionLines(
  action: LanGroupAiAction,
  option: number,
  snapshot: LanGroupSnapshot,
  part: "applied" | "remaining" = "applied",
): ReadonlyArray<ActionLine> {
  const named = (target: LanGroupDocLinkTarget) => {
    const item = action.items.find((entry) =>
      entry.target.type === "task"
        ? target.type === "task" && entry.target.taskId === target.taskId
        : target.type === "requirement" && entry.target.requirementId === target.requirementId,
    );
    if (item !== undefined) return item.title;
    return target.type === "task"
      ? (snapshot.tasks.find((task) => task.id === target.taskId)?.title ?? target.taskId)
      : (snapshot.requirements.find((entry) => entry.id === target.requirementId)?.title ??
          target.requirementId);
  };
  const task = (taskId: LanGroupTaskId) => named({ type: "task", taskId });
  const requirement = (requirementId: LanGroupRequirementId) =>
    named({ type: "requirement", requirementId });
  const all = action.options[option]?.operations ?? [];
  const ran = action.applied?.ran ?? (action.status === "failed" ? 0 : all.length);
  const shown = part === "remaining" ? all.slice(ran) : all.slice(0, ran);
  return shown.flatMap((operation): Array<ActionLine> => {
    switch (operation.type) {
      case "task.update": {
        const title = task(operation.taskId);
        return [
          ...(operation.title === undefined
            ? []
            : [{ kind: "rename" as const, title, to: operation.title }]),
          ...(operation.details === undefined ? [] : [{ kind: "details" as const, title }]),
          ...(operation.acceptanceCriteria === undefined &&
          operation.appendAcceptanceCriteria === undefined
            ? []
            : [{ kind: "criteria" as const, title }]),
          ...(operation.assignee === undefined
            ? []
            : [{ kind: "assignee" as const, title, who: operation.assignee }]),
        ];
      }
      case "task.move":
        return [
          {
            kind: "move",
            title: task(operation.taskId),
            to: operation.requirementId === null ? null : requirement(operation.requirementId),
          },
        ];
      case "task.reorder":
        return [
          {
            kind: "reorder",
            title: task(operation.taskId),
            after: operation.afterId === null ? null : task(operation.afterId),
          },
        ];
      case "task.setWaitsOn":
        return [{ kind: "waits", title: task(operation.taskId), on: operation.waitsOn.map(task) }];
      case "task.setReview":
        return [{ kind: "review", title: task(operation.taskId), review: operation.review }];
      case "task.delete":
        return [{ kind: "archive", title: task(operation.taskId) }];
      case "task.restore":
        return [{ kind: "restore", title: task(operation.taskId) }];
      case "task.retry":
        return [{ kind: "retry", title: task(operation.taskId) }];
      case "task.create":
        return [{ kind: "create-task", title: operation.title }];
      case "requirement.create":
        return [{ kind: "create-requirement", title: operation.title }];
      case "requirement.update": {
        const title = requirement(operation.requirementId);
        return [
          ...(operation.title === undefined
            ? []
            : [{ kind: "rename" as const, title, to: operation.title }]),
          ...(operation.reviewer === undefined
            ? []
            : [{ kind: "reviewer" as const, title, who: operation.reviewer }]),
          ...(operation.details === undefined &&
          operation.ownerId === undefined &&
          operation.defaultAssignee === undefined &&
          operation.waitsOn === undefined
            ? []
            : [{ kind: "changed" as const, title }]),
        ];
      }
      case "requirement.reorder":
        return [
          {
            kind: "reorder",
            title: requirement(operation.requirementId),
            after: operation.afterId === null ? null : requirement(operation.afterId),
          },
        ];
      case "requirement.archive":
        return [{ kind: "archive", title: requirement(operation.requirementId) }];
      case "requirement.restore":
        return [{ kind: "restore", title: requirement(operation.requirementId) }];
      case "docLink.add":
        return [{ kind: "doc-add", title: named(operation.target), doc: operation.title }];
      case "docLink.remove":
        return [{ kind: "doc-remove", title: named(operation.target) }];
    }
  });
}
