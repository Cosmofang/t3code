import * as DateTime from "effect/DateTime";
import {
  lanGroupAssigneeKey,
  LanGroupAssignee,
  LanGroupMemberId,
  LanGroupTaskReview,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

// The group board lives in the shared SQLite outside the numbered migrations, like the personal
// board. Lists and objects are JSON columns; a group's tasks keep their insertion order.
export const ensureLanGroupBoardSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS lan_group_tasks (
      task_id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      requirement TEXT,
      draft_id TEXT,
      title TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      acceptance_criteria TEXT NOT NULL DEFAULT '[]',
      kind TEXT NOT NULL,
      assignee TEXT NOT NULL,
      waits_on TEXT NOT NULL DEFAULT '[]',
      reviews TEXT NOT NULL DEFAULT '[]',
      column_key TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      round_no INTEGER NOT NULL DEFAULT 0,
      return_reason TEXT,
      progress TEXT,
      source_message_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_lan_group_tasks_group
    ON lan_group_tasks (group_id, created_at)
  `;
  // Round 2: files and hand-off chains, the assignee's model pick, why the round started and who
  // asked for it (the reviewer who sent it back, the person who retried it), and removal.
  const columns = new Set(
    (yield* sql<{ readonly name: string }>`PRAGMA table_info(lan_group_tasks)`).map(
      (column) => column.name,
    ),
  );
  for (const [name, definition] of [
    ["attachments", "TEXT NOT NULL DEFAULT '[]'"],
    ["origin", "TEXT"],
    ["ai_model", "TEXT"],
    ["round_kind", "TEXT NOT NULL DEFAULT 'first'"],
    ["round_requested_by", "TEXT"],
    ["archived_at", "TEXT"],
    ["handed_on_by", "TEXT"],
  ] as const) {
    if (!columns.has(name)) {
      yield* sql.unsafe(`ALTER TABLE lan_group_tasks ADD COLUMN ${name} ${definition}`);
    }
  }
  // Before round kinds, every later round was a review sending the work back.
  if (!columns.has("round_kind")) {
    yield* sql`UPDATE lan_group_tasks SET round_kind = 'returned' WHERE round_no > 0`;
  }
  // Failed rounds used to stay in progress; they wait in to-do for a retry now.
  yield* sql`
    UPDATE lan_group_tasks SET column_key = 'todo'
    WHERE column_key = 'doing' AND progress IS NOT NULL
      AND json_extract(progress, '$.stage') = 'failed'
      AND json_extract(progress, '$.round') = round_no
  `;
  // One task per tool call of an AI handing out work, so a retried call makes no second task.
  yield* sql`
    CREATE TABLE IF NOT EXISTS lan_group_delegations (
      group_id TEXT NOT NULL,
      parent_job_id TEXT NOT NULL,
      call_id TEXT NOT NULL,
      task_id TEXT NOT NULL,
      PRIMARY KEY (group_id, parent_job_id, call_id)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS lan_group_drafts (
      draft_id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      title TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      source_message_id TEXT,
      tasks TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_lan_group_drafts_group
    ON lan_group_drafts (group_id, created_at)
  `;
  yield* sql.withTransaction(ensureRequirements);
  yield* sql.withTransaction(ensureDraftPlans);
});

const decodeOldDraftTasks = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
);
const encodeDraftTasks = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.Unknown)));

/**
 * Drafts with sub-requirements, a source line, people left to pick, and who confirmed them.
 * Older drafts keep their work tasks, reviewed with the requirement.
 */
const ensureDraftPlans = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = new Set(
    (yield* sql<{ readonly name: string }>`PRAGMA table_info(lan_group_drafts)`).map(
      (column) => column.name,
    ),
  );
  if (!columns.has("version"))
    yield* sql`ALTER TABLE lan_group_drafts ADD COLUMN version INTEGER NOT NULL DEFAULT 0`;
  if (columns.has("sub_requirements")) return;
  for (const [name, definition] of [
    ["sub_requirements", "TEXT NOT NULL DEFAULT '[]'"],
    ["source", `TEXT NOT NULL DEFAULT '{"discussion":null,"docs":[]}'`],
    ["confirmed_by", "TEXT"],
    ["confirmed_at", "TEXT"],
  ] as const) {
    yield* sql.unsafe(`ALTER TABLE lan_group_drafts ADD COLUMN ${name} ${definition}`);
  }
  const hasHost =
    (yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'lan_group_groups'`)
      .length > 0;
  const owners = new Map(
    (hasHost
      ? yield* sql<{
          group_id: string;
          owner_member_id: string;
        }>`SELECT group_id, owner_member_id FROM lan_group_groups`
      : []
    ).map((group) => [group.group_id, group.owner_member_id]),
  );
  const rows = yield* sql<{
    readonly group_id: string;
    readonly requested_by: string;
    readonly draft_id: string;
    readonly tasks: string;
  }>`
    SELECT group_id, requested_by, draft_id, tasks FROM lan_group_drafts
  `;
  for (const row of rows) {
    const old = yield* decodeOldDraftTasks(row.tasks);
    const work = old.filter((task) => task.kind !== "review");
    const refs = new Set(work.map((task) => task.ref));
    const reviews = old.filter((entry) => entry.kind === "review" && Array.isArray(entry.reviews));
    const reviewed = new Map(reviews.map((entry) => [entry.ref, entry.reviews as unknown[]]));
    const tasks = work.map(({ kind: _kind, reviews: _reviews, ...task }) => {
      const reviewRow = reviews.findLast((entry) => reviewed.get(entry.ref)?.includes(task.ref));
      const named = reviewRow?.assignee;
      const isAssignee = Schema.is(LanGroupAssignee);
      const doer = isAssignee(task.assignee) ? lanGroupAssigneeKey(task.assignee) : null;
      const candidates = [
        named,
        { type: "member", memberId: row.requested_by },
        { type: "member", memberId: owners.get(row.group_id) },
        { type: "group-ai" },
      ];
      const reviewer = candidates
        .filter(isAssignee)
        .find((who) => lanGroupAssigneeKey(who) !== doer);
      const extra = Array.isArray(reviewRow?.waitsOn)
        ? reviewRow.waitsOn.filter((ref) => !reviewed.get(reviewRow.ref)?.includes(ref))
        : [];
      const waits = [...(Array.isArray(task.waitsOn) ? task.waitsOn : []), ...extra];
      return {
        ...task,
        review: { mode: "reviewer", reviewer },
        subRequirement: null,
        waitsOn: [
          ...new Set(
            waits
              .flatMap((ref) => reviewed.get(ref) ?? [ref])
              .filter((ref) => refs.has(ref) && ref !== task.ref),
          ),
        ],
      };
    });
    yield* sql`
      UPDATE lan_group_drafts SET tasks = ${yield* encodeDraftTasks(tasks)}
      WHERE draft_id = ${row.draft_id}
    `;
  }
});

/**
 * Requirements as their own rows, and each task's review, place and doc links. Boards from before
 * them move over once, in the same transaction as the new columns.
 */
const ensureRequirements = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS lan_group_requirements (
      requirement_id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      parent_id TEXT,
      title TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      requested_by TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      default_assignee TEXT,
      reviewer TEXT NOT NULL,
      waits_on TEXT NOT NULL DEFAULT '[]',
      order_no INTEGER NOT NULL DEFAULT 0,
      doc_links TEXT NOT NULL DEFAULT '[]',
      review_round INTEGER NOT NULL DEFAULT 0,
      review_progress TEXT,
      draft_id TEXT,
      source_message_id TEXT,
      archived_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_lan_group_requirements_group
    ON lan_group_requirements (group_id, created_at)
  `;
  const columns = new Set(
    (yield* sql<{ readonly name: string }>`PRAGMA table_info(lan_group_tasks)`).map(
      (column) => column.name,
    ),
  );
  if (columns.has("review")) return;
  for (const [name, definition] of [
    ["requirement_id", "TEXT"],
    ["review", `TEXT NOT NULL DEFAULT '{"mode":"none"}'`],
    ["review_round", "INTEGER NOT NULL DEFAULT 0"],
    ["review_progress", "TEXT"],
    ["order_no", "INTEGER NOT NULL DEFAULT 0"],
    ["doc_links", "TEXT NOT NULL DEFAULT '[]'"],
  ] as const) {
    yield* sql.unsafe(`ALTER TABLE lan_group_tasks ADD COLUMN ${name} ${definition}`);
  }
  yield* migrateToRequirements;
});

const OldTaskRow = Schema.Struct({
  task_id: Schema.String,
  group_id: Schema.String,
  requirement: Schema.NullOr(Schema.String),
  draft_id: Schema.NullOr(Schema.String),
  kind: Schema.String,
  assignee: Schema.fromJsonString(LanGroupAssignee),
  waits_on: Schema.fromJsonString(Schema.Array(Schema.String)),
  reviews: Schema.fromJsonString(Schema.Array(Schema.String)),
  requested_by: Schema.String,
  round_no: Schema.Number,
  progress: Schema.NullOr(Schema.String),
  source_message_id: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.fromJsonString(Schema.Struct({ parentTaskId: Schema.String }))),
  archived_at: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});
type OldTaskRow = typeof OldTaskRow.Type;

const encodeAssignee = Schema.encodeEffect(Schema.fromJsonString(LanGroupAssignee));
const encodeReview = Schema.encodeEffect(Schema.fromJsonString(LanGroupTaskReview));
const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

/**
 * One requirement per draft (never merged by title); a handed-out task goes where its parent is.
 * A live review task becomes the reviewer of its work, with its rounds and progress, and stays
 * behind archived. Work without a review stays done once delivered.
 */
const migrateToRequirements = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`SELECT * FROM lan_group_tasks ORDER BY created_at, rowid`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(OldTaskRow))),
  );
  const drafts = new Map(
    (yield* sql<{
      readonly draft_id: string;
      readonly title: string;
      readonly requested_by: string;
      readonly source_message_id: string | null;
    }>`SELECT draft_id, title, requested_by, source_message_id FROM lan_group_drafts`).map(
      (draft) => [draft.draft_id, draft],
    ),
  );
  const byId = new Map(rows.map((row) => [row.task_id, row]));
  const work = rows.filter((row) => row.kind !== "review");
  const requirementOf = new Map<string, string | null>();
  const placeOf = (row: OldTaskRow, depth = 0): string | null => {
    const known = requirementOf.get(row.task_id);
    if (known !== undefined) return known;
    let place: string | null = row.draft_id === null ? null : `req:${row.draft_id}`;
    const parent = row.origin === null ? undefined : byId.get(row.origin.parentTaskId);
    if (place === null && parent !== undefined && depth < 8) place = placeOf(parent, depth + 1);
    requirementOf.set(row.task_id, place);
    return place;
  };

  const groups = new Map<string, Array<OldTaskRow>>();
  for (const row of work) {
    if (row.draft_id === null) continue;
    const list = groups.get(row.draft_id) ?? [];
    list.push(row);
    groups.set(row.draft_id, list);
  }
  const orderInGroup = new Map<string, number>();
  for (const [draftId, tasks] of groups) {
    const first = tasks[0]!;
    const draft = drafts.get(draftId);
    const requestedBy = draft?.requested_by ?? first.requested_by;
    const order = orderInGroup.get(first.group_id) ?? 0;
    orderInGroup.set(first.group_id, order + 1);
    const archivedAt = tasks.map((task) => task.archived_at);
    yield* sql`
      INSERT INTO lan_group_requirements ${sql.insert({
        requirement_id: `req:${draftId}`,
        group_id: first.group_id,
        parent_id: null,
        title: first.requirement?.trim() || draft?.title || "Untitled requirement",
        details: "",
        requested_by: requestedBy,
        owner_id: requestedBy,
        default_assignee: null,
        reviewer: yield* encodeAssignee({
          type: "member",
          memberId: LanGroupMemberId.make(requestedBy),
        }),
        waits_on: "[]",
        order_no: order,
        doc_links: "[]",
        review_round: 0,
        review_progress: null,
        draft_id: draftId,
        source_message_id: draft?.source_message_id ?? first.source_message_id,
        // Off the board when every task of it was.
        archived_at: archivedAt.includes(null) ? null : archivedAt.toSorted().at(-1)!,
        created_at: first.created_at,
        updated_at: tasks
          .map((task) => task.updated_at)
          .toSorted()
          .at(-1)!,
      })}
    `;
  }

  // A live review hands its reviewer, rounds and progress to the work it checks.
  const reviewOf = new Map<string, OldTaskRow>();
  for (const row of rows) {
    if (row.kind !== "review" || row.archived_at !== null) continue;
    for (const id of row.reviews) {
      if (byId.get(id)?.kind === "work") reviewOf.set(id, row);
    }
  }
  const migratedAt = DateTime.formatIso(yield* DateTime.now);
  const offers =
    (yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'lan_group_job_offers'
    `).length > 0;
  for (const row of rows) {
    if (row.kind === "review" && row.archived_at === null) {
      yield* sql`UPDATE lan_group_tasks SET archived_at = ${migratedAt} WHERE task_id = ${row.task_id}`;
      // Its AI job is replaced by the review job of the work it checked; the machine hears so
      // when it reconnects, and its reports and verdict find nothing to change.
      if (offers) {
        yield* sql`
          UPDATE lan_group_job_offers SET decision = 'withdrawn', updated_at = ${migratedAt}
          WHERE task_id = ${row.task_id} AND (decision IS NULL OR decision = 'accept')
        `;
      }
    }
  }

  const siblings = new Map<string, number>();
  for (const row of work) {
    const place = placeOf(row);
    const key = `${row.group_id}\u0000${place ?? ""}`;
    const order = siblings.get(key) ?? 0;
    siblings.set(key, order + 1);
    const review = reviewOf.get(row.task_id);
    // Waiting on a review meant waiting on the work it checks to pass, which is that work done now.
    // What its review also waited on, the work now waits on itself: the review opens only then.
    const extra =
      review === undefined ? [] : review.waits_on.filter((id) => !review.reviews.includes(id));
    const waitsOn = [
      ...new Set(
        [...row.waits_on, ...extra].flatMap((id) => {
          const waited = byId.get(id);
          return waited?.kind === "review" ? waited.reviews : [id];
        }),
      ),
    ].filter((id) => id !== row.task_id);
    yield* sql`
      UPDATE lan_group_tasks
      SET requirement_id = ${place},
        review = ${yield* encodeReview(
          review === undefined ? { mode: "none" } : { mode: "reviewer", reviewer: review.assignee },
        )},
        review_round = ${review?.round_no ?? 0},
        review_progress = ${review?.progress ?? null},
        order_no = ${order},
        waits_on = ${yield* encodeIds(waitsOn)}
      WHERE task_id = ${row.task_id}
    `;
  }
});
