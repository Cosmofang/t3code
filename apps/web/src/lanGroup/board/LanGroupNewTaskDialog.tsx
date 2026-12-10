import {
  LanGroupDocLink,
  LAN_GROUP_DOC_LINKS_MAX,
  type LanGroupAssignee,
  type LanGroupId,
  type LanGroupRequirementId,
  lanGroupRequirementPath,
  type LanGroupSnapshot,
  type LanGroupTask,
  type LanGroupTaskId,
  type LanGroupTaskReview,
} from "@t3tools/contracts";
import { Schema } from "effect";
import { T, useGT } from "gt-react";
import { FileTextIcon, PlusIcon, XIcon } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { sendLanGroupCommand } from "../client/hooks";
import { profileLine } from "../shell/names";
import {
  assigneeChoices,
  assigneeKey,
  defaultTaskReview,
  indexTasks,
  reviewKey,
} from "./lanGroupBoard.logic";

const validDocTitle = Schema.is(LanGroupDocLink.fields.title);
const validDocUrl = Schema.is(LanGroupDocLink.fields.url);
const STANDALONE = "standalone";

/**
 * "New task" on the board or in a requirement, "hand on when done" in a task's detail (the new
 * task waits on that one), and "edit" of a task that has not started: a title, details, what
 * counts as done, and a person, someone's AI or the group AI. A new task also says which
 * requirement or sub-requirement it goes under, how it is reviewed, and its documents.
 */
export function LanGroupNewTaskDialog({
  groupId,
  snapshot,
  requirementId,
  after,
  editing,
  onClose,
  onCreated,
}: {
  readonly groupId: LanGroupId;
  readonly snapshot: LanGroupSnapshot;
  /** The requirement or sub-requirement it starts under. */
  readonly requirementId?: LanGroupRequirementId;
  /** The task the new one comes after. */
  readonly after?: LanGroupTask;
  /** The task to change instead of adding one; who it is for stays when it may not change. */
  readonly editing?: { readonly task: LanGroupTask; readonly assigneeFixed: boolean };
  readonly onClose: () => void;
  readonly onCreated?: (taskId: LanGroupTaskId) => void;
}) {
  const gt = useGT();
  const formId = useId();
  const nextLinkId = useRef(0);
  const original = editing?.task;
  const byId = indexTasks(snapshot);
  const choices = assigneeChoices(snapshot.members);
  const places = snapshot.requirements
    .filter((entry) => entry.parentId === null && entry.archivedAt === null)
    .toSorted((a, b) => a.order - b.order)
    .flatMap((top) => [
      top,
      ...snapshot.requirements
        .filter((entry) => entry.parentId === top.id && entry.archivedAt === null)
        .toSorted((a, b) => a.order - b.order),
    ]);
  const [place, setPlace] = useState<string>(requirementId ?? after?.requirementId ?? STANDALONE);
  const parent = places.find((entry) => entry.id === place);
  const [title, setTitle] = useState(original?.title ?? "");
  const [details, setDetails] = useState(original?.details ?? "");
  const [criteria, setCriteria] = useState(original?.acceptanceCriteria.join("\n") ?? "");
  const [assignee, setAssignee] = useState<LanGroupAssignee>(
    original?.assignee ?? parent?.defaultAssignee ?? { type: "group-ai" },
  );
  const [chosenReview, setReview] = useState<LanGroupTaskReview | null>(null);
  const reviewChoices: Array<LanGroupTaskReview> = [
    ...(parent === undefined ? [] : [{ mode: "with-parent" } as const]),
    ...choices
      // Nobody accepts their own work.
      .filter((choice) => assigneeKey(choice) !== assigneeKey(assignee))
      .map((reviewer): LanGroupTaskReview => ({ mode: "reviewer", reviewer })),
    ...(parent === undefined ? [{ mode: "none" } as const] : []),
  ];
  // A choice the place or the assignee no longer allows falls back to the default.
  const review =
    chosenReview !== null &&
    reviewChoices.some((choice) => reviewKey(choice) === reviewKey(chosenReview))
      ? chosenReview
      : defaultTaskReview(parent ?? null, assignee, snapshot.me, snapshot.group.ownerMemberId);
  const [links, setLinks] = useState<ReadonlyArray<{ id: number; title: string; url: string }>>([]);
  const [linkTitle, setLinkTitle] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const linkReady =
    links.length < LAN_GROUP_DOC_LINKS_MAX &&
    validDocTitle(linkTitle.trim()) &&
    validDocUrl(linkUrl.trim());
  const [createdId, setCreatedId] = useState<LanGroupTaskId | null>(null);
  const reviewer =
    review.mode === "with-parent"
      ? parent?.reviewer
      : review.mode === "reviewer"
        ? review.reviewer
        : null;
  const selfReview =
    original === undefined && reviewer != null && assigneeKey(reviewer) === assigneeKey(assignee);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = title.trim() !== "" && !submitting && !selfReview;

  const someone = gt("someone who left", { $context: "a group member no longer in the group" });
  const label = (choice: LanGroupAssignee) => {
    if (choice.type === "group-ai") {
      return gt("Group AI", { $context: "the AI that belongs to a LAN group" });
    }
    const member = snapshot.members.find((entry) => entry.id === choice.memberId);
    const name = member?.name ?? someone;
    if (choice.type === "member-ai") {
      return gt("{name}'s AI", { name, $context: "a group member's own AI" });
    }
    // The job title tells apart people who share a name.
    const profile = member === undefined ? "" : profileLine(member);
    return profile === "" ? name : `${name} (${profile})`;
  };

  const placeLabel = (key: string) =>
    key === STANDALONE
      ? gt("Standalone task", { $context: "a group task under no requirement" })
      : (lanGroupRequirementPath(key, byId) ?? "");
  const reviewLabel = (choice: LanGroupTaskReview) =>
    choice.mode === "reviewer"
      ? label(choice.reviewer)
      : choice.mode === "none"
        ? gt("No one", { $context: "nobody checks the task's work once it is done" })
        : parent?.parentId != null
          ? gt("With its sub-requirement", {
              $context: "a task reviewed in its sub-requirement's review",
            })
          : gt("With the requirement", { $context: "a task reviewed in its requirement's review" });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSubmitting(true);
    setError(null);
    const acceptanceCriteria = criteria
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    try {
      if (original !== undefined) {
        await sendLanGroupCommand(groupId, {
          type: "task.update",
          taskId: original.id,
          title: title.trim(),
          details: details.trim(),
          acceptanceCriteria,
          ...(assigneeKey(assignee) === assigneeKey(original.assignee) ? {} : { assignee }),
        });
        onClose();
        return;
      }
      let created = createdId;
      if (created === null) {
        const result = await sendLanGroupCommand(groupId, {
          type: "task.create",
          title: title.trim(),
          details: details.trim(),
          acceptanceCriteria,
          assignee,
          waitsOn: after === undefined ? [] : [after.id],
          requirementId: parent?.id ?? null,
          review,
        });
        created = result.taskIds?.[0] ?? null;
        setCreatedId(created);
      }
      if (created !== null) {
        for (const link of links) {
          await sendLanGroupCommand(groupId, {
            type: "docLink.add",
            target: { type: "task", taskId: created },
            title: link.title,
            url: link.url,
          });
          setLinks((pending) => pending.filter((entry) => entry !== link));
        }
      }
      onClose();
      if (created !== null) onCreated?.(created);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {original !== undefined ? (
              <T>Edit task</T>
            ) : after === undefined ? (
              <T>New task</T>
            ) : (
              <T>Hand on when done</T>
            )}
          </DialogTitle>
          <DialogDescription>
            {original !== undefined
              ? gt("If its AI has not taken it yet, the AI gets the new version.")
              : after === undefined
                ? gt("It goes onto the group board in to-do.")
                : gt("The new task starts once “{title}” is done.", { title: after.title })}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <form className="flex flex-col gap-4" id={formId} onSubmit={submit}>
            <fieldset className="contents" disabled={submitting || createdId !== null}>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                {gt("Title")}
                <Input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                {gt("Details")}
                <Textarea
                  rows={3}
                  value={details}
                  onChange={(event) => setDetails(event.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium">
                {gt("Done when")}
                <Textarea
                  rows={2}
                  value={criteria}
                  placeholder={gt("One per line")}
                  onChange={(event) => setCriteria(event.target.value)}
                />
              </label>
              {original === undefined ? (
                <div className="flex flex-col gap-1.5 text-sm font-medium">
                  {gt("Under", { $context: "the requirement a new group task sits under" })}
                  <Select
                    value={place}
                    onValueChange={(key) => {
                      if (key === null) return;
                      setPlace(key);
                      const next = places.find((entry) => entry.id === key);
                      if (next?.defaultAssignee != null) setAssignee(next.defaultAssignee);
                    }}
                  >
                    <SelectTrigger aria-label={gt("The requirement the task goes under")}>
                      <SelectValue>{placeLabel(place)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={STANDALONE}>{placeLabel(STANDALONE)}</SelectItem>
                      {places.map((entry) => (
                        <SelectItem key={entry.id} value={entry.id}>
                          {placeLabel(entry.id)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              <div className="flex flex-col gap-1.5 text-sm font-medium">
                {gt("For", { $context: "who a new group task goes to" })}
                <Select
                  value={assigneeKey(assignee)}
                  disabled={editing?.assigneeFixed === true}
                  onValueChange={(key) => {
                    const chosen = choices.find((choice) => assigneeKey(choice) === key);
                    if (chosen !== undefined) setAssignee(chosen);
                  }}
                >
                  <SelectTrigger aria-label={gt("Who the task is for")}>
                    <SelectValue>{label(assignee)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {choices.map((choice) => (
                      <SelectItem key={assigneeKey(choice)} value={assigneeKey(choice)}>
                        {label(choice)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                {editing?.assigneeFixed === true ? (
                  <span className="text-xs font-normal text-muted-foreground">
                    {gt("Who it is for can only change before it starts.")}
                  </span>
                ) : null}
              </div>
              {original === undefined ? (
                <div className="flex flex-col gap-1.5 text-sm font-medium">
                  {gt("Accepted by", {
                    $context: "who checks a group task's work once it is done",
                  })}
                  <Select
                    value={reviewKey(review)}
                    onValueChange={(key) =>
                      setReview(reviewChoices.find((choice) => reviewKey(choice) === key) ?? null)
                    }
                  >
                    <SelectTrigger aria-label={gt("Who accepts the work")}>
                      <SelectValue>{reviewLabel(review)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {reviewChoices.map((choice) => (
                        <SelectItem key={reviewKey(choice)} value={reviewKey(choice)}>
                          {reviewLabel(choice)}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {selfReview ? (
                    <p role="alert">
                      {gt("Choose another reviewer. The assignee cannot review their own work.")}
                    </p>
                  ) : null}
                  <span className="text-xs font-normal text-muted-foreground">
                    {gt(
                      "The work counts as done once they pass it. An AI reviews it and passes it or sends it back with a reason.",
                    )}
                  </span>
                </div>
              ) : null}
              {original === undefined ? (
                <div className="flex flex-col gap-1.5 text-sm font-medium">
                  {gt("Documents", {
                    $context: "links to documents a group requirement or task uses",
                  })}
                  {links.map((link, index) => (
                    <span
                      key={link.id}
                      className="flex min-w-0 items-center gap-1.5 text-xs font-normal"
                    >
                      <FileTextIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-info-foreground"
                      />
                      <span className="min-w-0 flex-1 truncate">{link.title}</span>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt("Remove the link “{title}”", { title: link.title })}
                        onClick={() => setLinks(links.filter((_, at) => at !== index))}
                      >
                        <XIcon />
                      </Button>
                    </span>
                  ))}
                  <div className="flex items-center gap-1.5">
                    <Input
                      size="sm"
                      value={linkTitle}
                      aria-label={gt("Document title")}
                      placeholder={gt("Title", { $context: "a document link's title" })}
                      onChange={(event) => setLinkTitle(event.target.value)}
                    />
                    <Input
                      size="sm"
                      value={linkUrl}
                      aria-label={gt("Document link")}
                      placeholder="https://"
                      onChange={(event) => setLinkUrl(event.target.value)}
                    />
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      disabled={!linkReady}
                      aria-label={gt("Add link", { $context: "adds a document link" })}
                      onClick={() => {
                        setLinks([
                          ...links,
                          {
                            id: nextLinkId.current++,
                            title: linkTitle.trim(),
                            url: linkUrl.trim(),
                          },
                        ]);
                        setLinkTitle("");
                        setLinkUrl("");
                      }}
                    >
                      <PlusIcon />
                    </Button>
                  </div>
                </div>
              ) : null}
            </fieldset>
            {error !== null ? (
              <p role="alert" className="text-sm text-destructive-foreground">
                {error}
              </p>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} disabled={!ready}>
            {original !== undefined ? (
              <T context="button, saves changes to a group task">Save</T>
            ) : createdId === null ? (
              <T context="button, puts a new task on the group board">Add task</T>
            ) : (
              gt("Retry adding documents")
            )}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
