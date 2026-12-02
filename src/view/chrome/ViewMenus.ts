import { runAsyncAction } from "../runtime/asyncActions";
import { Menu, Notice } from "obsidian";
import { buildArborBlockLink } from "../../blockLinks";
import { getChildArrowIcon, getParentArrowIcon } from "../../layoutDirection";
import { cloneMetadata, getBlock, getChildren, getParentBlock } from "../../model/tree";
import { normalizeBlockColor, resolveBlockColors, setBlockColor } from "../../model/blockAppearance";
import { FULL_OUTPUT_PROFILE_ID, setBlockOnlyState, setSubtreeState } from "../../outputProfiles";
import type { ArborBlockColorScope, ArborBranchOrientation, ArborOverviewOrientation, ArborOutputProfile, ArborOutputState, ArborSettings, BranchBlockId } from "../../types";
import type { BlockColorChoice, BlockColorDialogOptions } from "../modals/BlockColorModal";
import { deepClone, extractPathLabel } from "../../utils";
import type { OutputProfilesController } from "../OutputProfilesModal";
import { getBlockOutputMenuActions } from "../output/outputPresentation";
import type { EditorPort, SelectionPort, ViewReadPort } from "../state/viewTypes";
import { ViewWorkScope } from "../runtime/ViewWorkScope";

export interface MenuCommands {
  createChild(): Promise<void>;
  createParentLevelBlock(): Promise<void>;
  createSiblingAbove(): Promise<void>;
  createSiblingBelow(): Promise<void>;
  selectParentBlock(): void;
  selectPreviousSiblingBlock(): void;
  selectNextSiblingBlock(): void;
  selectFirstChildBlock(): void;
  toggleCollapsedState(id: BranchBlockId): Promise<void>;
  duplicateSelectedSubtree(): Promise<void>;
  revealCurrentBlockInMarkdown(): Promise<void>;
  deleteSelectedBlock(): Promise<void>;
  deleteSelectedSubtree(): Promise<void>;
  openTreeOverview(): void;
  closeTreeOverview(): void;
  openOutputPreview(): void;
  closeOutputPreview(): void;
  exportCleanCopy(): Promise<void>;
  exportTreeOverview(): Promise<void>;
}

export interface ViewMenusPort {
  startActiveZoom?(id: BranchBlockId): void;
  focusOverviewBranch?(id: BranchBlockId): Promise<void>;
  moveCardTo?(id: BranchBlockId): void;
  transferBranch?(id: BranchBlockId): void;
  saveBranchTemplate?(id: BranchBlockId): void;
  openBranchTemplates?(id?: BranchBlockId): void;
  selectBlocks?(): void;
  pasteContentIntoCard(id: BranchBlockId): Promise<void>;
  hasRetainedIncomingContent(): boolean;
  recoverIncomingContent(): void;
  read: ViewReadPort;
  getOverviewOrientation(): ArborOverviewOrientation;
  getOverviewOrientationOverride(): ArborOverviewOrientation | null;
  setOverviewOrientationOverride(value: ArborOverviewOrientation | null): Promise<void>;
  getBranchOrientation(): ArborBranchOrientation;
  getBranchOrientationOverride(): ArborBranchOrientation | null;
  setBranchOrientationOverride(value: ArborBranchOrientation | null): Promise<void>;
  selection: SelectionPort;
  editor: EditorPort;
  commands: MenuCommands;
  getRoot(): HTMLElement;
  getViewMenuButton(): HTMLButtonElement | null;
  getProfileButton(): HTMLButtonElement | null;
  runWithSelectedBlock(id: BranchBlockId, action: () => Promise<void>): Promise<void>;
  openSearchOverlay(): void;
  updateZoomLevel(value: number): void;
  syncOverviewZoom(): void;
  openCurrentFileInMarkdown(): Promise<void>;
  updateViewSetting<Key extends keyof ArborSettings>(key: Key, value: ArborSettings[Key], refreshAll?: boolean): Promise<void>;
  openArborSettings(): void;
  activateOutputProfile(id: string): Promise<ArborOutputState>;
  applyActiveOutputProfile(state: ArborOutputState): Promise<ArborOutputState>;
  applyOutputProfileMutation(label: string, state: ArborOutputState): Promise<ArborOutputState>;
  resetInvalidOutputProfiles(): Promise<ArborOutputState>;
  applyOutputMutation(label: string, mutate: (profile: ArborOutputProfile) => ArborOutputProfile): Promise<void>;
  openProfiles(controller: OutputProfilesController): void;
  chooseBlockColor(options: BlockColorDialogOptions): Promise<BlockColorChoice | null>;
  applyBlockColor(id: BranchBlockId, scope: ArborBlockColorScope, color: string | null): Promise<void>;
  writeClipboard(text: string): Promise<void>;
  showCopyLinkFallback(text: string): void;
  reportError(message: string, error: unknown): void;
}

export class ViewMenus {
  private readonly work = new ViewWorkScope();
  constructor(private readonly port: ViewMenusPort) {}

  reset(): void {
    this.work.reset();
  }

  openViewMenu(event?: MouseEvent): void {
    event?.preventDefault();
    event?.stopPropagation();
    const menu = new Menu();
    const session = this.port.editor.getSession();
    if (session?.origin === "overview") {
      const root = this.port.getRoot();
      const textarea = root.querySelector<HTMLTextAreaElement>(".arbor-overview-surface:not(.is-staging) textarea.arbor-overview-editor-input");
      const start = textarea?.selectionStart ?? 0;
      const end = textarea?.selectionEnd ?? 0;
      const direction = textarea?.selectionDirection ?? "none";
      const resumeBlurCommit = this.port.editor.suspendBlurCommit?.();
      menu.onHide(() => {
        if (this.port.editor.getSession() === session && root.isConnected) {
          const current = root.querySelector<HTMLTextAreaElement>(".arbor-overview-surface:not(.is-staging) textarea.arbor-overview-editor-input");
          if (current?.closest<HTMLElement>("[data-block-id]")?.dataset.blockId === session.blockId) {
            current.focus({ preventScroll: true });
            current.setSelectionRange(start, end, direction);
          }
        }
        resumeBlurCommit?.();
      });
    }
    const settings = this.port.read.getSettings();
    menu.addItem((item) =>
      item.setTitle("Search blocks").setIcon("search").onClick(() => this.port.openSearchOverlay())
    );
    if (this.port.selectBlocks && this.port.read.getMode() !== "output") {
      menu.addItem(item => item.setTitle("Select blocks").setIcon("square-dashed").onClick(() => this.port.selectBlocks?.()));
    }
    if (this.port.openBranchTemplates && this.port.read.getMode() !== "output") {
      menu.addItem(item => item.setTitle("Branch templates…").setIcon("layout-template").onClick(() => this.port.openBranchTemplates?.()));
    }
    for (const [label, icon, factor] of [["Zoom in", "zoom-in", 1.15], ["Zoom out", "zoom-out", 1 / 1.15]] as const) {
      menu.addItem((item) =>
        item.setTitle(label).setIcon(icon).onClick(() => {
          this.port.updateZoomLevel(this.port.read.getSettings().zoomLevel * factor);
        })
      );
    }
    menu.addItem((item) =>
      item.setTitle("Open in Markdown").setIcon("file-text").onClick(() => runAsyncAction(this.port.openCurrentFileInMarkdown(), error => this.port.reportError("[Arbor] Menu action failed", error)))
    );
    menu.addItem((item) =>
      this.port.read.getMode() === "output"
        ? item.setTitle("Return to branch editor").setIcon("git-fork").onClick(() => this.port.commands.closeOutputPreview())
        : item.setTitle("Output preview").setIcon("file-check-2").onClick(() => this.port.commands.openOutputPreview())
    );
    menu.addItem((item) =>
      item.setTitle("Export clean copy…").setIcon("file-output").onClick(() => runAsyncAction(this.port.commands.exportCleanCopy(), error => this.port.reportError("[Arbor] Menu action failed", error)))
    );
    menu.addItem((item) =>
      item.setTitle("Export tree overview…").setIcon("image-down").onClick(() => runAsyncAction(this.port.commands.exportTreeOverview(), error => this.port.reportError("[Arbor] Menu action failed", error)))
    );
    menu.addItem((item) =>
      this.port.read.getMode() === "overview"
        ? item.setTitle("Return to branch editor").setIcon("git-fork").onClick(() => this.port.commands.closeTreeOverview())
        : item.setTitle("Tree overview").setIcon("map").onClick(() => this.port.commands.openTreeOverview())
    );
    if (this.port.read.getMode() !== "output") {
      menu.addSeparator();
      const overview = this.port.read.getMode() === "overview";
      const section = overview ? "Tree overview layout" : "Branch editor layout";
      const current = overview ? this.port.getOverviewOrientationOverride() : this.port.getBranchOrientationOverride();
      const effective = overview ? this.port.getOverviewOrientation() : this.port.getBranchOrientation();
      for (const [value, label, icon] of [
        [null, "Use default", "settings-2"],
        ["horizontal", "Horizontal", "move-horizontal"],
        ["vertical-bottom-up", "Vertical — root at bottom", "arrow-up-from-line"],
        ["vertical-top-down", "Vertical — root at top", "arrow-down-from-line"]
      ] as const) {
        const title = current === null && effective === value ? `${label} (default)` : label;
        menu.addItem(item => item.setSection(section).setTitle(title).setIcon(icon)
          .setChecked(current === value)
          .setDisabled(!this.port.read.getState())
          .onClick(async () => {
            try {
              if (overview) await this.port.setOverviewOrientationOverride(value);
              else await this.port.setBranchOrientationOverride(value);
            } catch (error) {
              const message = `Arbor could not change the ${section.toLowerCase()}.`;
              this.port.reportError(message, error);
              new Notice(message);
            }
          }));
      }
    }
    menu.addSeparator();
    this.addViewToggleMenuItem(menu, "Selected block panel", settings.liveLinearPreview, () =>
      this.port.updateViewSetting("liveLinearPreview", !this.port.read.getSettings().liveLinearPreview)
    );
    this.addViewToggleMenuItem(menu, "Breadcrumb path", settings.showBreadcrumb, () =>
      this.port.updateViewSetting("showBreadcrumb", !this.port.read.getSettings().showBreadcrumb)
    );
    this.addViewToggleMenuItem(menu, "Breadcrumb flow", settings.showBreadcrumbFlow, () =>
      this.port.updateViewSetting("showBreadcrumbFlow", !this.port.read.getSettings().showBreadcrumbFlow)
    );
    this.addViewToggleMenuItem(menu, "Ctrl/Cmd + wheel zoom", settings.enableCtrlWheelZoom, () =>
      this.port.updateViewSetting("enableCtrlWheelZoom", !this.port.read.getSettings().enableCtrlWheelZoom, false)
    );
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle("Reset zoom to 100%").setIcon("maximize").onClick(() => this.port.updateZoomLevel(1))
    );
    menu.addItem((item) =>
      item.setTitle("Open settings").setIcon("settings-2").onClick(() => this.port.openArborSettings())
    );
    const anchor = this.port.getViewMenuButton();
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      menu.showAtPosition({ x: rect.right - 8, y: rect.bottom + 6 }, anchor.ownerDocument);
      return;
    }
    menu.showAtPosition({ x: 220, y: 120 }, this.port.getRoot().ownerDocument);
  }

  openOutputProfileMenu(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const state = this.port.read.getState();
    if (!state) {
      return;
    }
    const menu = new Menu();
    const profiles = [
      { id: FULL_OUTPUT_PROFILE_ID, name: "Full tree" },
      ...state.outputState.profiles.map((profile) => ({ id: profile.id, name: profile.name }))
    ];
    profiles.forEach((profile) => {
      menu.addItem((item) =>
        item
          .setTitle(profile.name)
          .setIcon(profile.id === this.port.read.getState()?.outputState.activeProfileId ? "check" : "circle")
          .setDisabled(Boolean(this.port.read.getState()?.outputError))
          .onClick(() => runAsyncAction(this.port.activateOutputProfile(profile.id), error => this.port.reportError("[Arbor] Menu action failed", error)))
      );
    });
    menu.addSeparator();
    menu.addItem((item) =>
      item.setTitle("Manage output profiles…").setIcon("list-tree").onClick(() => this.openOutputProfilesManager())
    );
    const anchor = this.port.getProfileButton();
    if (anchor) {
      const rect = anchor.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom + 6 }, anchor.ownerDocument);
    }
  }

  buildBlockMenu(blockId: BranchBlockId): Menu {
    const menu = new Menu();
    const state = this.port.read.getState();
    if (this.port.startActiveZoom) menu.addItem(item => item.setTitle("Active zoom").setIcon("scan")
      .setDisabled(this.port.read.getMode() === "output" || !state || !getBlock(state.metadata, blockId))
      .onClick(() => this.port.startActiveZoom?.(blockId)));
    if (this.port.focusOverviewBranch) menu.addItem(item => item.setTitle("Focus on branch").setIcon("git-branch")
      .setDisabled(!state || !getBlock(state.metadata, blockId))
      .onClick(() => runAsyncAction(this.port.focusOverviewBranch!(blockId), error => this.port.reportError("[Arbor] Branch focus failed", error))));
    if (this.port.moveCardTo) menu.addItem(item => item.setTitle("Move to…").setIcon("corner-down-right")
      .setDisabled(this.port.read.getMode() === "output" || !state || !getBlock(state.metadata, blockId))
      .onClick(() => this.port.moveCardTo?.(blockId)));
    if (this.port.transferBranch) menu.addItem(item => item.setTitle("Transfer branch to a new note…").setIcon("file-output")
      .setDisabled(this.port.read.getMode() === "output" || !state || !getBlock(state.metadata, blockId))
      .onClick(() => this.port.transferBranch?.(blockId)));
    if (this.port.read.getMode() !== "output" && state && getBlock(state.metadata, blockId)) {
      if (this.port.saveBranchTemplate) menu.addItem(item => item.setTitle("Save branch as template…").setIcon("bookmark-plus")
        .onClick(() => this.port.saveBranchTemplate?.(blockId)));
      if (this.port.openBranchTemplates) menu.addItem(item => item.setTitle("Insert from template…").setIcon("layout-template")
        .onClick(() => this.port.openBranchTemplates?.(blockId)));
    }
    menu.addItem(item => item.setTitle("Paste content into card").setIcon("clipboard-paste")
      .setDisabled(this.port.read.getMode() === "output" || !state || !getBlock(state.metadata, blockId))
      .onClick(() => runAsyncAction(this.port.pasteContentIntoCard(blockId), error => this.port.reportError("[Arbor] Paste failed", error))));
    if (this.port.hasRetainedIncomingContent()) {
      menu.addItem(item => item.setTitle("Recover incoming content").setIcon("rotate-ccw")
        .onClick(() => this.port.recoverIncomingContent()));
    }
    menu.addItem((item) =>
      item.setTitle("Edit block").setIcon("pencil").onClick(() => {
        this.port.editor.beginEditingBlock(blockId, this.port.read.getMode() === "overview" ? "overview" : "card");
      })
    );
    const canCreateLeft = state ? Boolean(getParentBlock(state.metadata, blockId)) : false;
    const childCount = state ? getChildren(state.metadata, blockId).length : 0;
    const block = state ? getBlock(state.metadata, blockId) : null;
    const direction = this.port.read.getSettings().layoutDirection;
    menu.addItem((item) =>
      item.setTitle("Create child").setIcon(getChildArrowIcon(direction)).onClick(() =>
        runAsyncAction(this.port.runWithSelectedBlock(blockId, () => this.port.commands.createChild()), error => this.port.reportError("[Arbor] Menu action failed", error))
      )
    );
    if (canCreateLeft) {
      menu.addItem((item) =>
        item.setTitle("Create at parent level").setIcon(getParentArrowIcon(direction)).onClick(() =>
          runAsyncAction(this.port.runWithSelectedBlock(blockId, () => this.port.commands.createParentLevelBlock()), error => this.port.reportError("[Arbor] Menu action failed", error))
        )
      );
    }
    menu.addItem((item) =>
      item.setTitle("Create sibling above").setIcon("arrow-up").onClick(() =>
        runAsyncAction(this.port.runWithSelectedBlock(blockId, () => this.port.commands.createSiblingAbove()), error => this.port.reportError("[Arbor] Menu action failed", error))
      )
    )
      .addItem((item) =>
        item.setTitle("Create sibling below").setIcon("arrow-down").onClick(() =>
          runAsyncAction(this.port.runWithSelectedBlock(blockId, () => this.port.commands.createSiblingBelow()), error => this.port.reportError("[Arbor] Menu action failed", error))
        )
      )
      .addSeparator()
      .addItem((item) =>
        item.setTitle("Select parent").setIcon("corner-up-left").onClick(() =>
          this.runNavigation(blockId, () => this.port.commands.selectParentBlock())
        )
      )
      .addItem((item) =>
        item.setTitle("Select previous sibling").setIcon("chevron-up").onClick(() =>
          this.runNavigation(blockId, () => this.port.commands.selectPreviousSiblingBlock())
        )
      )
      .addItem((item) =>
        item.setTitle("Select next sibling").setIcon("chevron-down").onClick(() =>
          this.runNavigation(blockId, () => this.port.commands.selectNextSiblingBlock())
        )
      )
      .addItem((item) =>
        item.setTitle("Select first child").setIcon("chevron-right").onClick(() =>
          this.runNavigation(blockId, () => this.port.commands.selectFirstChildBlock())
        )
      );
    if (childCount > 0 && block) {
      menu.addItem((item) =>
        item
          .setTitle(block.collapsed ? "Expand branch" : "Collapse branch")
          .setIcon(block.collapsed ? "chevrons-down-up" : "chevrons-up-down")
          .onClick(() => runAsyncAction(this.port.runWithSelectedBlock(blockId, () => this.port.commands.toggleCollapsedState(blockId)), error => this.port.reportError("[Arbor] Menu action failed", error)))
      );
    }
    menu.addSeparator();
    this.addBlockColourMenuItems(menu, blockId);
    menu.addSeparator();
    this.addBlockOutputMenuItems(menu, blockId);
    menu.addSeparator()
      .addItem((item) => item.setTitle("Copy block link").setIcon("link").onClick(() => runAsyncAction(this.copyBlockLink(blockId), error => this.port.reportError("[Arbor] Menu action failed", error))))
      .addItem((item) => item.setTitle("Duplicate subtree").setIcon("copy-plus").onClick(() => runAsyncAction(this.port.runWithSelectedBlock(blockId, () => this.port.commands.duplicateSelectedSubtree()), error => this.port.reportError("[Arbor] Menu action failed", error))))
      .addItem((item) => item.setTitle("Reveal in Markdown").setIcon("file-text").onClick(() => runAsyncAction(this.port.runWithSelectedBlock(blockId, () => this.port.commands.revealCurrentBlockInMarkdown()), error => this.port.reportError("[Arbor] Menu action failed", error))))
      .addSeparator()
      .addItem((item) => item.setTitle("Delete block").setIcon("trash").setWarning(true).onClick(() => runAsyncAction(this.port.runWithSelectedBlock(blockId, () => this.port.commands.deleteSelectedBlock()), error => this.port.reportError("[Arbor] Menu action failed", error))))
      .addItem((item) => item.setTitle("Delete subtree").setIcon("trash-2").setWarning(true).onClick(() => runAsyncAction(this.port.runWithSelectedBlock(blockId, () => this.port.commands.deleteSelectedSubtree()), error => this.port.reportError("[Arbor] Menu action failed", error))));
    this.applyDangerMenuItemStyles(menu);
    return menu;
  }

  private addBlockColourMenuItems(menu: Menu, id: BranchBlockId): void {
    const state = this.port.read.getState();
    if (!state) return;
    const path = this.port.read.getFilePath();
    const current = () => this.port.read.getState() === state && this.port.read.getFilePath() === path;
    const block = getBlock(state.metadata, id);
    for (const scope of ["card", "branch"] as const) {
      const title = scope === "card" ? "Card" : "Branch";
      menu.addItem(item => item.setTitle(`${title} color…`).setIcon("palette").onClick(() => {
        if (current()) runAsyncAction(this.openBlockColour(id, scope), error => this.port.reportError("[Arbor] Menu action failed", error));
      }));
      const own = scope === "card" ? block?.appearance?.cardColor : block?.appearance?.branchColor;
      menu.addItem(item => item.setTitle(`Reset ${title.toLowerCase()} color`).setIcon("rotate-ccw").setDisabled(!own).onClick(() => {
        if (current() && own) runAsyncAction(this.port.applyBlockColor(id, scope, null), error => this.port.reportError("[Arbor] Menu action failed", error));
      }));
    }
  }

  private async openBlockColour(id: BranchBlockId, scope: ArborBlockColorScope): Promise<void> {
    const state = this.port.read.getState();
    const path = this.port.read.getFilePath();
    const token = this.work.token();
    const block = state && getBlock(state.metadata, id);
    if (!state || !block) return;
    const key = scope === "card" ? "cardColor" : "branchColor";
    const initialColor = normalizeBlockColor(block.appearance?.[key]);
    const resetTree = setBlockColor(state.metadata, id, scope, null);
    // For branch preview, a card-only override should not mask its inherited branch.
    const previewTree = scope === "branch" ? setBlockColor(resetTree, id, "card", null) : resetTree;
    const inheritedColor = resolveBlockColors(previewTree).get(id)?.color ?? null;
    try {
      const choice = await this.port.chooseBlockColor({ scope, title: extractPathLabel(block.content), initialColor, inheritedColor });
      if (!choice || !this.work.isCurrent(token) || this.port.read.getState() !== state || this.port.read.getFilePath() !== path || !getBlock(state.metadata, id)) return;
      const colour = choice.color === null ? null : normalizeBlockColor(choice.color);
      const replacesCardOverride = scope === "branch" && colour !== null && normalizeBlockColor(block.appearance?.cardColor) !== null;
      if ((choice.color !== null && colour === null) || (colour === initialColor && !replacesCardOverride)) return;
      await this.port.applyBlockColor(id, scope, colour);
    } catch (error) {
      this.port.reportError("Arbor could not change this block color.", error);
    }
  }

  private openOutputProfilesManager(): void {
    const state = this.port.read.getState();
    if (!state) return;
    this.port.openProfiles({
      initialState: deepClone(state.outputState),
      metadata: cloneMetadata(state.metadata),
      selectedBlockId: state.selectedBlockId,
      outputError: state.outputError,
      activate: (next) => this.port.applyActiveOutputProfile(next),
      mutate: (label, next) => this.port.applyOutputProfileMutation(label, next),
      reset: () => this.port.resetInvalidOutputProfiles(),
      closed: () => undefined
    });
  }

  private addViewToggleMenuItem(menu: Menu, title: string, enabled: boolean, callback: () => void | Promise<void>): void {
    menu.addItem((item) => item.setTitle(title).setIcon(enabled ? "check" : "circle").onClick(() => runAsyncAction(callback(), error => this.port.reportError("[Arbor] Menu action failed", error))));
  }

  private addBlockOutputMenuItems(menu: Menu, blockId: BranchBlockId): void {
    const state = this.port.read.getState();
    if (!state) {
      return;
    }
    getBlockOutputMenuActions(state.outputState).forEach((action) => {
      menu.addItem((item) => {
        item
          .setTitle(action.label)
          .setIcon(action.icon)
          .setDisabled(Boolean(this.port.read.getState()?.outputError));
        if (action.id === "create-profile") {
          item.onClick(() => this.openOutputProfilesManager());
          return;
        }
        item.onClick(() => runAsyncAction(this.port.applyOutputMutation(action.label, (profile) => {
          const current = this.port.read.getState();
          if (!action.state || !action.scope || !current) {
            return profile;
          }
          return action.scope === "block"
            ? setBlockOnlyState(current.metadata, profile, blockId, action.state)
            : setSubtreeState(current.metadata, profile, blockId, action.state);
        }), error => this.port.reportError("[Arbor] Menu action failed", error)));
      });
    });
  }

  private async copyBlockLink(blockId: BranchBlockId): Promise<void> {
    const state = this.port.read.getState();
    const block = state ? getBlock(state.metadata, blockId) : null;
    const filePath = this.port.read.getFilePath();
    if (!filePath || !block) {
      return;
    }
    const link = buildArborBlockLink(filePath, blockId, extractPathLabel(block.content));
    try {
      await this.port.writeClipboard(link);
    } catch (error) {
      this.port.reportError("[Arbor] Failed to copy block link", error);
      this.port.showCopyLinkFallback(link);
    }
  }

  private applyDangerMenuItemStyles(menu: Menu): void {
    const menuWithDom = menu as Menu & { dom?: HTMLElement };
    this.work.frame(window, () => {
      const menuEl = menuWithDom.dom;
      if (!menuEl) {
        return;
      }
      menuEl.querySelectorAll<HTMLElement>(".menu-item-title").forEach((titleEl) => {
        const text = titleEl.textContent?.trim();
        if (text === "Delete block" || text === "Delete subtree") {
          titleEl.closest(".menu-item")?.addClass("arbor-menu-danger");
        }
      });
    });
  }

  private runNavigation(blockId: BranchBlockId, action: () => void): void {
    runAsyncAction(this.port.runWithSelectedBlock(blockId, () => {
      action();
      return Promise.resolve();
    }), error => this.port.reportError("[Arbor] Menu action failed", error));
  }
}
