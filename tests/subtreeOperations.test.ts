import { describe, expect, it } from "vitest";
import { buildLinearOrder, getBlock, getChildren } from "../src/model/tree";
import * as operations from "../src/model/subtreeOperations";
import { fixtureTree } from "./helpers/arborFixtures";

describe("batch subtree operations", () => {
  it("normalizes overlapping selections once in document order", () => {
    expect(operations.normalizeSelectionRoots(fixtureTree(), ["second", "leaf", "first", "first", "missing"]))
      .toEqual(["first", "second"]);
  });

  it("inserts roots from multiple parents as one ordered group using the original insertion index", () => {
    const tree = fixtureTree();
    tree.blocks.push({ id: "last", parentId: "root", order: 2, content: "Last", after: "\n" });
    const before = JSON.stringify(tree);
    const result = operations.moveSelectedSubtrees(tree, ["second", "leaf"], "root", 3);

    expect(getChildren(result.metadata, "root").map(({ id, order }) => [id, order]))
      .toEqual([["first", 0], ["last", 1], ["leaf", 2], ["second", 3]]);
    expect(getBlock(result.metadata, "leaf")).toMatchObject({ content: "Leaf", after: "" });
    expect(JSON.stringify(tree)).toBe(before);
  });

  it.each(["leaf", "second", "missing"])("does not move any selected root into invalid parent %s", (parentId) => {
    const tree = fixtureTree();
    expect(operations.moveSelectedSubtrees(tree, ["first", "second"], parentId, 0).metadata).toBe(tree);
  });

  it("leaves the document alone when the selected siblings already occupy the destination", () => {
    const tree = fixtureTree();
    expect(operations.moveSelectedSubtrees(tree, ["first", "second"], "root", 2).metadata).toBe(tree);
  });

  it.each([NaN, Infinity, 1.5])("rejects invalid insertion index %s", index => {
    const tree = fixtureTree();
    expect(operations.moveSelectedSubtrees(tree, ["first", "second"], null, index).metadata).toBe(tree);
  });

  it("clones every block once and remaps only parents in the selected subtrees", () => {
    const ids = ["copy-first", "copy-leaf", "copy-second"];
    const cloned = operations.cloneSubtrees(fixtureTree(), ["second", "leaf", "first"], () => ids.shift()!);

    expect(cloned.oldToNew).toEqual({ first: "copy-first", leaf: "copy-leaf", second: "copy-second" });
    expect(cloned.blocks.map(({ id, parentId, content, after }) => [id, parentId, content, after])).toEqual([
      ["copy-first", "root", "First", "\n\n"], ["copy-leaf", "copy-first", "Leaf", ""], ["copy-second", "root", "Second", "\n\n"]
    ]);
  });

  it("places each duplicated root next to its source and returns new-to-original profile IDs", () => {
    const result = operations.duplicateSelectedSubtrees(fixtureTree(), ["second", "leaf", "first"]);
    const map = result.duplicateMap!;

    expect(buildLinearOrder(result.metadata).map(block => map[block.id] ? `copy:${map[block.id]}` : block.id))
      .toEqual(["root", "first", "leaf", "copy:first", "copy:leaf", "second", "copy:second"]);
    expect(map[result.selectedBlockId!]).toBe("first");
  });

  it("deletes the union of subtrees and keeps the nearest surviving selection", () => {
    const tree = fixtureTree();
    const result = operations.deleteSelectedSubtrees(tree, ["first", "leaf"], "leaf");

    expect(getChildren(result.metadata, "root").map(({ id, order }) => [id, order])).toEqual([["second", 0]]);
    expect(getBlock(result.metadata, "leaf")).toBeNull();
    expect(result.selectedBlockId).toBe("root");
    expect(tree.blocks).toHaveLength(4);
  });

  it("keeps a surviving primary block or clears selection when the last root is removed", () => {
    const tree = fixtureTree();
    expect(operations.deleteSelectedSubtrees(tree, ["second"], "leaf").selectedBlockId).toBe("leaf");
    expect(operations.deleteSelectedSubtrees(tree, ["root", "leaf"], "leaf")).toMatchObject({
      metadata: { blocks: [] }, selectedBlockId: null
    });
  });
});
