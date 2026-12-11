import type { LanGroupAssignee, LanGroupMember, LanGroupMemberId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { FileTextIcon } from "lucide-react";

import {
  BoardCardFrame,
  BoardCardTaskRow,
  BoardCardTitle,
} from "../../components/board/BoardCardItem";
import { ProgressBar } from "../../components/board/boardMarks";
import {
  type BoardCard,
  cardDocCount,
  type CardRow,
  cardRows,
  type OpenReview,
  rollupMark,
  rollupProgress,
  statusMark,
  type TaskById,
} from "./lanGroupBoard.logic";
import { AssigneeTag, useAssigneeName, useStuckText, useWaitLabel } from "./LanGroupTaskMarks";

/** Most rows a card face lists; the rest are in its detail. */
const MAX_ROWS = 2;

/**
 * A requirement's card, in the personal board's look: title, documents, done/total and the
 * progress bar, the one red line when something is stuck, then the two rows that matter most now.
 * A standalone task gets the same card with one row.
 */
export function LanGroupBoardCard({
  card,
  byId,
  members,
  me,
  selected,
  onOpen,
  onOpenRow,
  reviews,
  onReview,
}: {
  readonly card: BoardCard;
  readonly byId: TaskById;
  readonly members: ReadonlyArray<LanGroupMember>;
  readonly me: LanGroupMemberId;
  readonly selected: boolean;
  readonly reviews: ReadonlyArray<OpenReview> | null;
  readonly onReview: (unit: OpenReview) => void;
  readonly onOpen: () => void;
  readonly onOpenRow: (row: CardRow) => void;
}) {
  const gt = useGT();
  const nameOf = useAssigneeName(members);
  const stuckText = useStuckText(members, byId);
  const waitLabel = useWaitLabel(byId);
  const { rollup } = card;
  const done = rollup.column === "done";
  const rows = cardRows(card, byId);
  const shown = rows.slice(0, MAX_ROWS);
  const docs = cardDocCount(card);
  const stuck = rollup.waitingOn?.type === "blocked" ? rollup.waitingOn : null;
  const title = card.type === "requirement" ? card.requirement.title : card.task.title;

  const reviewBy = (by: LanGroupAssignee) =>
    by.type === "member" && by.memberId === me
      ? gt("Waits for your review")
      : gt("Waits for {name}'s review", { name: nameOf(by) });

  /** Who a row waits on, when it waits on a review or on other work. */
  const rowNote = (row: CardRow): string | null => {
    if (row.kind === "sub") {
      const waiting = row.rollup.waitingOn;
      if (waiting?.type === "review") return reviewBy(waiting.by);
      return waiting?.type === "waits" ? waitLabel(waiting.on) : null;
    }
    const status = row.status;
    if (status.type === "awaiting-review" && status.open) return reviewBy(status.by);
    if (status.type !== "blocked" || status.reason.type !== "waits") return null;
    const first = status.reason.on[0];
    return first === undefined ? null : waitLabel(first);
  };

  /** Who does a row's work now. */
  const rowWho = (row: CardRow): LanGroupAssignee | undefined => {
    if (row.kind === "task") return row.task.assignee;
    const waiting = row.rollup.waitingOn;
    if (waiting === null || waiting.type === "waits") return undefined;
    return waiting.type === "blocked" ? byId.tasks.get(waiting.taskId)?.assignee : waiting.by;
  };

  const rowEnd = (row: CardRow) => {
    const note = rowNote(row);
    if (note !== null)
      return <span className="max-w-[45%] wrap-anywhere text-muted-foreground">{note}</span>;
    const who = rowWho(row);
    return who === undefined ? null : (
      <AssigneeTag assignee={who} members={members} me={me} className="max-w-[45%] shrink-0" />
    );
  };

  /** A standalone task's one row: who does it and who reviews it, unless it waits on someone. */
  const standaloneLine = (row: CardRow) => {
    const note = rowNote(row);
    if (note !== null || card.type !== "task") return note;
    const task = card.task;
    const review = task.review;
    return review.mode === "reviewer"
      ? gt("{doer} does it · {reviewer} reviews", {
          doer: nameOf(task.assignee),
          reviewer: nameOf(review.reviewer),
        })
      : gt("{doer} does it", { doer: nameOf(task.assignee) });
  };

  return (
    <BoardCardFrame onOpen={onOpen} done={done} selected={selected}>
      <div className="flex min-w-0 items-start gap-1.5">
        <BoardCardTitle done={done}>{title}</BoardCardTitle>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
        {card.type === "task" ? (
          <span>{gt("Standalone task", { $context: "a group task under no requirement" })}</span>
        ) : null}
        {docs > 0 ? (
          <span className="flex items-center gap-1">
            <FileTextIcon aria-hidden className="size-3" />
            {gt("{count, plural, =1 {1 doc} other {{count} docs}}", { count: docs })}
          </span>
        ) : null}
        {card.type === "requirement" ? (
          <span className="ml-auto tabular-nums">
            {rollup.done}/{rollup.total}
          </span>
        ) : null}
      </div>
      {card.type === "requirement" && rollup.total > 0 ? (
        <span className="flex items-center">
          <ProgressBar progress={rollupProgress(rollup)} />
        </span>
      ) : null}
      {reviews !== null ? (
        <div className="flex flex-col">
          {reviews.map((unit) => {
            const subject =
              unit.type === "task"
                ? byId.tasks.get(unit.taskId)
                : byId.requirements.get(unit.requirementId);
            return subject ? (
              <BoardCardTaskRow
                key={subject.id}
                state="ready"
                title={subject.title}
                onOpen={() => onReview(unit)}
              />
            ) : null;
          })}
        </div>
      ) : done ? null : (
        <div className="flex flex-col">
          {stuck !== null ? (
            <span className="flex min-w-0 items-center gap-1.5 py-0.5 text-xs text-destructive-foreground">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current mx-0.75" />
              <span className="truncate">{stuckText(stuck)}</span>
            </span>
          ) : null}
          {shown.map((row) => (
            <BoardCardTaskRow
              key={row.kind === "task" ? row.task.id : row.requirement.id}
              state={row.kind === "task" ? statusMark(row.status) : rollupMark(row.rollup)}
              title={
                card.type === "task"
                  ? standaloneLine(row)
                  : row.kind === "task"
                    ? row.task.title
                    : gt("{title} · Sub-requirement", { title: row.requirement.title })
              }
              onOpen={() => onOpenRow(row)}
            >
              {card.type === "task" ? null : rowEnd(row)}
            </BoardCardTaskRow>
          ))}
          {card.type === "requirement" && shown.length > 0 && rollup.total > shown.length ? (
            <span className="pl-4.5 text-2xs text-muted-foreground">
              {gt("All {count} tasks", { count: rollup.total })}
            </span>
          ) : null}
        </div>
      )}
    </BoardCardFrame>
  );
}
