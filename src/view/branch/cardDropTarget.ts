import { getBlock, getChildren, isDescendant } from "../../model/tree";
import type { BranchBlockId, BranchTreeMetadata } from "../../types";

type DropIntent = "before" | "after" | "child";

export function canMoveCard(
  tree: BranchTreeMetadata,
  sourceId: BranchBlockId,
  parentId: BranchBlockId | null,
  index: number
): boolean {
  const source = getBlock(tree, sourceId);
  if (!source || (parentId !== null && !getBlock(tree, parentId))
    || parentId === sourceId || isDescendant(tree, sourceId, parentId)) return false;
  return source.parentId !== parentId || (index !== source.order && index !== source.order + 1);
}

export function resolveCardDropTarget(
  tree: BranchTreeMetadata,
  sourceId: BranchBlockId,
  anchorId: BranchBlockId,
  position: number,
  intent: DropIntent = position < 0.25 ? "before" : position > 0.75 ? "after" : "child"
): { intent: DropIntent; anchorId: BranchBlockId; parentId: BranchBlockId | null; index: number } | null {
  const anchor = getBlock(tree, anchorId);
  if (!anchor || anchorId === sourceId || !Number.isFinite(position)) return null;
  const parentId = intent === "child" ? anchor.id : anchor.parentId;
  const index = intent === "child" ? getChildren(tree, anchor.id).length : anchor.order + Number(intent === "after");
  return canMoveCard(tree, sourceId, parentId, index) ? { intent, anchorId, parentId, index } : null;
}
