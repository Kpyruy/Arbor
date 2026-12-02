import type { CachedMetadata } from "obsidian";
import type { BranchTreeMetadata } from "../types";
import { parseBranchDocument } from "./document";
import { linearizeTree } from "./serializer";
import { StorageAmbiguityError } from "./sourceMap";
import { discoverArborTransferReferences, escapedAt, markdownToken, maskTransferExamples } from "./transferLinks";
import type { TransferLinkTarget, TransferReference } from "./transferLinks";

export interface TransferNote { path: string; text: string; cache: CachedMetadata | null }
export interface TransferBlockRange { id: string; start: number; end: number }

export function locateTransferBlocks(text: string, metadata: BranchTreeMetadata): TransferBlockRange[] {
  const parsed = parseBranchDocument(text);
  const canonical = linearizeTree(metadata);
  if (canonical.body !== parsed.body || canonical.locations.size !== metadata.blocks.length) throw new StorageAmbiguityError();
  return [...canonical.locations].map(([id, range]) => ({
    id, start: parsed.frontmatter.length + range.start, end: parsed.frontmatter.length + range.end,
  }));
}

function unescapeLink(value: string): string {
  return value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, "$1");
}

function sameLink(actual: string, cached: string): boolean {
  if (unescapeLink(actual) === cached) return true;
  try { return decodeURI(unescapeLink(actual)) === cached; } catch { return false; }
}

export function readTransferReferences(
  note: TransferNote, resolve: (linktext: string, fromPath: string) => TransferLinkTarget | null,
  warn?: (message: string) => void,
): TransferReference[] {
  const refs = discoverArborTransferReferences(note.text);
  const visible = maskTransferExamples(note.text);
  for (const cached of [...(note.cache?.links ?? []), ...(note.cache?.embeds ?? [])]) {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(cached.link)) continue;
    const start = cached.position.start.offset;
    const end = cached.position.end.offset;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > note.text.length
      || note.text.slice(start, end) !== cached.original) {
      warn?.(note.path + ": link data is stale; review " + cached.original + " manually.");
      continue;
    }
    const before = cached.original;
    const visibleToken = visible.slice(start, end);
    if (visibleToken[0] !== before[0]) continue;
    if (escapedAt(note.text, start)) continue;
    const wiki = visibleToken === before ? before.match(/^!?\[\[([^\r\n[\]]*?)(?:\|[^\r\n[\]]*)?\]\]$/) : null;
    const linktext = wiki?.[1] ?? markdownToken(before, visibleToken)?.href;
    if (linktext === undefined || !sameLink(linktext, cached.link)) {
      warn?.(note.path + ": could not verify " + before + "; review it manually.");
      continue;
    }
    if (refs.some(ref => ref.start === start && ref.end === end)) continue;
    refs.push({ start, end, before, target: resolve(cached.link, note.path) });
  }
  return refs.sort((a, b) => a.start - b.start || a.end - b.end);
}

export function groupTransferReferences(
  refs: readonly TransferReference[], ranges: readonly TransferBlockRange[],
): Map<string, TransferReference[]> {
  const grouped = new Map<string, TransferReference[]>();
  for (const ref of refs) {
    if (!Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) || ref.start < 0 || ref.end <= ref.start) continue;
    const owners = ranges.filter(range => ref.start >= range.start && ref.end <= range.end);
    if (owners.length !== 1) continue;
    const owner = owners[0];
    const entries = grouped.get(owner.id) ?? [];
    entries.push({ ...ref, start: ref.start - owner.start, end: ref.end - owner.start });
    grouped.set(owner.id, entries);
  }
  return grouped;
}

export function requireIndexedTemplateLinks(content: string, references: readonly TransferReference[]): void {
  const visible = maskTransferExamples(content);
  // Detect unindexed candidates; never guess their target from Markdown text.
  const candidates = /!?(?:\[\[(?=[^\]\r\n]+\]\])|\[(?:\\.|[^\]\\\r\n])*\]\(\s*<?(?=[^\s)<>]))/g;
  for (const match of visible.matchAll(candidates)) {
    const start = match.index;
    const hrefStart = start + match[0].length;
    if (escapedAt(content, start) || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(visible.slice(hrefStart))) continue;
    if (!references.some(ref => ref.start <= start && ref.end > hrefStart)) {
      throw new Error("Obsidian’s link index is not ready for this branch. Try again after indexing, or save the structure only.");
    }
  }
}
