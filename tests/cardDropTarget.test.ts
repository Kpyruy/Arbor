import { describe, expect, it } from "vitest";
import { resolveCardDropTarget } from "../src/view/branch/cardDropTarget";
import { fixtureTree } from "./helpers/arborFixtures";

describe("card drop target", () => {
  it("appends under the middle of a sibling card, even when it is a leaf", () => {
    expect(resolveCardDropTarget(fixtureTree(), "first", "second", 0.5)).toEqual({
      intent: "child", anchorId: "second", parentId: "second", index: 0
    });
  });

  it("keeps the edges for ordinary sibling insertion", () => {
    expect(resolveCardDropTarget(fixtureTree(), "leaf", "first", 0.15)).toMatchObject({
      intent: "before", parentId: "root", index: 0
    });
    expect(resolveCardDropTarget(fixtureTree(), "leaf", "second", 0.85)).toMatchObject({
      intent: "after", parentId: "root", index: 2
    });
  });

  it("refuses self, descendant, stale anchor and no-op positions", () => {
    const tree = fixtureTree();
    expect(resolveCardDropTarget(tree, "first", "first", 0.5)).toBeNull();
    expect(resolveCardDropTarget(tree, "first", "leaf", 0.5)).toBeNull();
    expect(resolveCardDropTarget(tree, "first", "leaf", 0.1)).toBeNull();
    expect(resolveCardDropTarget(tree, "first", "unknown", 0.5)).toBeNull();
    expect(resolveCardDropTarget(tree, "first", "second", 0.1)).toBeNull();
  });
});
