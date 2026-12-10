import type { ChatAnswer } from "../../apps/server/src/lanGroup/ai/logic.ts";
import type { Expect } from "./cases.ts";

const whoKey = (who: { readonly type: string; readonly memberId?: string } | null) =>
  who === null ? null : who.type === "group-ai" ? "group-ai" : `${who.type}:${who.memberId}`;

/** Whether the parsed answer does what the case wants, and if not, why. */
export function grade(expect: Expect, answer: ChatAnswer): { pass: boolean; why: Array<string> } {
  const why: Array<string> = [];
  const draft = answer.draft;
  if (expect.draft !== undefined && (draft !== null) !== expect.draft) {
    why.push(expect.draft ? "no draft" : "made a draft");
  }
  if (expect.fromDiscussion !== undefined && draft !== null) {
    if ((draft.source !== null) !== expect.fromDiscussion) {
      why.push(expect.fromDiscussion ? "draft names no discussion" : "draft claims a discussion");
    }
  }
  for (const [words, want] of Object.entries(expect.assignees ?? {})) {
    const found = draft?.tasks.find((task) => task.title.includes(words));
    if (found === undefined) why.push(`no task about ${words}`);
    else if (whoKey(found.assignee) !== want) {
      why.push(`${words} goes to ${whoKey(found.assignee)}, not ${want}`);
    }
  }
  const types = answer.operations.map((operation) => operation.type);
  for (const type of expect.operations ?? []) {
    if (!types.includes(type as never)) why.push(`no ${type}`);
  }
  if (expect.noOperations === true && types.length > 0) why.push(`ran ${types.join(", ")}`);
  if (
    expect.orderQuestion !== undefined &&
    (answer.orderQuestion !== null) !== expect.orderQuestion
  ) {
    why.push(expect.orderQuestion ? "did not ask which order" : "asked which order");
  }
  for (const words of expect.replyMentions ?? []) {
    if (!answer.reply.includes(words)) why.push(`reply does not say ${words}`);
  }
  return { pass: why.length === 0, why };
}
