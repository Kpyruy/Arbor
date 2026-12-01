import type { BranchBlock, BranchBlockId, BranchTreeMetadata, BranchTreeMutationResult } from "../types";
import { generateBlockId } from "../utils";
import {
  buildLinearOrder, cloneMetadata, cloneSubtreeBlocks, ensureSelectedBlock, getBlock, getChildren,
  reindexSiblingOrders, resolveSelectionAfterRemoval
} from "./tree";

function collectSelection(metadata: BranchTreeMetadata, ids: readonly BranchBlockId[]) {
  const selected = new Set(ids);
  const roots: BranchBlock[] = [];
  const blocks: BranchBlock[] = [];
  const covered = new Set<BranchBlockId>();
  for (const block of buildLinearOrder(metadata)) {
    const inheritsSelection = block.parentId !== null && covered.has(block.parentId);
    if (!inheritsSelection && !selected.has(block.id)) continue;
    if (!inheritsSelection) roots.push(block);
    blocks.push(block);
    covered.add(block.id);
  }
  return { roots, blocks, covered };
}

export function normalizeSelectionRoots(metadata: BranchTreeMetadata, ids: readonly BranchBlockId[]): BranchBlockId[] {
  return collectSelection(metadata, ids).roots.map(block => block.id);
}

export function getSelectedSubtreeIds(metadata: BranchTreeMetadata, ids: readonly BranchBlockId[]): ReadonlySet<BranchBlockId> {
  return collectSelection(metadata, ids).covered;
}

export function cloneSubtrees(metadata: BranchTreeMetadata, ids: readonly BranchBlockId[], createId: () => BranchBlockId) {
  return cloneSubtreeBlocks(collectSelection(metadata, ids).blocks, createId);
}

export function moveSelectedSubtrees(
  metadata: BranchTreeMetadata, ids: readonly BranchBlockId[], parentId: BranchBlockId | null, index: number
): BranchTreeMutationResult {
  const { roots, covered } = collectSelection(metadata, ids);
  const selectedBlockId = roots[0]?.id ?? ensureSelectedBlock(metadata, null);
  if (!roots.length || !Number.isInteger(index)
    || (parentId !== null && (covered.has(parentId) || !getBlock(metadata, parentId)))) return { metadata, selectedBlockId };

  const rootIds = new Set(roots.map(block => block.id));
  const sourceParents = new Set(roots.map(block => block.parentId));
  const next = cloneMetadata(metadata);
  const siblings = getChildren(next, parentId);
  const remaining = siblings.filter(block => !rootIds.has(block.id));
  const adjusted = index - siblings.slice(0, Math.max(0, index)).filter(block => rootIds.has(block.id)).length;
  const insertion = Math.max(0, Math.min(adjusted, remaining.length));
  const byId = new Map(next.blocks.map(block => [block.id, block]));
  const ordered = [...remaining.slice(0, insertion), ...roots.map(block => byId.get(block.id)!), ...remaining.slice(insertion)];
  if (sourceParents.size === 1 && sourceParents.has(parentId) && ordered.every((block, i) => block === siblings[i])) {
    return { metadata, selectedBlockId };
  }
  ordered.forEach((block, order) => { block.parentId = parentId; block.order = order; });
  sourceParents.delete(parentId);
  for (const source of sourceParents) reindexSiblingOrders(next, source);
  return { metadata: next, selectedBlockId };
}

export function duplicateSelectedSubtrees(metadata: BranchTreeMetadata, ids: readonly BranchBlockId[]): BranchTreeMutationResult {
  const { roots, blocks } = collectSelection(metadata, ids);
  if (!roots.length) return { metadata, selectedBlockId: ensureSelectedBlock(metadata, null) };

  const next = cloneMetadata(metadata);
  const copies = cloneSubtreeBlocks(blocks, generateBlockId);
  const originalToCopy = new Map(blocks.map((block, index) => [block.id, copies.blocks[index]]));
  const rootIds = new Set(roots.map(block => block.id));
  for (const parentId of new Set(roots.map(block => block.parentId))) {
    getChildren(next, parentId)
      .flatMap(block => rootIds.has(block.id) ? [block, originalToCopy.get(block.id)!] : [block])
      .forEach((block, order) => { block.order = order; });
  }
  next.blocks.push(...copies.blocks);
  return {
    metadata: next,
    selectedBlockId: copies.oldToNew[roots[0].id],
    duplicateMap: Object.fromEntries(Object.entries(copies.oldToNew).map(([original, copy]) => [copy, original]))
  };
}

export function deleteSelectedSubtrees(
  metadata: BranchTreeMetadata, ids: readonly BranchBlockId[], primaryId: BranchBlockId | null
): BranchTreeMutationResult {
  const { roots, covered } = collectSelection(metadata, ids);
  if (!roots.length) return { metadata, selectedBlockId: ensureSelectedBlock(metadata, primaryId) };

  const next = cloneMetadata(metadata);
  next.blocks = next.blocks.filter(block => !covered.has(block.id));
  for (const parentId of new Set(roots.map(block => block.parentId))) reindexSiblingOrders(next, parentId);
  const selectedBlockId = primaryId && getBlock(next, primaryId)
    ? primaryId
    : resolveSelectionAfterRemoval(metadata, next, primaryId ?? roots[0].id);
  return { metadata: next, selectedBlockId };
}
