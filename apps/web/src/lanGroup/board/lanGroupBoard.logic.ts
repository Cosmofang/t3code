import {
  type BoardColumn,
  LAN_GROUP_HOST_PREFIX,
  type LanGroupAiRef,
  type LanGroupAiRequest,
  type LanGroupAssignee,
  lanGroupBoardIndex,
  type LanGroupBoardIndex,
  type LanGroupDraftId,
  type LanGroupJobId,
  type LanGroupJobStage,
  type LanGroupMember,
  type LanGroupMemberId,
  lanGroupRequirementPath,
  lanGroupReviewOpen,
  lanGroupReviewUnit,
  type LanGroupSnapshot,
  type LanGroupTask,
  lanGroupTaskArchived,
  type LanGroupTaskChangeId,
  type LanGroupTaskId,
  lanGroupTaskWaits,
} from "@t3tools/contracts";

import { BOARD_COLUMN_ORDER } from "../../components/board/board.logic";

/**
 * What the group board tab shows, worked out from the snapshot. The host decides every move;
 * these only mirror its rules (apps/server/src/lanGroup/board/rules.ts, and the shared helpers in
 * @t3tools/contracts) to offer the right buttons.
 */
export type TaskById = LanGroupBoardIndex;

export const indexTasks = (
  snapshot: Pick<LanGroupSnapshot, "tasks" | "requirements" | "members">,
): TaskById => lanGroupBoardIndex(snapshot);

export const isAiWork = (task: LanGroupTask) => task.assignee.type !== "member";

/** Each column's tasks, in their order within their parent, then the order they came on. */
export function tasksByColumn(
  tasks: ReadonlyArray<LanGroupTask>,
): Record<BoardColumn, Array<LanGroupTask>> {
  const columns = Object.fromEntries(
    BOARD_COLUMN_ORDER.map((column) => [column, [] as Array<LanGroupTask>]),
  ) as Record<BoardColumn, Array<LanGroupTask>>;
  for (const task of [...tasks].sort((a, b) => a.order - b.order)) columns[task.column].push(task);
  return columns;
}

/** "Task 3": a task's place in the order tasks went onto the board, from 1. */
export function taskNumbers(tasks: ReadonlyArray<LanGroupTask>): ReadonlyMap<string, number> {
  return new Map(tasks.map((task, index) => [task.id, index + 1]));
}

/** The requirement every task belongs to, when they share one; the board's heading. */
export function sharedRequirement(
  tasks: ReadonlyArray<LanGroupTask>,
  byId: TaskById,
): string | null {
  const requirements = new Set(tasks.map((task) => task.requirementId));
  const [only] = requirements;
  return requirements.size === 1 && only !== undefined ? lanGroupRequirementPath(only, byId) : null;
}

type AssigneeView =
  | { readonly kind: "person"; readonly name: string | null; readonly isMe: boolean }
  | { readonly kind: "group-ai" }
  | { readonly kind: "member-ai"; readonly name: string | null; readonly isMe: boolean };

/** Who a task is for; a name is null once that member left the group. */
export function assigneeView(
  assignee: LanGroupAssignee,
  members: ReadonlyArray<LanGroupMember>,
  me: LanGroupMemberId,
): AssigneeView {
  if (assignee.type === "group-ai") return { kind: "group-ai" };
  const name = members.find((member) => member.id === assignee.memberId)?.name ?? null;
  const isMe = assignee.memberId === me;
  return assignee.type === "member"
    ? { kind: "person", name, isMe }
    : { kind: "member-ai", name, isMe };
}

/** The titles of the tasks and requirements this one waits on that have not let it go yet. */
export function pendingWaitTitles(task: LanGroupTask, byId: TaskById): Array<string> {
  if (task.column === "done") return [];
  return lanGroupTaskWaits(task, byId).flatMap((wait) => {
    const title =
      wait.type === "task"
        ? byId.tasks.get(wait.taskId)?.title
        : byId.requirements.get(wait.requirementId)?.title;
    return title === undefined ? [] : [title];
  });
}

/** The titles of every task this one waits on, as its card lists them. */
export function waitTitles(task: LanGroupTask, byId: TaskById): Array<string> {
  return task.waitsOn.flatMap((id) => {
    const other = byId.tasks.get(id);
    return other === undefined ? [] : [other.title];
  });
}

/** The reviewer of a delivered task once everything reviewed with it is delivered too. */
function openReviewer(task: LanGroupTask, byId: TaskById): LanGroupAssignee | null {
  if (task.column !== "review" || lanGroupTaskArchived(task, byId)) return null;
  const unit = lanGroupReviewUnit(task, byId);
  return unit.type !== "none" && lanGroupReviewOpen(unit, byId) ? unit.reviewer : null;
}

/** What I can do on a task now: complete my own task, or pass or return it as its reviewer. */
export function myTaskAction(
  task: LanGroupTask,
  me: LanGroupMemberId,
  byId: TaskById,
): "complete" | "review" | null {
  const reviewer = openReviewer(task, byId);
  if (reviewer !== null) {
    return reviewer.type === "member" && reviewer.memberId === me ? "review" : null;
  }
  if (task.column !== "todo" || lanGroupTaskArchived(task, byId)) return null;
  if (task.assignee.type !== "member" || task.assignee.memberId !== me) return null;
  return lanGroupTaskWaits(task, byId).length === 0 ? "complete" : null;
}

/** Who asked for what a review settles: the task's requester, or the requirement's. */
function reviewRequesters(task: LanGroupTask, byId: TaskById): Array<LanGroupMemberId> {
  const unit = lanGroupReviewUnit(task, byId);
  if (unit.type === "task") return [byId.tasks.get(unit.taskId)?.requestedBy ?? task.requestedBy];
  if (unit.type === "requirement") {
    const requirement = byId.requirements.get(unit.requirementId);
    return requirement === undefined ? [] : [requirement.requestedBy, requirement.ownerId];
  }
  return [];
}

/**
 * A review its requester or the group owner may pass or return in the stead of its AI, or of a
 * person who left the group.
 */
export function settlesReviewInStead(
  task: LanGroupTask,
  me: LanGroupMemberId,
  ownerId: LanGroupMemberId,
  byId: TaskById,
  members: ReadonlyArray<LanGroupMember>,
): boolean {
  const reviewer = openReviewer(task, byId);
  return (
    reviewer !== null &&
    (reviewer.type !== "member" || !members.some((member) => member.id === reviewer.memberId)) &&
    (me === ownerId || reviewRequesters(task, byId).includes(me))
  );
}

/** The stage the AI reported for the task's current round, if it reported one. */
export const currentStage = (task: LanGroupTask): LanGroupJobStage | null =>
  task.progress !== null && task.progress.round === task.round ? task.progress.stage : null;

const isRemoved = (task: LanGroupTask) => task.archivedAt != null;

/** Who acts on a task next, as its card and detail say it. */
export type NextStep =
  | { readonly kind: "done" }
  | { readonly kind: "removed" }
  | { readonly kind: "waits"; readonly titles: ReadonlyArray<string> }
  /** The AI's owner (the group owner for the group AI) has to accept the job. */
  | { readonly kind: "approve"; readonly approver: LanGroupMemberId }
  | { readonly kind: "ai" }
  | { readonly kind: "review"; readonly reviewer: LanGroupMemberId | null }
  | { readonly kind: "ai-review" }
  | { readonly kind: "person"; readonly memberId: LanGroupMemberId }
  | { readonly kind: "failed" }
  | { readonly kind: "declined" };

const assigneeMemberId = (task: LanGroupTask) =>
  task.assignee.type === "group-ai" ? null : task.assignee.memberId;

/** The AI reviewer's stage for the current review round of what a task is reviewed with. */
function reviewStage(task: LanGroupTask, byId: TaskById): LanGroupJobStage | null {
  const unit = lanGroupReviewUnit(task, byId);
  const subject =
    unit.type === "task"
      ? byId.tasks.get(unit.taskId)
      : unit.type === "requirement"
        ? byId.requirements.get(unit.requirementId)
        : undefined;
  if (subject === undefined) return null;
  const progress = subject.reviewProgress;
  return progress !== null && progress.round === subject.reviewRound ? progress.stage : null;
}

/** Delivered work's reviewer; its requester settles an AI's review that ended undecided. */
function reviewStep(task: LanGroupTask, byId: TaskById, ownerId: LanGroupMemberId): NextStep {
  const unit = lanGroupReviewUnit(task, byId);
  if (unit.type === "none") return { kind: "done" };
  const reviewer = unit.reviewer;
  if (reviewer.type === "member") return { kind: "review", reviewer: reviewer.memberId };
  if (!lanGroupReviewOpen(unit, byId)) return { kind: "ai-review" };
  switch (reviewStage(task, byId)) {
    case "failed":
      return { kind: "failed" };
    case "declined":
      return { kind: "declined" };
    case "waiting-approval":
      return {
        kind: "approve",
        approver: reviewer.type === "member-ai" ? reviewer.memberId : ownerId,
      };
    case "awaiting-review":
      return { kind: "review", reviewer: reviewRequesters(task, byId)[0] ?? null };
    default:
      return { kind: "ai-review" };
  }
}

export function nextStep(task: LanGroupTask, byId: TaskById, ownerId: LanGroupMemberId): NextStep {
  if (lanGroupTaskArchived(task, byId)) return { kind: "removed" };
  if (task.column === "done") return { kind: "done" };
  if (task.column === "review") return reviewStep(task, byId, ownerId);
  if (!isAiWork(task)) {
    const waiting = pendingWaitTitles(task, byId);
    return waiting.length > 0
      ? { kind: "waits", titles: waiting }
      : { kind: "person", memberId: assigneeMemberId(task) as LanGroupMemberId };
  }
  const stage = currentStage(task);
  if (stage === "failed") return { kind: "failed" };
  if (stage === "declined") return { kind: "declined" };
  const waiting = pendingWaitTitles(task, byId);
  if (waiting.length > 0) return { kind: "waits", titles: waiting };
  if (stage === "waiting-approval") {
    return { kind: "approve", approver: assigneeMemberId(task) ?? ownerId };
  }
  return { kind: "ai" };
}

/** Whether the task's AI runs on my machine: my own AI, or the group AI when I own the group. */
export const isMyAi = (task: LanGroupTask, me: LanGroupMemberId, ownerId: LanGroupMemberId) =>
  task.assignee.type === "group-ai"
    ? me === ownerId
    : task.assignee.type === "member-ai" && task.assignee.memberId === me;

/** The current round failed or its AI's owner declined it; a person retries or removes it. */
const endedUndone = (task: LanGroupTask) => {
  const stage = currentStage(task);
  return stage === "failed" || stage === "declined";
};

/**
 * A failed or declined AI round can be offered again by its AI's owner, its requester or the
 * group owner.
 */
export function canRetry(task: LanGroupTask, me: LanGroupMemberId, ownerId: LanGroupMemberId) {
  return (
    task.assignee.type !== "member" &&
    task.column !== "done" &&
    !isRemoved(task) &&
    endedUndone(task) &&
    (me === ownerId ||
      me === task.requestedBy ||
      (task.assignee.type === "member-ai" && task.assignee.memberId === me))
  );
}

/**
 * A failed or declined task nothing waits on can come off the board: its requester or the group
 * owner.
 */
export function canRemove(
  task: LanGroupTask,
  me: LanGroupMemberId,
  ownerId: LanGroupMemberId,
  byId: TaskById,
) {
  return (
    isAiWork(task) &&
    !isRemoved(task) &&
    endedUndone(task) &&
    (me === ownerId || me === task.requestedBy) &&
    waitingTitles(task, byId).length === 0
  );
}

/**
 * What I may change on a task as its requester or the group owner: anything before it starts,
 * all but who it is for after its AI failed. A round its AI took counts as started, like the host
 * counts it.
 */
export function taskChangeAccess(
  task: LanGroupTask,
  me: LanGroupMemberId,
  ownerId: LanGroupMemberId,
): "any" | "content" | null {
  if (isRemoved(task) || task.column !== "todo") return null;
  if (me !== ownerId && me !== task.requestedBy) return null;
  if (isAiWork(task) && currentStage(task) === "failed") return "content";
  return task.progress?.round === task.round && task.progress.accepted === true ? null : "any";
}

/** The titles of the tasks on the board that wait on this one. */
export const waitingTitles = (task: LanGroupTask, byId: TaskById) =>
  [...byId.tasks.values()].flatMap((other) =>
    other.id !== task.id && !lanGroupTaskArchived(other, byId) && other.waitsOn.includes(task.id)
      ? [other.title]
      : [],
  );

/** Whether I can hand my own task to an AI: a person's open task for me. */
export const canHandToAi = (task: LanGroupTask, me: LanGroupMemberId) =>
  task.assignee.type === "member" &&
  task.assignee.memberId === me &&
  task.column !== "done" &&
  !isRemoved(task);

/** The AIs I can hand my task to: mine first when I offer one, the group AI, then the others'. */
export function aiChoices(
  members: ReadonlyArray<LanGroupMember>,
  me: LanGroupMemberId,
): ReadonlyArray<LanGroupAiRef> {
  const offered = members.filter((member) => member.ai !== null);
  const toAi = (member: LanGroupMember): LanGroupAiRef => ({
    type: "member-ai",
    memberId: member.id,
  });
  return [
    ...offered.filter((member) => member.id === me).map(toAi),
    { type: "group-ai" },
    ...offered.filter((member) => member.id !== me).map(toAi),
  ];
}

/**
 * Whether I can take back the task I handed to an AI: until that AI takes the round, or after it
 * declines. A failed round is retried or removed instead.
 */
export const canTakeBack = (task: LanGroupTask, me: LanGroupMemberId) =>
  task.handedOnBy === me &&
  isAiWork(task) &&
  task.column === "todo" &&
  !isRemoved(task) &&
  currentStage(task) !== "failed" &&
  !(task.progress?.round === task.round && task.progress.accepted === true);

/** Who a new task can go to: each person, each AI a member offers, and the group AI. */
export function assigneeChoices(
  members: ReadonlyArray<LanGroupMember>,
): ReadonlyArray<LanGroupAssignee> {
  return [
    { type: "group-ai" },
    ...members.flatMap((member): Array<LanGroupAssignee> =>
      member.ai === null ? [] : [{ type: "member-ai", memberId: member.id }],
    ),
    ...members.map((member): LanGroupAssignee => ({ type: "member", memberId: member.id })),
  ];
}

export const assigneeKey = (assignee: LanGroupAssignee) =>
  assignee.type === "group-ai" ? "group-ai" : `${assignee.type}:${assignee.memberId}`;

/** The group's newest tasks still on the board, most recently changed first. */
export function recentTasks(tasks: ReadonlyArray<LanGroupTask>, count: number) {
  return tasks
    .filter((task) => !isRemoved(task))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, count);
}

/** Something on the group page that waits for me, newest first within each kind. */
export type TodoItem =
  | { readonly kind: "approve"; readonly taskId: LanGroupTaskId; readonly title: string }
  /** An AI at work waits for my yes or my answer (a `job-request` card). */
  | {
      readonly kind: "request";
      readonly taskId: LanGroupTaskId;
      readonly jobId: LanGroupJobId;
      readonly requestId: string;
      readonly title: string;
    }
  /** An AI proposes to change or delete a task, and I decide (a `task-change` card). */
  | {
      readonly kind: "change";
      readonly taskId: LanGroupTaskId;
      readonly proposalId: LanGroupTaskChangeId;
      readonly title: string;
    }
  | { readonly kind: "review"; readonly taskId: LanGroupTaskId; readonly title: string }
  | { readonly kind: "draft"; readonly draftId: LanGroupDraftId; readonly title: string }
  | { readonly kind: "task"; readonly taskId: LanGroupTaskId; readonly title: string };

/**
 * What waits for me in this group: jobs my machine waits for my yes on, AI requests and task
 * changes I am asked to settle, delivered work I review, drafts I as the owner confirm, and my
 * own tasks that can start.
 */
export function todoItems(
  snapshot: LanGroupSnapshot,
  pendingRequests: ReadonlyArray<LanGroupAiRequest>,
): ReadonlyArray<TodoItem> {
  const byId = indexTasks(snapshot);
  const open = snapshot.tasks.filter((task) => !lanGroupTaskArchived(task, byId));
  return [
    ...pendingRequests.flatMap((request): Array<TodoItem> => {
      const task = byId.tasks.get(request.job.taskId);
      return request.job.groupId === snapshot.group.id &&
        task !== undefined &&
        task.round === request.job.round &&
        isMyAi(task, snapshot.me, snapshot.group.ownerMemberId)
        ? [{ kind: "approve", taskId: task.id, title: task.title }]
        : [];
    }),
    ...(snapshot.jobRequests ?? []).flatMap((request): Array<TodoItem> =>
      request.status === "pending" && request.deciders.includes(snapshot.me)
        ? [
            {
              kind: "request",
              taskId: request.taskId,
              jobId: request.jobId,
              requestId: request.requestId,
              title: byId.tasks.get(request.taskId)?.title ?? request.title,
            },
          ]
        : [],
    ),
    ...(snapshot.taskChanges ?? []).flatMap((proposal): Array<TodoItem> =>
      proposal.status === "pending" && proposal.deciders.includes(snapshot.me)
        ? [
            {
              kind: "change",
              taskId: proposal.taskId,
              proposalId: proposal.id,
              title: byId.tasks.get(proposal.taskId)?.title ?? proposal.before.title,
            },
          ]
        : [],
    ),
    ...open.flatMap((task): Array<TodoItem> =>
      myTaskAction(task, snapshot.me, byId) === "review"
        ? [{ kind: "review", taskId: task.id, title: task.title }]
        : [],
    ),
    ...(snapshot.me === snapshot.group.ownerMemberId
      ? snapshot.drafts.flatMap((draft): Array<TodoItem> =>
          draft.status === "pending"
            ? [{ kind: "draft", draftId: draft.id, title: draft.title }]
            : [],
        )
      : []),
    ...open.flatMap((task): Array<TodoItem> =>
      myTaskAction(task, snapshot.me, byId) === "complete"
        ? [{ kind: "task", taskId: task.id, title: task.title }]
        : [],
    ),
  ];
}

/**
 * Where a task waits for me right now: my AI's job for my yes, or my review. `key` changes with
 * each round, so a turn alerts once.
 */
export interface MyTurn {
  readonly key: string;
  readonly kind: "approve" | "review";
  readonly task: LanGroupTask;
}

export function myTurns(snapshot: LanGroupSnapshot): ReadonlyArray<MyTurn> {
  const { me } = snapshot;
  const byId = indexTasks(snapshot);
  return snapshot.tasks.flatMap((task): Array<MyTurn> => {
    if (lanGroupTaskArchived(task, byId)) return [];
    if (
      isAiWork(task) &&
      currentStage(task) === "waiting-approval" &&
      // Taken already, it only waits for a project to work in.
      task.progress?.accepted !== true &&
      isMyAi(task, me, snapshot.group.ownerMemberId)
    ) {
      return [{ key: `approve:${task.id}:${task.round}`, kind: "approve" as const, task }];
    }
    return myTaskAction(task, me, byId) === "review"
      ? [
          {
            key: `review:${task.id}:${task.round}:${task.updatedAt}`,
            kind: "review" as const,
            task,
          },
        ]
      : [];
  });
}

/** Where a screenshot can be loaded from: only the group port's own page reaches it. */
export function attachmentUrl(attachmentId: string, onGroupPort: boolean): string | null {
  return onGroupPort
    ? `${LAN_GROUP_HOST_PREFIX}/attachments/${encodeURIComponent(attachmentId)}`
    : null;
}

/** "#42" from a pull request link, when the link carries its number. */
export function pullRequestNumber(url: string): string | null {
  const match = /\/(?:pull|pulls|merge_requests)\/(\d+)(?:[/?#]|$)/.exec(url);
  return match?.[1] === undefined ? null : `#${match[1]}`;
}

/** A task's details as one short line for its card. */
export function firstLine(text: string): string | null {
  const line = text
    .split("\n")
    .map((entry) => entry.trim())
    .find((entry) => entry.length > 0);
  return line ?? null;
}
