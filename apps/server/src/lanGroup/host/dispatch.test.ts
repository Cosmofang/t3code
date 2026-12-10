import { assert, it } from "@effect/vitest";
import type { LanGroupCommand } from "@t3tools/contracts";

import { changesReadiness } from "./dispatch.ts";

it("scans for ready AI work only after commands that can change it", () => {
  const send = (command: LanGroupCommand) => changesReadiness(command);
  assert.isFalse(send({ type: "read.mark", seq: 3 }));
  assert.isFalse(send({ type: "profile.set", realName: null, jobTitle: null }));
  assert.isFalse(send({ type: "ai.presence", offered: true, status: "idle" }));
  assert.isFalse(send({ type: "message.send", text: "hi", mentions: [], replyTo: null }));
  assert.isTrue(
    send({
      type: "message.send",
      text: "do it",
      mentions: [],
      replyTo: null,
      workPlan: {
        mode: "parallel",
        steps: [{ assignee: { type: "group-ai" }, title: "Do it", details: "" }],
      },
    }),
  );
  assert.isTrue(send({ type: "task.setWaitsOn", taskId: "task-1" as never, waitsOn: [] }));
  assert.isTrue(send({ type: "group.update", name: "Export" }));
});
