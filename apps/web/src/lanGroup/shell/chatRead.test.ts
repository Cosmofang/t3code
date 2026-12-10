import type { LanGroupMember, LanGroupMemberId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { messageReaders, readSeqToMark } from "./chatRead";

const person = (id: string, name: string, readSeq?: number): LanGroupMember => ({
  id: id as LanGroupMemberId,
  name,
  role: "member",
  client: "desktop",
  online: true,
  joinedAt: "2026-12-04T01:00:00.000Z",
  ai: null,
  ...(readSeq === undefined ? {} : { readSeq }),
});

describe("messageReaders", () => {
  it("counts the other people whose read position reaches the message, never me", () => {
    const members = [
      person("me", "张三", 2),
      person("haiyan", "海燕", 9),
      person("li", "小李", 7),
      person("cosmo", "cosmo", 6),
      person("new", "新人"),
    ];
    const readers = messageReaders(members, "me" as LanGroupMemberId, 7);
    expect(readers.read.map((member) => member.name)).toEqual(["海燕", "小李"]);
    expect(readers.unread.map((member) => member.name)).toEqual(["cosmo", "新人"]);
  });
});

describe("readSeqToMark", () => {
  const seen = {
    attentive: true,
    atBottom: true,
    connected: true,
    latestSeq: 9,
    readSeq: 6,
    markedSeq: 6,
  };

  it("marks the newest message only when it is on screen and the group is reachable", () => {
    expect(readSeqToMark(seen)).toBe(9);
    expect(readSeqToMark({ ...seen, atBottom: false })).toBeNull();
    expect(readSeqToMark({ ...seen, attentive: false })).toBeNull();
    expect(readSeqToMark({ ...seen, connected: false })).toBeNull();
    expect(readSeqToMark({ ...seen, readSeq: 9, markedSeq: 9 })).toBeNull();
  });

  it("sends a mark again after it failed, once the connection is back", () => {
    // In flight or done: no second mark for the same message.
    expect(readSeqToMark({ ...seen, markedSeq: 9 })).toBeNull();
    // The failed mark reset `markedSeq`; offline it waits, connected it goes out again.
    expect(readSeqToMark({ ...seen, connected: false, markedSeq: 6 })).toBeNull();
    expect(readSeqToMark({ ...seen, markedSeq: 6 })).toBe(9);
  });
});
