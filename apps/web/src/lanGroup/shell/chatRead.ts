import type { LanGroupMember, LanGroupMemberId, LanGroupMessage } from "@t3tools/contracts";

/**
 * Where each member's join message sits. A member starts with the history before it marked read,
 * so it says which messages they could have read. A join older than the messages on hand, or the
 * owner's (which has none), is before all of them.
 */
export function joinSeqs(messages: ReadonlyArray<LanGroupMessage>): Map<LanGroupMemberId, number> {
  const joins = new Map<LanGroupMemberId, number>();
  for (const message of messages) {
    if (message.card?.type === "member-event" && message.card.event === "joined") {
      joins.set(message.card.memberId, message.seq);
    }
  }
  return joins;
}

/** The people other than me who were in the group when the message at `seq` was posted. */
function audience(
  members: ReadonlyArray<LanGroupMember>,
  me: LanGroupMemberId,
  seq: number,
  joins: ReadonlyMap<LanGroupMemberId, number>,
) {
  return members.filter((member) => member.id !== me && seq > (joins.get(member.id) ?? 0));
}

const hasRead = (member: LanGroupMember, seq: number) => (member.readSeq ?? 0) >= seq;

/** How many of them have read it; cheap enough for every message on every render. */
export function readCount(
  members: ReadonlyArray<LanGroupMember>,
  me: LanGroupMemberId,
  seq: number,
  joins: ReadonlyMap<LanGroupMemberId, number>,
): number {
  return audience(members, me, seq, joins).filter((member) => hasRead(member, seq)).length;
}

/** Of them, who has read the message at `seq` and who has not yet. */
export function messageReaders(
  members: ReadonlyArray<LanGroupMember>,
  me: LanGroupMemberId,
  seq: number,
  joins: ReadonlyMap<LanGroupMemberId, number>,
): {
  readonly read: ReadonlyArray<LanGroupMember>;
  readonly unread: ReadonlyArray<LanGroupMember>;
} {
  const others = audience(members, me, seq, joins);
  return {
    read: others.filter((member) => hasRead(member, seq)),
    unread: others.filter((member) => !hasRead(member, seq)),
  };
}

/** Each member's name, with their job title or the end of their id where names collide. */
export function readerLabels(
  members: ReadonlyArray<LanGroupMember>,
): Map<LanGroupMemberId, string> {
  const counts = new Map<string, number>();
  for (const member of members) counts.set(member.name, (counts.get(member.name) ?? 0) + 1);
  return new Map(
    members.map((member) => [
      member.id,
      (counts.get(member.name) ?? 0) < 2
        ? member.name
        : `${member.name} (${member.jobTitle ?? `#${member.id.slice(-4)}`})`,
    ]),
  );
}

/**
 * The newest message after `readSeq` up to which every message has been on screen (`seen`), or
 * was mine. One I scrolled past without it showing stops the run, so it is never marked read.
 */
export function seenUpTo(
  messages: ReadonlyArray<LanGroupMessage>,
  readSeq: number,
  seen: ReadonlySet<number>,
  me: LanGroupMemberId,
): number {
  let upTo = readSeq;
  for (const message of messages) {
    if (message.seq <= readSeq) continue;
    const mine = message.author.type === "member" && message.author.memberId === me;
    if (!mine && !seen.has(message.seq)) break;
    upTo = message.seq;
  }
  return upTo;
}

/**
 * How far to move my read position: to the newest message that has been on screen while the
 * window was in front (`seenSeq`), and only while the group is reachable. A mark that failed
 * resets `markedSeq`, so it goes out again once the connection is back.
 */
export function readSeqToMark(input: {
  readonly attentive: boolean;
  readonly connected: boolean;
  readonly seenSeq: number;
  readonly readSeq: number;
  readonly markedSeq: number;
}): number | null {
  if (!input.attentive || !input.connected) return null;
  if (input.seenSeq <= input.readSeq || input.seenSeq <= input.markedSeq) return null;
  return input.seenSeq;
}
