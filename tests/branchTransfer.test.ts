import { describe, expect, it } from "vitest";
import { buildBranchTransfer, type BranchTransferOptions } from "../src/model/branchTransfer";
import { parseBranchDocument } from "../src/storage/document";
import { loadImportedBranchDocument } from "../src/storage/reconcile";
import { getActiveOutputProfile, resolveOutputStates } from "../src/outputProfiles";
import { resolveBlockColors } from "../src/model/blockAppearance";
import { fixtureOutput, fixtureTree } from "./helpers/arborFixtures";

const options: BranchTransferOptions = { operation: "copy", format: "arbor", rootId: "first", sourcePath: "Old/source.md", destinationPath: "New/Branch note.md" };
function allocator() { let n = 0; return () => `new-${++n}`; }

describe("branch note projection", () => {
  it.each([["flat", "First\n\nLeaf"], ["nested", "- First\n\n  - Leaf"]] as const)(
    "creates a %s Markdown copy without the source prefix, siblings or profile filtering", (layout, expected) => {
      const source = fixtureTree();
      source.prefix = "Original preface\n\n";
      const before = JSON.stringify(source);
      const output = buildBranchTransfer(source, fixtureOutput(), { ...options, format: "markdown", layout }, allocator());

      expect(output.destinationText).toBe(expected);
      expect(output.sourceResult).toBeNull();
      expect(output.destinationOutputState).toBeNull();
      expect(JSON.stringify(source)).toBe(before);
    }
  );

  it.each(["copy", "move"] as const)("keeps shape, effective appearance/profile and collapsed state in an Arbor %s", operation => {
    const source = fixtureTree();
    source.blocks[0].appearance = { branchColor: "#123456" };
    source.blocks[1].appearance = { cardColor: "#abcdef" };
    source.blocks[1].collapsed = true;
    const profile = fixtureOutput();
    profile.profiles[0].rules.push({ blockId: "leaf", state: "include" });
    const before = JSON.stringify({ source, profile });
    const result = buildBranchTransfer(source, profile, { ...options, operation }, allocator());
    const parsed = loadImportedBranchDocument(result.destinationText);
    const rootId = operation === "move" ? "first" : "new-1", leafId = operation === "move" ? "leaf" : "new-2";
    expect(parsed.metadata.blocks.slice(0, 2)).toMatchObject([
      { id: rootId, parentId: null, order: 0, content: "First", collapsed: true },
      { id: leafId, parentId: rootId, order: 0, content: "Leaf" }
    ]);
    expect(parsed.metadata.prefix).toBe("");
    expect(resolveBlockColors(parsed.metadata).get(rootId)?.color).toBe("#abcdef");
    expect(resolveBlockColors(parsed.metadata).get(leafId)?.color).toBe("#123456");
    const projected = resolveOutputStates(parsed.metadata, getActiveOutputProfile(parsed.outputState));
    expect([projected.get(rootId)?.included, projected.get(leafId)?.included]).toEqual([false, true]);
    expect(result.oldToNewTargets.leaf.blockId).toBe(leafId);
    expect(JSON.stringify({ source, profile })).toBe(before);
    if (operation === "move") {
      expect(result.sourceResult?.metadata.blocks.map(block => block.id)).toEqual(["root", "new-1", "second"]);
      expect(result.sourceResult?.metadata.blocks[1]).toMatchObject({
        parentId: "root", order: 0, content: "[Open moved branch](obsidian://arbor?file=New%2FBranch%20note.md&block=first)"
      });
      expect(parsed.metadata.blocks[2].content).toContain("obsidian://arbor?file=Old%2Fsource.md&block=new-1");
    } else {
      expect(result.sourceResult).toBeNull();
      expect(parsed.metadata.blocks).toHaveLength(2);
    }
  });

  it("keeps cross-folder links and maps internal Arbor links to a fresh plain Markdown anchor", () => {
    const source = fixtureTree();
    const note = "[leaf](obsidian://arbor?file=Old%2Fsource.md&block=leaf)";
    const outside = "[outside](obsidian://arbor?file=Old%2Fsource.md&block=second)";
    const embed = "![asset](photo.png?size=2)";
    source.blocks[1].content = `${note}\n${outside}\n${embed}\n\nExisting ^branch-1`;
    const references = new Map([["first", [{ start: note.length + outside.length + 2, end: note.length + outside.length + embed.length + 2, before: embed, target: { path: "Old/photo.png" } }]]]);
    const result = buildBranchTransfer(source, fixtureOutput(), { ...options, operation: "move", format: "markdown", references }, allocator());

    expect(result.destinationText).toContain("[leaf](#^branch-2)");
    expect(result.destinationText).toContain(outside);
    expect(result.destinationText).toContain("![asset](../Old/photo.png?size=2)");
    expect(result.destinationText).toContain("Leaf\n\n^branch-2");
    expect(result.destinationText).toMatch(/^\[Back to source\]\(\.\.\/Old\/source.md\)\n\n/);
    expect(result.sourceResult?.metadata.blocks[1].content).toBe("[Open moved branch](../New/Branch%20note.md)");
    expect(result.oldToNewTargets.leaf).toEqual({ path: "New/Branch note.md", anchor: "#^branch-2" });
    expect(parseBranchDocument(result.destinationText).metadata).toBeNull();
  });

  it("refuses an unsafe destination or colliding block ID before producing a plan", () => {
    expect(() => buildBranchTransfer(fixtureTree(), fixtureOutput(), { ...options, destinationPath: "../Other.md" }, allocator())).toThrow();
    expect(() => buildBranchTransfer(fixtureTree(), fixtureOutput(), options, () => "root")).toThrow();
  });

  it("converts an old Arbor wiki block anchor to a working protocol link on copy", () => {
    const source = fixtureTree();
    const wiki = "[[#^arbor-leaf|Find this card]]";
    const external = "[Other vault](obsidian://arbor?vault=Another&file=Old%2Fsource.md&block=leaf)";
    source.blocks[1].content = `${wiki}\n${external}`;
    const references = new Map([["first", [{ start: 0, end: wiki.length, before: wiki, target: { path: options.sourcePath, anchor: "#^arbor-leaf" } }]]]);
    const copied = buildBranchTransfer(source, fixtureOutput(), { ...options, references }, allocator());
    const destination = loadImportedBranchDocument(copied.destinationText);
    expect(destination.metadata.blocks[0].content).toBe(
      `[Find this card](obsidian://arbor?file=New%2FBranch%20note.md&block=new-2)\n${external}`);
  });

  it("remaps an HTML-escaped Arbor URI without mistaking it for a missing block", () => {
    const source = fixtureTree();
    source.blocks[1].content = "[leaf](obsidian://arbor?file=Old%2Fsource.md&amp;block=leaf)";
    const copied = buildBranchTransfer(source, fixtureOutput(), options, allocator());
    expect(loadImportedBranchDocument(copied.destinationText).metadata.blocks[0].content)
      .toBe("[leaf](obsidian://arbor?file=New%2FBranch+note.md&block=new-2)");
    expect(copied.warnings).toEqual([]);
  });

  it("uses the verified owning card to relocate a same-note heading and flags an unverified heading", () => {
    const source = fixtureTree();
    const link = "[leaf](#Leaf)";
    source.blocks[1].content = link;
    source.blocks[3].content = "# Leaf";
    const base = { start: 0, end: link.length, before: link };
    const target = { path: options.sourcePath, anchor: "#Leaf" };
    const makeCopy = (blockId?: string) => buildBranchTransfer(source, fixtureOutput(), {
      ...options, format: "markdown", references: new Map([["first", [{ ...base, target: { ...target, blockId } }]]])
    }, allocator());
    expect(makeCopy("leaf").destinationText).toBe("[leaf](#Leaf)\n\n# Leaf");
    expect(makeCopy().destinationText).toBe("[leaf](../Old/source.md#Leaf)\n\n# Leaf");
    expect(makeCopy().warnings).toHaveLength(1);
  });

  it("gives a referenced empty Markdown card its own anchor instead of attaching it to its neighbor", () => {
    const source = fixtureTree();
    source.blocks[3].content = "";
    const result = buildBranchTransfer(source, fixtureOutput(), {
      ...options, format: "markdown", markdownAnchorIds: new Set(["leaf"])
    }, allocator());
    expect(result.destinationText).toBe("First\n\n<!-- Empty Arbor card -->\n\n^branch-1");
    expect(result.oldToNewTargets.leaf.anchor).toBe("#^branch-1");
  });
});
