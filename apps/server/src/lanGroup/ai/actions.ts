import {
  LanGroupAiAction,
  LanGroupAiActionId,
  LanGroupAiOperation,
  lanGroupBoardIndex,
  type LanGroupCommandResult,
  LanGroupError,
  type LanGroupId,
  type LanGroupMemberId,
  type LanGroupMessageId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { type LanGroupAiActionCommand, LanGroupAiActions } from "../ports/LanGroupAi.ts";
import { BoardCommandReceipt, LanGroupBoard } from "../ports/LanGroupBoard.ts";
import { LanGroupBus } from "../ports/LanGroupBus.ts";
import { LanGroupUplink } from "../ports/LanGroupUplink.ts";
import { ensureLanGroupAiSchema } from "./aiSchema.ts";
import {
  changedItems,
  inverseOf,
  itemsOf,
  mayRun,
  needsConfirmation,
  operationTarget,
  targetKey,
} from "./operations.ts";

const ActionJson = Schema.fromJsonString(LanGroupAiAction);
const readAction = Schema.decodeEffect(ActionJson);
const writeAction = Schema.encodeEffect(ActionJson);

/** Settled cards the snapshot still shows, newest first, besides every pending one. */
const SETTLED_SHOWN = 50;

const isLanGroupError = Schema.is(LanGroupError);
const unavailable = (cause: unknown) =>
  isLanGroupError(cause)
    ? cause
    : new LanGroupError({
        message: "The group AI's changes could not be read.",
        code: "unavailable",
      });
const refuse = (code: "conflict" | "forbidden" | "not-found" | "invalid", message: string) =>
  new LanGroupError({ message, code });

/** What the group AI asked to do with the board in one answer. */
export interface LanGroupAiRequest {
  readonly operations: ReadonlyArray<LanGroupAiOperation>;
  /** "调顺序" without saying which: display order, or what waits on what. */
  readonly orderQuestion: {
    readonly displayOrder: ReadonlyArray<LanGroupAiOperation>;
    readonly waitsOn: ReadonlyArray<LanGroupAiOperation>;
  } | null;
}

const titles = (items: ReadonlyArray<{ readonly title: string }>) =>
  items.map((item) => `"${item.title}"`).join(", ");

/**
 * The group AI's board changes for one request, made as the member who asked or who clicks the
 * card: every operation goes through dispatch as them, so the board's permissions are theirs.
 * Who may act comes only from who sent the request or clicked; nothing written in chat, tasks or
 * documents counts as anyone's approval.
 */
export const makeAiActions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* ensureLanGroupAiSchema.pipe(Effect.orDie);
  const bus = yield* LanGroupBus;
  const board = yield* LanGroupBoard;
  const uplink = yield* LanGroupUplink;
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const boardIndex = Effect.fn("LanGroupAiActions.boardIndex")(function* (groupId: LanGroupId) {
    const { requirements, tasks } = yield* board.snapshot(groupId);
    return lanGroupBoardIndex({ requirements, tasks });
  });

  const get = Effect.fn("LanGroupAiActions.get")(function* (groupId: LanGroupId, id: string) {
    const rows = yield* sql<{ readonly action: string }>`
      SELECT action FROM lan_group_ai_actions WHERE group_id = ${groupId} AND action_id = ${id}
    `;
    if (rows[0] === undefined) return yield* refuse("not-found", "This card is no longer here.");
    return yield* readAction(rows[0].action).pipe(Effect.orDie);
  });

  const persist = Effect.fn("LanGroupAiActions.persist")(function* (
    groupId: LanGroupId,
    action: LanGroupAiAction,
  ) {
    yield* sql`
      INSERT INTO lan_group_ai_actions (group_id, action_id, action, status, updated_at)
      VALUES (${groupId}, ${action.id}, ${yield* writeAction(action).pipe(Effect.orDie)},
        ${action.status}, ${action.updatedAt})
      ON CONFLICT (group_id, action_id) DO UPDATE SET
        action = excluded.action, status = excluded.status, updated_at = excluded.updated_at
    `;
    return action;
  });
  const save = Effect.fn("LanGroupAiActions.save")(function* (
    groupId: LanGroupId,
    action: LanGroupAiAction,
  ) {
    yield* persist(groupId, action);
    yield* bus.publish(groupId, { type: "ai-action.upserted", action });
    return action;
  });

  /** Runs one of a card's options as `memberId` and writes down how it went. */
  const applyOption = Effect.fn("LanGroupAiActions.applyOption")(function* (
    groupId: LanGroupId,
    action: LanGroupAiAction,
    option: number,
    memberId: LanGroupMemberId,
  ) {
    const operations = action.options[option]?.operations ?? [];
    if (
      !operations.every(Schema.is(LanGroupAiOperation)) ||
      (action.kind === "choose" &&
        (action.options.length !== 2 ||
          !action.options.every(
            (choice, index) =>
              choice.operations.length > 0 &&
              choice.choice === (index === 0 ? "display-order" : "waits-on") &&
              choice.operations.every((op) =>
                index === 0
                  ? op.type === "requirement.reorder" || op.type === "task.reorder"
                  : op.type === "task.setWaitsOn",
              ),
          )))
    ) {
      return yield* refuse("invalid", "Ask the group AI for a new card.");
    }
    let current = action;
    let failure: LanGroupError | null = null;
    for (let step = current.applied?.ran ?? 0; step < operations.length; step++) {
      const operation = operations[step]!;
      const requestId = `ai-action:${action.id}:${option}:${step}`;
      const at = yield* now;
      const done = yield* uplink.sendAs(groupId, memberId, requestId, operation).pipe(
        Effect.provideService(BoardCommandReceipt, {
          requestId,
          record: Effect.fn("LanGroupAiActions.recordStep")(function* (before, after) {
            const moved = changedItems(current.items, before);
            if (moved.length)
              return yield* refuse(
                "conflict",
                `Changed since this card was made: ${titles(moved)}.`,
              );
            const items = current.items.map((item) => {
              const entity =
                item.target.type === "task"
                  ? after.tasks.get(item.target.taskId)
                  : after.requirements.get(item.target.requirementId);
              return entity ? { ...item, updatedAt: entity.updatedAt } : item;
            });
            const inverse = inverseOf(operation, before, {}, after);
            const undo =
              inverse === null || current.applied?.undo === null
                ? null
                : [...inverse, ...(current.applied?.undo ?? [])];
            current = yield* persist(groupId, {
              ...current,
              items,
              applied: { option, by: memberId, at, ran: step + 1, undo },
              updatedAt: at,
            });
          }),
        }),
        Effect.result,
      );
      if (done._tag === "Failure") {
        failure = done.failure;
        current = yield* get(groupId, action.id);
        break;
      }
    }
    const ran = current.applied?.ran ?? 0;
    const touched = new Set(
      operations.slice(0, ran).flatMap((op) => {
        const target = operationTarget(op);
        return target ? [targetKey(target)] : [];
      }),
    );
    return {
      action: yield* save(groupId, {
        ...current,
        status: ran === 0 ? "failed" : "applied",
        items:
          ran === 0
            ? current.items
            : current.items.filter((item) => touched.has(targetKey(item.target))),
        problem: failure?.message ?? null,
        updatedAt: yield* now,
      }),
      failure: ran === 0 ? failure : null,
    };
  });

  /** Who other than the sender may make every one of these changes, for a proposal card. */
  const decidersFor = Effect.fn("LanGroupAiActions.decidersFor")(function* (
    groupId: LanGroupId,
    sender: LanGroupMemberId,
    operations: ReadonlyArray<LanGroupAiOperation>,
  ) {
    const index = yield* boardIndex(groupId);
    const owner = yield* bus.ownerMemberId(groupId);
    const members = yield* bus.listMembers(groupId);
    return members.flatMap((member) =>
      member.id !== sender &&
      operations.every((operation) =>
        mayRun(operation, { memberId: member.id, isOwner: member.id === owner }, index),
      )
        ? [member.id]
        : [],
    );
  });

  /**
   * The card for what the group AI asked to do in answer to `messageId`: made at once as the
   * sender when it is one plain edit they may make, otherwise waiting for a click. Null when it
   * asked for nothing.
   */
  const fromAnswer = Effect.fn("LanGroupAiActions.fromAnswer")(function* (
    groupId: LanGroupId,
    messageId: LanGroupMessageId,
    sender: LanGroupMemberId,
    request: LanGroupAiRequest,
  ) {
    const at = yield* now;
    const index = yield* boardIndex(groupId);
    const base = {
      id: LanGroupAiActionId.make(`ai-action:${messageId}`),
      requestedBy: sender,
      sourceMessageId: messageId,
      deciders: [sender],
      status: "pending" as const,
      applied: null,
      problem: null,
      createdAt: at,
      updatedAt: at,
    };
    const question = request.orderQuestion;
    if (question !== null && question.displayOrder.length > 0 && question.waitsOn.length > 0) {
      return yield* save(groupId, {
        ...base,
        kind: "choose",
        options: [
          { choice: "display-order", operations: question.displayOrder },
          { choice: "waits-on", operations: question.waitsOn },
        ],
        items: itemsOf([...question.displayOrder, ...question.waitsOn], index),
      });
    }
    const operations = request.operations;
    if (operations.length === 0) return null;
    const card = { ...base, options: [{ choice: "do" as const, operations }] };
    const items = itemsOf(operations, index);
    const owner = yield* bus.ownerMemberId(groupId);
    const senderMay = operations.every((operation) =>
      mayRun(operation, { memberId: sender, isOwner: sender === owner }, index),
    );
    const proposal = Effect.fn("LanGroupAiActions.proposal")(function* () {
      return yield* save(groupId, {
        ...card,
        kind: "proposal",
        items,
        deciders: yield* decidersFor(groupId, sender, operations),
      });
    });
    if (!senderMay) return yield* proposal();
    if (needsConfirmation(operations)) {
      return yield* save(groupId, { ...card, kind: "confirm", items });
    }
    const made = yield* applyOption(
      groupId,
      yield* save(groupId, { ...card, kind: "applied", items }),
      0,
      sender,
    );
    // The board's own rules said no to the sender: someone who may can agree instead.
    if (made.failure?.code === "forbidden") return yield* proposal();
    return made.action;
  });

  const apply = Effect.fn("LanGroupAiActions.apply")(function* (
    groupId: LanGroupId,
    memberId: LanGroupMemberId,
    command: Extract<LanGroupAiActionCommand, { readonly type: "ai-action.apply" }>,
  ) {
    const action = yield* get(groupId, command.actionId);
    if (action.status === "applied" && action.applied?.by === memberId) return {};
    if (action.status !== "pending") return yield* refuse("conflict", "This card was settled.");
    if (!action.deciders.includes(memberId)) {
      return yield* refuse(
        "forbidden",
        action.kind === "proposal"
          ? "Only someone who may make this change can agree to it."
          : "Only the person who asked the group AI can do that.",
      );
    }
    if (action.options[command.option] === undefined) {
      return yield* refuse("invalid", "That card has no such choice.");
    }
    if (
      action.applied &&
      (action.applied.by !== memberId || action.applied.option !== command.option)
    )
      return yield* refuse(
        "conflict",
        "Continue with the person and option that started this card.",
      );
    const moved = changedItems(action.items, yield* boardIndex(groupId));
    if (moved.length > 0 && !action.applied) {
      yield* save(groupId, {
        ...action,
        status: "stale",
        problem: `Changed since the group AI suggested this: ${titles(moved)}. Ask it again.`,
        updatedAt: yield* now,
      });
      return {};
    }
    const made = yield* applyOption(groupId, action, command.option, memberId);
    if (made.failure !== null) return yield* made.failure;
    return {};
  });

  const cancel = Effect.fn("LanGroupAiActions.cancel")(function* (
    groupId: LanGroupId,
    memberId: LanGroupMemberId,
    actionId: LanGroupAiActionId,
  ) {
    const action = yield* get(groupId, actionId);
    if (action.status === "cancelled") return {};
    if (action.status === "pending" && action.applied)
      return yield* refuse("conflict", "Part of this card has already run.");
    if (action.status !== "pending") return yield* refuse("conflict", "This card was settled.");
    if (!action.deciders.includes(memberId) && action.requestedBy !== memberId) {
      return yield* refuse("forbidden", "Only the person who asked the group AI can do that.");
    }
    yield* save(groupId, { ...action, status: "cancelled", updatedAt: yield* now });
    return {};
  });

  const undo = Effect.fn("LanGroupAiActions.undo")(function* (
    groupId: LanGroupId,
    memberId: LanGroupMemberId,
    command: Extract<LanGroupAiActionCommand, { readonly type: "ai-action.undo" }>,
  ) {
    const action = yield* get(groupId, command.actionId);
    if (action.status === "undone") return {};
    const applied = action.applied;
    if (action.status !== "applied" || applied === null) {
      return yield* refuse("conflict", "Nothing was changed, so there is nothing to undo.");
    }
    if (applied.by !== memberId) {
      return yield* refuse("forbidden", "Only the person the change was made for can undo it.");
    }
    if (applied.undo === null) return yield* refuse("conflict", "This change cannot be undone.");
    const moved = changedItems(action.items, yield* boardIndex(groupId));
    if (moved.length > 0 && command.force !== true) {
      return yield* refuse(
        "conflict",
        `Changed by someone since: ${titles(moved)}. Undoing puts back what was there before the group AI's change.`,
      );
    }
    let failure: LanGroupError | null = null;
    for (const [index, operation] of applied.undo.entries()) {
      const done = yield* uplink
        .sendAs(groupId, memberId, `ai-action:${action.id}:undo:${index}`, operation)
        .pipe(Effect.result);
      if (done._tag === "Failure") {
        failure = done.failure;
        break;
      }
    }
    yield* save(groupId, {
      ...action,
      status: failure === null ? "undone" : "applied",
      problem: failure?.message ?? action.problem,
      updatedAt: yield* now,
    });
    if (failure !== null) return yield* failure;
    return {};
  });

  const handleCommand = Effect.fn("LanGroupAiActions.handleCommand")(function* (
    caller: { readonly groupId: LanGroupId; readonly memberId: LanGroupMemberId },
    command: LanGroupAiActionCommand,
  ) {
    switch (command.type) {
      case "ai-action.apply":
        return (yield* apply(caller.groupId, caller.memberId, command)) as LanGroupCommandResult;
      case "ai-action.cancel":
        return yield* cancel(caller.groupId, caller.memberId, command.actionId);
      case "ai-action.undo":
        return yield* undo(caller.groupId, caller.memberId, command);
    }
  }, Effect.mapError(unavailable));

  const list = Effect.fn("LanGroupAiActions.list")(function* (groupId: LanGroupId) {
    const pending = yield* sql<{ readonly action: string }>`
      SELECT action FROM lan_group_ai_actions WHERE group_id = ${groupId} AND status = 'pending'
    `;
    const settled = yield* sql<{ readonly action: string }>`
      SELECT action FROM lan_group_ai_actions
      WHERE group_id = ${groupId} AND status != 'pending'
      ORDER BY updated_at DESC LIMIT ${SETTLED_SHOWN}
    `;
    const actions = yield* Effect.forEach([...pending, ...settled], (row) =>
      readAction(row.action).pipe(Effect.orDie),
    );
    return actions.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, Effect.mapError(unavailable));

  return {
    service: LanGroupAiActions.of({ handleCommand, list }),
    fromAnswer: (
      groupId: LanGroupId,
      messageId: LanGroupMessageId,
      sender: LanGroupMemberId,
      request: LanGroupAiRequest,
    ) => fromAnswer(groupId, messageId, sender, request).pipe(Effect.mapError(unavailable)),
  };
});
