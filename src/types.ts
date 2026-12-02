export type BranchBlockId = string;

export type ArborOutputRuleState = "include" | "exclude";

export interface ArborOutputRule {
  blockId: BranchBlockId;
  state: ArborOutputRuleState;
}

export interface ArborOutputProfile {
  id: string;
  name: string;
  rules: ArborOutputRule[];
}

export interface ArborOutputState {
  version: 1;
  activeProfileId: string;
  profiles: ArborOutputProfile[];
}

export interface ArborOutputResolution {
  included: boolean;
  source: "default" | "direct" | "inherited";
  ruleBlockId: BranchBlockId | null;
}

export interface ArborBlockAppearance {
  cardColor?: string;
  branchColor?: string;
}

export type ArborBlockColorScope = "card" | "branch";

export interface ArborBlockColorResolution {
  color: string | null;
  source: "card" | "branch" | "inherited" | "theme";
  ruleBlockId: string | null;
}

export interface ArborOutputProjectionEntry {
  readonly block: Readonly<BranchBlock>;
  readonly resolution: Readonly<ArborOutputResolution>;
  readonly depth: number;
}

export interface ArborOutputProjection {
  readonly prefix: string;
  readonly profile: Readonly<Pick<ArborOutputProfile, "id" | "name">>;
  readonly entries: readonly ArborOutputProjectionEntry[];
  readonly included: readonly ArborOutputProjectionEntry[];
  readonly excluded: readonly ArborOutputProjectionEntry[];
  readonly excludedCount: number;
}

export interface BranchBlock {
  id: BranchBlockId;
  parentId: BranchBlockId | null;
  order: number;
  content: string;
  after: string;
  createdAt?: string;
  updatedAt?: string;
  collapsed?: boolean;
  appearance?: ArborBlockAppearance;
}

export interface BranchTreeMetadata {
  version: 1;
  prefix: string;
  blocks: BranchBlock[];
  overviewOrientation?: ArborOverviewOrientation;
  branchOrientation?: ArborBranchOrientation;
}

export interface BranchTreeMutationResult {
  metadata: BranchTreeMetadata;
  selectedBlockId: BranchBlockId | null;
  duplicateMap?: Record<BranchBlockId, BranchBlockId>;
}

export type ArborStorageFormat = "legacy-v1" | "structure-v2" | null;

export interface ParsedBranchDocument {
  frontmatter: string;
  body: string;
  metadata: BranchTreeMetadata | null;
  metadataRaw: string;
  storageFormat: ArborStorageFormat;
  sourceMap?: unknown;
  outputState: ArborOutputState;
  outputRaw: string;
  outputError: string | null;
}

export interface ImportedBranchDocument {
  metadata: BranchTreeMetadata;
  origin: "metadata" | "markers" | "legacy" | "imported" | "reconciled";
  staleMetadata: BranchTreeMetadata | null;
  outputState: ArborOutputState;
  outputRaw: string;
  outputError: string | null;
  needsVisibleMarkerMigration?: boolean;
}

export interface BlockLocation {
  start: number;
  end: number;
  line: number;
}

export interface LinearizedBranchDocument {
  body: string;
  locations: Map<BranchBlockId, BlockLocation>;
}

export interface BranchColumnModel {
  key: string;
  label: string;
  parentId: BranchBlockId | null;
  blocks: BranchBlock[];
  /** Starting sibling index when the column is a view-only subset. */
  indexOffset?: number;
  collapsedBlockId?: BranchBlockId | null;
  collapsedCount?: number;
  collapsedPreviewLabels?: string[];
}

export interface BranchHistoryEntry {
  label: string;
  metadata: BranchTreeMetadata;
  outputState: ArborOutputState;
  selectedBlockId: BranchBlockId | null;
  externalOperationId?: string;
}

export type ArborPresentationMode = "editor" | "overview" | "output";
export type ArborLayoutDirection = "ltr" | "rtl";
export type ArborOverviewOrientation = "horizontal" | "vertical-top-down" | "vertical-bottom-up";
export type ArborBranchOrientation = "horizontal" | "vertical-top-down" | "vertical-bottom-up";
export interface ArborCustomTheme {
  canvas: string;
  card: string;
  text: string;
  muted: string;
  accent: string;
}

export interface ArborSavedTheme {
  id: string;
  name: string;
  palette: ArborCustomTheme;
}

export interface ArborOverviewNode {
  id: BranchBlockId;
  parentId: BranchBlockId | null;
  depth: number;
  order: number;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  snippet: string;
  childCount: number;
}

export interface ArborOverviewLink {
  parentId: BranchBlockId;
  childId: BranchBlockId;
}

export interface ArborOverviewLayout {
  nodes: ArborOverviewNode[];
  links: ArborOverviewLink[];
  width: number;
  height: number;
}

export type SplitPaneDirection = "vertical" | "horizontal";
export type BreadcrumbLabelFallbackMode = "firstLine" | "snippet" | "none";
export type ArborActiveCardHeightMode = "bounded" | "content";

export interface ArborSettings {
  layoutDirection: ArborLayoutDirection;
  overviewOrientation: ArborOverviewOrientation;
  branchOrientation: ArborBranchOrientation;
  activeThemeId: string;
  customThemes: ArborSavedTheme[];
  defaultPresentationMode: ArborPresentationMode;
  splitDirection: SplitPaneDirection;
  cardWidth: number;
  cardMinHeight: number;
  activeCardHeightMode: ArborActiveCardHeightMode;
  currentColumnVisibility: number;
  otherColumnsVisibility: number;
  horizontalSpacing: number;
  verticalSpacing: number;
  zoomLevel: number;
  minZoomLevel: number;
  maxZoomLevel: number;
  previewSnippetLength: number;
  dragAndDrop: boolean;
  showAllDropLabels: boolean;
  dimNonPathBlocks: boolean;
  enableCtrlWheelZoom: boolean;
  autoOpenManagedNotes: boolean;
  showBreadcrumb: boolean;
  showBreadcrumbFlow: boolean;
  breadcrumbLabelPreferredPrefix: string;
  breadcrumbLabelFallback: BreadcrumbLabelFallbackMode;
  liveLinearPreview: boolean;
}

export interface BranchSelectionRestore {
  requestedEditBlockId?: BranchBlockId | null;
}
