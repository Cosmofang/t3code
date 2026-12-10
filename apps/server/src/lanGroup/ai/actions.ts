import {
  LanGroupAiAction,
  LanGroupAiActionId,
  type LanGroupAiOperation,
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
import { LanGroupBoard } from "../ports/LanGroupBoard.ts";
import { LanGroupBus } from "../ports/LanGroupBus.ts";
import { LanGroupUplink } from "../ports/LanGroupUplink.ts";
import { ensureLanGroupAiSchema } from "./aiSchema.ts";
import {
  changedItems,
  inverseOf,
  itemsOf,
  mayRun,
  needsConfirmation,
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

  const save = Effect.fn("LanGroupAiActions.save")(function* (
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
    yield* bus.publish(groupId, { type: "ai-action.upserted", action });
    return action;
  });

  /**
   * Runs operations one by one as the member, stopping at the first the board refuses. Each
   * request id comes from the card, so a repeated click finds the first result.
   */
  const run = Effect.fn("LanGroupAiActions.run")(function* (
    groupId: LanGroupId,
    memberId: LanGroupMemberId,
    requestPrefix: string,
    operations: ReadonlyArray<LanGroupAiOperation>,
  ) {
    const undo: Array<LanGroupAiOperation> = [];
    let undoable = true;
    let ran = 0;
    let failure: LanGroupError | null = null;
    for (const [at, operation] of operations.entries()) {
      const before = yield* boardIndex(groupId);
      const done = yield* uplink
        .sendAs(groupId, memberId, `${requestPrefix}:${at}`, operation)
        .pipe(Effect.result);
      if (done._tag === "Failure") {
        failure = done.failure;
        break;
      }
      ran += 1;
      const inverse = inverseOf(operation, before, done.success);
      if (inverse === null) undoable = false;
      else undo.unshift(...inverse);
    }
    return { ran, failure, undo: undoable ? undo : null };
  });

  /** Runs one of a card's options as `memberId` and writes down how it went. */
  const applyOption = Effect.fn("LanGroupAiActions.applyOption")(function* (
    groupId: LanGroupId,
    action: LanGroupAiAction,
    option: number,
    memberId: LanGroupMemberId,
  ) {
    const operations = action.options[option]?.operations ?? [];
    const outcome = yield* run(groupId, memberId, `ai-action:${action.id}:${option}`, operations);
    const at = yield* now;
    if (outcome.ran === 0) {
      return {
        action: yield* save(groupId, {
          ...action,
          status: "failed",
          problem: outcome.failure?.message ?? null,
          updatedAt: at,
        }),
        failure: outcome.failure,
      };
    }
    const after = yield* boardIndex(groupId);
    // Stamped as they are now, so an undo can tell whether someone changed them since; named as
    // they were, so the card says what was renamed.
    const named = new Map(action.items.map((item) => [targetKey(item.target), item.title]));
    const items = itemsOf([...operations, ...(outcome.undo ?? [])], after).map((item) => ({
      ...item,
      title: named.get(targetKey(item.target)) ?? item.title,
    }));
    return {
      action: yield* save(groupId, {
        ...action,
        status: "applied",
        applied: { option, by: memberId, at, ran: outcome.ran, undo: outcome.undo },
        items,
        problem: outcome.failure?.message ?? null,
        updatedAt: at,
      }),
      failure: null,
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
    const moved = changedItems(action.items, yield* boardIndex(groupId));
    if (moved.length > 0) {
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
    const outcome = yield* run(groupId, memberId, `ai-action:${action.id}:undo`, applied.undo);
    yield* save(groupId, {
      ...action,
      status: outcome.failure === null ? "undone" : "applied",
      problem: outcome.failure?.message ?? action.problem,
      updatedAt: yield* now,
    });
    if (outcome.failure !== null) return yield* outcome.failure;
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
