import { expect, it } from "vitest";
import { captureTemplate, instantiateTemplate } from "../src/model/branchTemplates";
import { fixtureTree } from "./helpers/arborFixtures";
import { createEmptyTree, getChildren } from "../src/model/tree";

it("captures only the selected branch and uses disjoint IDs for each insertion", () => {
  const tree = fixtureTree();
  tree.prefix = "Source preamble";
  tree.blocks[0].appearance = { branchColor: "#458588" };
  const origin = tree.blocks.find(b => b.id === "first")!;
  origin.appearance = { cardColor: "#889955" };
  origin.collapsed = true;
  const template = captureTemplate(tree, "first", "Source.md", { includeText: true });
  expect(template.blocks).toMatchObject([
    { id: "first", parentId: null, order: 0, content: "First", collapsed: true, appearance: { cardColor: "#889955", branchColor: "#458588" } },
    { id: "leaf", parentId: "first", content: "Leaf" }
  ]);
  expect(origin.appearance).toEqual({ cardColor: "#889955" });
  const destination = fixtureTree();
  let id = 0;
  const makeId = () => `insert-${++id}`;
  const at = { parentId: "second", index: 0, filePath: "Target.md" };
  const a = instantiateTemplate(destination, template, at, makeId);
  const b = instantiateTemplate(a.metadata, template, { ...at, index: 1 }, makeId);
  expect(b.metadata.blocks).toHaveLength(8);
  expect(new Set(b.metadata.blocks.map(block => block.id)).size).toBe(8);
  expect(getChildren(b.metadata, "second").map(block => block.id)).toEqual(["insert-1", "insert-3"]);
  expect(getChildren(b.metadata, "insert-1")[0]?.id).toBe("insert-2");
  expect(getChildren(b.metadata, "insert-3")[0]?.id).toBe("insert-4");
  expect(a.duplicateMap).toBeUndefined();
  expect(destination.blocks).toHaveLength(4);
});

it("retains the structure only when requested, and inserts it as the root of an empty tree", () => {
  const template = captureTemplate(fixtureTree(), "first", "Source.md", { includeText: false });
  let n = 0;
  const inserted = instantiateTemplate(createEmptyTree(), template, { parentId: null, index: 0, filePath: "New.md" }, () => "block-" + ++n);
  expect(inserted.selectedBlockId).toBe("block-1");
  expect(inserted.metadata.blocks.map(b => [b.id, b.parentId, b.content])).toEqual([
    ["block-1", null, ""], ["block-2", "block-1", ""]
  ]);
});

it("rebuilds indexed relative assets and internal links from a stored template without the source note", () => {
  const tree = fixtureTree();
  const image = "![Pixel](./pixel.png)";
  const internal = "[Child](obsidian://arbor?file=Old%2FSource.md&block=leaf)";
  tree.blocks.find(b => b.id === "first")!.content = image + "\n" + internal;
  const template = captureTemplate(tree, "first", "Old/Source.md", {
    includeText: true,
    references: new Map([["first", [{ start: 0, end: image.length, before: image, target: { path: "Old/pixel.png" } }]]])
  });
  const saved = JSON.parse(JSON.stringify(template)) as typeof template;
  let n = 0;
  const inserted = instantiateTemplate(createEmptyTree(), saved, { parentId: null, index: 0, filePath: "New/Note.md" }, () => "fresh-" + ++n);
  const body = inserted.metadata.blocks.find(b => b.id === "fresh-1")!.content;
  expect(body).toBe("![Pixel](../Old/pixel.png)\n[Child](obsidian://arbor?file=New%2FNote.md&block=fresh-2)");
  expect(inserted.warnings).toEqual([]);
});

it("refuses a stale insertion parent or reused ID without changing the destination", () => {
  const tree = fixtureTree();
  const original = JSON.stringify(tree);
  const template = captureTemplate(tree, "first", "Source.md", { includeText: true });
  expect(() => instantiateTemplate(tree, template, { parentId: "gone", index: 0, filePath: "Target.md" }, () => "new"))
    .toThrow(/destination/i);
  expect(() => instantiateTemplate(tree, template, { parentId: "root", index: 0, filePath: "Target.md" }, () => "first"))
    .toThrow(/fresh/i);
  expect(JSON.stringify(tree)).toBe(original);
});
