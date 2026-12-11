import {
  type LanGroupAiRequest,
  type LanGroupSnapshot,
  lanGroupReviewOpen,
  lanGroupReviewUnit,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ArchiveIcon, FolderGit2Icon, LayersIcon, ListTodoIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { BOARD_COLUMN_ORDER } from "../../components/board/board.logic";
import { BoardColumnHeader, FilterChip } from "../../components/board/boardMarks";
import { useBoardColumnLabels } from "../../components/board/useBoardColumnLabels";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import type { LanGroupBoardTabProps } from "../slots";
import { LanGroupArchivedList } from "./LanGroupArchivedList";
import { LanGroupBoardCard } from "./LanGroupBoardCard";
import {
  archivedEntries,
  type BoardCard,
  boardCards,
  reviewsByCard,
  cardIsMine,
  type CardRow,
  indexTasks,
  myReviews,
  reviewSelection,
  taskNumbers,
} from "./lanGroupBoard.logic";
import { usePendingAiRequests } from "./localAi";
import { LanGroupNewTaskDialog } from "./LanGroupNewTaskDialog";
import { LanGroupRequirementDetail } from "./LanGroupRequirementDetail";
import { LanGroupRequirementDialog } from "./LanGroupRequirementDialog";
import { LanGroupTaskDetail } from "./LanGroupTaskDetail";
import { LanGroupWholeReview } from "./LanGroupWholeReview";

const cardId = (card: BoardCard) => (card.type === "task" ? card.task.id : card.requirement.id);

function deriveBoard({ tasks, requirements, members }: LanGroupSnapshot) {
  const byId = indexTasks({ tasks, requirements, members });
  const archived = archivedEntries(byId);
  return {
    byId,
    cards: boardCards(byId),
    numbers: taskNumbers(tasks),
    archivedCount: archived.requirements.length + archived.tasks.length,
  };
}

const boardCache = new WeakMap<
  LanGroupSnapshot["tasks"],
  {
    requirements: LanGroupSnapshot["requirements"];
    members: LanGroupSnapshot["members"];
    board: ReturnType<typeof deriveBoard>;
  }
>();

function readBoard(snapshot: LanGroupSnapshot) {
  const { tasks, requirements, members } = snapshot;
  const cached = boardCache.get(tasks);
  if (cached && cached.requirements === requirements && cached.members === members)
    return cached.board;
  const board = deriveBoard(snapshot);
  boardCache.set(tasks, { requirements, members, board });
  return board;
}

const reviewCache = new WeakMap<
  ReturnType<typeof indexTasks>,
  {
    me: LanGroupSnapshot["me"];
    ownerId: LanGroupSnapshot["me"];
    pending: ReadonlyArray<LanGroupAiRequest>;
    reviews: ReturnType<typeof myReviews>;
    cardReviews: ReturnType<typeof reviewsByCard>;
  }
>();
function readReviews(
  byId: ReturnType<typeof indexTasks>,
  me: LanGroupSnapshot["me"],
  ownerId: LanGroupSnapshot["me"],
  pending: ReadonlyArray<LanGroupAiRequest>,
) {
  const cached = reviewCache.get(byId);
  if (cached && cached.me === me && cached.ownerId === ownerId && cached.pending === pending)
    return cached;
  const reviews = myReviews(byId, me, ownerId, pending);
  const result = { me, ownerId, pending, reviews, cardReviews: reviewsByCard(reviews, byId) };
  reviewCache.set(byId, result);
  return result;
}

type BoardFilter = "all" | "mine" | "review";

/**
 * Board line ③: the group board tab in the personal board's look. Four columns with one card per
 * requirement (and per standalone task), filters for mine and my reviews, and on the right a
 * task, a requirement or a whole review beside the columns.
 */
export function LanGroupBoardTab({ groupId, view, selected, onSelect }: LanGroupBoardTabProps) {
  const gt = useGT();
  const columnLabels = useBoardColumnLabels();
  const [filter, setFilter] = useState<BoardFilter>("all");
  const [showArchive, setShowArchive] = useState(false);
  const [creating, setCreating] = useState<"task" | "requirement" | null>(null);
  const pending = usePendingAiRequests();
  const snapshot = view.snapshot;
  if (snapshot === null) {
    return <p className="p-4 text-xs text-muted-foreground">{gt("Loading the group board…")}</p>;
  }
  const { members, me } = snapshot;
  const { byId, cards, numbers, archivedCount } = readBoard(snapshot);
  const { reviews, cardReviews } = readReviews(byId, me, snapshot.group.ownerMemberId, pending);
  const visible = cards.filter((card) =>
    filter === "mine"
      ? cardIsMine(card, me)
      : filter === "review"
        ? cardReviews.has(cardId(card))
        : true,
  );
  const projectLabel = snapshot.group.groupAi.projectLabel;

  const selectedTask = selected?.type === "task" ? (byId.tasks.get(selected.taskId) ?? null) : null;
  const selectedRequirement =
    selected !== null && selected.type !== "task"
      ? (byId.requirements.get(selected.requirementId) ?? null)
      : null;
  const openCardId =
    selectedTask !== null
      ? (selectedTask.requirementId ?? selectedTask.id)
      : selectedRequirement !== null
        ? (selectedRequirement.parentId ?? selectedRequirement.id)
        : null;
  const topOf = (requirementId: string) =>
    byId.requirements.get(requirementId)?.parentId ?? requirementId;

  const openCard = (card: BoardCard) => {
    const mine = cardReviews.get(cardId(card))?.[0];
    if (filter === "review" && mine !== undefined) onSelect(reviewSelection(mine));
    else if (card.type === "task") onSelect({ type: "task", taskId: card.task.id });
    else onSelect({ type: "requirement", requirementId: card.requirement.id });
  };

  const openRow = (row: CardRow) => {
    if (row.kind === "task") {
      onSelect({ type: "task", taskId: row.task.id });
      return;
    }
    // A sub-requirement waiting for its whole review opens on the review.
    const waiting = row.rollup.waitingOn;
    const task = waiting?.type === "review" ? byId.tasks.get(waiting.taskId) : undefined;
    const unit = task === undefined ? null : lanGroupReviewUnit(task, byId);
    onSelect(
      unit !== null && unit.type === "requirement" && lanGroupReviewOpen(unit, byId)
        ? { type: "review", requirementId: row.requirement.id }
        : { type: "requirement", requirementId: row.requirement.id },
    );
  };

  const emptyHint = (column: (typeof BOARD_COLUMN_ORDER)[number]) =>
    column === "todo"
      ? gt("Nothing to do yet")
      : column === "doing"
        ? gt("Nothing in progress")
        : column === "review"
          ? gt("Nothing waits for a check")
          : gt("Nothing finished yet");

  const detail = () => {
    if (selected === null) return null;
    if (selected.type === "task") {
      return selectedTask === null ? null : (
        <LanGroupTaskDetail
          key={selectedTask.id}
          groupId={groupId}
          task={selectedTask}
          context={{ byId, numbers, members, me }}
          snapshot={snapshot}
          onSelect={onSelect}
        />
      );
    }
    if (selectedRequirement === null) return null;
    return selected.type === "review" ? (
      <LanGroupWholeReview
        key={`review:${selectedRequirement.id}`}
        groupId={groupId}
        requirement={selectedRequirement}
        snapshot={snapshot}
        byId={byId}
        onSelect={onSelect}
      />
    ) : (
      <LanGroupRequirementDetail
        key={selectedRequirement.id}
        groupId={groupId}
        requirement={selectedRequirement}
        snapshot={snapshot}
        byId={byId}
        onSelect={onSelect}
      />
    );
  };
  const panel = detail();

  return (
    <div className="@container relative flex min-h-0 min-w-0 flex-1 gap-2 p-4">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <FilterChip active={filter === "all"} onClick={() => setFilter("all")}>
            {gt("All", { $context: "group board filter showing every card" })}
          </FilterChip>
          <FilterChip active={filter === "mine"} onClick={() => setFilter("mine")}>
            {gt("Mine", { $context: "group board filter: cards I ask for or work on" })}
          </FilterChip>
          <FilterChip active={filter === "review"} onClick={() => setFilter("review")}>
            {gt("For my review", { $context: "group board filter: work waiting for my review" })}
            <span className="tabular-nums text-muted-foreground">{reviews.length}</span>
          </FilterChip>
          <span className="flex-1" />
          {projectLabel !== null ? (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <FolderGit2Icon aria-hidden className="size-3.5" />
              {projectLabel}
            </span>
          ) : null}
          <Menu>
            <MenuTrigger render={<Button size="xs" variant="outline" />}>
              <PlusIcon />
              {gt("New", { $context: "button, adds a task or requirement to the group board" })}
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => setCreating("task")}>
                <ListTodoIcon />
                {gt("Task…", { $context: "menu item, adds a group task" })}
              </MenuItem>
              <MenuItem onClick={() => setCreating("requirement")}>
                <LayersIcon />
                {gt("Requirement…", { $context: "menu item, adds a group requirement" })}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>

        {showArchive ? (
          <LanGroupArchivedList
            groupId={groupId}
            byId={byId}
            me={me}
            ownerId={snapshot.group.ownerMemberId}
            onBack={() => setShowArchive(false)}
          />
        ) : (
          <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[repeat(4,minmax(15rem,1fr))] gap-2 overflow-x-auto">
            {BOARD_COLUMN_ORDER.map((column) => {
              const inColumn = visible.filter((card) => card.rollup.column === column);
              return (
                <section
                  key={column}
                  aria-label={columnLabels[column]}
                  className="flex min-h-0 min-w-0 flex-col gap-2 rounded-xl bg-muted/60 p-2"
                >
                  <BoardColumnHeader
                    column={column}
                    label={columnLabels[column]}
                    count={inColumn.length}
                  />
                  <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pb-4">
                    {inColumn.map((card) => (
                      <LanGroupBoardCard
                        key={cardId(card)}
                        card={card}
                        reviews={filter === "review" ? (cardReviews.get(cardId(card)) ?? []) : null}
                        onReview={(unit) => onSelect(reviewSelection(unit))}
                        byId={byId}
                        members={members}
                        me={me}
                        selected={
                          openCardId !== null &&
                          (card.type === "task"
                            ? openCardId === card.task.id
                            : topOf(openCardId) === card.requirement.id)
                        }
                        onOpen={() => openCard(card)}
                        onOpenRow={openRow}
                      />
                    ))}
                    {inColumn.length === 0 ? (
                      <p className="px-1 py-2 text-2xs text-muted-foreground/70">
                        {emptyHint(column)}
                      </p>
                    ) : null}
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {showArchive ? null : (
          <button
            type="button"
            onClick={() => setShowArchive(true)}
            className="flex cursor-pointer items-center gap-1 self-start px-1 text-2xs text-muted-foreground outline-none hover:text-foreground focus-visible:underline"
          >
            <ArchiveIcon aria-hidden className="size-3" />
            {gt("Archived ({count})", { count: archivedCount, $context: "group board footer" })}
          </button>
        )}
      </div>
      {panel !== null && !showArchive ? (
        <aside
          aria-label={gt("Details", { $context: "the group board's right panel" })}
          className="absolute inset-y-4 right-4 z-10 flex w-[min(28rem,100cqw)] shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl @min-[44rem]:static @min-[44rem]:shadow-none"
        >
          {panel}
        </aside>
      ) : null}
      {creating === "task" ? (
        <LanGroupNewTaskDialog
          groupId={groupId}
          snapshot={snapshot}
          onClose={() => setCreating(null)}
          onCreated={(taskId) => onSelect({ type: "task", taskId })}
        />
      ) : null}
      {creating === "requirement" ? (
        <LanGroupRequirementDialog
          groupId={groupId}
          snapshot={snapshot}
          onClose={() => setCreating(null)}
          onCreated={(requirementId) => onSelect({ type: "requirement", requirementId })}
        />
      ) : null}
    </div>
  );
}
