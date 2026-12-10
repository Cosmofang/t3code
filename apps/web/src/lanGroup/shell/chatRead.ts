import type { LanGroupMember, LanGroupMemberId } from "@t3tools/contracts";

/** The people other than me who have read the message at `seq`, and those who have not yet. */
export function messageReaders(
  members: ReadonlyArray<LanGroupMember>,
  me: LanGroupMemberId,
  seq: number,
): {
  readonly read: ReadonlyArray<LanGroupMember>;
  readonly unread: ReadonlyArray<LanGroupMember>;
} {
  const others = members.filter((member) => member.id !== me);
  return {
    read: others.filter((member) => (member.readSeq ?? 0) >= seq),
    unread: others.filter((member) => (member.readSeq ?? 0) < seq),
  };
}

/**
 * How far to move my read position: to the newest message, but only once the person can see it
 * (window in front, chat scrolled to the bottom) and the group is reachable. A mark that failed
 * resets `markedSeq`, so it goes out again once the connection is back.
 */
export function readSeqToMark(input: {
  readonly attentive: boolean;
  readonly atBottom: boolean;
  readonly connected: boolean;
  readonly latestSeq: number;
  readonly readSeq: number;
  readonly markedSeq: number;
}): number | null {
  if (!input.attentive || !input.atBottom || !input.connected) return null;
  if (input.latestSeq <= input.readSeq || input.latestSeq <= input.markedSeq) return null;
  return input.latestSeq;
}
