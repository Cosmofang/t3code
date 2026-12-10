import { assert, it } from "@effect/vitest";
import { LanGroupId } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { LanGroupBoard } from "../ports/LanGroupBoard.ts";
import { LanGroupBus } from "../ports/LanGroupBus.ts";
import { layerBoard } from "./layer.ts";
import { ensureLanGroupBoardSchema } from "./schema.ts";

const AT = "2026-12-01T00:00:00.000Z";
const OWNER = "member-zhangsan";
const LISI = "member-lisi";
const XIAOWANG = "member-xiaowang";

const progressWithPr = JSON.stringify({
  round: 2,
  stage: "awaiting-review",
  prUrl: "https://example.invalid/pull/7",
  prTitle: "Tests",
  checks: "passing",
  branch: "t3/tests",
  summary: "Added tests.",
  screenshots: [],
  updatedAt: AT,
});

/** A board as it was before requirements: review tasks, and drafts named by a string. */
const seedOldBoard = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE lan_group_tasks (
      task_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, requirement TEXT, draft_id TEXT,
      title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
      acceptance_criteria TEXT NOT NULL DEFAULT '[]', kind TEXT NOT NULL,
      assignee TEXT NOT NULL, waits_on TEXT NOT NULL DEFAULT '[]',
      reviews TEXT NOT NULL DEFAULT '[]', column_key TEXT NOT NULL,
      requested_by TEXT NOT NULL, round_no INTEGER NOT NULL DEFAULT 0, return_reason TEXT,
      progress TEXT, source_message_id TEXT, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, completed_at TEXT,
      attachments TEXT NOT NULL DEFAULT '[]', origin TEXT, ai_model TEXT,
      round_kind TEXT NOT NULL DEFAULT 'first', round_requested_by TEXT, archived_at TEXT,
      handed_on_by TEXT
    )
  `;
  yield* sql`
    CREATE TABLE lan_group_drafts (
      draft_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, title TEXT NOT NULL,
      requested_by TEXT NOT NULL, source_message_id TEXT, tasks TEXT NOT NULL,
      status TEXT NOT NULL, created_at TEXT NOT NULL
    )
  `;
  for (const draftId of ["draft-1", "draft-2"]) {
    yield* sql`
      INSERT INTO lan_group_drafts VALUES
        (${draftId}, 'group-old', 'Export', ${LISI}, 'msg-1', '[]', 'confirmed', ${AT})
    `;
  }
  const rows: ReadonlyArray<Record<string, string | number | null>> = [
    // Draft 1: done AI work, AI work under a live review, the review, and a part handed out.
    {
      task_id: "task-a",
      draft_id: "draft-1",
      kind: "work",
      assignee: '{"type":"group-ai"}',
      column_key: "done",
      progress: JSON.stringify({ ...JSON.parse(progressWithPr), round: 0 }),
    },
    {
      task_id: "task-b",
      draft_id: "draft-1",
      kind: "work",
      assignee: `{"type":"member-ai","memberId":"${LISI}"}`,
      column_key: "review",
      round_no: 2,
      round_kind: "returned",
      return_reason: "Amounts are rounded.",
      waits_on: '["task-a"]',
      progress: progressWithPr,
    },
    {
      task_id: "task-r",
      draft_id: "draft-1",
      kind: "review",
      assignee: `{"type":"member","memberId":"${XIAOWANG}"}`,
      column_key: "review",
      round_no: 2,
      // It also waited on the docs before it could pass.
      waits_on: '["task-b","task-f"]',
      reviews: '["task-b"]',
    },
    {
      task_id: "task-f",
      draft_id: "draft-1",
      kind: "work",
      assignee: `{"type":"member","memberId":"${XIAOWANG}"}`,
      column_key: "todo",
    },
    {
      task_id: "task-c",
      draft_id: null,
      kind: "work",
      assignee: `{"type":"member","memberId":"${XIAOWANG}"}`,
      column_key: "todo",
      origin: JSON.stringify({
        dispatchedBy: { type: "member-ai", memberId: LISI },
        parentTaskId: "task-b",
        rootTaskId: "task-b",
        depth: 1,
      }),
    },
    // Standalone work that waited on the review.
    {
      task_id: "task-s",
      draft_id: null,
      kind: "work",
      assignee: '{"type":"group-ai"}',
      column_key: "todo",
      waits_on: '["task-r"]',
    },
    // Draft 2 has the same title, and a review that was already deleted.
    {
      task_id: "task-e",
      draft_id: "draft-2",
      kind: "work",
      assignee: '{"type":"group-ai"}',
      column_key: "todo",
    },
    {
      task_id: "task-r2",
      draft_id: "draft-2",
      kind: "review",
      assignee: `{"type":"member","memberId":"${OWNER}"}`,
      column_key: "todo",
      reviews: '["task-e"]',
      archived_at: AT,
    },
  ];
  // The AI lines' offers: the review's running job, and a work job.
  yield* sql`
    CREATE TABLE lan_group_job_offers (
      job_id TEXT PRIMARY KEY, group_id TEXT NOT NULL, task_id TEXT NOT NULL,
      round INTEGER NOT NULL, ai TEXT NOT NULL, job TEXT NOT NULL, stage TEXT NOT NULL,
      decision TEXT, report_seq INTEGER, offered_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )
  `;
  for (const [jobId, taskId] of [
    ["task-r#2", "task-r"],
    ["task-a#0", "task-a"],
  ]) {
    yield* sql`
      INSERT INTO lan_group_job_offers VALUES
        (${jobId}, 'group-old', ${taskId}, 0, '{"type":"group-ai"}', '{}', 'started',
          'accept', NULL, ${AT}, ${AT})
    `;
  }
  for (const [index, row] of rows.entries()) {
    const at = `2026-12-01T00:00:0${index}.000Z`;
    yield* sql`
      INSERT INTO lan_group_tasks ${sql.insert({
        group_id: "group-old",
        requirement: row.draft_id === null ? null : "Export",
        title: `Task ${row.task_id}`,
        requested_by: LISI,
        created_at: at,
        updated_at: at,
        waits_on: "[]",
        reviews: "[]",
        round_no: 0,
        ...row,
      })}
    `;
  }
});

const readable = Layer.mock(LanGroupBus)({});

it.effect("moves an old board to requirements once, losing no task, round or pull request", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedOldBoard;
    yield* ensureLanGroupBoardSchema;
    // Starting again changes nothing.
    yield* ensureLanGroupBoardSchema;

    const requirements = yield* sql<{
      requirement_id: string;
      title: string;
      requested_by: string;
      reviewer: string;
      draft_id: string;
    }>`SELECT * FROM lan_group_requirements ORDER BY order_no`;
    assert.deepStrictEqual(
      requirements.map((row) => [row.requirement_id, row.title, row.requested_by, row.draft_id]),
      [
        ["req:draft-1", "Export", LISI, "draft-1"],
        ["req:draft-2", "Export", LISI, "draft-2"],
      ],
    );

    const board = yield* Effect.gen(function* () {
      return yield* (yield* LanGroupBoard).snapshot(LanGroupId.make("group-old"));
    }).pipe(
      Effect.provide(
        layerBoard.pipe(Layer.provide(readable), Layer.provide(SecureRandom.layerWebCrypto)),
      ),
    );
    const byId = new Map<string, (typeof board.tasks)[number]>(
      board.tasks.map((task) => [task.id, task]),
    );
    // Every work task is still there; the reviews are no tasks any more.
    assert.deepStrictEqual(
      board.tasks.map((task) => task.id),
      ["task-a", "task-b", "task-f", "task-c", "task-s", "task-e"],
    );
    assert.deepStrictEqual(
      board.requirements.map((entry) => entry.id),
      ["req:draft-1", "req:draft-2"],
    );
    const a = byId.get("task-a")!;
    assert.deepStrictEqual(
      [a.requirementId, a.review, a.column, a.progress?.prUrl, a.order],
      ["req:draft-1", { mode: "none" }, "done", "https://example.invalid/pull/7", 0],
    );
    const b = byId.get("task-b")!;
    assert.deepStrictEqual(
      [b.review, b.round, b.reviewRound, b.column, b.returnReason, b.progress?.branch, b.order],
      [
        { mode: "reviewer", reviewer: { type: "member", memberId: XIAOWANG } },
        2,
        2,
        "review",
        "Amounts are rounded.",
        "t3/tests",
        1,
      ],
    );
    // What its review also waited on, the work now waits on: the review opens only then.
    assert.deepStrictEqual([...b.waitsOn], ["task-a", "task-f"]);
    // The review's job is withdrawn; the work's job is left alone.
    const offers = yield* sql<{ job_id: string; decision: string }>`
      SELECT job_id, decision FROM lan_group_job_offers ORDER BY job_id
    `;
    assert.deepStrictEqual(
      offers.map((row) => [row.job_id, row.decision]),
      [
        ["task-a#0", "accept"],
        ["task-r#2", "withdrawn"],
      ],
    );
    // The part an AI handed out stays with its parent.
    assert.strictEqual(byId.get("task-c")!.requirementId, "req:draft-1");
    // Waiting on the review is waiting on the work it checked.
    const s = byId.get("task-s")!;
    assert.deepStrictEqual([s.requirementId, s.waitsOn, s.order], [null, ["task-b"], 0]);
    // Its review was deleted before, so the work is done once delivered, as it was.
    assert.deepStrictEqual(byId.get("task-e")!.review, { mode: "none" });

    const reviews = yield* sql<{ task_id: string; archived_at: string | null; round_no: number }>`
      SELECT task_id, archived_at, round_no FROM lan_group_tasks WHERE kind = 'review'
      ORDER BY task_id
    `;
    assert.deepStrictEqual(
      reviews.map((row) => [row.task_id, row.archived_at !== null, row.round_no]),
      [
        ["task-r", true, 2],
        ["task-r2", true, 0],
      ],
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps old draft reviewers and translates waits on review rows", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedOldBoard;
    const reviewer = { type: "member", memberId: XIAOWANG };
    const old = [
      { ref: "a", kind: "work", waitsOn: [] },
      { ref: "b", kind: "work", waitsOn: [] },
      { ref: "r", kind: "review", reviews: ["a"], waitsOn: ["a", "b"], assignee: reviewer },
      { ref: "c", kind: "work", waitsOn: ["r"] },
    ];
    yield* sql`UPDATE lan_group_drafts SET tasks = ${JSON.stringify(old)} WHERE draft_id = 'draft-1'`;
    yield* ensureLanGroupBoardSchema;
    const [row] = yield* sql<{
      tasks: string;
    }>`SELECT tasks FROM lan_group_drafts WHERE draft_id = 'draft-1'`;
    assert.deepInclude(JSON.parse(row!.tasks)[0], {
      review: { mode: "reviewer", reviewer },
      waitsOn: ["b"],
    });
    assert.deepEqual(JSON.parse(row!.tasks)[2].waitsOn, ["a"]);
    assert.deepEqual(JSON.parse(row!.tasks)[1].review, {
      mode: "reviewer",
      reviewer: { type: "member", memberId: LISI },
    });
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
