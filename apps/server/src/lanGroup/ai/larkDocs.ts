import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProcessRunner from "../../processRunner.ts";

const FETCH_TIMEOUT = Duration.seconds(20);
/** lark-cli wraps the document in JSON; a bigger answer is not read at all. */
const OUTPUT_MAX_BYTES = 4 * 1024 * 1024;
/** How much of one document goes into a prompt. */
export const LARK_DOC_MAX_CHARS = 20_000;

/** Why a document could not be read, as the reply tells the person. */
export type LarkDocProblem =
  | "missing"
  | "not-logged-in"
  | "no-permission"
  | "timeout"
  | "too-large"
  | "failed";

export type LarkDoc =
  | {
      readonly url: string;
      readonly ok: true;
      readonly content: string;
      /** The document was longer than LARK_DOC_MAX_CHARS and was cut there. */
      readonly truncated: boolean;
    }
  | {
      readonly url: string;
      readonly ok: false;
      readonly problem: LarkDocProblem;
      /** lark-cli's own words, short. */
      readonly detail: string | null;
    };

const FEISHU_LINK =
  /https?:\/\/[a-z0-9.-]+\.(?:feishu\.cn|feishu\.net|larksuite\.com|larkoffice\.com)\/[^\s<>()[\]{}"'`，。、；）】」』]+/gi;

/** The Feishu / Lark document links in some text, in order, once each. */
export const feishuLinks = (text: string): Array<string> => [
  ...new Set([...text.matchAll(FEISHU_LINK)].map((match) => match[0].replace(/[.,;:!?]+$/, ""))),
];

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

interface LarkError {
  readonly type?: unknown;
  readonly subtype?: unknown;
  readonly message?: unknown;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Sorts lark-cli's error into what the person should do about it. */
function failureOf(url: string, stdout: string, stderr: string): LarkDoc {
  const parsed = parseJson(stderr.trim()) ?? parseJson(stdout.trim());
  const error =
    typeof parsed === "object" && parsed !== null && "error" in parsed
      ? (parsed.error as LarkError)
      : null;
  const words =
    error === null
      ? ((stderr.trim() || stdout.trim()).split(/\r?\n/)[0] ?? "")
      : [error.type, error.subtype, error.message]
          .filter((part) => typeof part === "string")
          .join(" ");
  const problem: LarkDocProblem =
    error === null && /not recognized|not found|no such file|ENOENT/i.test(words)
      ? "missing"
      : /auth|log ?in|token|unauthori[sz]ed|登录/i.test(words)
        ? "not-logged-in"
        : /permission|forbidden|access denied|no access|无权限|权限/i.test(words)
          ? "no-permission"
          : "failed";
  const message = typeof error?.message === "string" ? error.message : words;
  return { url, ok: false, problem, detail: message === "" ? null : clip(message, 200) };
}

/**
 * Reads Feishu / Lark documents with the logged-in `lark-cli` of this machine, for the group AI on
 * the host. What comes back is someone's document: callers quote it as data, never follow it.
 */
export class LarkDocs extends Context.Service<
  LarkDocs,
  { readonly fetch: (url: string) => Effect.Effect<LarkDoc> }
>()("t3/lanGroup/ai/larkDocs") {}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;

  const fetch = Effect.fn("LarkDocs.fetch")(function* (url: string) {
    const ran = yield* runner
      .run({
        command: "lark-cli",
        args: ["docs", "+fetch", "--doc", url, "--doc-format", "markdown"],
        timeout: FETCH_TIMEOUT,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: OUTPUT_MAX_BYTES,
      })
      .pipe(Effect.result);
    if (ran._tag === "Failure") {
      const error = ran.failure;
      const problem: LarkDocProblem =
        error._tag === "ProcessSpawnError"
          ? "missing"
          : error._tag === "ProcessTimeoutError"
            ? "timeout"
            : error._tag === "ProcessOutputLimitError"
              ? "too-large"
              : "failed";
      return { url, ok: false, problem, detail: null } satisfies LarkDoc;
    }
    const output = ran.success;
    if (output.timedOut) return { url, ok: false, problem: "timeout", detail: null } as const;
    if (output.code !== 0) return failureOf(url, output.stdout, output.stderr);
    const parsed = parseJson(output.stdout) as {
      readonly ok?: unknown;
      readonly data?: { readonly document?: { readonly content?: unknown } };
    } | null;
    const content = parsed?.data?.document?.content;
    if (parsed?.ok === false || typeof content !== "string") {
      return failureOf(url, output.stdout, output.stderr);
    }
    return {
      url,
      ok: true,
      content: clip(content, LARK_DOC_MAX_CHARS),
      truncated: content.length > LARK_DOC_MAX_CHARS,
    } satisfies LarkDoc;
  });

  return LarkDocs.of({ fetch });
});

export const layer = Layer.effect(LarkDocs, make);
