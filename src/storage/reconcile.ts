import { diffChars } from "diff";
import { DEFAULT_BLOCK_SEPARATOR } from "../constants";
import { buildLinearOrder, createEmptyTree, getRootBlocks } from "../model/tree";
import { normalizeOutputState } from "../outputProfiles";
import { ImportedBranchDocument, BranchBlock, BranchTreeMetadata } from "../types";
import { normalizeNewlines, nowIso } from "../utils";
import { parseBranchDocument } from "./document";
import { computeBodyHash, linearizeTree, linearizeTreeLegacy, normalizeMetadata, parseVisibleBlockMetadata } from "./serializer";
import { readSourceMap, StorageAmbiguityError } from "./sourceMap";
import { maskCodeExamples } from "./codeExamples";

function withOutputState(
  imported: Omit<ImportedBranchDocument, "outputState" | "outputRaw" | "outputError">,
  parsed: ReturnType<typeof parseBranchDocument>
): ImportedBranchDocument {
  const validBlockIds = new Set(imported.metadata.blocks.map((block) => block.id));
  return {
    ...imported,
    outputState: normalizeOutputState(parsed.outputState, imported.metadata, validBlockIds),
    outputRaw: parsed.outputRaw,
    outputError: parsed.outputError
  };
}

function buildImportedBlock(content: string, order: number): BranchBlock {
  const timestamp = nowIso();
  return {
    id: `bw-import-${Date.now().toString(36)}-${order.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    parentId: null,
    order,
    content,
    after: "",
    createdAt: timestamp,
    updatedAt: timestamp
  };
}

function extractHeadingSections(body: string): string[] {
  const headings: Array<{ start: number; level: number }> = [];
  const lines = body.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let position = 0;
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (/^(```|~~~)/.test(trimmed)) {
      inFence = !inFence;
    }

    if (!inFence) {
      const headingMatch = trimmed.match(/^(#{1,6})\s+\S/);
      if (headingMatch) {
        headings.push({ start: position, level: headingMatch[1].length });
      }
    }

    position += line.length;
  }

  if (headings.length === 0) {
    return [];
  }

  const minLevel = Math.min(...headings.map((heading) => heading.level));
  const rootHeadings = headings.filter((heading) => heading.level === minLevel);
  if (rootHeadings.length < 2 && rootHeadings[0]?.start === 0) {
    return [];
  }

  const sections: string[] = [];
  const starts = rootHeadings.map((heading) => heading.start);
  if (starts[0] > 0 && body.slice(0, starts[0]).trim().length > 0) {
    sections.push(body.slice(0, starts[0]));
  }

  starts.forEach((start, index) => {
    const end = starts[index + 1] ?? body.length;
    sections.push(body.slice(start, end));
  });

  return sections.filter((section) => section.length > 0);
}

function importBodyToMetadata(body: string): BranchTreeMetadata {
  const tree = createEmptyTree();
  if (body.length === 0) {
    return normalizeMetadata(tree);
  }

  const headingSections = extractHeadingSections(body);
  const sections = headingSections.length > 0 ? headingSections : [body];
  tree.blocks = sections.map((content, index) => buildImportedBlock(content, index));

  if (tree.blocks.length > 1) {
    tree.blocks.forEach((block, index) => {
      block.after = index === tree.blocks.length - 1 ? "" : DEFAULT_BLOCK_SEPARATOR;
    });
  }

  if (tree.blocks.length === 1) {
    tree.blocks[0].after = "";
  }

  return normalizeMetadata(tree);
}

function splitChunkContentAndAfter(chunk: string): { content: string; after: string } {
  const trailingNewlines = chunk.match(/\n*$/)?.[0] ?? "";
  return {
    content: trailingNewlines.length > 0 ? chunk.slice(0, chunk.length - trailingNewlines.length) : chunk,
    after: trailingNewlines
  };
}

function translateLegacyBoundaryIndex(
  diffParts: ReturnType<typeof diffChars>,
  originalIndex: number
): number {
  let oldPosition = 0;
  let newPosition = 0;

  for (const part of diffParts) {
    const length = part.value.length;
    if (part.added) {
      newPosition += length;
      continue;
    }

    if (part.removed) {
      if (originalIndex <= oldPosition + length) {
        return newPosition;
      }

      oldPosition += length;
      continue;
    }

    if (originalIndex <= oldPosition + length) {
      return newPosition + (originalIndex - oldPosition);
    }

    oldPosition += length;
    newPosition += length;
  }

  return newPosition;
}

function translateLegacyBodyToMetadata(body: string, storedMetadata: BranchTreeMetadata): BranchTreeMetadata {
  const normalizedBody = normalizeNewlines(body);
  const normalizedMetadata = normalizeMetadata(storedMetadata);
  const legacyLinearized = linearizeTreeLegacy(normalizedMetadata);
  const diffParts = diffChars(legacyLinearized.body, normalizedBody);
  const ordered = buildLinearOrder(normalizedMetadata);
  const prefixEnd = translateLegacyBoundaryIndex(diffParts, normalizedMetadata.prefix.length);
  let oldCursor = normalizedMetadata.prefix.length;

  return normalizeMetadata({
    ...normalizedMetadata,
    prefix: normalizedBody.slice(0, prefixEnd),
    blocks: ordered.map((block) => {
      const oldChunkStart = oldCursor;
      const oldChunkEnd = oldChunkStart + block.content.length + block.after.length;
      const newChunkStart = translateLegacyBoundaryIndex(diffParts, oldChunkStart);
      const newChunkEnd = translateLegacyBoundaryIndex(diffParts, oldChunkEnd);
      const chunk = normalizedBody.slice(newChunkStart, newChunkEnd);
      const { content, after } = splitChunkContentAndAfter(chunk);
      oldCursor = oldChunkEnd;
      return {
        ...block,
        content,
        after
      };
    })
  });
}

function mergeMarkerMetadataWithStoredExtras(
  markerMetadata: BranchTreeMetadata,
  storedMetadata: BranchTreeMetadata | null,
  preserveStoredBlockOrder = false
): BranchTreeMetadata {
  if (!storedMetadata) {
    return markerMetadata;
  }

  const storedById = new Map(storedMetadata.blocks.map((block) => [block.id, block]));
  const mergedBlocks = markerMetadata.blocks.map((block) => {
    const stored = storedById.get(block.id);
    if (!stored) {
      return block;
    }

    return {
      ...block,
      createdAt: stored.createdAt ?? block.createdAt,
      updatedAt: stored.updatedAt ?? block.updatedAt,
      collapsed: stored.collapsed,
      ...(stored.appearance ? { appearance: stored.appearance } : {})
    };
  });
  if (!preserveStoredBlockOrder) {
    return {
      ...markerMetadata,
      ...(storedMetadata.overviewOrientation ? { overviewOrientation: storedMetadata.overviewOrientation } : {}),
      ...(storedMetadata.branchOrientation ? { branchOrientation: storedMetadata.branchOrientation } : {}),
      blocks: mergedBlocks
    };
  }

  const mergedById = new Map(mergedBlocks.map((block) => [block.id, block]));
  const storedIds = new Set(storedMetadata.blocks.map((block) => block.id));
  return {
    ...markerMetadata,
    ...(storedMetadata.overviewOrientation ? { overviewOrientation: storedMetadata.overviewOrientation } : {}),
    ...(storedMetadata.branchOrientation ? { branchOrientation: storedMetadata.branchOrientation } : {}),
    blocks: [
      ...storedMetadata.blocks.flatMap((block) => {
        const merged = mergedById.get(block.id);
        return merged ? [merged] : [];
      }),
      ...mergedBlocks.filter((block) => !storedIds.has(block.id))
    ]
  };
}

export function loadImportedBranchDocument(text: string): ImportedBranchDocument {
  const parsed = parseBranchDocument(text);
  if (parsed.metadata && parsed.storageFormat === "structure-v2") {
    const recovered = readSourceMap(parsed.body, parsed.metadata, parsed.sourceMap);
    if (recovered) return withOutputState({ metadata: recovered, origin: "metadata", staleMetadata: null, needsVisibleMarkerMigration: false }, parsed);
  }
  const visibleMarkerMetadata = parseVisibleBlockMetadata(parsed.body);
  const rawMarkers = [...parsed.body.matchAll(/^<!--\s*arbor:block:v1\s+id="([^"]+)"\s+parent="[^"]*"\s+order="\d+"\s*-->\r?$/gm)];
  const visibleBody = maskCodeExamples(parsed.body);
  const exposedMarkers = rawMarkers.filter(marker => visibleBody.slice(marker.index, marker.index + marker[0].length) === marker[0]);
  const exposedIds = exposedMarkers.map(marker => marker[1]);
  if (new Set(exposedIds).size !== exposedIds.length) throw new StorageAmbiguityError();
  if (parsed.metadata) {
    const storedIds = new Set(parsed.metadata.blocks.map(block => block.id));
    const recoveredIds = new Set(visibleMarkerMetadata?.blocks.map(block => block.id));
    const unfinishedVisible = maskCodeExamples(parsed.body, false);
    const hasManagedBoundaries = exposedMarkers.length > 0 || parsed.sourceMap !== undefined;
    if (rawMarkers.some(marker => storedIds.has(marker[1]) && !recoveredIds.has(marker[1]) && (
      hasManagedBoundaries || unfinishedVisible.slice(marker.index, marker.index + marker[0].length) === marker[0]
    ))) throw new StorageAmbiguityError();
  }
  const hasStoredMetadataBlock = parsed.metadataRaw.length > 0;

  if (hasStoredMetadataBlock && visibleMarkerMetadata) {
    if (parsed.storageFormat === "structure-v2") {
      return withOutputState({
        metadata: normalizeMetadata(mergeMarkerMetadataWithStoredExtras(visibleMarkerMetadata, parsed.metadata, true)),
        origin: "metadata",
        staleMetadata: null,
        needsVisibleMarkerMigration: false
      }, parsed);
    }

    const markerMetadata = normalizeMetadata(mergeMarkerMetadataWithStoredExtras(visibleMarkerMetadata, parsed.metadata));
    if (parsed.metadata) {
      const linearized = linearizeTree(parsed.metadata);
      if (computeBodyHash(parsed.body) === computeBodyHash(linearized.body)) {
        return withOutputState({
          metadata: normalizeMetadata(parsed.metadata),
          origin: "metadata",
          staleMetadata: null,
          needsVisibleMarkerMigration: true
        }, parsed);
      }
    }

    return withOutputState({
      metadata: markerMetadata,
      origin: "markers",
      staleMetadata: parsed.metadata,
      needsVisibleMarkerMigration: true
    }, parsed);
  }

  if (visibleMarkerMetadata) {
    if (visibleMarkerMetadata.prefix.trim().length > 0) {
      const importedMetadata = importBodyToMetadata(parsed.body);
      return withOutputState({
        metadata: importedMetadata,
        origin: getRootBlocks(importedMetadata).length > 0 ? "imported" : "metadata",
        staleMetadata: null
      }, parsed);
    }

    return withOutputState({
      metadata: normalizeMetadata(visibleMarkerMetadata),
      origin: "markers",
      staleMetadata: null,
      needsVisibleMarkerMigration: false
    }, parsed);
  }

  if (parsed.metadata && parsed.storageFormat === "legacy-v1") {
    return withOutputState({
      metadata: translateLegacyBodyToMetadata(parsed.body, parsed.metadata),
      origin: "legacy",
      staleMetadata: null,
      needsVisibleMarkerMigration: true
    }, parsed);
  }

  const importedMetadata = importBodyToMetadata(parsed.body);
  return withOutputState({
    metadata: {
      ...importedMetadata,
      ...(parsed.metadata?.overviewOrientation ? { overviewOrientation: parsed.metadata.overviewOrientation } : {}),
      ...(parsed.metadata?.branchOrientation ? { branchOrientation: parsed.metadata.branchOrientation } : {})
    },
    origin: getRootBlocks(importedMetadata).length > 0 ? "imported" : "metadata",
    staleMetadata: null,
    needsVisibleMarkerMigration: false
  }, parsed);
}
