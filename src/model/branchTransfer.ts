import { buildArborBlockLink, parseArborBlockAnchor } from "../blockLinks";
import { DEFAULT_BLOCK_SEPARATOR } from "../constants";
import { createDefaultOutputState, reconcileProfilesAfterTreeChange } from "../outputProfiles";
import { buildCleanExportDocument, type CleanExportLayout } from "../storage/cleanExport";
import { buildBranchDocument } from "../storage/document";
import { linearizeTree } from "../storage/serializer";
import { relativeMarkdownPath, rewriteTransferLinks, type TransferLinkTarget, type TransferReference } from "../storage/transferLinks";
import type { ArborOutputState, BranchBlockId, BranchTreeMetadata, BranchTreeMutationResult } from "../types";
import { deepClone } from "../utils";
import { normalizeBlockAppearance } from "./blockAppearance";
import { getSelectedSubtreeIds } from "./subtreeOperations";
import { buildLinearOrder, cloneMetadata, cloneSubtreeBlocks, getActivePath } from "./tree";

export interface BranchTransferOptions {
  operation: "move" | "copy";
  format: "arbor" | "markdown";
  rootId: BranchBlockId;
  sourcePath: string;
  destinationPath: string;
  layout?: CleanExportLayout;
  references?: ReadonlyMap<BranchBlockId, readonly TransferReference[]>;
  markdownAnchorIds?: ReadonlySet<BranchBlockId>;
}

export interface BranchTransferPlan {
  destinationText: string;
  sourceResult: BranchTreeMutationResult | null;
  oldToNewTargets: Record<BranchBlockId, TransferLinkTarget>;
  destinationOutputState: ArborOutputState | null;
  warnings: string[];
}

function isNotePath(path: string): boolean {
  return /\.md$/i.test(path) && !/[\r\n\0?#|[\]\\]/.test(path)
    && path.split("/").every(part => !!part && part !== "." && part !== "..");
}

export function buildBranchTransfer(metadata: BranchTreeMetadata, outputState: ArborOutputState,
  options: BranchTransferOptions, createId: () => BranchBlockId): BranchTransferPlan {
  const { operation, format, rootId, sourcePath, destinationPath } = options;
  if (!isNotePath(sourcePath) || !isNotePath(destinationPath) || sourcePath === destinationPath) {
    throw new Error("Branch transfer requires two distinct vault note paths.");
  }
  const ids = getSelectedSubtreeIds(metadata, [rootId]);
  if (!ids.size) throw new Error("The branch to transfer no longer exists.");
  const original = buildLinearOrder(metadata).filter(block => ids.has(block.id));
  const used = new Set(metadata.blocks.map(block => block.id));
  const freshId = () => {
    const id = createId();
    if (!/^[\p{L}\p{N}_-]+$/u.test(id) || used.has(id)) throw new Error("Could not allocate a fresh block ID.");
    used.add(id);
    return id;
  };
  const { blocks, oldToNew } = format === "arbor" && operation === "copy"
    ? cloneSubtreeBlocks(original, freshId)
    : { blocks: deepClone(original), oldToNew: Object.fromEntries(original.map(block => [block.id, block.id])) };
  const root = blocks[0];
  root.parentId = null;
  root.order = 0;
  const destination: BranchTreeMetadata = { version: 1, prefix: "", blocks };
  const warnings: string[] = [];

  const targets = new Map<BranchBlockId, TransferLinkTarget>(original.map(block => [block.id, {
    path: destinationPath, ...(format === "arbor" ? { blockId: oldToNew[block.id] } : {})
  }]));
  const anchors = new Map<BranchBlockId, string>();
  const existingAnchors = new Set(original.flatMap(block => block.content.match(/\^[a-zA-Z0-9-]+/g) ?? []));
  let sequence = 0;
  const markdownAnchor = (id: BranchBlockId) => {
    let anchor = anchors.get(id);
    if (anchor) return anchor;
    do { anchor = `^branch-${++sequence}`; } while (existingAnchors.has(anchor));
    anchors.set(id, anchor);
    targets.set(id, { path: destinationPath, anchor: `#${anchor}` });
    return anchor;
  };
  if (format === "markdown") {
    for (const id of options.markdownAnchorIds ?? []) if (ids.has(id)) markdownAnchor(id);
  }

  for (const [index, block] of blocks.entries()) {
    const oldId = original[index].id;
    const rewritten = rewriteTransferLinks(block.content, options.references?.get(oldId) ?? [], destinationPath, target => {
      const desiredId = target.blockId ?? parseArborBlockAnchor(target.anchor);
      if (target.path === sourcePath && target.anchor && !desiredId) {
        warnings.push(`${oldId}: the source card for ${target.anchor} could not be verified.`);
      }
      if (target.path !== sourcePath || !desiredId || !ids.has(desiredId)) return target;
      if (target.anchor && !parseArborBlockAnchor(target.anchor)) return { path: destinationPath, anchor: target.anchor };
      return format === "arbor" ? targets.get(desiredId)! : { path: destinationPath, anchor: `#${markdownAnchor(desiredId)}` };
    });
    block.content = rewritten.text;
    warnings.push(...rewritten.warnings.map(warning => `${oldId}: ${warning}`));
  }
  if (format === "arbor" && !root.appearance?.branchColor) {
    const inherited = getActivePath(metadata, rootId).slice(0, -1).reverse()
      .map(block => normalizeBlockAppearance(block.appearance)?.branchColor).find(Boolean);
    if (inherited) root.appearance = { ...root.appearance, branchColor: inherited };
  }
  if (format === "markdown") {
    for (const [index, block] of blocks.entries()) {
      const anchor = anchors.get(original[index].id);
      if (anchor) block.content = `${block.content.trim() ? block.content : "<!-- Empty Arbor card -->"}\n\n${anchor}`;
      if (index < blocks.length - 1 && (anchor || !`${block.content}${block.after}`.endsWith("\n"))) {
        block.after = DEFAULT_BLOCK_SEPARATOR;
      }
    }
  }

  let sourceResult: BranchTreeMutationResult | null = null;
  if (operation === "move") {
    const placeholderId = freshId();
    const source = cloneMetadata(metadata);
    const opening = format === "arbor" ? buildArborBlockLink(destinationPath, root.id, "Open moved branch")
      : `[Open moved branch](${relativeMarkdownPath(destinationPath, sourcePath)})`;
    source.blocks = source.blocks.filter(block => block.id === rootId || !ids.has(block.id)).map(block =>
      block.id === rootId ? { ...block, id: placeholderId, content: opening, collapsed: false } : block);
    sourceResult = { metadata: source, selectedBlockId: placeholderId, duplicateMap: { [placeholderId]: rootId } };
    if (format === "arbor") {
      blocks.push({ id: freshId(), parentId: null, order: 1,
        content: buildArborBlockLink(sourcePath, placeholderId, "Back to source"), after: "" });
    } else {
      destination.prefix = `[Back to source](${relativeMarkdownPath(sourcePath, destinationPath)})\n\n`;
    }
  }

  const destinationOutputState = format === "arbor" ? reconcileProfilesAfterTreeChange(metadata, destination, outputState,
    Object.fromEntries(Object.entries(oldToNew).map(([oldId, newId]) => [newId, oldId]))) : null;
  const destinationText = destinationOutputState
    ? buildBranchDocument("", linearizeTree(destination).body, destination, destinationOutputState)
    : buildCleanExportDocument("", destination, createDefaultOutputState(), { frontmatter: "omit", excluded: "omit", layout: options.layout });
  return { destinationText, sourceResult, oldToNewTargets: Object.fromEntries(targets), destinationOutputState, warnings };
}
