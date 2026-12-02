import { parseLinktext, resolveSubpath, TFile, type App } from "obsidian";
import { parseArborBlockAnchor } from "../../blockLinks";
import type { TransferLinkTarget } from "../../storage/transferLinks";
import type { TransferBlockRange, TransferNote } from "../../storage/transferReferences";

export function resolveTransferReference(app: App, source: TransferNote, ranges: readonly TransferBlockRange[],
  linktext: string, fromPath: string): TransferLinkTarget | null {
  const { path, subpath } = parseLinktext(linktext);
  const target = path ? app.metadataCache.getFirstLinkpathDest(path.split("?")[0], fromPath) : app.vault.getAbstractFileByPath(fromPath);
  if (!(target instanceof TFile)) return null;
  const anchor = subpath || undefined;
  if (target.path !== source.path || !anchor) return { path: target.path, anchor };
  const legacy = parseArborBlockAnchor(anchor);
  const resolved = source.cache && resolveSubpath(source.cache, anchor);
  const offset = resolved?.start.offset;
  const blockId = legacy ?? (offset === undefined ? undefined : ranges.find(range => offset >= range.start && offset < range.end)?.id);
  return { path: target.path, anchor, ...(blockId ? { blockId } : {}) };
}
