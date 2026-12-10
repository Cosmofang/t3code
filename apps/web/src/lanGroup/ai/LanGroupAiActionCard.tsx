import type {
  LanGroupAiAction,
  LanGroupAiActionId,
  LanGroupAssignee,
  LanGroupCommand,
  LanGroupId,
  LanGroupSnapshot,
  LanGroupTaskReview,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { Undo2Icon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { sendLanGroupCommand } from "../client/hooks";
import { type ActionLine, actionLines, assigneeName, memberName } from "./cards.logic";

/**
 * What the group AI changed on the board for someone, or asks to change: a receipt with undo, a
 * list to confirm, a choice between two meanings, or a proposal for someone who may make it.
 */
export function LanGroupAiActionCard({
  groupId,
  actionId,
  snapshot,
}: {
  readonly groupId: LanGroupId;
  readonly actionId: LanGroupAiActionId;
  readonly snapshot: LanGroupSnapshot;
}) {
  const gt = useGT();
  const [sending, setSending] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const action = snapshot.aiActions?.find((entry) => entry.id === actionId);
  if (action === undefined) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>This card is no longer available.</T>
      </p>
    );
  }
  const nameOf = (memberId: LanGroupAiAction["requestedBy"]) =>
    memberName(snapshot.members, memberId) ?? gt("A former member");
  const whoLabel = (who: LanGroupAssignee) => {
    const named = assigneeName(who, snapshot.members);
    if (named.kind === "group-ai") return gt("Group AI");
    const name = named.name ?? gt("A former member");
    return named.kind === "member-ai" ? gt("{name}'s AI", { name }) : name;
  };
  const reviewLabel = (review: LanGroupTaskReview) =>
    review.mode === "none"
      ? gt("no review")
      : review.mode === "with-parent"
        ? gt("reviewed with its requirement")
        : whoLabel(review.reviewer);
  const describe = (line: ActionLine) => {
    switch (line.kind) {
      case "rename":
        return gt("「{title}」 renamed to 「{to}」", line);
      case "details":
        return gt("「{title}」: details changed", line);
      case "criteria":
        return gt("「{title}」: what it must meet changed", line);
      case "assignee":
        return gt("「{title}」 now goes to {who}", { title: line.title, who: whoLabel(line.who) });
      case "reviewer":
        return gt("「{title}」 is now reviewed by {who}", {
          title: line.title,
          who: whoLabel(line.who),
        });
      case "review":
        return gt("「{title}」: review set to {review}", {
          title: line.title,
          review: reviewLabel(line.review),
        });
      case "move":
        return line.to === null
          ? gt("「{title}」 moved out to stand alone", line)
          : gt("「{title}」 moved under 「{to}」", { title: line.title, to: line.to });
      case "reorder":
        return gt("「{title}」 moved in the list", line);
      case "waits":
        return line.on.length === 0
          ? gt("「{title}」 no longer waits for anything", line)
          : gt("「{title}」 now waits for {on}", {
              title: line.title,
              on: line.on.map((title) => `「${title}」`).join(""),
            });
      case "archive":
        return gt("「{title}」 archived", line);
      case "restore":
        return gt("「{title}」 restored", line);
      case "retry":
        return gt("「{title}」 tried again", line);
      case "create-task":
        return gt("Task 「{title}」 added", line);
      case "create-requirement":
        return gt("Requirement 「{title}」 added", line);
      case "doc-add":
        return gt("「{doc}」 linked to 「{title}」", line);
      case "doc-remove":
        return gt("A document removed from 「{title}」", line);
      case "changed":
        return gt("「{title}」 changed", line);
    }
  };
  const send = async (command: LanGroupCommand) => {
    setSending(true);
    setFailure(null);
    try {
      await sendLanGroupCommand(groupId, command);
      setWarning(null);
    } catch (error) {
      const message = error instanceof Error ? error.message : gt("Something went wrong.");
      // An undo over someone else's later change asks once more before it goes ahead.
      if (command.type === "ai-action.undo" && command.force !== true) setWarning(message);
      else setFailure(message);
    } finally {
      setSending(false);
    }
  };
  const me = snapshot.me;
  const deciding = action.status === "pending" && action.deciders.includes(me);
  const shownOption = action.applied?.option ?? 0;
  const lines = (option: number) => (
    <ul className="flex flex-col gap-0.5 text-sm text-foreground">
      {actionLines(action, option, snapshot).map((line) => {
        const text = describe(line);
        return <li key={text}>{text}</li>;
      })}
    </ul>
  );
  const status =
    action.status === "undone"
      ? gt("Undone")
      : action.status === "cancelled"
        ? gt("Dropped; nothing was changed")
        : action.status === "stale"
          ? gt("Not done: it changed since")
          : action.status === "failed"
            ? gt("Not done")
            : null;
  const canUndo =
    action.status === "applied" && action.applied?.by === me && action.applied.undo !== null;
  const cancel = () => void send({ type: "ai-action.cancel", actionId: action.id });
  const apply = (option: number) =>
    void send({ type: "ai-action.apply", actionId: action.id, option });

  return (
    <div className="flex w-full max-w-xl min-w-0 flex-col gap-2 rounded-xl border border-border/60 bg-card px-3.5 py-2.5">
      {action.status === "pending" ? (
        <p className="text-xs font-medium text-muted-foreground">
          {action.kind === "choose"
            ? gt("Which order do you mean?")
            : action.kind === "proposal"
              ? gt("{name} asked for this; {deciders} can agree to it", {
                  name: nameOf(action.requestedBy),
                  deciders: action.deciders.map(nameOf).join(", "),
                })
              : gt("Do this? Nothing changes until it is confirmed.")}
        </p>
      ) : null}
      {action.kind === "choose" && action.status === "pending" ? null : lines(shownOption)}
      {status === null ? null : <p className="text-xs text-muted-foreground">{status}</p>}
      {action.problem === null ? null : (
        <p className="text-xs text-warning-foreground">{action.problem}</p>
      )}
      {failure === null ? null : <p className="text-xs text-destructive-foreground">{failure}</p>}
      {deciding ? (
        <div className="flex flex-wrap items-center gap-2">
          {action.kind === "choose" ? (
            <>
              <Button size="sm" variant="outline" disabled={sending} onClick={() => apply(0)}>
                <T>Display order</T>
              </Button>
              <Button size="sm" variant="outline" disabled={sending} onClick={() => apply(1)}>
                <T>What waits for what</T>
              </Button>
            </>
          ) : (
            <Button size="sm" disabled={sending} onClick={() => apply(0)}>
              {action.kind === "proposal" ? <T>Agree</T> : <T>Confirm</T>}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={sending} onClick={cancel}>
            {action.kind === "proposal" ? <T>Decline</T> : <T>Not needed</T>}
          </Button>
        </div>
      ) : null}
      {canUndo ? (
        <div className="flex flex-wrap items-center gap-2">
          {warning === null ? (
            <Button
              size="xs"
              variant="outline"
              disabled={sending}
              onClick={() => void send({ type: "ai-action.undo", actionId: action.id })}
            >
              <Undo2Icon aria-hidden />
              <T>Undo</T>
            </Button>
          ) : (
            <>
              <span className="text-xs text-warning-foreground">{warning}</span>
              <Button
                size="xs"
                variant="outline"
                disabled={sending}
                onClick={() =>
                  void send({ type: "ai-action.undo", actionId: action.id, force: true })
                }
              >
                <T>Undo anyway</T>
              </Button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
