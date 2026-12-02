import type { CachedMetadata, ReferenceCache } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import type { BranchTreeMetadata } from "../src/types";
import { buildBranchDocument } from "../src/storage/document";
import { linearizeTree } from "../src/storage/serializer";
import { groupTransferReferences, locateTransferBlocks, readTransferReferences } from "../src/storage/transferReferences";

function cached(text: string, token: string, link: string, offset = text.indexOf(token)): ReferenceCache {
  return { original: token, link, position: {
    start: { offset, line: 0, col: 0 }, end: { offset: offset + token.length, line: 0, col: 0 },
  } };
}
const metadata: BranchTreeMetadata = {
  version: 1, prefix: "Intro\n", blocks: [
    { id: "one", parentId: null, order: 0, content: "[[same]]", after: "\n\n" },
    { id: "two", parentId: null, order: 1, content: "[[same]]", after: "\n\n" },
  ],
};

describe("transfer reference collection", () => {
  it("locates duplicate card contents by exact serialization, including frontmatter offsets", () => {
    const body = linearizeTree(metadata).body;
    const text = buildBranchDocument("---\ntags: Arbor\n---\n", body, metadata);
    const ranges = locateTransferBlocks(text, metadata);
    expect(ranges.map(range => text.slice(range.start, range.end))).toEqual(["[[same]]", "[[same]]"]);
    expect(ranges[1].start).toBeGreaterThan(ranges[0].end);
    expect(() => locateTransferBlocks(text.replace("Intro", "Changed"), metadata)).toThrow("boundaries");
    expect(() => locateTransferBlocks(text.replace("[[same]]", "[[different]]"), metadata)).toThrow();
  });

  it("combines native links, embeds and explicit local Arbor URIs, retaining unresolved targets", () => {
    const text = '[[Page#Heading|alias]] ![[pic.png]] [missing](missing.md) [card](obsidian://arbor?file=Tree.md&block=one)';
    const resolve = vi.fn((link: string) => link === "missing.md" ? null : { path: link });
    const cache: CachedMetadata = {
      links: [cached(text, "[[Page#Heading|alias]]", "Page#Heading"), cached(text, "[missing](missing.md)", "missing.md")],
      embeds: [cached(text, "![[pic.png]]", "pic.png")],
    };
    const refs = readTransferReferences({ path: "source.md", text, cache }, resolve);
    expect(refs).toHaveLength(4);
    expect(refs.map(ref => ref.target)).toEqual([{ path: "Page#Heading" }, { path: "pic.png" }, null, { path: "Tree.md", blockId: "one" }]);
    expect(resolve).toHaveBeenCalledWith("Page#Heading", "source.md");
  });

  it("discards stale offsets and mismatched cache targets without searching for matching text", () => {
    const text = "[[Page]] [[Page]]";
    const resolve = vi.fn(() => ({ path: "Page.md" }));
    const cache: CachedMetadata = { links: [cached(text, "[[Page]]", "Page", 1), cached(text, "[[Page]]", "Wrong")] };
    expect(readTransferReferences({ path: "s.md", text, cache }, resolve)).toEqual([]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("validates encoded Markdown destinations and masks native code examples", () => {
    const text = '[file](A%20B.md#Heading%20one) `[[example]]` <!-- [[hidden]] --> \\[[escaped]]';
    const cache: CachedMetadata = { links: [
      cached(text, "[file](A%20B.md#Heading%20one)", "A B.md#Heading one"),
      cached(text, "[[example]]", "example"), cached(text, "[[hidden]]", "hidden"), cached(text, "[[escaped]]", "escaped"),
    ] };
    const refs = readTransferReferences({ path: "source.md", text, cache }, link => ({ path: link }));
    expect(refs).toHaveLength(1);
    expect(refs[0].target).toEqual({ path: "A B.md#Heading one" });
  });

  it("retains ambiguous Arbor URI candidates as unresolved instead of choosing a target", () => {
    const text = "[card](obsidian://arbor?file=A.md&file=B.md&block=one)";
    expect(readTransferReferences({ path: "s.md", text, cache: null }, () => null))
      .toEqual([{ start: 0, end: text.length, before: text, target: null }]);
  });

  it("ignores code, comments, escaped syntax, external links, other-vault and plain URIs", () => {
    const uri = "obsidian://arbor?file=A.md&block=one";
    const text = `\`[code](${uri})\`\n\`\`\`md\n[fenced](${uri})\n\`\`\`\n<!-- [comment](${uri}) -->\n%% [hidden](${uri}) %%\n\\[escaped](${uri})\n[other](${uri}&vault=Other)\n${uri}\n[external](https://example.com)\n[[https://example.com]]`;
    const cache: CachedMetadata = { links: [cached(text, "[external](https://example.com)", "https://example.com"), cached(text, "[[https://example.com]]", "https://example.com")] };
    expect(readTransferReferences({ path: "s.md", text, cache }, () => ({ path: "wrong.md" }))).toEqual([]);
  });

  it("groups only fully owned references and translates offsets to the card", () => {
    const refs = [
      { start: 10, end: 15, before: "[[x]]", target: null },
      { start: 18, end: 23, before: "[[x]]", target: null },
      { start: 0, end: 5, before: "[[x]]", target: null },
    ];
    expect([...groupTransferReferences(refs, [{ id: "a", start: 10, end: 20 }, { id: "b", start: 20, end: 30 }])])
      .toEqual([["a", [{ ...refs[0], start: 0, end: 5 }]]]);
    expect(groupTransferReferences(refs, [{ id: "a", start: 10, end: 20 }, { id: "b", start: 10, end: 20 }]).size).toBe(0);
  });
});
