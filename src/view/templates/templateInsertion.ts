import { instantiateTemplate } from "../../model/branchTemplates";
import { getBlock, getChildren } from "../../model/tree";
import type { BranchTemplateLibrary } from "../../templates/BranchTemplateLibrary";
import type { BranchBlockId } from "../../types";
import { extractSnippet, generateBlockId } from "../../utils";
import type { TemplateTarget, TemplateTargetId } from "../modals/BranchTemplatesModal";
import { DocumentLoadChangedError, type DocumentController } from "../state/DocumentController";

export function createTemplateInsertion(documents: DocumentController, library: BranchTemplateLibrary, anchorId: BranchBlockId | null,
  createId = generateBlockId) {
  const identity = documents.getLoadedFileIdentity();
  const state = documents.getState();
  if (!identity || !state) return null;
  const anchor = getBlock(state.metadata, anchorId);
  const label = anchor ? extractSnippet(anchor.content, 60) || "empty card" : "";
  const targets: TemplateTarget[] = anchor ? [
    { id: "child", label: `As a child of “${label}”` },
    { id: "sibling", label: `As a sibling after “${label}”` }
  ] : state.metadata.blocks.length === 0 ? [{ id: "root", label: "As the root of this note" }] : [];
  const assertCurrent = () => {
    if (documents.getLoadedFileIdentity() !== identity) throw new DocumentLoadChangedError();
  };
  return {
    targets,
    async insert(templateId: string, target: TemplateTargetId) {
      assertCurrent();
      if (!targets.some(entry => entry.id === target)) throw new Error("Choose a template destination.");
      let warnings: string[] = [];
      await documents.applyMutation("Insert branch template", metadata => {
        assertCurrent();
        const template = library.list().find(entry => entry.id === templateId);
        if (!template) throw new Error("That branch template no longer exists.");
        const current = getBlock(metadata, anchorId);
        if ((target === "root" && metadata.blocks.length) || (target !== "root" && !current)
          || (target === "sibling" && current?.parentId !== anchor?.parentId)) throw new Error("The template destination changed. Open the picker again.");
        const parentId = target === "child" ? current!.id : current?.parentId ?? null;
        const siblings = getChildren(metadata, parentId);
        const index = target === "sibling" ? siblings.findIndex(block => block.id === anchorId) + 1 : siblings.length;
        const result = instantiateTemplate(metadata, template, { parentId, index, filePath: identity.path }, createId);
        warnings = result.warnings;
        return result;
      });
      return warnings;
    }
  };
}
