import { Notice, type App } from "obsidian";
import { parseArborBlockAnchor } from "../../blockLinks";
import { captureTemplate, type BranchTemplate } from "../../model/branchTemplates";
import { getBlock } from "../../model/tree";
import { getSelectedSubtreeIds } from "../../model/subtreeOperations";
import { groupTransferReferences, locateTransferBlocks, readTransferReferences, requireIndexedTemplateLinks } from "../../storage/transferReferences";
import type { BranchTemplateLibrary } from "../../templates/BranchTemplateLibrary";
import type { BranchBlockId } from "../../types";
import { extractSnippet } from "../../utils";
import { BranchTemplatesModal, TemplateNameModal } from "../modals/BranchTemplatesModal";
import { DocumentLoadChangedError, type DocumentController } from "../state/DocumentController";
import { resolveTransferReference } from "../transfer/resolveTransferReference";
import { createTemplateInsertion } from "./templateInsertion";

export function openBranchTemplates(app: App, library: BranchTemplateLibrary, documents: DocumentController,
  anchorId: BranchBlockId | null): void {
  const action = createTemplateInsertion(documents, library, anchorId);
  if (!action) return;
  new BranchTemplatesModal(app, {
    library, targets: action.targets,
    warnings: template => templateWarnings(app, template),
    insert: async (id, target) => {
      const warnings = await action.insert(id, target);
      if (warnings.length) new Notice("Template inserted. Some links could not be updated; review the new branch.");
    }
  }).open();
}

function templateWarnings(app: App, template: BranchTemplate): string[] {
  const ids = new Set(template.blocks.map(block => block.id));
  const missing = new Set<string>();
  let unresolved = false;
  for (const refs of Object.values(template.references ?? {})) {
    for (const { target } of refs) {
      if (!target) { unresolved = true; continue; }
      const id = target.blockId ?? parseArborBlockAnchor(target.anchor);
      if (target.path === template.sourcePath && id && ids.has(id)) continue;
      if (!app.vault.getFileByPath(target.path)) missing.add(target.path);
    }
  }
  return [...[...missing].map(path => `Missing file: ${path}`), ...(unresolved ? ["Some links could not be resolved when this template was saved."] : [])];
}

export function openSaveBranchTemplate(app: App, library: BranchTemplateLibrary, documents: DocumentController,
  rootId: BranchBlockId, hasDraft: () => boolean): void {
  const identity = documents.getLoadedFileIdentity();
  const state = documents.getState();
  const root = state && getBlock(state.metadata, rootId);
  if (!identity || !state || !root) return;
  if (library.readOnly) { new Notice("This template library version is read-only."); return; }
  const name = extractSnippet(root.content, 60) || "Branch template";
  new TemplateNameModal(app, "Save branch as template", name, async (title, includeText) => {
    if (hasDraft()) throw new Error("Save or cancel the current block edit before capturing a template.");
    if (documents.getLoadedFileIdentity() !== identity || documents.getState() !== state) throw new DocumentLoadChangedError();
    const text = await app.vault.read(identity.file);
    if (documents.getLoadedFileIdentity() !== identity || documents.getState() !== state) throw new DocumentLoadChangedError();
    if (hasDraft() || text !== state.diskText) throw new Error("The note changed. Open the template dialog again.");
    const references = includeText ? (() => {
      const cache = app.metadataCache.getFileCache(identity.file);
      if (!cache) throw new Error("Obsidian is still indexing this note. Try again or save the structure only.");
      const source = { path: identity.path, cache, text };
      const ranges = locateTransferBlocks(text, state.metadata);
      const refs = readTransferReferences(source, (link, from) => resolveTransferReference(app, source, ranges, link, from),
        () => { throw new Error("The note’s link index is out of date or contains unsupported links. Save the structure only, or try again after reindexing."); });
      const grouped = groupTransferReferences(refs, ranges);
      const selected = getSelectedSubtreeIds(state.metadata, [rootId]);
      for (const block of state.metadata.blocks) {
        if (selected.has(block.id)) requireIndexedTemplateLinks(block.content, grouped.get(block.id) ?? []);
      }
      return grouped;
    })() : undefined;
    await library.save(captureTemplate(state.metadata, rootId, identity.path, { name: title, includeText, references }));
    new Notice(`Saved “${title}” as a branch template.`);
  }, includeText => captureTemplate(state.metadata, rootId, identity.path, { name, includeText })).open();
}
