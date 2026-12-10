import type { LanGroupMember, LanGroupMemberId } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { browserFileUrl, localFilePath } from "./attachments";
import { inertRanges, LanGroupMarkdown } from "./LanGroupMarkdown";
import { mentionCandidates, mentionKey } from "./mentions";

const ZHANG = "zhang" as LanGroupMemberId;
const members: ReadonlyArray<LanGroupMember> = [
  {
    id: ZHANG,
    name: "张三",
    role: "owner",
    client: "desktop",
    online: true,
    joinedAt: "2026-12-04T00:00:00.000Z",
    ai: null,
  },
];
const candidates = mentionCandidates(members);
const render = (text: string) =>
  renderToStaticMarkup(
    <LanGroupMarkdown
      text={text}
      mentions={[{ type: "member", memberId: ZHANG }]}
      candidates={candidates}
      myKey={mentionKey({ type: "member", memberId: ZHANG })}
    />,
  );

describe("LanGroupMarkdown", () => {
  it("renders Markdown with links that open a new window and no remote images or HTML", () => {
    const html = render(
      "**导出** [文档](https://example.com/doc) ![截图](https://evil.example/x.png) <b>raw</b> [本机](file:///etc/passwd)",
    );
    expect(html).toContain("<strong>导出</strong>");
    expect(html).toContain(
      '<a href="https://example.com/doc" target="_blank" rel="noopener noreferrer"',
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("截图");
    expect(html).not.toContain("<b>");
    expect(html).toContain("&lt;b&gt;raw");
    expect(html).not.toContain("file:///");
  });

  it("highlights mentions in the text, but not inside code or links", () => {
    const html = render("@张三 看 `@张三` 和 [@张三](https://example.com)");
    expect(html.match(/bg-primary\/10/g)).toHaveLength(1);
    expect(html).toContain("<code");
  });

  it("keeps an earlier mention highlighted after the person is renamed, as it was written", () => {
    const renamed = mentionCandidates([{ ...members[0]!, name: "张小三" }]);
    const mention = { type: "member" as const, memberId: ZHANG };
    const html = renderToStaticMarkup(
      <LanGroupMarkdown
        text="@张三 看一下"
        mentions={[mention]}
        mentionSpans={[{ mention, start: 0, end: 3 }]}
        candidates={renamed}
        myKey={mentionKey(mention)}
      />,
    );
    expect(html).toMatch(/<span class="[^"]*bg-primary\/10[^"]*">@张三<\/span>/);
    expect(html).not.toContain("张小三");
  });

  it("finds the code and links an @ does not count in", () => {
    const text = "a `@x` b [@y](https://e.com) c";
    const ranges = inertRanges(text);
    expect(ranges.map(([start, end]) => text.slice(start, end))).toEqual([
      "`@x`",
      "[@y](https://e.com)",
    ]);
  });
});

describe("file addresses", () => {
  it("names the group port's file route for the browser page and this app's own for the desktop", () => {
    expect(browserFileUrl("g 1" as never, "a/1")).toBe(
      "/lan-group/v1/attachments/a%2F1?group=g%201",
    );
    expect(localFilePath("g 1" as never, "a/1")).toBe("/api/lan-group/attachments/g%201/a%2F1");
  });
});
