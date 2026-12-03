import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  inferProjectTitleFromPath,
  resolveProjectPathForDispatch,
} from "@t3tools/client-runtime/state/projects";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { m } from "../i18n/messages";
import { newProjectId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { waitForProject } from "./entities";
import { projectEnvironment } from "./projects";
import { environmentServerConfigsAtom } from "./server";
import { vcsEnvironment } from "./vcs";

// One choice for new projects, folders that add their directory, and threads turned into projects.
const CREATE_GIT_REPOSITORY_KEY = "t3code:create-git-repository";

/** Whether a new project folder starts as a Git repository: the last choice, off until one is made. */
export function useCreateGitRepositoryChoice() {
  return useLocalStorage(CREATE_GIT_REPOSITORY_KEY, false, Schema.Boolean);
}

/**
 * Whether the server takes a location and a Git choice for new projects, and a name for a thread
 * turned into a project. An older one ignores them, so the choice is not offered there.
 */
export function useSupportsProjectCreateOptions(environmentId: EnvironmentId | null): boolean {
  const configs = useAtomValue(environmentServerConfigsAtom);
  if (environmentId === null) return false;
  return configs.get(environmentId)?.environment.capabilities.projectCreateOptions === true;
}

function failureMessage(result: AtomCommandResult<unknown, unknown>): string {
  if (result._tag === "Success") return "";
  const failure = squashAtomCommandFailure(result);
  return failure instanceof Error && failure.message.trim() !== ""
    ? failure.message
    : m(msg("An error occurred."));
}

/** Starts a Git repository in `cwd`; resolves to why it failed, or null. */
export async function initializeGitRepository(
  environmentId: EnvironmentId,
  cwd: string,
): Promise<string | null> {
  const result = await runAtomCommand(
    appAtomRegistry,
    vcsEnvironment.init,
    { environmentId, input: { cwd } },
    { label: "initialize git", reportFailure: false },
  );
  if (result._tag === "Success" || isAtomCommandInterrupted(result)) return null;
  return failureMessage(result);
}

/** Says the project exists but its Git repository does not. */
export function toastProjectWithoutGit(name: string, error: string): void {
  toastManager.add(
    stackedThreadToast({
      type: "warning",
      title: m(msg("Created {name} without a Git repository", { name })),
      description: m(msg("{error} Use Initialize Git in the project to try again.", { error })),
    }),
  );
}

/**
 * Adds `directory` as a project, creating the folder when it is missing, and starts a Git
 * repository in it when asked. Toasts what fails; resolves to the project's directory as the
 * server stored it, or null when there is no project.
 */
export async function addDirectoryAsProject(input: {
  readonly environmentId: EnvironmentId;
  readonly directory: string;
  readonly initializeGit: boolean;
}): Promise<string | null> {
  const workspaceRoot = resolveProjectPathForDispatch(input.directory);
  const title = inferProjectTitleFromPath(workspaceRoot);
  const projectId = newProjectId();
  const created = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.create,
    {
      environmentId: input.environmentId,
      input: {
        projectId,
        title,
        workspaceRoot,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    },
    { label: "add project", reportFailure: false },
  );
  if (created._tag === "Failure") {
    if (!isAtomCommandInterrupted(created)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not add {directory} as a project", { directory: workspaceRoot })),
          description: failureMessage(created),
        }),
      );
    }
    return null;
  }
  // The server expands "~" and stores the full path; the folder must name the same one.
  const project = await waitForProject(scopeProjectRef(input.environmentId, projectId)).catch(
    () => null,
  );
  const root = project?.workspaceRoot ?? workspaceRoot;
  if (input.initializeGit) {
    const gitError = await initializeGitRepository(input.environmentId, root);
    if (gitError !== null) toastProjectWithoutGit(title, gitError);
  }
  return root;
}

/** The No project thread whose "Turn into project" dialog is open. */
export const turnIntoProjectRequestAtom = Atom.make<ScopedThreadRef | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-turn-into-project-request"),
);

export function requestTurnThreadIntoProject(threadRef: ScopedThreadRef | null): void {
  appAtomRegistry.set(turnIntoProjectRequestAtom, threadRef);
}
