import { parseArborBlockAnchor } from "../blockLinks";
import { isTransferNotePath } from "../storage/TransferJournal";
import { discoverArborTransferReferences, rewriteTransferLinks, type TransferReference } from "../storage/transferLinks";
import type { BranchBlock, BranchBlockId, BranchTreeMetadata, BranchTreeMutationResult } from "../types";
import { extractSnippet, generateBlockId } from "../utils";
import { normalizeBlockAppearance } from "./blockAppearance";
import { getSelectedSubtreeIds } from "./subtreeOperations";
import { buildLinearOrder, cloneMetadata, cloneSubtreeBlocks, getActivePath, getChildren } from "./tree";

export interface BranchTemplate {
  id: string;
  name: string;
  version: 1;
  blocks: BranchBlock[];
  builtin?: true;
  sourcePath?: string;
  references?: Record<BranchBlockId, TransferReference[]>;
}

interface CaptureOptions {
  includeText: boolean;
  id?: string;
  name?: string;
  references?: ReadonlyMap<BranchBlockId, readonly TransferReference[]>;
}

export interface TemplatePlacement {
  parentId: BranchBlockId | null;
  index: number;
  filePath: string;
}

const isId = (id: unknown): id is string => typeof id === "string" && /^[\p{L}\p{N}_-]+$/u.test(id);
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function parseReference(value: unknown, content: string): TransferReference | null {
  const raw = object(value);
  if (!raw) return null;
  const { start, end, before, target } = raw;
  if (typeof start !== "number" || typeof end !== "number" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start < 0 || end <= start || end > content.length || typeof before !== "string" || content.slice(start, end) !== before) return null;
  if (target === null) return { start, end, before, target };
  const link = object(target);
  if (!link || typeof link.path !== "string" || !link.path || /[\r\n\0?#|[\]\\]/.test(link.path)
    || link.path.split("/").some(part => !part || part === "." || part === "..")
    || (link.anchor !== undefined && (typeof link.anchor !== "string" || !/^#[^\r\n|[\]]*$/.test(link.anchor)))
    || (link.blockId !== undefined && !isId(link.blockId))) return null;
  return { start, end, before, target: { path: link.path,
    ...(typeof link.anchor === "string" ? { anchor: link.anchor } : {}), ...(isId(link.blockId) ? { blockId: link.blockId } : {}) } };
}

export function parseBranchTemplate(value: unknown): BranchTemplate | null {
  const raw = object(value);
  if (!raw || raw.version !== 1 || !isId(raw.id) || typeof raw.name !== "string" || !raw.name.trim()
    || (raw.builtin !== undefined && raw.builtin !== true) || !Array.isArray(raw.blocks) || !raw.blocks.length
    || (raw.sourcePath !== undefined && !isTransferNotePath(raw.sourcePath))) return null;
  const blocks = new Map<string, BranchBlock>(), children = new Map<string | null, string[]>();
  for (const value of raw.blocks as unknown[]) {
    const b = object(value);
    if (!b || !isId(b.id) || blocks.has(b.id) || (b.parentId !== null && !isId(b.parentId))
      || typeof b.order !== "number" || !Number.isSafeInteger(b.order) || b.order < 0
      || typeof b.content !== "string" || typeof b.after !== "string") return null;
    const appearance = normalizeBlockAppearance(b.appearance);
    blocks.set(b.id, { id: b.id, parentId: b.parentId, order: b.order, content: b.content, after: b.after,
      ...(b.collapsed === true ? { collapsed: true } : {}), ...(appearance ? { appearance } : {}) });
    const siblings = children.get(b.parentId) ?? [];
    siblings.push(b.id);
    children.set(b.parentId, siblings);
  }
  const reachable = [...(children.get(null) ?? [])];
  if (reachable.length !== 1) return null;
  // Every block has one parent, so disconnected nodes include all missing-parent and cyclic cases.
  for (let i = 0; i < reachable.length; i++) {
    for (const child of children.get(reachable[i]) ?? []) reachable.push(child);
  }
  if (reachable.length !== blocks.size) return null;
  const references = new Map<BranchBlockId, TransferReference[]>();
  if (raw.references !== undefined) {
    const entries = object(raw.references);
    if (!entries || !raw.sourcePath) return null;
    for (const [id, list] of Object.entries(entries)) {
      const block = blocks.get(id);
      if (!block || !Array.isArray(list)) return null;
      const parsed = (list as unknown[]).map(ref => parseReference(ref, block.content));
      if (!parsed.every((ref): ref is TransferReference => ref !== null)) return null;
      references.set(id, parsed);
    }
  }
  return { version: 1, id: raw.id, name: raw.name.trim(), blocks: [...blocks.values()],
    ...(raw.builtin === true ? { builtin: true } : {}),
    ...(isTransferNotePath(raw.sourcePath) ? { sourcePath: raw.sourcePath } : {}),
    ...(references.size ? { references: Object.fromEntries(references) } : {}) };
}

export function captureTemplate(metadata: BranchTreeMetadata, rootId: BranchBlockId, sourcePath: string, options: CaptureOptions): BranchTemplate {
  if (!isTransferNotePath(sourcePath)) throw new Error("Choose a valid source note.");
  const ids = getSelectedSubtreeIds(metadata, [rootId]);
  const originals = buildLinearOrder(metadata).filter(block => ids.has(block.id));
  if (!originals.length) throw new Error("The branch to save no longer exists.");
  const inherited = getActivePath(metadata, rootId).slice(0, -1).reverse()
    .map(block => normalizeBlockAppearance(block.appearance)?.branchColor).find(Boolean);
  const blocks = originals.map((block, index) => {
    const appearance = normalizeBlockAppearance(block.appearance);
    return { ...block, content: options.includeText ? block.content : "", ...(index === 0
      ? { parentId: null, order: 0, appearance: inherited && !appearance?.branchColor ? { ...appearance, branchColor: inherited } : appearance }
      : { appearance }) };
  });
  const references = new Map<BranchBlockId, TransferReference[]>();
  if (options.includeText) {
    for (const block of blocks) {
      const native = options.references?.get(block.id) ?? [];
      const refs = [...native, ...discoverArborTransferReferences(block.content)
        .filter(ref => !native.some(entry => entry.start === ref.start && entry.end === ref.end))];
      if (refs.length) references.set(block.id, refs);
    }
  }
  const result = parseBranchTemplate({ version: 1, id: options.id ?? generateBlockId(),
    name: options.name ?? (extractSnippet(originals[0].content, 60).trim() || "Branch template"), blocks,
    ...(options.includeText ? { sourcePath } : {}), ...(references.size ? { references: Object.fromEntries(references) } : {}) });
  if (!result) throw new Error("Could not save an invalid branch template.");
  return result;
}

export function instantiateTemplate(metadata: BranchTreeMetadata, template: BranchTemplate, destination: TemplatePlacement,
  createId: () => BranchBlockId): BranchTreeMutationResult & { warnings: string[] } {
  const { parentId, index, filePath } = destination;
  if (!isTransferNotePath(filePath) || !Number.isSafeInteger(index) || index < 0
    || (parentId !== null && !metadata.blocks.some(block => block.id === parentId))) throw new Error("Choose an existing template destination.");
  const parsed = parseBranchTemplate(template);
  if (!parsed) throw new Error("Invalid branch template.");
  const used = new Set([...metadata.blocks, ...parsed.blocks].map(block => block.id));
  const { blocks, oldToNew } = cloneSubtreeBlocks(parsed.blocks, () => {
    const id = createId();
    if (!isId(id) || used.has(id)) throw new Error("Could not allocate a fresh block ID.");
    used.add(id);
    return id;
  });
  const ids = new Map(Object.entries(oldToNew));
  const refs = new Map(Object.entries(parsed.references ?? {}));
  const warnings: string[] = [];
  for (const [i, block] of blocks.entries()) {
    const old = parsed.blocks[i];
    const rewritten = rewriteTransferLinks(block.content, refs.get(old.id) ?? [], filePath, target => {
      const id = target.blockId ?? parseArborBlockAnchor(target.anchor);
      const mapped = target.path === parsed.sourcePath && id ? ids.get(id) : undefined;
      return mapped ? { path: filePath, blockId: mapped } : target;
    });
    block.content = rewritten.text;
    warnings.push(...rewritten.warnings);
  }
  const next = cloneMetadata(metadata);
  const root = blocks.find(block => block.parentId === null)!;
  const siblings = getChildren(next, parentId);
  root.parentId = parentId;
  siblings.splice(index, 0, root);
  siblings.forEach((sibling, order) => { sibling.order = order; });
  next.blocks.push(...blocks);
  return { metadata: next, selectedBlockId: root.id, warnings };
}
