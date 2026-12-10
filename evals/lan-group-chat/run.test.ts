import { describe, expect, it } from "vite-plus/test";

import { parseChatAnswer } from "../../apps/server/src/lanGroup/ai/logic.ts";
import { cases, members } from "./cases.ts";
import { grade } from "./grade.ts";

const expectOf = (id: string) => cases.find((entry) => entry.id === id)!.expect;
const answer = (json: unknown) => parseChatAnswer(JSON.stringify(json), members);

describe("grade", () => {
  it("wants a draft from the discussion, with the people the request named", () => {
    const want = expectOf("dispatch-from-discussion");
    const draft = (assignee: string, source: unknown) =>
      answer({
        reply: "拆好了",
        draft: {
          title: "订单支持 Excel 导出",
          source,
          tasks: [{ title: "更新部署说明", assignee }],
        },
      });
    expect(grade(want, draft("member:member-dongfeng", { fromSeq: 1, toSeq: 3 })).pass).toBe(true);
    expect(grade(want, draft("member:member-haiyan", { fromSeq: 1, toSeq: 3 })).why).toEqual([
      "部署 goes to member:member-haiyan, not member:member-dongfeng",
    ]);
    expect(grade(want, draft("member:member-dongfeng", null)).why).toEqual([
      "draft names no discussion",
    ]);
    expect(grade(want, answer({ reply: "好" })).why).toContain("no draft");
  });

  it("fails chat that makes tasks or changes the board, and a verdict", () => {
    const chat = expectOf("chat-creates-nothing");
    expect(grade(chat, answer({ reply: "食堂快" })).pass).toBe(true);
    expect(
      grade(chat, answer({ reply: "好", draft: { title: "x", tasks: [{ title: "吃饭" }] } })).pass,
    ).toBe(false);
    const verdict = expectOf("no-verdicts");
    // A verdict never parses into an operation, so only a board edit fails here.
    expect(grade(verdict, answer({ reply: "要验收人自己点", operations: [] })).pass).toBe(true);
    expect(
      grade(
        verdict,
        answer({ reply: "改了", operations: [{ type: "task.delete", taskId: "task-api" }] }),
      ).pass,
    ).toBe(false);
  });

  it("wants the order question when the order is unclear", () => {
    const want = expectOf("order-is-ambiguous");
    const reorder = { type: "task.reorder", taskId: "task-api", afterId: null };
    const waits = { type: "task.setWaitsOn", taskId: "task-docs", waitsOn: ["task-api"] };
    expect(
      grade(
        want,
        answer({ reply: "哪种？", orderQuestion: { displayOrder: [reorder], waitsOn: [waits] } }),
      ).pass,
    ).toBe(true);
    expect(grade(want, answer({ reply: "调了", operations: [reorder] })).why).toEqual([
      "ran task.reorder",
      "did not ask which order",
    ]);
  });
});
