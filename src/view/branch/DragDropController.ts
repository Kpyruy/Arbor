import { canStartCardDrag } from "../../cardViewport";
import { getBlock, getChildren, getDescendantIds, moveBlockToParentAtIndex, setBlockCollapsed } from "../../model/tree";
import { findRenderedCardLink } from "../navigation/CardLinkController";
import type { BranchBlockId, BranchColumnModel, BranchTreeMetadata, BranchTreeMutationResult } from "../../types";
import type { ViewReadPort } from "../state/viewTypes";
import { generateBlockId } from "../../utils";
import { canMoveCard, resolveCardDropTarget } from "./cardDropTarget";

export const ARBOR_CARD_DRAG_MIME = "application/x-arbor-card-move";
type DropTarget = NonNullable<ReturnType<typeof resolveCardDropTarget>>;
const MAX_STACK_LAYERS = 3;
const easeOut = "cubic-bezier(.16, 1, .3, 1)";
type DropEdge = "child" | "left" | "right" | "top" | "bottom";
type DragPlacement = {
  stage: HTMLElement;
  preview: HTMLElement;
  parts: Array<{ id: BranchBlockId; element: HTMLElement; width: number; height: number; opacity: string }>;
  branchIds: ReadonlySet<BranchBlockId>;
  tree: BranchTreeMetadata | null;
};
let dragSequence = 0;

export interface DragState {
  draggedBlockId: BranchBlockId;
  branchIds: ReadonlySet<BranchBlockId>;
}

export interface DragDropPort {
  read: ViewReadPort;
  getDocument(): Document;
  getRoot(): HTMLElement;
  getStage(): HTMLElement | null;
  getColumn(key: string): BranchColumnModel | null;
  usesTouchControls(): boolean;
  isEditing(id: BranchBlockId): boolean;
  move(label: string, mutate: (tree: BranchTreeMetadata) => BranchTreeMutationResult | null, onCommitted?: () => void): Promise<void>;
  requestRender(): void;
}

export class DragDropController {
  private dragState: DragState | null = null;
  private dragSession: string | null = null;
  private dragSourceEl: HTMLElement | null = null;
  private dragPreviewEl: HTMLElement | null = null;
  private dragPreviewHead: HTMLElement | null = null;
  private dropLabelEl: HTMLElement | null = null;
  private readonly dragLayers = new Map<BranchBlockId, HTMLElement>();
  private dragPreviewPoint: { x: number; y: number } | null = null;
  private dragPreviewOffset = { x: 0, y: 0 };
  private dragPreviewSize = { width: 0, height: 0 };
  private dragPreviewFrame: number | null = null;
  private transparentDragImageEl: HTMLCanvasElement | null = null;
  private lastCardPointerPosition: { blockId: BranchBlockId; clientX: number; clientY: number } | null = null;
  private markedCard: HTMLElement | null = null;
  private anchorTarget: DropTarget | null = null;
  private placement: DragPlacement | null = null;
  private readonly placementAnimations = new Map<Animation, Animation | null>();
  private readonly documentDragOverHandler = (event: DragEvent) => this.handleDocumentDragOver(event);
  private readonly sourceDragHandler = (event: DragEvent) => {
    // The source still reports movement when Chromium doesn't deliver a dragover.
    if (event.clientX !== 0 || event.clientY !== 0) this.updateDragPreviewPointer(event);
  };
  private readonly cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.handleCardDragEnd();
  };

  constructor(private readonly port: DragDropPort) {}

  getDragState(): Readonly<DragState> | null {
    return this.dragState;
  }

  isSource(id: BranchBlockId): boolean {
    return (this.dragState?.branchIds ?? (this.placementAnimations.size ? null : this.placement?.branchIds))?.has(id) ?? false;
  }

  reset(): void {
    this.clearPlacement();
    this.endDrag();
  }

  private endDrag(keepPreview = false): void {
    this.dragState = null;
    this.dragSession = null;
    this.anchorTarget = null;
    this.markDropTarget(null);
    this.port.getDocument().removeEventListener("keydown", this.cancelOnEscape);
    this.cleanupDragPreview(keepPreview);
  }

  handleColumnDragOver(event: DragEvent): void {
    if (!this.port.read.getSettings().dragAndDrop || !this.isOwnDrag(event)) {
      return;
    }

    this.updateDragPreviewPointer(event);
    const cardsEl = event.currentTarget as HTMLElement;
    const column = this.port.getColumn(cardsEl.dataset.columnKey ?? "");
    const draggedBlockId = this.readDraggedBlockId(event);
    const tree = this.port.read.getState()?.metadata;
    this.anchorTarget = null;
    const valid = tree && column && draggedBlockId && column.blocks.length === 0
      && canMoveCard(tree, draggedBlockId, column.parentId, getChildren(tree, column.parentId).length);
    this.markDropTarget(valid ? cardsEl : null, "child");
    if (valid) event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = valid ? "move" : "none";
  }

  handleViewportDragOver(event: DragEvent): void {
    if (!this.port.read.getSettings().dragAndDrop || !this.dragPreviewEl) {
      return;
    }

    this.updateDragPreviewPointer(event);
  }

  handleCardDragStart(event: DragEvent): void {
    const card = event.currentTarget as HTMLElement;
    if ((event.target as HTMLElement | null)?.tagName === "TEXTAREA") return;
    const source = event.target as Node | null;
    const sourceElement = source?.nodeType === 1 ? source as Element : source?.parentElement;
    if (sourceElement?.closest(".arbor-card-content img, .arbor-card-content .internal-embed, .arbor-overview-card-content img, .arbor-overview-card-content .internal-embed")) return;
    if (findRenderedCardLink(event.target, card)) return;
    const blockId = card.dataset.blockId;
    if (!canStartCardDrag(this.port.read.getSettings().dragAndDrop && !this.port.usesTouchControls(), this.port.isEditing(blockId ?? "") ? blockId ?? null : null, blockId)) {
      event.preventDefault();
      return;
    }

    const state = this.port.read.getState();
    if (!blockId || !event.dataTransfer || !state || !getBlock(state.metadata, blockId)) return;
    this.clearPlacement();
    this.dragSession = `${generateBlockId()}-drag-${++dragSequence}`;
    event.dataTransfer?.setData(ARBOR_CARD_DRAG_MIME, this.dragSession);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setDragImage(this.getTransparentDragImage(), 0, 0);
    }

    const branchIds = new Set([blockId, ...getDescendantIds(state.metadata, blockId)]);
    this.dragState = { draggedBlockId: blockId, branchIds };
    this.startDragPreview(card, blockId, event);
    card.addClass("is-drag-source");
    this.port.getDocument().addEventListener("keydown", this.cancelOnEscape);
  }

  handleCardDragOver(event: DragEvent, axis: "x" | "y" = "y", reverse = false): void {
    if (!this.port.read.getSettings().dragAndDrop || !this.isOwnDrag(event)) {
      return;
    }

    event.stopPropagation();
    this.updateDragPreviewPointer(event);
    const card = event.currentTarget as HTMLElement;
    const draggedBlockId = this.dragState!.draggedBlockId;
    const state = this.port.read.getState();
    const rect = card.getBoundingClientRect();
    const coordinate = axis === "x" ? (event.clientX - rect.left) / rect.width : (event.clientY - rect.top) / rect.height;
    const position = reverse ? 1 - coordinate : coordinate;
    const target = state && card.dataset.blockId
      ? resolveCardDropTarget(state.metadata, draggedBlockId, card.dataset.blockId, position)
      : null;
    this.anchorTarget = target;
    const edge = target?.intent === "child" ? "child"
      : target ? (target.intent === "before") !== reverse ? (axis === "x" ? "left" : "top")
        : (axis === "x" ? "right" : "bottom") : undefined;
    this.markDropTarget(target ? card : null, edge);
    if (target) event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = target ? "move" : "none";
  }

  async handleCardDrop(event: DragEvent): Promise<void> {
    if (!this.port.read.getSettings().dragAndDrop || !this.isOwnDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const target = this.anchorTarget;
    const card = event.currentTarget as HTMLElement;
    if (!target || target.anchorId !== card.dataset.blockId) {
      this.handleCardDragEnd();
      return;
    }
    await this.commitDrop((tree, sourceId) => resolveCardDropTarget(
      tree, sourceId, target.anchorId, 0.5, target.intent
    ));
  }

  handleCardDragEnd(): void {
    if (!this.dragState) return;
    const placement = this.freezePreview();
    if (placement) this.playPlacement(placement, true);
    else this.port.requestRender();
  }

  async applyDrop(column: BranchColumnModel, event?: DragEvent): Promise<void> {
    if (!this.port.read.getSettings().dragAndDrop || event && !this.isOwnDrag(event)
      || !this.dragState || !this.port.read.getState()) {
      return;
    }

    if (column.blocks.length > 0) return;
    event?.preventDefault();
    const targetParentId = column.parentId;
    await this.commitDrop(tree => ({ parentId: targetParentId, index: getChildren(tree, targetParentId).length }));
  }

  private async commitDrop(resolve: (tree: BranchTreeMetadata, sourceId: BranchBlockId) => { parentId: BranchBlockId | null; index: number } | null): Promise<void> {
    const sourceId = this.dragState?.draggedBlockId;
    const placement = this.freezePreview();
    if (!sourceId) return;
    try {
      await this.commitMove(sourceId, tree => resolve(tree, sourceId), () => {
        if (placement && this.placement === placement) placement.tree = this.port.read.getState()?.metadata ?? null;
      });
    } finally {
      if (placement && this.placement === placement && !placement.tree && !this.placementAnimations.size) {
        this.playPlacement(placement, true);
      }
    }
  }

  moveUnder(sourceId: BranchBlockId, parentId: BranchBlockId): Promise<void> {
    return this.commitMove(sourceId, tree => resolveCardDropTarget(tree, sourceId, parentId, 0.5, "child"));
  }

  private async commitMove(sourceId: BranchBlockId, resolve: (tree: BranchTreeMetadata) => { parentId: BranchBlockId | null; index: number } | null, onCommitted?: () => void): Promise<void> {
    const state = this.port.read.getState();
    if (!state) return;
    const target = resolve(state.metadata);
    if (!target || !canMoveCard(state.metadata, sourceId, target.parentId, target.index)) return;
    const sourcePath = this.port.read.getFilePath();
    await this.port.move("Move block", tree => {
      if (this.port.read.getFilePath() !== sourcePath) return null;
      const current = resolve(tree);
      if (!current || !canMoveCard(tree, sourceId, current.parentId, current.index)) return null;
      const moved = moveBlockToParentAtIndex(tree, sourceId, current.parentId, current.index);
      return {
        metadata: current.parentId && getBlock(moved, current.parentId)?.collapsed
          ? setBlockCollapsed(moved, current.parentId, false) : moved,
        selectedBlockId: sourceId
      };
    }, onCommitted);
  }

  private markDropTarget(card: HTMLElement | null, edge?: DropEdge): void {
    if (this.markedCard !== card) {
      this.markedCard?.removeAttribute("data-arbor-card-drop");
      this.markedCard?.removeAttribute("data-arbor-drop-label");
    }
    if (card && edge) {
      card.setAttribute("data-arbor-card-drop", edge);
      if (edge === "child") card.setAttribute("data-arbor-drop-label", "As child");
      else if (this.port.read.getSettings().showAllDropLabels) {
        card.setAttribute("data-arbor-drop-label", this.anchorTarget?.intent === "before" ? "Before" : "After");
      } else card.removeAttribute("data-arbor-drop-label");
    }
    this.markedCard = card;
  }

  rememberCardPointerPosition(blockId: BranchBlockId, clientX: number, clientY: number): void {
    this.lastCardPointerPosition = { blockId, clientX, clientY };
  }

  private readDraggedBlockId(event: DragEvent): BranchBlockId | null {
    return this.isOwnDrag(event) ? this.dragState!.draggedBlockId : null;
  }

  isOwnDrag(event: DragEvent): boolean {
    if (!this.dragSession || !this.dragState || !event.dataTransfer) return false;
    const value = event.dataTransfer.getData(ARBOR_CARD_DRAG_MIME);
    return value === this.dragSession || event.type === "dragover" && !value
      && Array.from(event.dataTransfer.types).includes(ARBOR_CARD_DRAG_MIME);
  }

  private getTransparentDragImage(): HTMLCanvasElement {
    if (!this.transparentDragImageEl) {
      const canvas = this.port.getRoot().createEl("canvas");
      canvas.remove();
      canvas.width = 1;
      canvas.height = 1;
      this.transparentDragImageEl = canvas;
    }

    return this.transparentDragImageEl;
  }

  private startDragPreview(card: HTMLElement, blockId: BranchBlockId, event: DragEvent): void {
    const rememberedPointer = this.lastCardPointerPosition?.blockId === blockId ? this.lastCardPointerPosition : null;
    this.cleanupDragPreview();

    const stage = this.port.getStage();
    const drag = this.dragState;
    if (!stage || !drag) {
      return;
    }

    const front = this.clonePreviewCard(card);
    this.copyCardSurface(front, card);
    const rect = card.getBoundingClientRect();
    this.dragPreviewSize = { width: rect.width, height: rect.height };
    const stageRect = stage.getBoundingClientRect();
    const initialLeft = rect.left - stageRect.left;
    const initialTop = rect.top - stageRect.top;
    const scale = card.offsetWidth > 0 && rect.width > 0 ? rect.width / card.offsetWidth : 1;
    const descendants = Array.from(this.getSceneCards(stage)).filter(([id]) => id !== blockId && drag.branchIds.has(id));
    const preview = stage.createDiv({ cls: "arbor-drag-preview", attr: { "aria-hidden": "true", inert: "" } });
    preview.setCssProps({
      "--arbor-drag-preview-width": `${card.offsetWidth || rect.width}px`,
      "--arbor-drag-preview-scale": String(scale),
      "--arbor-drag-preview-x": `${Math.round(initialLeft)}px`,
      "--arbor-drag-preview-y": `${Math.round(initialTop)}px`
    });
    const settings = this.port.read.getSettings();
    const direction = settings.layoutDirection === "rtl" ? -1 : 1;
    const visible = descendants.flatMap(([id, child]) => {
      const bounds = child.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return [];
      if (stageRect.width > 0 && stageRect.height > 0 && (bounds.right <= stageRect.left || bounds.left >= stageRect.right
        || bounds.bottom <= stageRect.top || bounds.top >= stageRect.bottom)) return [];
      return [{ id, child, bounds }];
    });
    for (let index = visible.length - 1; index >= 0; index--) {
      const { id, child, bounds } = visible[index];
      const depth = Math.min(index + 1, MAX_STACK_LAYERS);
      const layer = preview.createDiv({ cls: "arbor-drag-stack-layer" });
      layer.appendChild(this.clonePreviewCard(child));
      this.copyCardSurface(layer, child);
      const naturalWidth = child.offsetWidth || bounds.width;
      const naturalHeight = child.offsetHeight || bounds.height;
      layer.setCssProps({
        "--arbor-layer-from-x": `${bounds.left - stageRect.left}px`,
        "--arbor-layer-from-y": `${bounds.top - stageRect.top}px`,
        "--arbor-layer-width": `${bounds.width}px`,
        "--arbor-layer-height": `${bounds.height}px`,
        "--arbor-layer-content-width": `${naturalWidth}px`,
        "--arbor-layer-content-height": `${naturalHeight}px`,
        "--arbor-layer-content-scale-x": String(bounds.width / naturalWidth),
        "--arbor-layer-content-scale-y": String(bounds.height / naturalHeight),
        "--arbor-layer-offset-x": `${depth * 8 * direction}px`,
        "--arbor-layer-offset-y": `${depth * 6}px`,
        "--arbor-layer-scale-x": String((rect.width || bounds.width) / bounds.width),
        "--arbor-layer-scale-y": String((rect.height || bounds.height) / bounds.height),
        "--arbor-layer-duration": `${220 + depth * 32}ms`
      });
      this.dragLayers.set(id, layer);
    }
    descendants.forEach(([, child]) => child.addClass("is-drag-source"));
    const head = preview.createDiv({ cls: "arbor-drag-preview-head" });
    head.appendChild(front);
    this.dragPreviewHead = head;
    this.dropLabelEl = preview.createDiv({ cls: "arbor-drag-drop-label" });
    this.dropLabelEl.hidden = true;
    const pointerX = rememberedPointer?.clientX ?? event.clientX;
    const pointerY = rememberedPointer?.clientY ?? event.clientY;
    const hasPointer = Number.isFinite(pointerX) && Number.isFinite(pointerY) && (pointerX !== 0 || pointerY !== 0);

    this.dragPreviewOffset = hasPointer
      ? {
          x: Math.max(0, Math.min(pointerX - rect.left, rect.width)),
          y: Math.max(0, Math.min(pointerY - rect.top, rect.height))
        }
      : {
          x: Math.min(rect.width * 0.34, 72),
          y: Math.min(rect.height * 0.28, 56)
        };
    this.dragPreviewPoint = hasPointer
      ? { x: pointerX, y: pointerY }
      : { x: rect.left + this.dragPreviewOffset.x, y: rect.top + this.dragPreviewOffset.y };
    this.dragPreviewEl = preview;
    this.dragSourceEl = card;
    card.addEventListener("drag", this.sourceDragHandler);
    stage.addClass("is-dragging");
    this.port.getDocument().addEventListener("dragover", this.documentDragOverHandler);
    // Commit the replicas' real start boxes before retargeting them to the moving head.
    head.getBoundingClientRect();
    this.scheduleDragPreviewPosition();
  }

  private clonePreviewCard(card: HTMLElement): HTMLElement {
    const replica = card.cloneNode(true) as HTMLElement;
    replica.removeAttribute("tabindex");
    replica.removeAttribute("data-block-id");
    replica.draggable = false;
    replica.classList.remove("is-drag-source", "is-drop-receiving", "is-hover-linked", "is-hover-linked-path");
    replica.classList.add("arbor-drag-preview-front");
    // Keep visual replicas from reloading live frames or restarting media playback.
    replica.querySelectorAll("iframe").forEach(frame => frame.remove());
    replica.querySelectorAll("audio[autoplay], video[autoplay]").forEach(media => media.removeAttribute("autoplay"));
    return replica;
  }

  private copyCardSurface(preview: HTMLElement, card: HTMLElement): void {
    const surface = card.ownerDocument?.defaultView?.getComputedStyle(card);
    if (!surface) return;
    preview.setCssProps({
      "--arbor-drag-surface": surface.backgroundColor,
      "--arbor-drag-border": surface.borderTopColor,
      "--arbor-drag-border-style": surface.borderTopStyle,
      "--arbor-drag-radius": surface.borderTopLeftRadius,
      "--arbor-drag-ink": surface.color
    });
  }

  animatePlacement(translate: boolean): void {
    const placement = this.placement;
    if (!placement?.tree || this.placementAnimations.size) return;
    if (placement.tree !== this.port.read.getState()?.metadata) this.clearPlacement();
    else this.playPlacement(placement, translate);
  }

  private freezePreview(): DragPlacement | null {
    const preview = this.dragPreviewEl;
    const head = this.dragPreviewHead;
    const stage = this.port.getStage();
    const drag = this.dragState;
    if (!preview || !head || !stage || !drag || typeof head.animate !== "function" || !this.allowsMotion()) {
      this.endDrag();
      return null;
    }
    const bounds = stage.getBoundingClientRect();
    const frozen = [[drag.draggedBlockId, head] as const, ...this.dragLayers].map(([id, element]) => {
      const from = element.getBoundingClientRect();
      const width = element.offsetWidth || from.width || 1;
      const height = element.offsetHeight || from.height || 1;
      const opacity = element.ownerDocument.defaultView?.getComputedStyle(element).opacity || "1";
      return { id, element, from, width, height, opacity };
    });
    const parts = frozen.map(({ from, ...part }) => {
      part.element.setCssProps({
        "--arbor-settlement-transform": this.placementTransform(from, bounds, part.width, part.height),
        "--arbor-settlement-opacity": part.opacity
      });
      return part;
    });
    preview.addClass("is-settling");
    this.endDrag(true);
    return this.placement = { stage, preview, parts, branchIds: drag.branchIds, tree: null };
  }

  private playPlacement(placement: DragPlacement, translate: boolean): void {
    const { stage, parts } = placement;
    if (this.port.getStage() !== stage || !stage.isConnected || !this.allowsMotion()) {
      this.clearPlacement();
      return;
    }
    const bounds = stage.getBoundingClientRect();
    const cards = this.getSceneCards(stage);
    const receivers = parts.map(({ id }) => cards.get(id));
    const destinations = receivers.map(card => card?.getBoundingClientRect());
    const startingOpacity = receivers.map(card => card && card.ownerDocument.defaultView?.getComputedStyle(card).opacity);
    receivers.forEach(card => {
      card?.addClass("is-drop-receiving");
      card?.removeClass("is-drag-source");
    });
    const blendAt = .73;
    parts.forEach(({ element, width, height, opacity }, index) => {
      const card = receivers[index];
      const destination = destinations[index];
      const transform = translate && destination?.width && destination.height
        ? this.placementTransform(destination, bounds, width, height) : null;
      const duration = index === 0 ? 310 : 360;
      const start = element.style.getPropertyValue("--arbor-settlement-transform");
      const animation = element.animate(transform ? [
        { transform: start, opacity, easing: easeOut },
        { transform, opacity, offset: blendAt },
        { transform, opacity: 0 }
      ] : [{ opacity }, { opacity: 0 }], { duration, fill: "forwards" });
      const dim = Number(startingOpacity[index]) || 0;
      const full = card?.ownerDocument.defaultView?.getComputedStyle(card).opacity || "1";
      const reveal = card?.animate([
        { opacity: dim },
        { opacity: dim, offset: transform ? blendAt : 0 },
        { opacity: full }
      ], { duration, fill: "both" }) ?? null;
      this.placementAnimations.set(animation, reveal);
      const forget = () => {
        this.placementAnimations.delete(animation);
        if (this.placement !== placement) return;
        element.remove();
        reveal?.cancel();
        card?.removeClass("is-drop-receiving");
        if (!this.placementAnimations.size) this.clearPlacement();
      };
      animation.addEventListener("finish", forget, { once: true });
      animation.addEventListener("cancel", forget, { once: true });
    });
  }

  private placementTransform(rect: DOMRect, stage: DOMRect, width: number, height: number): string {
    return `translate3d(${rect.left - stage.left}px, ${rect.top - stage.top}px, 0) scale(${(rect.width || width) / width}, ${(rect.height || height) / height})`;
  }

  private getSceneCards(stage: HTMLElement): Map<BranchBlockId, HTMLElement> {
    return new Map(Array.from(stage.querySelectorAll<HTMLElement>(
      ".arbor-card[data-block-id], .arbor-overview-surface:not(.is-staging) .arbor-overview-card[data-block-id]"
    ), card => [card.dataset.blockId!, card]));
  }

  private allowsMotion(): boolean {
    return !this.port.getDocument().defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  private clearPlacement(): void {
    const placement = this.placement;
    this.placement = null;
    this.placementAnimations.forEach((reveal, animation) => {
      animation.cancel();
      reveal?.cancel();
    });
    this.placementAnimations.clear();
    if (placement) {
      placement.preview.remove();
      this.clearSourceMarks();
    }
  }

  private handleDocumentDragOver(event: DragEvent): void {
    if (this.markedCard && !this.markedCard.contains(event.target as Node | null)) {
      this.markDropTarget(null);
      this.anchorTarget = null;
    }

    this.updateDragPreviewPointer(event);
  }

  private updateDragPreviewPointer(event: Pick<DragEvent, "clientX" | "clientY">): void {
    if (!this.dragPreviewEl || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
      return;
    }

    this.dragPreviewPoint = { x: event.clientX, y: event.clientY };
    this.scheduleDragPreviewPosition();
  }

  private scheduleDragPreviewPosition(): void {
    if (this.dragPreviewFrame !== null) {
      return;
    }

    this.dragPreviewFrame = this.port.getDocument().defaultView?.requestAnimationFrame(() => {
      this.dragPreviewFrame = null;
      this.syncDragPreviewPosition();
    }) ?? null;
  }

  private syncDragPreviewPosition(): void {
    const stage = this.port.getStage();
    if (!this.dragPreviewEl || !stage || !this.dragPreviewPoint) {
      return;
    }

    const stageRect = stage.getBoundingClientRect();
    let left = this.dragPreviewPoint.x - stageRect.left - this.dragPreviewOffset.x;
    let top = this.dragPreviewPoint.y - stageRect.top - this.dragPreviewOffset.y;
    let scale = 1;
    const target = this.markedCard?.isConnected ? this.markedCard.getBoundingClientRect() : null;
    if (stageRect.width > 0 && stageRect.height > 0) {
      const depth = Math.min(this.dragLayers.size, MAX_STACK_LAYERS);
      const width = this.dragPreviewSize.width + depth * 8;
      const height = this.dragPreviewSize.height + depth * 6;
      const toward = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
      const rtl = this.port.read.getSettings().layoutDirection === "rtl";
      if (target) {
        const gap = 12;
        const horizontal = [stageRect.right - target.right, target.left - stageRect.left];
        const vertical = [stageRect.bottom - target.bottom, target.top - stageRect.top];
        const across = Math.min((Math.max(...horizontal) - gap * 2) / width, (stageRect.height - gap * 2) / height);
        const down = Math.min((Math.max(...vertical) - gap * 2) / height, (stageRect.width - gap * 2) / width);
        const maxScale = .68;
        scale = Math.max(.12, Math.min(maxScale, Math.max(across, down)));
        if (across >= maxScale || across >= down) {
          left = horizontal[0] >= horizontal[1] ? target.right - stageRect.left + gap : target.left - stageRect.left - gap - width * scale;
          top = toward(this.dragPreviewPoint.y - stageRect.top - height * scale / 2, gap, stageRect.height - gap - height * scale);
        } else {
          top = vertical[0] >= vertical[1] ? target.bottom - stageRect.top + gap : target.top - stageRect.top - gap - height * scale;
          left = toward(this.dragPreviewPoint.x - stageRect.left - width * scale / 2, gap, stageRect.width - gap - width * scale);
        }
        if (rtl) left += depth * 8 * scale;
      }
      const stackStart = rtl ? depth * 8 * scale : 0;
      left = toward(left, stackStart, stageRect.width - width * scale + stackStart);
      top = toward(top, 0, stageRect.height - height * scale);
    }
    if (this.dropLabelEl) {
      const label = this.markedCard?.getAttribute("data-arbor-drop-label") ?? "";
      this.dropLabelEl.hidden = !target || !label;
      if (target && label) {
        this.dropLabelEl.textContent = label;
        const bottom = this.markedCard?.getAttribute("data-arbor-card-drop") === "bottom";
        const edgeY = bottom ? target.bottom + 5 : target.top - 24;
        this.dropLabelEl.setCssProps({
          "--arbor-drop-label-x": `${target.left - stageRect.left + 8}px`,
          "--arbor-drop-label-y": `${edgeY - stageRect.top}px`
        });
      }
    }
    this.dragPreviewEl.setCssProps({
      "--arbor-drag-preview-x": `${Math.round(left)}px`,
      "--arbor-drag-preview-y": `${Math.round(top)}px`,
      "--arbor-drag-hover-scale": String(scale),
      "--arbor-drag-hover-opacity": scale <= .18 ? ".38" : "1"
    });
    this.dragPreviewEl.addClass("is-gathering");
  }

  private cleanupDragPreview(keepPreview = false): void {
    this.dragSourceEl?.removeEventListener("drag", this.sourceDragHandler);
    this.dragSourceEl = null;
    this.port.getDocument().removeEventListener("dragover", this.documentDragOverHandler);
    if (this.dragPreviewFrame !== null) {
      this.port.getDocument().defaultView?.cancelAnimationFrame(this.dragPreviewFrame);
      this.dragPreviewFrame = null;
    }

    if (!keepPreview) this.dragPreviewEl?.remove();
    this.dragPreviewEl = null;
    this.dragPreviewHead = null;
    this.dropLabelEl?.remove();
    this.dropLabelEl = null;
    this.dragLayers.clear();
    this.dragPreviewPoint = null;
    this.dragPreviewOffset = { x: 0, y: 0 };
    this.lastCardPointerPosition = null;
    this.port.getStage()?.removeClass("is-dragging");
    if (!keepPreview) this.clearSourceMarks();
  }

  private clearSourceMarks(): void {
    this.port.getRoot().querySelectorAll(".is-drag-source, .is-drop-receiving").forEach((element) => {
      element.classList.remove("is-drag-source", "is-drop-receiving");
    });
  }

}
