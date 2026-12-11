import type {
  LanGroupId,
  LanGroupMessageCard,
  LanGroupRequirementId,
  LanGroupTaskId,
} from "@t3tools/contracts";

import type { LanGroupViewState } from "./client/reduce";

/** What the group board's right panel shows: a task, a requirement, or a whole review. */
export type LanGroupBoardSelection =
  | { readonly type: "task"; readonly taskId: LanGroupTaskId }
  | { readonly type: "requirement"; readonly requirementId: LanGroupRequirementId }
  | { readonly type: "review"; readonly requirementId: LanGroupRequirementId };

/**
 * Where the lines' screens meet. The group page (UI line, `./shell/`) renders the board tab
 * (board line, `./board/LanGroupBoardTab.tsx`) and each card message (AI line,
 * `./ai/LanGroupMessageCardView.tsx`) with these props. Owned by the contract.
 */
export interface LanGroupBoardTabProps {
  readonly groupId: LanGroupId;
  readonly view: LanGroupViewState;
  /** What is open on the right, e.g. a task after "查看" on a progress card. */
  readonly selected: LanGroupBoardSelection | null;
  readonly onSelect: (selection: LanGroupBoardSelection | null) => void;
}

export interface LanGroupMessageCardViewProps {
  readonly groupId: LanGroupId;
  readonly card: LanGroupMessageCard;
  readonly view: LanGroupViewState;
  /** Switches the page to the board tab with this task's detail open. */
  readonly onOpenTask: (taskId: LanGroupTaskId) => void;
}
