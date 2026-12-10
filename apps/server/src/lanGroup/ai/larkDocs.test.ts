import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../../processRunner.ts";
import { feishuLinks, LARK_DOC_MAX_CHARS, LarkDocs, layer } from "./larkDocs.ts";

const URL = "https://acme.feishu.cn/docx/AbC123";

const output = (
  fields: Partial<ProcessRunner.ProcessRunOutput>,
): ProcessRunner.ProcessRunOutput => ({
  stdout: "",
  stderr: "",
  code: 0 as never,
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
  ...fields,
});

/** lark-cli as a fake process: what it was run with, and what it answers. */
const fetchWith = (
  answer: Effect.Effect<ProcessRunner.ProcessRunOutput, ProcessRunner.ProcessRunError>,
) => {
  const runs: Array<ProcessRunner.ProcessRunInput> = [];
  const runner = Layer.succeed(ProcessRunner.ProcessRunner, {
    run: (input) => Effect.sync(() => runs.push(input)).pipe(Effect.andThen(answer)),
  });
  return LarkDocs.use((docs) => docs.fetch(URL)).pipe(
    Effect.provide(layer.pipe(Layer.provide(runner))),
    Effect.map((doc) => ({ doc, runs })),
  );
};

it.effect("reads a document as markdown with arguments as a list, cut at the cap", () =>
  Effect.gen(function* () {
    const { doc, runs } = yield* fetchWith(
      Effect.succeed(
        output({
          stdout: JSON.stringify({
            ok: true,
            data: { document: { content: "# 订单导出 PRD\n字段见表 3" } },
          }),
        }),
      ),
    );
    assert.deepStrictEqual(doc, {
      url: URL,
      ok: true,
      content: "# 订单导出 PRD\n字段见表 3",
      truncated: false,
    });
    assert.deepStrictEqual(
      [runs[0]?.command, runs[0]?.args],
      ["lark-cli", ["docs", "+fetch", "--doc", URL, "--doc-format", "markdown"]],
    );
    assert.isDefined(runs[0]?.timeout);

    const long = yield* fetchWith(
      Effect.succeed(
        output({
          stdout: JSON.stringify({
            ok: true,
            data: { document: { content: "长".repeat(LARK_DOC_MAX_CHARS + 10) } },
          }),
        }),
      ),
    );
    assert.isTrue(long.doc.ok && long.doc.truncated);
    assert.strictEqual(long.doc.ok ? long.doc.content.length : 0, LARK_DOC_MAX_CHARS);
  }),
);

it.effect("tells apart not logged in, no access, a timeout and a missing lark-cli", () =>
  Effect.gen(function* () {
    const failed = (stderr: string) =>
      fetchWith(Effect.succeed(output({ code: 1 as never, stderr }))).pipe(
        Effect.map(({ doc }) => (doc.ok ? null : doc.problem)),
      );
    const error = (type: string, message: string) =>
      JSON.stringify({ ok: false, error: { type, subtype: "unknown", code: 1, message } });
    assert.strictEqual(
      yield* failed(error("auth", "No user token. Run lark-cli auth login first.")),
      "not-logged-in",
    );
    assert.strictEqual(
      yield* failed(error("api", "No permission to access this document.")),
      "no-permission",
    );
    const other = yield* fetchWith(
      Effect.succeed(output({ code: 1 as never, stderr: error("api", "document not found") })),
    );
    assert.deepStrictEqual(other.doc, {
      url: URL,
      ok: false,
      problem: "failed",
      detail: "document not found",
    });

    const late = yield* fetchWith(Effect.succeed(output({ code: null, timedOut: true })));
    assert.deepStrictEqual(late.doc, { url: URL, ok: false, problem: "timeout", detail: null });

    const missing = yield* fetchWith(
      Effect.fail(
        new ProcessRunner.ProcessSpawnError({
          command: "lark-cli",
          argumentCount: 6,
          cause: new Error("spawn lark-cli ENOENT"),
        }),
      ),
    );
    assert.strictEqual(missing.doc.ok ? null : missing.doc.problem, "missing");
  }),
);

it("finds Feishu and Lark document links in chat text, once each", () => {
  assert.deepStrictEqual(
    feishuLinks(
      `按 ${URL}，和 https://acme.larksuite.com/wiki/X9。再看 ${URL} 和 https://example.com/a`,
    ),
    [URL, "https://acme.larksuite.com/wiki/X9"],
  );
});
