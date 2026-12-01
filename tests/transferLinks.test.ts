import { describe, expect, it } from "vitest";
import { applyLinkReplacements, rewriteTransferLinks, TransferReference } from "../src/storage/transferLinks";

function reference(text: string, token: string, path: string, anchor?: string): TransferReference {
  return { start: text.indexOf(token), end: text.indexOf(token) + token.length, before: token, target: { path, anchor } };
}

describe("transfer links", () => {
  it("rebases Markdown images, preserving title, query and encoded paths", () => {
    const text = '![pic](../Images/a%20b.png?size=2 "Title")';
    expect(rewriteTransferLinks(text, [reference(text, text, "Images/a b.png")], "New/Deep/copy.md", t => t).text)
      .toBe('![pic](../../Images/a%20b.png?size=2 "Title")');
  });
  it("maps wiki aliases and local Markdown anchors to the new card", () => {
    const text = "![[source#Old|alias]] [child](#old)";
    const refs = [reference(text, "![[source#Old|alias]]", "source.md", "#Old"), reference(text, "[child](#old)", "source.md", "#old")];
    expect(rewriteTransferLinks(text, refs, "B/copy.md", () => ({ path: "B/copy.md", anchor: "#^new" })).text)
      .toBe("![[B/copy.md#^new|alias]] [child](#^new)");
  });
  it("leaves stale, unresolved, overlapping and unsupported tokens untouched with warnings", () => {
    for (const refs of [
      [{ ...reference("[[x]]", "[[x]]", "x.md"), before: "[[y]]" }],
      [{ ...reference("[[x]]", "[[x]]", "x.md"), target: null }],
      [reference("[[x]]", "[[x]]", "x.md"), reference("[[x]]", "[[x]]", "x.md")],
      [{ start: 0, end: 5, before: "[[x]]", target: { path: "x.md", anchor: "bad" } }],
    ]) {
      const result = rewriteTransferLinks("[[x]]", refs, "new.md", t => t);
      expect(result.text).toBe("[[x]]");
      expect(result.warnings.length).toBeGreaterThan(0);
    }
  });
  it("never rewrites literal code or comments", () => {
    const text = "`[[a]]`\n```md\n[[b]]\n```\n<!-- [[c]] -->\n%% [[d]] %%";
    const refs = ["a", "b", "c", "d"].map(name => reference(text, `[[${name}]]`, `${name}.md`));
    expect(rewriteTransferLinks(text, refs, "new.md", () => ({ path: "moved.md" })).text).toBe(text);
  });
  it("discovers Arbor URI Markdown links but not pasted URLs; preserves other parameters", () => {
    const uri = "obsidian://arbor?file=A%2Fsource.md&block=old&extra=keep";
    const text = `[label](${uri}) ${uri}`;
    const mapped = rewriteTransferLinks(text, [], "B/copy.md", t => {
      expect(t).toEqual({ path: "A/source.md", blockId: "old" });
      return { path: "B/copy.md", blockId: "new" };
    });
    expect(mapped.text).toBe(`[label](obsidian://arbor?file=B%2Fcopy.md&block=new&extra=keep) ${uri}`);
    expect(rewriteTransferLinks(text, [], "B/copy.md", () => ({ path: "B/copy.md", anchor: "#^plain" })).text)
      .toBe(`[label](#^plain) ${uri}`);
  });
  it("guards exact ranges before applying edits", () => {
    expect(() => applyLinkReplacements("abc", [{ start: 0, end: 1, before: "b", after: "x" }])).toThrow();
    expect(() => applyLinkReplacements("abc", [{ start: 0, end: 2, before: "ab", after: "x" }, { start: 1, end: 3, before: "bc", after: "y" }])).toThrow();
  });
  it("preserves angled syntax and escaped labels, handles balanced parentheses and Unicode", () => {
    const text = '[a\\]b](<../Assets/тест (1).png> "caption")\r\n[x](../Notes/a(b).md#Old)';
    const first = text.split("\r\n")[0];
    const second = text.split("\r\n")[1];
    const result = rewriteTransferLinks(text, [reference(text, first, "Assets/тест (1).png"), reference(text, second, "Notes/a(b).md", "#Old")], "New/copy.md", t => t);
    expect(result.text).toBe('[a\\]b](<../Assets/%D1%82%D0%B5%D1%81%D1%82%20%281%29.png> "caption")\r\n[x](../Notes/a%28b%29.md#Old)');
    expect(result.warnings).toEqual([]);
  });
  it("rejects reference-style links and ambiguous Arbor queries without guessing", () => {
    const text = "[x][ref] [x](obsidian://arbor?file=a.md&file=b.md&block=x)";
    const refs = [reference(text, "[x][ref]", "a.md")];
    const result = rewriteTransferLinks(text, refs, "copy.md", t => ({ ...t, blockId: "new" }));
    expect(result.text).toBe(text);
    expect(result.warnings).toHaveLength(2);
  });
  it("does not discover escaped Arbor URI links", () => {
    const text = "\\[label](obsidian://arbor?file=a.md&block=x)";
    expect(rewriteTransferLinks(text, [], "copy.md", () => ({ path: "moved.md" })).text).toBe(text);
  });
  it("preserves existing encoded fragments when only rebasing the path", () => {
    const text = "[heading](a.md#Heading%20one)";
    expect(rewriteTransferLinks(text, [reference(text, text, "A/a.md", "#Heading%20one")], "B/copy.md", t => t).text)
      .toBe("[heading](../A/a.md#Heading%20one)");
  });
});
