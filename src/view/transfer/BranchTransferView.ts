import { Notice, TFile, TFolder, parseLinktext, resolveSubpath, type App } from "obsidian";
import { parseArborBlockAnchor } from "../../blockLinks";
import { buildAvailableMarkdownPath } from "../../markdownPaths";
import { getSelectedSubtreeIds } from "../../model/subtreeOperations";
import { getBlock } from "../../model/tree";
import { isTransferNotePath } from "../../storage/TransferJournal";
import { locateTransferBlocks, type TransferNote } from "../../storage/transferReferences";
import { prepareTransferPreview } from "../../storage/transferPreview";
import type { TransferLinkTarget } from "../../storage/transferLinks";
import { extractSnippet, generateBlockId } from "../../utils";
import { BranchTransferModal, type BranchTransferChoice, type BranchTransferPreview } from "../modals/BranchTransferModal";
import { DocumentLoadChangedError, type DocumentController } from "../state/DocumentController";

export function openBranchTransfer(app: App, documents: DocumentController, rootId: string, hasDraft: () => boolean): void {
  const identity = documents.getLoadedFileIdentity();
  const initial = documents.getState();
  const root = initial && getBlock(initial.metadata, rootId);
  if (!identity || !initial || !root) return;

  const sourcePath = identity.path;
  const assertCurrent = () => {
    if (documents.getLoadedFileIdentity() !== identity) throw new DocumentLoadChangedError();
  };
  let prepared: { preview: BranchTransferPreview; baseline: string; plan: ReturnType<typeof prepareTransferPreview> } | null = null;
  new BranchTransferModal(app, {
    defaultName: extractSnippet(root.content, 60).replace(/[\\/:*?"<>|#[\]^]/g, " ").trim() || "Branch",
    defaultFolder: sourcePath.slice(0, Math.max(0, sourcePath.lastIndexOf("/"))),
    blockCount: getSelectedSubtreeIds(initial.metadata, [rootId]).size,
    preview: async choice => {
      prepared = null;
      assertCurrent();
      if (hasDraft()) throw new Error("Save or cancel the current block edit before reviewing the transfer.");
      const state = documents.getState()!;
      const { vault, metadataCache } = app;
      const source = { path: sourcePath, text: await vault.read(identity.file), cache: metadataCache.getFileCache(identity.file) };
      assertCurrent();
      if (source.text !== state.diskText) throw new Error("The source note changed. Reload it before transferring.");
      const destinationPath = await chooseTransferPath(app, choice);
      const ranges = locateTransferBlocks(source.text, state.metadata);
      const resolve = (linktext: string, fromPath: string): TransferLinkTarget | null => {
        const { path, subpath } = parseLinktext(linktext);
        const target = path ? metadataCache.getFirstLinkpathDest(path.split("?")[0], fromPath) : vault.getAbstractFileByPath(fromPath);
        if (!(target instanceof TFile)) return null;
        const anchor = subpath || undefined;
        if (target.path !== sourcePath || !anchor) return { path: target.path, anchor };
        const legacy = parseArborBlockAnchor(anchor);
        const resolved = source.cache && resolveSubpath(source.cache, anchor);
        const offset = resolved?.start.offset;
        const blockId = legacy ?? (offset === undefined ? undefined : ranges.find(range => offset >= range.start && offset < range.end)?.id);
        return { path: target.path, anchor, ...(blockId ? { blockId } : {}) };
      };
      const others: TransferNote[] = [];
      const warnings: string[] = [];
      if (choice.operation === "move") {
        for (const file of vault.getMarkdownFiles()) {
          assertCurrent();
          if (file === identity.file || !isTransferNotePath(file.path)) continue;
          const path = file.path;
          try {
            const text = await vault.cachedRead(file);
            if (file.path !== path) { warnings.push(`A note was renamed during link review: ${path}`); continue; }
            if (text.includes("obsidian://arbor?") || metadataCache.resolvedLinks[path]?.[sourcePath]) {
              others.push({ path, text, cache: metadataCache.getFileCache(file) });
            }
          } catch { warnings.push(`Could not inspect links in ${path}.`); }
        }
      }
      assertCurrent();
      if (documents.getState()?.diskText !== source.text) throw new Error("The source note changed. Review the transfer again.");
      const plan = prepareTransferPreview({ source, metadata: state.metadata, outputState: state.outputState,
        others, options: { ...choice, rootId, destinationPath }, resolve, createId: generateBlockId });
      const preview = { destinationPath, links: plan.links, warnings: [...warnings, ...plan.warnings], anchorCount: plan.anchorCount };
      prepared = { baseline: source.text, plan, preview };
      return preview;
    },
    execute: async (choice, preview, confirmLinks) => {
      assertCurrent();
      const current = prepared;
      if (!current || preview !== current.preview) throw new Error("Review the transfer again.");
      const { plan } = current;
      const result = await documents.applyBranchTransfer({ operationId: generateBlockId(), operation: choice.operation,
        format: choice.format, source: { path: sourcePath, before: current.baseline,
          after: confirmLinks ? plan.sourceAfterWithLinks : plan.sourceAfter }, destinationPath: plan.destinationPath,
        destinationText: plan.destinationText, confirmedLinks: confirmLinks ? plan.externalLinks : [],
        unresolvedLinks: [...new Set([...plan.unrewritable, ...(!confirmLinks ? plan.links.map(link => link.path) : [])])]
      }, plan.selectedBlockId);
      if (!result) throw new DocumentLoadChangedError();
      new Notice(`Branch ${choice.operation === "move" ? "moved" : "copied"} to "${result.path}".${result.unresolvedLinks.length
        ? ` Review links in: ${result.unresolvedLinks.join(", ")}.` : ""}`, 8000);
    }
  }).open();
}

async function chooseTransferPath(app: App, choice: BranchTransferChoice): Promise<string> {
  const name = choice.name.trim().replace(/\.md$/i, "");
  const folder = choice.folderPath.trim().replace(/\/$/, "");
  const folderFile = folder ? app.vault.getAbstractFileByPath(folder) : app.vault.getRoot();
  if (!(folderFile instanceof TFolder) || !name || name === "." || name === ".." || /[\\/:*?"<>|#[\]^\r\n]/.test(name)
    || !isTransferNotePath(`${folder ? `${folder}/` : ""}${name}.md`)) throw new Error("Choose an existing folder and a valid note name.");
  const unavailable = new Set<string>();
  for (;;) {
    const candidate = buildAvailableMarkdownPath(folder, name, path => unavailable.has(path) || Boolean(app.vault.getAbstractFileByPath(path)));
    if (!await app.vault.adapter.exists(candidate)) return candidate;
    unavailable.add(candidate);
  }
}
