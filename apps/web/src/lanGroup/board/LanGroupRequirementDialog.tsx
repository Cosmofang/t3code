import type {
  LanGroupAssignee,
  LanGroupId,
  LanGroupRequirementId,
  LanGroupSnapshot,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { type FormEvent, useId, useState } from "react";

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
import { assigneeChoices, assigneeKey } from "./lanGroupBoard.logic";
import { useAssigneeName } from "./LanGroupTaskMarks";

const TOP_LEVEL = "top";
const NOBODY = "none";

/**
 * A new requirement, or a sub-requirement under one: its title and details, who reviews its
 * tasks as a whole, and (for a sub-requirement) who its new tasks go to unless said otherwise.
 */
export function LanGroupRequirementDialog({
  groupId,
  snapshot,
  parentId = null,
  onClose,
  onCreated,
}: {
  readonly groupId: LanGroupId;
  readonly snapshot: LanGroupSnapshot;
  readonly parentId?: LanGroupRequirementId | null;
  readonly onClose: () => void;
  readonly onCreated: (requirementId: LanGroupRequirementId) => void;
}) {
  const gt = useGT();
  const formId = useId();
  const nameOf = useAssigneeName(snapshot.members);
  const choices = assigneeChoices(snapshot.members);
  const parents = snapshot.requirements.filter(
    (entry) => entry.parentId === null && entry.archivedAt === null,
  );
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [parent, setParent] = useState<string>(parentId ?? TOP_LEVEL);
  const [reviewer, setReviewer] = useState<LanGroupAssignee>({
    type: "member",
    memberId: snapshot.me,
  });
  const [defaultAssignee, setDefaultAssignee] = useState<LanGroupAssignee | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isSub = parent !== TOP_LEVEL;
  const ready = title.trim() !== "" && !submitting;
  const parentTitle = (id: string) =>
    parents.find((entry) => entry.id === id)?.title ?? gt("None, a requirement of its own");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSubmitting(true);
    setError(null);
    const result = await sendLanGroupCommand(groupId, {
      type: "requirement.create",
      parentId: isSub ? (parent as LanGroupRequirementId) : null,
      title: title.trim(),
      details: details.trim(),
      reviewer,
      ...(isSub ? { defaultAssignee } : {}),
    }).then(
      (value) => ({ ok: true as const, value }),
      (cause: unknown) => ({
        ok: false as const,
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    );
    if (!result.ok) {
      setError(result.message);
      setSubmitting(false);
      return;
    }
    onClose();
    if (result.value.requirementId !== undefined) onCreated(result.value.requirementId);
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
          <DialogTitle>{isSub ? <T>New sub-requirement</T> : <T>New requirement</T>}</DialogTitle>
          <DialogDescription>
            {gt(
              "Tasks go under it. Its reviewer checks the tasks that review with it, all at once.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <form className="flex flex-col gap-4" id={formId} onSubmit={submit}>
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
            <div className="flex flex-col gap-1.5 text-sm font-medium">
              {gt("Under", { $context: "the requirement a new sub-requirement sits under" })}
              <Select
                value={parent}
                disabled={parentId !== null}
                onValueChange={(value) => {
                  if (value !== null) setParent(value);
                }}
              >
                <SelectTrigger aria-label={gt("The requirement it sits under")}>
                  <SelectValue>{parentTitle(parent)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={TOP_LEVEL}>{parentTitle(TOP_LEVEL)}</SelectItem>
                  {parents.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      {entry.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5 text-sm font-medium">
              {gt("Reviewed by", { $context: "who gives a sub-requirement's whole review" })}
              <Select
                value={assigneeKey(reviewer)}
                onValueChange={(key) => {
                  const chosen = choices.find((choice) => assigneeKey(choice) === key);
                  if (chosen !== undefined) setReviewer(chosen);
                }}
              >
                <SelectTrigger aria-label={gt("Who reviews it as a whole")}>
                  <SelectValue>{nameOf(reviewer)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {choices.map((choice) => (
                    <SelectItem key={assigneeKey(choice)} value={assigneeKey(choice)}>
                      {nameOf(choice)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            {isSub ? (
              <div className="flex flex-col gap-1.5 text-sm font-medium">
                {gt("New tasks go to")}
                <Select
                  value={defaultAssignee === null ? NOBODY : assigneeKey(defaultAssignee)}
                  onValueChange={(key) =>
                    setDefaultAssignee(
                      choices.find((choice) => assigneeKey(choice) === key) ?? null,
                    )
                  }
                >
                  <SelectTrigger aria-label={gt("Who new tasks go to")}>
                    <SelectValue>
                      {defaultAssignee === null ? gt("Not set") : nameOf(defaultAssignee)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={NOBODY}>{gt("Not set")}</SelectItem>
                    {choices.map((choice) => (
                      <SelectItem key={assigneeKey(choice)} value={assigneeKey(choice)}>
                        {nameOf(choice)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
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
            <T context="button, puts a new requirement on the group board">Create</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
