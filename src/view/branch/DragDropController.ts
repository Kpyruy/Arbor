import { canStartCardDrag } from "../../cardViewport";
import { getBlock, getChildren, moveBlockToParentAtIndex, setBlockCollapsed } from "../../model/tree";
import { findRenderedCardLink } from "../navigation/CardLinkController";
import type { BranchBlockId, BranchColumnModel, BranchTreeMetadata, BranchTreeMutationResult } from "../../types";
import type { ViewReadPort } from "../state/viewTypes";
import { generateBlockId } from "../../utils";
import { canMoveCard, resolveCardDropTarget } from "./cardDropTarget";

export const ARBOR_CARD_DRAG_MIME = "application/x-arbor-card-move";
type DropTarget = NonNullable<ReturnType<typeof resolveCardDropTarget>>;
let dragSequence = 0;

export interface DragState {
  draggedBlockId: BranchBlockId;
}

export interface DragDropPort {
  read: ViewReadPort;
  getDocument(): Document;
  getRoot(): HTMLElement;
  getStage(): HTMLElement | null;
  getColumn(key: string): BranchColumnModel | null;
  usesTouchControls(): boolean;
  isEditing(id: BranchBlockId): boolean;
  move(label: string, mutate: (tree: BranchTreeMetadata) => BranchTreeMutationResult | null): Promise<void>;
  requestRender(): void;
}

export class DragDropController {
  private dragState: DragState | null = null;
  private dragSession: string | null = null;
  private dragPreviewEl: HTMLElement | null = null;
  private dragPreviewPoint: { x: number; y: number } | null = null;
  private dragPreviewOffset = { x: 0, y: 0 };
  private dragPreviewFrame: number | null = null;
  private transparentDragImageEl: HTMLCanvasElement | null = null;
  private lastCardPointerPosition: { blockId: BranchBlockId; clientX: number; clientY: number } | null = null;
  private markedCard: HTMLElement | null = null;
  private anchorTarget: DropTarget | null = null;
  private readonly documentDragOverHandler = (event: DragEvent) => this.handleDocumentDragOver(event);
  private readonly cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.reset();
  };

  constructor(private readonly port: DragDropPort) {}

  getDragState(): Readonly<DragState> | null {
    return this.dragState;
  }

  reset(): void {
    this.dragState = null;
    this.dragSession = null;
    this.anchorTarget = null;
    this.markDropTarget(null);
    this.port.getDocument().removeEventListener("keydown", this.cancelOnEscape);
    this.cleanupDragPreview();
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
    this.dragSession = `${generateBlockId()}-drag-${++dragSequence}`;
    event.dataTransfer?.setData(ARBOR_CARD_DRAG_MIME, this.dragSession);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setDragImage(this.getTransparentDragImage(), 0, 0);
    }

    this.dragState = { draggedBlockId: blockId };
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
    this.reset();
    this.port.requestRender();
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
    this.reset();
    this.port.requestRender();
    if (sourceId) await this.commitMove(sourceId, tree => resolve(tree, sourceId));
  }

  moveUnder(sourceId: BranchBlockId, parentId: BranchBlockId): Promise<void> {
    return this.commitMove(sourceId, tree => resolveCardDropTarget(tree, sourceId, parentId, 0.5, "child"));
  }

  private async commitMove(sourceId: BranchBlockId, resolve: (tree: BranchTreeMetadata) => { parentId: BranchBlockId | null; index: number } | null): Promise<void> {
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
    });
  }

  private markDropTarget(card: HTMLElement | null, edge?: string): void {
    if (this.markedCard !== card) this.markedCard?.removeAttribute("data-arbor-card-drop");
    if (edge) card?.setAttribute("data-arbor-card-drop", edge);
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
    this.cleanupDragPreview();

    const stage = this.port.getStage();
    if (!stage) {
      return;
    }

    const preview = card.cloneNode(true) as HTMLElement;
    preview.removeAttribute("tabindex");
    preview.draggable = false;
    preview.classList.remove("is-drag-source", "is-hover-linked", "is-hover-linked-path");
    preview.classList.add("arbor-drag-preview");
    preview.dataset.blockId = blockId;
    preview.setAttribute("aria-hidden", "true");
    preview.querySelectorAll<HTMLElement>("[tabindex]").forEach((element) => element.removeAttribute("tabindex"));
    const rect = card.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const initialLeft = rect.left - stageRect.left;
    const initialTop = rect.top - stageRect.top;
    preview.setCssProps({
      "--arbor-drag-preview-width": `${card.offsetWidth}px`,
      "--arbor-drag-preview-scale": `${card.offsetWidth > 0 ? rect.width / card.offsetWidth : 1}`,
      "--arbor-drag-preview-x": `${Math.round(initialLeft)}px`,
      "--arbor-drag-preview-y": `${Math.round(initialTop)}px`
    });

    const rememberedPointer =
      this.lastCardPointerPosition?.blockId === blockId
        ? this.lastCardPointerPosition
        : null;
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
    this.dragPreviewPoint = hasPointer ? { x: pointerX, y: pointerY } : null;
    this.dragPreviewEl = preview;
    stage.addClass("is-dragging");
    stage.appendChild(preview);
    this.port.getDocument().addEventListener("dragover", this.documentDragOverHandler);
    if (this.dragPreviewPoint) {
      this.scheduleDragPreviewPosition();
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
    if (!this.dragPreviewEl) {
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
    const left = this.dragPreviewPoint.x - stageRect.left - this.dragPreviewOffset.x;
    const top = this.dragPreviewPoint.y - stageRect.top - this.dragPreviewOffset.y;
    this.dragPreviewEl.setCssProps({
      "--arbor-drag-preview-x": `${Math.round(left)}px`,
      "--arbor-drag-preview-y": `${Math.round(top)}px`
    });
  }

  private cleanupDragPreview(): void {
    this.port.getDocument().removeEventListener("dragover", this.documentDragOverHandler);
    if (this.dragPreviewFrame !== null) {
      this.port.getDocument().defaultView?.cancelAnimationFrame(this.dragPreviewFrame);
      this.dragPreviewFrame = null;
    }

    this.dragPreviewEl?.remove();
    this.dragPreviewEl = null;
    this.dragPreviewPoint = null;
    this.dragPreviewOffset = { x: 0, y: 0 };
    this.lastCardPointerPosition = null;
    this.port.getStage()?.removeClass("is-dragging");
    this.port.getRoot().querySelectorAll(".is-drag-source").forEach((element) => {
      element.classList.remove("is-drag-source");
    });
  }

}
