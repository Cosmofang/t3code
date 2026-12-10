import type {
  LanGroupAiRequest,
  LanGroupDraftId,
  LanGroupId,
  LanGroupJobRequest,
  LanGroupJobStage,
  LanGroupMember,
  LanGroupMemberId,
  LanGroupRequirement,
  LanGroupRequirementId,
  LanGroupSnapshot,
  LanGroupTask,
  LanGroupTaskChangeProposal,
  LanGroupTaskId,
  LanGroupTaskProgress,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  assigneeChoices,
  assigneeView,
  attachmentUrl,
  aiChoices,
  canHandToAi,
  canRemove,
  canRetry,
  canTakeBack,
  firstLine,
  indexTasks as indexSnapshot,
  myTaskAction,
  nextStep,
  pendingWaitTitles,
  pullRequestNumber,
  myTurns,
  recentTasks,
  settlesReviewInStead,
  sharedRequirement,
  taskNumbers,
  tasksByColumn,
  taskChangeAccess,
  todoItems,
  waitingTitles,
  waitTitles,
} from "./lanGroupBoard.logic";

const ZHANGSAN = "member-zhangsan" as LanGroupMemberId;
const LISI = "member-lisi" as LanGroupMemberId;
const XIAOWANG = "member-xiaowang" as LanGroupMemberId;

const members: Array<LanGroupMember> = [
  [ZHANGSAN, "张三"],
  [LISI, "李四"],
  [XIAOWANG, "小王"],
].map(([id, name]) => ({
  id: id as LanGroupMemberId,
  name: name as string,
  role: id === ZHANGSAN ? "owner" : "member",
  client: "desktop",
  online: true,
  joinedAt: "2026-12-04T01:00:00.000Z",
  ai: null,
}));

const REQ = "req-excel" as LanGroupRequirementId;
const requirement = (
  partial: Pick<LanGroupRequirement, "id" | "title"> & Partial<LanGroupRequirement>,
): LanGroupRequirement => ({
  groupId: "group-export" as LanGroupId,
  parentId: null,
  details: "",
  requestedBy: ZHANGSAN,
  ownerId: ZHANGSAN,
  defaultAssignee: null,
  reviewer: { type: "member", memberId: ZHANGSAN },
  waitsOn: [],
  order: 0,
  docLinks: [],
  reviewRound: 0,
  reviewProgress: null,
  draftId: null,
  sourceMessageId: null,
  archivedAt: null,
  createdAt: "2026-12-04T01:10:00.000Z",
  updatedAt: "2026-12-04T01:40:00.000Z",
  ...partial,
});
const requirements = [requirement({ id: REQ, title: "导出支持 Excel" })];

/** The board as a client indexes it, with the one requirement every task here is under. */
const indexTasks = (
  tasks: ReadonlyArray<LanGroupTask>,
  extra: ReadonlyArray<LanGroupRequirement> = [],
) => indexSnapshot({ tasks, requirements: [...requirements, ...extra], members });

const task = (
  partial: Pick<LanGroupTask, "id" | "title" | "assignee" | "column"> & Partial<LanGroupTask>,
): LanGroupTask => ({
  groupId: "group-export" as LanGroupId,
  requirementId: REQ,
  details: "",
  acceptanceCriteria: [],
  review: { mode: "none" },
  waitsOn: [],
  requestedBy: ZHANGSAN,
  round: 0,
  returnReason: null,
  progress: null,
  reviewRound: 0,
  reviewProgress: null,
  order: 0,
  docLinks: [],
  sourceMessageId: null,
  createdAt: "2026-12-04T01:10:00.000Z",
  updatedAt: "2026-12-04T01:40:00.000Z",
  completedAt: null,
  ...partial,
});

const T1 = "task-fields" as LanGroupTaskId;
const T2 = "task-export" as LanGroupTaskId;
const T3 = "task-tests" as LanGroupTaskId;
const T4 = "task-release" as LanGroupTaskId;
const LISI_REVIEWS = { mode: "reviewer", reviewer: { type: "member", memberId: LISI } } as const;

/** Prototype 02: fields and export done, tests under way (小王 reviews them), release waiting. */
const board02: Array<LanGroupTask> = [
  task({
    id: T1,
    title: "确认导出字段",
    details: "\n订单号、金额、下单时间\n按这个顺序",
    assignee: { type: "member", memberId: XIAOWANG },
    column: "done",
  }),
  task({
    id: T2,
    title: "改导出代码",
    assignee: { type: "group-ai" },
    waitsOn: [T1],
    column: "done",
  }),
  task({
    id: T3,
    title: "补导出测试",
    assignee: { type: "member-ai", memberId: LISI },
    review: { mode: "reviewer", reviewer: { type: "member", memberId: XIAOWANG } },
    waitsOn: [T2],
    column: "doing",
  }),
  task({
    id: T4,
    title: "上线 Excel 导出",
    assignee: { type: "member", memberId: XIAOWANG },
    review: LISI_REVIEWS,
    waitsOn: [T3],
    column: "todo",
  }),
];

/**
 * Delivered, waiting for its reviewer. The release was let go early here (it no longer waits on
 * the tests), since work still waiting on something is not reviewed.
 */
const delivered = (entry: LanGroupTask): LanGroupTask => ({
  ...entry,
  column: "review",
  waitsOn: entry.id === T4 ? [] : entry.waitsOn,
});

/** Prototype 03: the tests and the release are delivered and wait for their reviewers. */
const board03 = board02.map((entry) =>
  entry.id === T3 || entry.id === T4 ? delivered(entry) : entry,
);

describe("group board view", () => {
  it("lays tasks out in the four columns, numbered in board order", () => {
    const columns = tasksByColumn(board02);
    expect(columns.todo.map((entry) => entry.id)).toEqual([T4]);
    expect(columns.doing.map((entry) => entry.id)).toEqual([T3]);
    expect(columns.review).toEqual([]);
    expect(columns.done.map((entry) => entry.id)).toEqual([T1, T2]);
    expect(taskNumbers(board02).get(T4)).toBe(4);
    expect(sharedRequirement(board02, indexTasks(board02))).toBe("导出支持 Excel");
    const mixed = [
      ...board02,
      task({ ...board02[0]!, id: "x" as LanGroupTaskId, requirementId: null }),
    ];
    expect(sharedRequirement(mixed, indexTasks(mixed))).toBeNull();
  });

  it("lists a column in the order its tasks were put in", () => {
    const reordered = board02.map((entry, index) => ({ ...entry, order: board02.length - index }));
    expect(tasksByColumn(reordered).done.map((entry) => entry.id)).toEqual([T2, T1]);
  });

  it("names who a task is for, and what it waits on", () => {
    const byId = indexTasks(board02);
    expect(assigneeView(board02[2]!.assignee, members, ZHANGSAN)).toEqual({
      kind: "member-ai",
      name: "李四",
      isMe: false,
    });
    expect(assigneeView({ type: "group-ai" }, members, ZHANGSAN)).toEqual({ kind: "group-ai" });
    expect(
      assigneeView({ type: "member", memberId: "member-gone" as LanGroupMemberId }, members, LISI),
    ).toEqual({ kind: "person", name: null, isMe: false });
    expect(waitTitles(board02[3]!, byId)).toEqual(["补导出测试"]);
    expect(waitTitles(board02[0]!, byId)).toEqual([]);
    expect(firstLine(board02[0]!.details)).toBe("订单号、金额、下单时间");
    expect(firstLine("  \n ")).toBeNull();
  });

  it("offers the reviewer pass and return only once the work waits for review", () => {
    expect(myTaskAction(board02[3]!, LISI, indexTasks(board02))).toBeNull();
    expect(pendingWaitTitles(board02[3]!, indexTasks(board02))).toEqual(["补导出测试"]);
    const byId = indexTasks(board03);
    expect(myTaskAction(board03[3]!, LISI, byId)).toBe("review");
    expect(myTaskAction(board03[3]!, ZHANGSAN, byId)).toBeNull();
    // Delivered, it is the reviewer's turn, not the doer's.
    expect(myTaskAction(board03[3]!, XIAOWANG, byId)).toBeNull();
    expect(myTaskAction(board03[2]!, XIAOWANG, byId)).toBe("review");
  });

  it("opens a sub-requirement's whole review once all its tasks are delivered", () => {
    const SUB = "req-excel-export" as LanGroupRequirementId;
    const sub = requirement({
      id: SUB,
      parentId: REQ,
      title: "导出功能",
      reviewer: { type: "member", memberId: LISI },
    });
    const code = task({
      id: "task-code" as LanGroupTaskId,
      title: "Code",
      requirementId: SUB,
      assignee: { type: "group-ai" },
      review: { mode: "with-parent" },
      column: "review",
    });
    const notes = task({
      id: "task-notes" as LanGroupTaskId,
      title: "Notes",
      requirementId: SUB,
      assignee: { type: "member", memberId: XIAOWANG },
      review: { mode: "with-parent" },
      column: "todo",
    });
    let byId = indexTasks([code, notes], [sub]);
    expect(myTaskAction(code, LISI, byId)).toBeNull();
    expect(nextStep(code, byId, ZHANGSAN)).toEqual({ kind: "review", reviewer: LISI });
    expect(sharedRequirement([code, notes], byId)).toBe("导出支持 Excel · 导出功能");
    const delivered = { ...notes, column: "review" as const };
    byId = indexTasks([code, delivered], [sub]);
    expect(myTaskAction(code, LISI, byId)).toBe("review");
    expect(myTaskAction(delivered, LISI, byId)).toBe("review");
  });

  it("lets a review's requester or the owner settle it for its AI or a reviewer who left", () => {
    const aiReview: LanGroupTask = {
      ...board03[3]!,
      review: { mode: "reviewer", reviewer: { type: "group-ai" } },
      requestedBy: XIAOWANG,
    };
    const board = board03.map((entry) => (entry.id === T4 ? aiReview : entry));
    const byId = indexTasks(board);
    expect(settlesReviewInStead(aiReview, XIAOWANG, ZHANGSAN, byId, members)).toBe(true);
    expect(settlesReviewInStead(aiReview, ZHANGSAN, ZHANGSAN, byId, members)).toBe(true);
    expect(settlesReviewInStead(aiReview, LISI, ZHANGSAN, byId, members)).toBe(false);
    const lisiReview = board03[3]!;
    expect(settlesReviewInStead(lisiReview, ZHANGSAN, ZHANGSAN, indexTasks(board03), members)).toBe(
      false,
    );
    const withoutLisi = members.filter((member) => member.id !== LISI);
    expect(
      settlesReviewInStead(lisiReview, ZHANGSAN, ZHANGSAN, indexTasks(board03), withoutLisi),
    ).toBe(true);
    expect(nextStep(aiReview, byId, ZHANGSAN)).toEqual({ kind: "ai-review" });
    expect(nextStep(board[2]!, byId, ZHANGSAN)).toEqual({ kind: "review", reviewer: XIAOWANG });
    // Its AI ended the round without a verdict: its requester settles it.
    const undecided = {
      ...aiReview,
      reviewProgress: { ...failedRound(0), stage: "awaiting-review" as const },
    };
    const undecidedBoard = board03.map((entry) => (entry.id === T4 ? undecided : entry));
    expect(nextStep(undecided, indexTasks(undecidedBoard), ZHANGSAN)).toEqual({
      kind: "review",
      reviewer: XIAOWANG,
    });
    const failedReview = { ...aiReview, reviewProgress: failedRound(0) };
    const failedBoard = board03.map((entry) => (entry.id === T4 ? failedReview : entry));
    expect(nextStep(failedReview, indexTasks(failedBoard), ZHANGSAN)).toEqual({ kind: "failed" });
  });

  it("waits for its review once a person delivered work someone accepts", () => {
    const delivered = task({
      id: "task-notes" as LanGroupTaskId,
      title: "写发布说明",
      assignee: { type: "member", memberId: XIAOWANG },
      review: LISI_REVIEWS,
      column: "review",
    });
    const byId = indexTasks([delivered]);
    expect(myTaskAction(delivered, XIAOWANG, byId)).toBeNull();
    expect(myTaskAction(delivered, LISI, byId)).toBe("review");
    expect(nextStep(delivered, byId, ZHANGSAN)).toEqual({ kind: "review", reviewer: LISI });
  });

  it("lets a person complete their own task once its waits are done", () => {
    const own = task({
      id: "task-own" as LanGroupTaskId,
      title: "核对样本",
      assignee: { type: "member", memberId: XIAOWANG },
      waitsOn: [T3],
      column: "todo",
    });
    expect(myTaskAction(own, XIAOWANG, indexTasks([...board02, own]))).toBeNull();
    const after = board02.map((entry) =>
      entry.id === T3 ? { ...entry, column: "done" as const } : entry,
    );
    expect(myTaskAction(own, XIAOWANG, indexTasks([...after, own]))).toBe("complete");
    expect(myTaskAction(own, LISI, indexTasks([...after, own]))).toBeNull();
    expect(myTaskAction(board02[2]!, LISI, indexTasks(board02))).toBeNull();
    expect(myTaskAction(board02[0]!, XIAOWANG, indexTasks(board02))).toBeNull();
  });

  it("loads screenshots only where the group's files are reachable", () => {
    expect(attachmentUrl("att 1", true)).toBe("/lan-group/v1/attachments/att%201");
    expect(attachmentUrl("att-1", false)).toBeNull();
  });

  it("reads a pull request's number from its link", () => {
    expect(pullRequestNumber("https://github.com/acme/app/pull/42")).toBe("#42");
    expect(pullRequestNumber("https://gitlab.example/acme/app/-/merge_requests/7")).toBe("#7");
    expect(pullRequestNumber("https://example.invalid/branches")).toBeNull();
  });

  const failedRound = (round: number): LanGroupTaskProgress => ({
    round,
    stage: "failed",
    prUrl: null,
    prTitle: null,
    checks: "none",
    branch: null,
    summary: "The tests would not compile.",
    screenshots: [],
    updatedAt: "2026-12-04T02:00:00.000Z",
  });

  it("says who acts next on each task", () => {
    const byId = indexTasks(board02);
    expect(nextStep(board02[0]!, byId, ZHANGSAN)).toEqual({ kind: "done" });
    expect(nextStep(board02[2]!, byId, ZHANGSAN)).toEqual({ kind: "ai" });
    expect(nextStep(board02[3]!, byId, ZHANGSAN)).toEqual({
      kind: "waits",
      titles: ["补导出测试"],
    });
    const waitingApproval = {
      ...board02[2]!,
      progress: { ...failedRound(0), stage: "waiting-approval" as const },
    };
    expect(nextStep(waitingApproval, byId, ZHANGSAN)).toEqual({
      kind: "approve",
      approver: LISI,
    });
    const groupAiApproval = { ...waitingApproval, assignee: { type: "group-ai" as const } };
    expect(nextStep(groupAiApproval, byId, ZHANGSAN)).toEqual({
      kind: "approve",
      approver: ZHANGSAN,
    });
    const atReview = board02.map((entry) =>
      entry.id === T3 || entry.id === T4 ? delivered(entry) : entry,
    );
    expect(nextStep(atReview[2]!, indexTasks(atReview), ZHANGSAN)).toEqual({
      kind: "review",
      reviewer: XIAOWANG,
    });
    expect(nextStep(atReview[3]!, indexTasks(atReview), ZHANGSAN)).toEqual({
      kind: "review",
      reviewer: LISI,
    });
    const failed = { ...board02[2]!, column: "todo" as const, progress: failedRound(0) };
    expect(nextStep(failed, byId, ZHANGSAN)).toEqual({ kind: "failed" });
    // A report of an earlier round says nothing about this one.
    expect(nextStep({ ...failed, round: 1 }, byId, ZHANGSAN)).toEqual({ kind: "ai" });
    const mine = task({
      id: "task-mine" as LanGroupTaskId,
      title: "Mine",
      assignee: { type: "member", memberId: XIAOWANG },
      column: "todo",
    });
    expect(nextStep(mine, byId, ZHANGSAN)).toEqual({ kind: "person", memberId: XIAOWANG });
    expect(nextStep({ ...failed, archivedAt: "2026-12-04T03:00:00.000Z" }, byId, ZHANGSAN)).toEqual(
      { kind: "removed" },
    );
  });

  it("offers retry and remove only to whoever may, on a failed round", () => {
    const failed = { ...board02[2]!, column: "todo" as const, progress: failedRound(0) };
    const byId = indexTasks(board02.map((entry) => (entry.id === T3 ? failed : entry)));
    // 李四 runs the AI, 张三 asked for it and owns the group; 小王 neither.
    expect(canRetry(failed, LISI, ZHANGSAN)).toBe(true);
    expect(canRetry(failed, ZHANGSAN, ZHANGSAN)).toBe(true);
    expect(canRetry(failed, XIAOWANG, ZHANGSAN)).toBe(false);
    expect(canRetry(board02[2]!, LISI, ZHANGSAN)).toBe(false);
    // The release waits on it, so it stays.
    expect(canRemove(failed, ZHANGSAN, ZHANGSAN, byId)).toBe(false);
    const alone = indexTasks([failed]);
    expect(canRemove(failed, ZHANGSAN, ZHANGSAN, alone)).toBe(true);
    expect(canRemove(failed, LISI, ZHANGSAN, alone)).toBe(false);
    // A declined round too, for the same people.
    const declined = { ...failed, progress: { ...failedRound(0), stage: "declined" as const } };
    expect(canRetry(declined, LISI, ZHANGSAN)).toBe(true);
    expect(canRetry(declined, XIAOWANG, ZHANGSAN)).toBe(false);
    expect(canRemove(declined, ZHANGSAN, ZHANGSAN, indexTasks([declined]))).toBe(true);
    expect(canRemove(declined, LISI, ZHANGSAN, indexTasks([declined]))).toBe(false);
  });

  it("lets the requester or the owner change a task until it starts, and says what waits on it", () => {
    const failed = { ...board02[2]!, column: "todo" as const, progress: failedRound(0) };
    const review = board02.find((entry) => entry.id === T4)!;
    // 张三 asked for it; it is not a review task any more, just the release.
    // 张三 asked for these tasks and owns the group; 小王 neither.
    expect(taskChangeAccess(review, ZHANGSAN, ZHANGSAN)).toBe("any");
    expect(taskChangeAccess({ ...review, requestedBy: XIAOWANG }, XIAOWANG, ZHANGSAN)).toBe("any");
    expect(taskChangeAccess(review, XIAOWANG, ZHANGSAN)).toBeNull();
    // At work, or off the board: no more changes. Failed: all but who it is for.
    expect(taskChangeAccess(board02[2]!, ZHANGSAN, ZHANGSAN)).toBeNull();
    expect(taskChangeAccess(failed, ZHANGSAN, ZHANGSAN)).toBe("content");
    // Its AI took the round but has not started (no project yet, say): no more changes either.
    const offered = { ...failedRound(0), stage: "offered" as const, summary: null };
    const taken = { ...failed, progress: { ...offered, accepted: true } };
    expect(taskChangeAccess(taken, ZHANGSAN, ZHANGSAN)).toBeNull();
    expect(taskChangeAccess({ ...taken, round: 1 }, ZHANGSAN, ZHANGSAN)).toBe("any");
    expect(
      taskChangeAccess(
        { ...failed, progress: { ...offered, accepted: false } },
        ZHANGSAN,
        ZHANGSAN,
      ),
    ).toBe("any");
    expect(
      taskChangeAccess({ ...review, archivedAt: "2026-12-04T03:00:00.000Z" }, ZHANGSAN, ZHANGSAN),
    ).toBeNull();
    const byId = indexTasks(board02);
    expect(waitingTitles(failed, byId)).toEqual([review.title]);
    expect(waitingTitles(review, byId)).toEqual([]);
  });

  it("lists who a task can go to, and which AIs my own task can go to", () => {
    const withAi = members.map((member) =>
      member.id === LISI ? { ...member, ai: { status: "idle" as const } } : member,
    );
    expect(assigneeChoices(withAi)).toEqual([
      { type: "group-ai" },
      { type: "member-ai", memberId: LISI },
      { type: "member", memberId: ZHANGSAN },
      { type: "member", memberId: LISI },
      { type: "member", memberId: XIAOWANG },
    ]);
    const forLisi = task({
      id: "task-lisi" as LanGroupTaskId,
      title: "Check the totals",
      assignee: { type: "member", memberId: LISI },
      column: "todo",
    });
    expect(canHandToAi(forLisi, LISI)).toBe(true);
    expect(canHandToAi(forLisi, XIAOWANG)).toBe(false);
    expect(canHandToAi({ ...forLisi, column: "done" }, LISI)).toBe(false);
    expect(canHandToAi({ ...forLisi, archivedAt: "2026-12-04T03:00:00.000Z" }, LISI)).toBe(false);
    const allAi = withAi.map((member) =>
      member.id === XIAOWANG ? { ...member, ai: { status: "idle" as const } } : member,
    );
    expect(aiChoices(allAi, XIAOWANG)).toEqual([
      { type: "member-ai", memberId: XIAOWANG },
      { type: "group-ai" },
      { type: "member-ai", memberId: LISI },
    ]);
    // Without an AI of my own, the group AI and the others' AIs are left.
    expect(aiChoices(withAi, XIAOWANG)).toEqual([
      { type: "group-ai" },
      { type: "member-ai", memberId: LISI },
    ]);

    const handed: LanGroupTask = {
      ...forLisi,
      assignee: { type: "member-ai", memberId: XIAOWANG },
      handedOnBy: LISI,
    };
    const progress = (stage: LanGroupJobStage, accepted: boolean) => ({
      round: 0,
      stage,
      prUrl: null,
      prTitle: null,
      checks: "none" as const,
      branch: null,
      summary: null,
      screenshots: [],
      accepted,
      updatedAt: "2026-12-04T02:00:00.000Z",
    });
    expect(canTakeBack(handed, LISI)).toBe(true);
    expect(canTakeBack(handed, XIAOWANG)).toBe(false);
    expect(canTakeBack({ ...handed, progress: progress("offered", false) }, LISI)).toBe(true);
    expect(canTakeBack({ ...handed, progress: progress("declined", false) }, LISI)).toBe(true);
    // Once the AI took the round it is its work; a failed round is retried or removed.
    expect(canTakeBack({ ...handed, progress: progress("offered", true) }, LISI)).toBe(false);
    expect(canTakeBack({ ...handed, progress: progress("failed", true) }, LISI)).toBe(false);
    expect(canTakeBack({ ...handed, column: "doing" }, LISI)).toBe(false);
  });

  it("collects what waits for me and the newest tasks", () => {
    const atReview = board02.map((entry) =>
      entry.id === T3 || entry.id === T4 ? delivered(entry) : entry,
    );
    const mine = task({
      id: "task-mine" as LanGroupTaskId,
      title: "Sign off the format",
      assignee: { type: "member", memberId: LISI },
      column: "todo",
      updatedAt: "2026-12-04T03:00:00.000Z",
    });
    const snapshot = {
      group: {
        id: "group-export" as LanGroupId,
        name: "导出改造小组",
        ownerMemberId: ZHANGSAN,
        createdAt: "2026-12-04T01:00:00.000Z",
        groupAi: { projectLabel: null, directCommanders: [] },
      },
      me: LISI,
      members,
      messages: [],
      requirements,
      tasks: [...atReview, mine],
      drafts: [
        {
          id: "draft-1" as LanGroupDraftId,
          title: "CSV samples",
          requestedBy: LISI,
          sourceMessageId: null,
          source: { discussion: null, docs: [] },
          subRequirements: [],
          tasks: [],
          status: "pending",
          confirmedBy: null,
          confirmedAt: null,
          createdAt: "2026-12-04T01:00:00.000Z",
        },
      ],
      lastSeq: 1,
      readSeq: 1,
      inviteUrl: null,
    } satisfies LanGroupSnapshot;
    const request = {
      job: { id: "task-tests#0", groupId: "group-export", taskId: T3, round: 0 },
      status: "pending",
      threadId: null,
      decidedAt: null,
    } as unknown as LanGroupAiRequest;
    const elsewhere = {
      ...request,
      job: { ...request.job, groupId: "group-other" },
    } as unknown as LanGroupAiRequest;
    expect(todoItems(snapshot, [request, elsewhere])).toEqual([
      { kind: "approve", taskId: T3, title: "补导出测试" },
      { kind: "review", taskId: T4, title: "上线 Excel 导出" },
      { kind: "task", taskId: mine.id, title: "Sign off the format" },
    ]);
    // Only the owner confirms drafts.
    expect(todoItems({ ...snapshot, me: ZHANGSAN }, [])).toEqual([
      { kind: "draft", draftId: "draft-1", title: "CSV samples" },
    ]);
    expect(recentTasks(snapshot.tasks, 2).map((entry) => entry.id)).toEqual([mine.id, T1]);
  });

  it("lists AI requests and task changes I am asked to settle", () => {
    const pendingRequest = (requestId: string, deciders: ReadonlyArray<LanGroupMemberId>) =>
      ({
        jobId: "task-export#0",
        taskId: T2,
        requestId,
        kind: "approval",
        title: "Run a command",
        status: "pending",
        deciders,
      }) as unknown as LanGroupJobRequest;
    const proposal = (id: string, status: string) =>
      ({
        id,
        taskId: T3,
        status,
        deciders: [ZHANGSAN],
        before: { title: "补导出测试" },
      }) as unknown as LanGroupTaskChangeProposal;
    const snapshot = {
      group: {
        id: "group-export" as LanGroupId,
        name: "导出改造小组",
        ownerMemberId: ZHANGSAN,
        createdAt: "2026-12-04T01:00:00.000Z",
        groupAi: { projectLabel: null, directCommanders: [] },
      },
      me: ZHANGSAN,
      members,
      messages: [],
      requirements,
      tasks: board02,
      drafts: [],
      jobRequests: [
        pendingRequest("req-1", [ZHANGSAN, LISI]),
        pendingRequest("req-2", [LISI]),
        { ...pendingRequest("req-3", [ZHANGSAN]), status: "approved" },
      ],
      taskChanges: [proposal("change-1", "pending"), proposal("change-2", "declined")],
      lastSeq: 1,
      readSeq: 1,
      inviteUrl: null,
    } satisfies LanGroupSnapshot;
    expect(todoItems(snapshot, [])).toEqual([
      {
        kind: "request",
        taskId: T2,
        jobId: "task-export#0",
        requestId: "req-1",
        title: board02[1]!.title,
      },
      { kind: "change", taskId: T3, proposalId: "change-1", title: "补导出测试" },
    ]);
  });

  it("says where a task waits for me, once per round", () => {
    const waiting = {
      ...board02[2]!,
      column: "todo" as const,
      progress: { ...failedRound(0), stage: "waiting-approval" as const, summary: null },
    };
    const atReview = delivered(board02[3]!);
    const snapshot = {
      group: {
        id: "group-export" as LanGroupId,
        name: "导出改造小组",
        ownerMemberId: ZHANGSAN,
        createdAt: "2026-12-04T01:00:00.000Z",
        groupAi: { projectLabel: null, directCommanders: [] },
      },
      me: LISI,
      members,
      messages: [],
      requirements,
      tasks: [board02[0]!, board02[1]!, waiting, atReview],
      drafts: [],
      lastSeq: 1,
      readSeq: 1,
      inviteUrl: null,
    } satisfies LanGroupSnapshot;
    // 李四 runs the AI that waits, and reviews the release.
    expect(myTurns(snapshot).map((turn) => [turn.kind, turn.task.id])).toEqual([
      ["approve", T3],
      ["review", T4],
    ]);
    expect(myTurns({ ...snapshot, me: XIAOWANG })).toEqual([]);
    // Taken already and only waiting for a project: nothing for me to accept.
    const taken = { ...waiting, progress: { ...waiting.progress, accepted: true } };
    expect(myTurns({ ...snapshot, tasks: [taken] })).toEqual([]);
    const next = myTurns({
      ...snapshot,
      tasks: [{ ...waiting, round: 1, progress: { ...waiting.progress, round: 1 } }],
    });
    expect(next[0]?.key).not.toBe(myTurns(snapshot)[0]?.key);
  });
});
