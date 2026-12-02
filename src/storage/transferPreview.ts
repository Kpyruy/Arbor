import { parseArborBlockAnchor } from "../blockLinks";
import { buildBranchTransfer, type BranchTransferOptions } from "../model/branchTransfer";
import { getSelectedSubtreeIds } from "../model/subtreeOperations";
import { reconcileProfilesAfterTreeChange } from "../outputProfiles";
import type { ArborOutputState, BranchTreeMetadata } from "../types";
import { buildBranchDocument, parseBranchDocument } from "./document";
import { loadImportedBranchDocument } from "./reconcile";
import { linearizeTree } from "./serializer";
import { applyLinkReplacements, rewriteTransferLinks, type LinkReplacement, type TransferLinkTarget } from "./transferLinks";
import { groupTransferReferences, locateTransferBlocks, readTransferReferences, type TransferNote } from "./transferReferences";
import type { TransferNoteChange } from "./TransferJournal";

interface TransferPreviewInput {
  source: TransferNote;
  metadata: BranchTreeMetadata;
  outputState: ArborOutputState;
  others: readonly TransferNote[];
  options: Omit<BranchTransferOptions, "sourcePath" | "references" | "markdownAnchorIds">;
  resolve: (linktext: string, fromPath: string) => TransferLinkTarget | null;
  createId: () => string;
}

function renderTransferDocument(note: TransferNote, original: BranchTreeMetadata, next: BranchTreeMetadata,
  output: ArborOutputState, edits: readonly LinkReplacement[]
): string {
  const parsed = parseBranchDocument(note.text);
  if (edits.length) {
    const ranges = locateTransferBlocks(note.text, original);
    const prefixRange = { id: null, start: parsed.frontmatter.length, end: parsed.frontmatter.length + original.prefix.length };
    const slices = new Map<string | null, LinkReplacement[]>();
    for (const edit of edits) {
      const owner = [...ranges, prefixRange].find(range => edit.start >= range.start && edit.end <= range.end);
      if (!owner || (owner.id !== null && !next.blocks.some(block => block.id === owner.id))) throw new Error("Unverified Arbor link boundary.");
      const scoped = slices.get(owner.id) ?? [];
      scoped.push({ ...edit, start: edit.start - owner.start, end: edit.end - owner.start });
      slices.set(owner.id, scoped);
    }
    next = { ...next, prefix: applyLinkReplacements(next.prefix, slices.get(null) ?? []), blocks: next.blocks.map(block => {
      const changes = slices.get(block.id);
      return changes ? { ...block, content: applyLinkReplacements(block.content, changes) } : block;
    }) };
  }
  return buildBranchDocument(parsed.frontmatter, linearizeTree(next).body, next, output, parsed.outputError ? parsed.outputRaw : undefined);
}

export function prepareTransferPreview({ source, metadata, outputState, others, options, resolve, createId }: TransferPreviewInput) {
  const { operation, format, destinationPath, rootId } = options;
  const ids = getSelectedSubtreeIds(metadata, [rootId]);
  const ranges = locateTransferBlocks(source.text, metadata);
  const warnings: string[] = [];
  const unrewritable = new Set<string>();
  const references = (note: TransferNote) => readTransferReferences(note, resolve, message => {
    warnings.push(message);
    if (note !== source && operation === "move") unrewritable.add(note.path);
  });
  const sourceRefs = references(source);
  const branchRanges = ranges.filter(range => ids.has(range.id));
  const moveTarget = (target: TransferLinkTarget | null) => {
    if (target?.path !== source.path) return null;
    const id = target.blockId ?? parseArborBlockAnchor(target.anchor);
    return id && ids.has(id) ? id : null;
  };
  const inbound = operation === "move" ? [source, ...others].map(note => ({ note, refs: (
    note === source ? sourceRefs.filter(ref => !branchRanges.some(range => ref.start >= range.start && ref.end <= range.end))
      : references(note)).filter(ref => moveTarget(ref.target))
  })).filter(item => item.refs.length) : [];
  const markdownAnchorIds = new Set(inbound.flatMap(({ refs }) => refs.flatMap(ref => {
    const id = moveTarget(ref.target);
    return id && (!ref.target?.anchor || parseArborBlockAnchor(ref.target.anchor)) ? [id] : [];
  })));
  const plan = buildBranchTransfer(metadata, outputState, { ...options, sourcePath: source.path, markdownAnchorIds,
    references: groupTransferReferences(sourceRefs, ranges) }, createId);
  warnings.push(...plan.warnings);
  if (!source.cache) warnings.push("Obsidian has not indexed the source yet. Unverified native links may need manual review.");
  const links: TransferNoteChange[] = [], externalLinks: TransferNoteChange[] = [];
  const plannedSource = plan.sourceResult;
  const sourceOutput = plannedSource && reconcileProfilesAfterTreeChange(metadata, plannedSource.metadata, outputState, plannedSource.duplicateMap);
  const sourceAfter = plannedSource && sourceOutput ? renderTransferDocument(source, metadata, plannedSource.metadata, sourceOutput, []) : source.text;
  let sourceAfterWithLinks = sourceAfter;

  for (const { note, refs } of inbound) {
    const edits: LinkReplacement[] = [];
    for (const ref of refs) {
      const movedId = moveTarget(ref.target)!;
      const destination = plan.oldToNewTargets[movedId];
      const mapped = ref.target?.anchor && !parseArborBlockAnchor(ref.target.anchor)
        ? { path: destinationPath, anchor: ref.target.anchor } : destination;
      const rewritten = rewriteTransferLinks(ref.before, [{ ...ref, start: 0, end: ref.before.length }], note.path, () => mapped);
      if (rewritten.warnings.length || rewritten.text === ref.before) {
        unrewritable.add(note.path);
        warnings.push(`${note.path}: review ${ref.before} manually.`);
      } else edits.push({ ...ref, after: rewritten.text });
    }
    if (!edits.length || unrewritable.has(note.path)) continue;
    try {
      if (note === source && plannedSource && sourceOutput) {
        sourceAfterWithLinks = renderTransferDocument(source, metadata, plannedSource.metadata, sourceOutput, edits);
      } else {
        const parsed = parseBranchDocument(note.text);
        let after: string;
        if (parsed.metadataRaw || parsed.outputRaw) {
          const loaded = loadImportedBranchDocument(note.text);
          if (!parsed.metadata || loaded.origin !== "metadata") throw new Error("The referenced Arbor note is not canonical.");
          after = renderTransferDocument(note, loaded.metadata, loaded.metadata, loaded.outputState, edits);
        } else after = applyLinkReplacements(note.text, edits);
        if (after !== note.text) externalLinks.push({ path: note.path, before: note.text, after });
      }
      links.push(...edits.map(edit => ({ path: note.path, before: edit.before, after: edit.after })));
    } catch (error) {
      unrewritable.add(note.path);
      warnings.push(`${note.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { destinationPath, destinationText: plan.destinationText, sourceAfter, sourceAfterWithLinks,
    selectedBlockId: plannedSource?.selectedBlockId ?? null, links, externalLinks, unrewritable: [...unrewritable], warnings,
    anchorCount: format === "markdown" ? Object.values(plan.oldToNewTargets).filter(target => target.anchor).length : 0 };
}
