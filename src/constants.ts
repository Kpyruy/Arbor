export const VIEW_TYPE_ARBOR = "arbor-view";
export const VIEW_TYPE_ARBOR_LOADING = "arbor-loading-view";
export const LEGACY_METADATA_MARKER = "arbor:metadata:v1";
export const STRUCTURE_MARKER = "arbor:structure";
export const OUTPUT_MARKER = "arbor:output";
export const VISIBLE_BLOCK_MARKER = "arbor:block:v1";
export const DEFAULT_BLOCK_SEPARATOR = "\n\n";
export const ROOT_COLUMN_LABEL = "Root";
export const HISTORY_LIMIT = 200;

export const COMMANDS = {
  openView: "open-view",
  createNote: "create-note",
  createNoteMarkdown: "create-note-markdown",
  createDemo: "create-demo-note",
  exportCleanCopy: "export-clean-copy",
  exportTreeOverview: "export-tree-overview",
  openTreeOverview: "open-tree-overview",
  closeTreeOverview: "close-tree-overview",
  newRoot: "new-root-block",
  siblingAbove: "create-sibling-above",
  siblingBelow: "create-sibling-below",
  childRight: "create-child-right",
  parentLevelLeft: "create-parent-level-block-left",
  openBlockMenu: "open-block-actions-menu",
  branchTemplates: "branch-templates",
  pasteContentIntoCard: "paste-content-into-card",
  selectParent: "select-parent-block",
  selectPreviousSibling: "select-previous-sibling-block",
  selectNextSibling: "select-next-sibling-block",
  selectFirstChild: "select-first-child-block",
  selectFirstSibling: "select-first-sibling-block",
  selectLastSibling: "select-last-sibling-block",
  moveUp: "move-block-up",
  moveDown: "move-block-down",
  moveLeft: "move-block-left",
  moveRight: "move-block-right",
  deleteBlock: "delete-block",
  deleteSubtree: "delete-subtree",
  duplicateBlock: "duplicate-block",
  duplicateSubtree: "duplicate-subtree",
  toggleEditMode: "toggle-edit-mode",
  revealInMarkdown: "reveal-current-block-in-linear-markdown",
  rebuildMarkdown: "rebuild-linear-markdown-from-tree",
  rebuildTree: "rebuild-tree-from-metadata",
  undo: "undo-branch-action",
  redo: "redo-branch-action"
} as const;
