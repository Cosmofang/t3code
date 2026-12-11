import type {
  LanGroupMember,
  LanGroupMemberId,
  LanGroupMessage,
  LanGroupMessageId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  joinSeqs,
  messageReaders,
  readCount,
  readerLabels,
  readSeqToMark,
  seenUpTo,
} from "./chatRead";

const person = (id: string, name: string, readSeq?: number, jobTitle?: string): LanGroupMember => ({
  id: id as LanGroupMemberId,
  name,
  role: "member",
  client: "desktop",
  online: true,
  joinedAt: "2026-12-04T01:00:00.000Z",
  ai: null,
  ...(readSeq === undefined ? {} : { readSeq }),
  ...(jobTitle === undefined ? {} : { jobTitle }),
});

const joined = (seq: number, memberId: string): LanGroupMessage => ({
  id: `join-${seq}` as LanGroupMessageId,
  seq,
  author: { type: "system" },
  text: "",
  mentions: [],
  replyTo: null,
  card: { type: "member-event", event: "joined", memberId: memberId as LanGroupMemberId },
  createdAt: "2026-12-04T01:00:00.000Z",
  updatedAt: "2026-12-04T01:00:00.000Z",
});

const ME = "me" as LanGroupMemberId;

describe("messageReaders", () => {
  it("counts the other people whose read position reaches the message, never me", () => {
    const members = [
      person("me", "张三", 2),
      person("haiyan", "海燕", 9),
      person("li", "小李", 7),
      person("cosmo", "cosmo", 6),
      person("new", "新人"),
    ];
    const readers = messageReaders(members, ME, 7, new Map());
    expect(readers.read.map((member) => member.name)).toEqual(["海燕", "小李"]);
    expect(readers.unread.map((member) => member.name)).toEqual(["cosmo", "新人"]);
    expect(readCount(members, ME, 7, new Map())).toBe(2);
  });

  it("leaves out people who joined after the message, though they start with it read", () => {
    const members = [person("me", "张三", 50), person("late", "后来的人", 42)];
    const joins = joinSeqs([joined(3, "me"), joined(42, "late")]);
    expect(joins.get("late" as LanGroupMemberId)).toBe(42);
    expect(messageReaders(members, ME, 12, joins)).toEqual({ read: [], unread: [] });
    expect(readCount(members, ME, 12, joins)).toBe(0);
    // A message after the join counts once they read it.
    expect(messageReaders(members, ME, 42, joins).read).toEqual([]);
    expect(
      readCount([person("me", "张三", 50), person("late", "后来的人", 45)], ME, 45, joins),
    ).toBe(1);
  });
});

describe("readerLabels", () => {
  it("tells apart people who share a name, by job title or else a short id", () => {
    const labels = readerLabels([
      person("a1b2c3d4", "小李", 0, "前端"),
      person("e5f6a7b8", "小李"),
      person("c9d0e1f2", "海燕"),
    ]);
    expect([...labels.values()]).toEqual(["小李 (前端)", "小李 (#a7b8)", "海燕"]);
  });
});

describe("seenUpTo", () => {
  const said = (seq: number, memberId: string): LanGroupMessage => ({
    ...joined(seq, memberId),
    id: `m-${seq}` as LanGroupMessageId,
    author: { type: "member", memberId: memberId as LanGroupMemberId },
    card: null,
  });
  const messages = [said(6, "li"), said(7, "li"), said(8, "me"), said(9, "li"), said(10, "li")];

  it("stops at the first message that never showed, my own aside", () => {
    expect(seenUpTo(messages, 6, new Set([7, 9]), ME)).toBe(9);
    // 7 was scrolled past unseen: nothing after it counts either.
    expect(seenUpTo(messages, 6, new Set([9, 10]), ME)).toBe(6);
  });
});

describe("readSeqToMark", () => {
  const seen = {
    attentive: true,
    connected: true,
    seenSeq: 9,
    readSeq: 6,
    markedSeq: 6,
  };

  it("marks up to the newest message on screen while the window is in front", () => {
    expect(readSeqToMark(seen)).toBe(9);
    // Read one screen, not the end: that much counts.
    expect(readSeqToMark({ ...seen, seenSeq: 7 })).toBe(7);
    expect(readSeqToMark({ ...seen, attentive: false })).toBeNull();
    expect(readSeqToMark({ ...seen, connected: false })).toBeNull();
    expect(readSeqToMark({ ...seen, seenSeq: 5 })).toBeNull();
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
