import { getActivePath } from "../../model/tree";
import { clampCardCenter, reserveSceneWidthForColumns } from "../../cardViewport";
import type { BranchBlockId } from "../../types";
import type { EditingSession, ViewReadPort } from "../state/viewTypes";
import { anchorCompensation } from "../interaction/pinchAnchor";
import type { TouchPoint } from "../../mobile";
import { TouchColumnViewport } from "./TouchColumnViewport";
import { getBranchAxes, resolveBranchOrientation } from "../../branchOrientation";
import { measureBranchRow, planBranchRows } from "./branchAxisGeometry";
import { ViewWorkScope } from "../runtime/ViewWorkScope";

export interface BranchViewportPort {
  isActiveZoom?(): boolean;
  usesTouchControls?(): boolean;
  read: ViewReadPort;
  getElements(): { root: HTMLElement; stage: HTMLElement | null; viewport: HTMLElement | null; columns: HTMLElement | null; previewContent: HTMLElement | null };
  getSession(): EditingSession | null;
  isCompact(): boolean;
  consumeAutofocus(session: EditingSession): void;
}

export interface BranchFocusRequest {
  focusBlockId: BranchBlockId | null;
  scrollBlockId: BranchBlockId | null;
  snap: boolean;
  preservedSceneWidth: number;
}

interface VerticalSelectionSnapshot {
  heights: { card: HTMLElement; height: number }[];
  rows: { row: HTMLElement; left: number }[];
  scrollTop: number;
}

export class BranchViewportController {
  private readonly work = new ViewWorkScope();
  private focusFrame: (() => void) | null = null;
  private layoutFrame: (() => void) | null = null;
  private scrollFrame: (() => void) | null = null;
  private scrollTarget: { viewport: HTMLElement; left: number; top: number } | null = null;
  private readonly selectionAnimations = new Map<HTMLElement, Animation>();
  private resizingSelection: HTMLElement | null = null;
  private fitAnchor: { card: HTMLElement; viewport: HTMLElement; x: number; y: number; height: number } | null = null;
  private alignments = new WeakMap<HTMLElement, { target: HTMLElement; natural: number }>();
  private panState: { pointerId: number; startClientX: number; startClientY: number; left: number; top: number; vertical: boolean; dragging: boolean } | null = null;
  private pinch: { viewport: HTMLElement; vertical: HTMLElement; card: HTMLElement; before: DOMRect; fraction: TouchPoint; midpoint: TouchPoint } | null = null;
  private readonly touchColumns = new TouchColumnViewport();

  constructor(private readonly port: BranchViewportPort) {}

  private getBranchAxes() {
    const { branchOrientation, layoutDirection } = this.port.read.getSettings();
    return getBranchAxes(resolveBranchOrientation(branchOrientation, this.port.read.getState()?.metadata.branchOrientation), layoutDirection);
  }

  private usesNativeColumnScroll(): boolean {
    return this.getBranchAxes().depth === "x" && !this.port.isCompact()
      && (this.port.usesTouchControls?.() === true || this.port.read.getSettings().activeCardHeightMode === "content");
  }

  beginBranchPinch(viewport: HTMLElement, midpoint: TouchPoint): void {
    this.cancelSelectionResize();
    this.stopHorizontalScrollMotion(false);
    this.layoutFrame?.();
    this.focusFrame?.();
    this.layoutFrame = this.focusFrame = null;
    const bounds = viewport.getBoundingClientRect();
    const hit = viewport.ownerDocument.elementFromPoint?.(bounds.left + midpoint.x, bounds.top + midpoint.y);
    const card = hit?.closest<HTMLElement>(".arbor-card") ?? viewport.querySelector<HTMLElement>(".arbor-card.is-active");
    if (!card || !viewport.contains(card)) { this.pinch = null; return; }
    const vertical = this.usesNativeColumnScroll()
      ? card.closest<HTMLElement>(".arbor-card-list") ?? viewport : viewport;
    this.touchColumns.pause(true);
    const before = card.getBoundingClientRect();
    this.pinch = { viewport, vertical, card, before, midpoint, fraction: {
      x: Math.max(0, Math.min(1, (bounds.left + midpoint.x - before.left) / Math.max(1, before.width))),
      y: Math.max(0, Math.min(1, (bounds.top + midpoint.y - before.top) / Math.max(1, before.height)))
    } };
  }

  commitBranchPinch(viewport: HTMLElement, midpoint: TouchPoint): void {
    const anchor = this.pinch;
    if (!anchor || anchor.viewport !== viewport || !anchor.card.isConnected) return;
    if (this.getBranchAxes().depth === "y") this.alignColumnsToActivePath(true);
    const after = anchor.card.getBoundingClientRect();
    const delta = anchorCompensation(anchor.before, after, anchor.fraction, {
      x: midpoint.x - anchor.midpoint.x, y: midpoint.y - anchor.midpoint.y
    });
    viewport.scrollLeft += delta.left;
    anchor.vertical.scrollTop += delta.top;
    anchor.before = anchor.card.getBoundingClientRect();
    anchor.midpoint = midpoint;
    this.syncViewportEdgeFades();
  }

  endBranchPinch(): void { this.pinch = null; this.touchColumns.pause(false); }

  refreshTouchColumns(): void { this.touchColumns.refresh(); }

  revealCompactSelection(): void {
    if (this.pinch) return;
    if (!this.port.isCompact()) return;
    const { viewport, columns } = this.port.getElements();
    const card = columns?.querySelector<HTMLElement>(".arbor-card.is-active");
    if (!viewport || !card) return;
    const bounds = viewport.getBoundingClientRect();
    const target = card.getBoundingClientRect();
    const offset = target.top < bounds.top + 12 || target.height > bounds.height - 24 ? target.top - bounds.top - 12 : Math.max(0, target.bottom - bounds.bottom + 12);
    if (Math.abs(offset) > 1) viewport.scrollTop += offset;
  }

  scheduleColumnAlignment(): void {
    if (this.pinch) return;
    this.layoutFrame?.();
    this.layoutFrame = this.work.frame(this.port.getElements().root.win, () => {
      this.layoutFrame = null;
      this.alignColumnsToActivePath();
    });
  }

  captureVerticalSelection(id: BranchBlockId): VerticalSelectionSnapshot | null {
    const { columns, viewport } = this.port.getElements();
    if (!columns || !viewport || this.pinch || this.port.isActiveZoom?.()
      || viewport.win.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    const active = columns.querySelector<HTMLElement>(".arbor-card.is-active");
    const incoming = columns.querySelector<HTMLElement>(`.arbor-card[data-block-id="${id}"]`);
    if (!active || active === incoming) return null;
    const heights = [active, incoming].flatMap(card => card && typeof card.animate === "function" && !card.classList.contains("is-editing")
      ? [{ card, height: card.getBoundingClientRect().height }] : []);
    const rows = Array.from(columns.querySelectorAll<HTMLElement>(".arbor-card-list"))
      .filter(row => typeof row.animate === "function")
      .map(row => ({ row, left: row.getBoundingClientRect().left }));
    const scrollTop = viewport.scrollTop;
    this.cancelSelectionResize();
    return { heights, rows, scrollTop };
  }

  animateVerticalSelection(snapshot: VerticalSelectionSnapshot): void {
    const { columns, viewport } = this.port.getElements();
    const selected = columns?.querySelector<HTMLElement>(".arbor-card.is-active");
    if (!columns || !viewport || !selected || this.port.isActiveZoom?.()) return;
    const changes = snapshot.heights.flatMap(({ card, height }) => {
      if (!columns.contains(card) || card.classList.contains("is-editing")) return [];
      const end = card.getBoundingClientRect().height;
      return height > 0 && end > 0 && Math.abs(end - height) > 1 ? [{ card, height, end }] : [];
    });
    const shifts = snapshot.rows.flatMap(({ row, left }) => {
      if (!columns.contains(row)) return [];
      const shift = left - row.getBoundingClientRect().left;
      return Math.abs(shift) > 1 ? [{ row, shift }] : [];
    });
    if (!changes.length && !shifts.length) return;
    const target = this.verticalRevealPosition(selected, viewport);
    const maxTop = viewport.scrollHeight - viewport.clientHeight;
    this.resizingSelection = selected;
    for (const { card, height, end } of changes) {
      card.classList.add("is-selection-resizing");
      const keyframe = (value: number) => ({ height: `${value}px`, maxHeight: `${value}px` });
      this.animateSelectionElement(card, [keyframe(height), keyframe(end)]);
    }
    for (const { row, shift } of shifts) {
      this.animateSelectionElement(row, [{ translate: `${shift}px` }, { translate: "0px" }]);
    }
    // Measure the destination at final layout, but start the camera at the old scroll.
    viewport.scrollTop = snapshot.scrollTop;
    this.animateViewportScrollTo(viewport, target.left, target.top, true, maxTop);
  }

  private animateSelectionElement(element: HTMLElement, keyframes: Keyframe[]): void {
    const animation = element.animate(keyframes, {
      duration: 250, easing: "cubic-bezier(0.65, 0, 0.35, 1)", fill: "backwards"
    });
    this.selectionAnimations.set(element, animation);
    const cleanup = () => {
      if (this.selectionAnimations.get(element) !== animation) return;
      this.selectionAnimations.delete(element);
      element.classList.remove("is-selection-resizing");
      if (!this.selectionAnimations.size) this.resizingSelection = null;
    };
    void animation.finished.then(cleanup, cleanup);
  }

  cancelSelectionResize(): void {
    for (const [card, animation] of this.selectionAnimations) {
      animation.cancel();
      card.classList.remove("is-selection-resizing");
    }
    this.selectionAnimations.clear();
    this.resizingSelection = null;
  }

  applyPendingFocusAndScroll(request: BranchFocusRequest): void {
    this.focusFrame?.();
    this.focusFrame = this.work.frame(this.port.getElements().root.win, () => {
      this.focusFrame = null;
      const { viewport, columns, previewContent } = this.port.getElements();
      if (!columns || !viewport) return;
      this.alignColumnsToActivePath();
      this.syncViewportEdgeFades();
      const activeCard = columns.querySelector<HTMLElement>(".arbor-card.is-active");
      if (request.focusBlockId) {
        let focusHandled = false;
        const session = this.port.getSession();
        if (session?.blockId === request.focusBlockId && session.origin === "preview") {
          const editor = previewContent?.querySelector<HTMLTextAreaElement>(`.arbor-preview-block[data-block-id="${request.focusBlockId}"] textarea.arbor-editor`);
          if (editor) {
            editor.focus({ preventScroll: true });
            if (session.autofocus) {
              editor.setSelectionRange(editor.value.length, editor.value.length);
              this.port.consumeAutofocus(session);
            }
            focusHandled = true;
          }
        }
        const card = !focusHandled ? columns.querySelector<HTMLElement>(`.arbor-card[data-block-id="${request.focusBlockId}"]`) : null;
        if (card) {
          const editor = card.querySelector<HTMLTextAreaElement>("textarea.arbor-editor");
          const currentSession = this.port.getSession();
          if (editor && currentSession?.blockId === request.focusBlockId && currentSession.origin === "card") {
            editor.focus({ preventScroll: true });
            if (currentSession.autofocus) {
              editor.setSelectionRange(editor.value.length, editor.value.length);
              this.port.consumeAutofocus(currentSession);
            }
          } else {
            card.focus({ preventScroll: true });
          }
        } else if (!focusHandled) {
          viewport.focus({ preventScroll: true });
        }
      }
      if (request.scrollBlockId) {
        const scrollCard = columns.querySelector<HTMLElement>(`.arbor-card[data-block-id="${request.scrollBlockId}"]`) ?? activeCard;
        if (scrollCard) {
          this.animateSelectedCard(request.scrollBlockId);
          if (!this.port.isActiveZoom?.() && scrollCard !== this.resizingSelection) {
            this.scrollCardIntoHorizontalView(scrollCard, viewport, request.preservedSceneWidth, request.snap);
          }
        }
      } else if (!this.port.isActiveZoom?.()) {
        this.releasePreservedSceneWidth();
      }
    });
  }

  armSceneWidthForPendingScroll(nextColumnCount: number, pendingScrollBlockId: BranchBlockId | null): number {
    if (this.port.isCompact() || this.getBranchAxes().depth === "y") return 0;
    const { viewport, columns } = this.port.getElements();
    if (!pendingScrollBlockId || !columns || !viewport) return 0;
    const settings = this.port.read.getSettings();
    const width = reserveSceneWidthForColumns(
      columns.scrollWidth,
      viewport.clientWidth,
      columns.querySelectorAll(".arbor-column").length,
      nextColumnCount,
      settings.cardWidth,
      settings.horizontalSpacing,
      settings.zoomLevel
    );
    columns.setCssProps({ "--arbor-columns-min-width": `${width}px` });
    return width;
  }

  stopHorizontalScrollMotion(releasePreservedWidth = true): void {
    this.scrollFrame?.();
    this.scrollFrame = null;
    this.scrollTarget = null;
    if (releasePreservedWidth) this.releasePreservedSceneWidth();
  }

  clearFitAnchor(): void { this.fitAnchor = null; }

  compensateVerticalReflow(card: HTMLElement, viewport: HTMLElement): void {
    const previous = this.fitAnchor;
    if (previous?.card !== card || previous.viewport !== viewport) return;
    const after = this.readFitAnchor(card, viewport);
    const center = Math.max(previous.height, after.height) <= viewport.clientHeight - 48;
    const x = after.x - previous.x;
    const y = after.y - previous.y + (center ? (after.height - previous.height) / 2 : 0);
    if (Math.hypot(x, y) <= 0.5) return;
    this.stopHorizontalScrollMotion(false);
    viewport.scrollLeft += x;
    viewport.scrollTop += y;
  }

  private readFitAnchor(card: HTMLElement, viewport: HTMLElement) {
    const bounds = viewport.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    return { card, viewport, x: viewport.scrollLeft + rect.left + rect.width / 2 - bounds.left,
      y: viewport.scrollTop + rect.top - bounds.top, height: rect.height };
  }

  centerActiveTarget(card: HTMLElement, viewport: HTMLElement, immediate: boolean): void {
    const vertical = this.getBranchAxes().depth === "y";
    const bounds = viewport.getBoundingClientRect();
    const target = card.getBoundingClientRect();
    const padding = target.height > viewport.clientHeight - 48 ? 24 : (viewport.clientHeight - target.height) / 2;
    const left = viewport.scrollLeft + target.left + target.width / 2 - bounds.left - viewport.clientLeft - viewport.clientWidth / 2;
    const top = vertical ? viewport.scrollTop + target.top - bounds.top - viewport.clientTop - padding : 0;
    this.fitAnchor = vertical && !immediate ? this.readFitAnchor(card, viewport) : null;
    if (immediate || viewport.win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.stopHorizontalScrollMotion(false);
      viewport.scrollLeft = left;
      if (vertical || immediate) viewport.scrollTop = top;
      this.syncViewportEdgeFades();
      this.releasePreservedSceneWidth();
      return;
    }
    this.animateViewportScrollTo(viewport, left, vertical ? top : viewport.scrollTop, true);
  }

  syncViewportEdgeFades(): void {
    const { stage, viewport } = this.port.getElements();
    if (!stage || !viewport) return;
    const canScroll = viewport.scrollWidth - viewport.clientWidth > 1;
    stage.classList.toggle("has-hidden-left", canScroll && viewport.scrollLeft > 2);
    stage.classList.toggle("has-hidden-right", canScroll && viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - 2);
  }

  private verticalRevealPosition(card: HTMLElement, viewport: HTMLElement) {
    const bounds = viewport.getBoundingClientRect();
    const target = card.getBoundingClientRect();
    return {
      left: viewport.scrollLeft + (target.left + target.right - bounds.left - bounds.right) / 2,
      top: viewport.scrollTop + (target.top < bounds.top + 16 || target.height > bounds.height - 32
        ? target.top - bounds.top - 16 : Math.max(0, target.bottom - bounds.bottom + 16))
    };
  }

  scrollCardIntoHorizontalView(card: HTMLElement, viewport: HTMLElement, preservedSceneWidth = 0, snap = false): void {
    if (this.getBranchAxes().depth === "y") {
      const { left, top } = this.verticalRevealPosition(card, viewport);
      if (snap || viewport.win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        this.stopHorizontalScrollMotion(false);
        viewport.scrollLeft = left;
        viewport.scrollTop = top;
        this.syncViewportEdgeFades();
      } else {
        this.animateViewportScrollTo(viewport, left, top, true);
      }
      return;
    }
    if (this.port.isCompact()) {
      this.revealCompactSelection();
      return;
    }
    if (this.usesNativeColumnScroll()) {
      const list = card.closest<HTMLElement>(".arbor-card-list");
      if (list) this.touchColumns.align(list, card, snap, true);
    }
    const { columns } = this.port.getElements();
    const viewportRect = viewport.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const safePadding = Math.min(96, viewport.clientWidth * 0.18);
    const shouldScrollLeft = cardRect.left < viewportRect.left + safePadding;
    const shouldScrollRight = cardRect.right > viewportRect.right - safePadding;

    if (!shouldScrollLeft && !shouldScrollRight) {
      this.syncViewportEdgeFades();
      this.releasePreservedSceneWidth();
      return;
    }

    if (preservedSceneWidth > 0 && columns) {
      columns.setCssProps({
        "--arbor-columns-min-width": `${Math.max(preservedSceneWidth, viewport.clientWidth)}px`
      });
    }

    const maxScrollLeft = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    const targetLeft = shouldScrollLeft
      ? Math.max(0, Math.min(viewport.scrollLeft - ((viewportRect.left + safePadding) - cardRect.left), maxScrollLeft))
      : Math.max(0, Math.min(viewport.scrollLeft + (cardRect.right - (viewportRect.right - safePadding)), maxScrollLeft));
    if (snap) {
      this.stopHorizontalScrollMotion(false);
      viewport.scrollLeft = targetLeft;
      this.syncViewportEdgeFades();
      this.releasePreservedSceneWidth();
      return;
    }

    this.animateViewportScrollTo(viewport, targetLeft);
  }

  alignColumnsToActivePath(duringPinch = false): void {
    if (this.pinch && !duringPinch) return;
    const { viewport, columns } = this.port.getElements();
    const axes = this.getBranchAxes();
    if (axes.depth === "y") {
      const state = this.port.read.getState();
      if (!state || !viewport || !columns) return;
      const path = getActivePath(state.metadata, state.selectedBlockId);
      const rows = Array.from(columns.querySelectorAll<HTMLElement>(".arbor-card-list")).flatMap(list => {
        const cards = Array.from(list.querySelectorAll<HTMLElement>(".arbor-card"));
        const id = path[Number(list.closest<HTMLElement>(".arbor-column")?.dataset.columnDepth)]?.id;
        const target = (id ? cards.find(card => card.dataset.blockId === id) : undefined)
          ?? cards[Math.floor((cards.length - 1) / 2)]
          ?? list.querySelector<HTMLElement>(".arbor-column-empty");
        list.classList.remove("is-rebinding");
        return target ? [{ list, extent: measureBranchRow(list.getBoundingClientRect(), target.getBoundingClientRect(), axes.siblingSign) }] : [];
      });
      const plan = planBranchRows(rows.map(row => row.extent), viewport.clientWidth, 16);
      const active = duringPinch ? null : columns.querySelector<HTMLElement>(".arbor-card.is-active");
      const before = active && active !== this.fitAnchor?.card ? active.getBoundingClientRect() : null;
      columns.setCssProps({ "--arbor-vertical-scene-width": `${plan.width}px` });
      rows.forEach(({ list }, index) => list.setCssProps({ "--arbor-vertical-row-start": `${plan.starts[index]}px` }));
      if (active && before) {
        const after = active.getBoundingClientRect();
        if (Math.abs(after.left - before.left) > 0.5) viewport.scrollLeft += after.left - before.left;
      }
      return;
    }
    if (this.port.isCompact() && !this.port.isActiveZoom?.()) {
      columns?.querySelectorAll<HTMLElement>(".arbor-card-list").forEach((list) => {
        list.setCssProps({ "--arbor-card-list-offset-y": "0px" });
        list.classList.remove("is-rebinding");
      });
      return;
    }
    const state = this.port.read.getState();
    if (!state) return;
    const { root } = this.port.getElements();
    const resolvedViewport = viewport ?? root.querySelector<HTMLElement>(".arbor-columns-viewport");
    const resolvedColumns = columns ?? root.querySelector<HTMLElement>(".arbor-columns");
    if (!resolvedViewport || !resolvedColumns) return;
    const columnEls = Array.from(resolvedColumns.querySelectorAll<HTMLElement>(".arbor-column"));
    if (!columnEls.length) return;
    const path = getActivePath(state.metadata, state.selectedBlockId);
    const viewportRect = resolvedViewport.getBoundingClientRect();
    const rootRect = resolvedColumns.getBoundingClientRect();
    const activeZoom = this.port.isActiveZoom?.() ?? false;
    const rootAnchor = viewportRect.top - rootRect.top + resolvedViewport.clientHeight * (activeZoom ? 0.5 : 0.44);
    const centers = new Map<number, number>();
    columnEls.forEach((column) => {
      const list = column.querySelector<HTMLElement>(".arbor-card-list");
      if (!list) return;
      const cards = Array.from(column.querySelectorAll<HTMLElement>(".arbor-card"));
      const fallback = cards[Math.floor((Math.max(cards.length, 1) - 1) / 2)] ?? null;
      const depth = Number(column.dataset.columnDepth);
      const block = path[depth];
      const target =
        (activeZoom ? column.querySelector<HTMLElement>(".arbor-card.is-active") : null) ??
        (block ? column.querySelector<HTMLElement>(`.arbor-card[data-block-id="${block.id}"]`) : null) ??
        column.querySelector<HTMLElement>(".arbor-column-empty") ??
        fallback;
      if (!target) return;
      if (this.usesNativeColumnScroll()) {
        this.touchColumns.align(list, target, activeZoom);
      } else {
        const natural = this.getElementOffsetTopWithin(target, resolvedColumns) + target.offsetHeight / 2;
        const preferred = depth === 0 ? rootAnchor : (centers.get(depth - 1) ?? natural);
        const anchor = target.classList.contains("is-active")
          ? clampCardCenter(preferred, target.offsetHeight, viewportRect.top - rootRect.top, resolvedViewport.clientHeight)
          : preferred;
        const shift = anchor - natural;
        const previous = this.alignments.get(list);
        const stableAncestor = previous?.target === target && !target.classList.contains("is-active")
          && Math.abs(previous.natural - natural) > 0.25 && !list.classList.contains("is-rebinding");
        if (stableAncestor) list.classList.add("is-alignment-stable");
        list.setCssProps({ "--arbor-card-list-offset-y": Math.abs(shift) < 0.25 ? "0px" : `${shift}px` });
        if (stableAncestor) {
          list.getBoundingClientRect();
          list.classList.remove("is-alignment-stable");
        }
        this.alignments.set(list, { target, natural });
        centers.set(depth, natural + shift);
      }
      // Publishing a rebound column is shared by native and transform alignment.
      if (list.classList.contains("is-rebinding")) {
        this.work.frame(list.win, () => list.classList.remove("is-rebinding"));
      }
    });
  }

  handleViewportPointerDown(event: PointerEvent, viewport: HTMLElement): void {
    const vertical = this.getBranchAxes().depth === "y";
    if (vertical && event.pointerType === "touch") this.stopHorizontalScrollMotion(false);
    if (event.pointerType === "touch" || (this.port.isCompact() && !vertical) || event.button !== 0
      || (viewport.scrollWidth <= viewport.clientWidth && (!vertical || viewport.scrollHeight <= viewport.clientHeight))) {
      return;
    }
    if ((event.target as HTMLElement | null)?.closest(".arbor-card, textarea, button, a, input, select")) {
      return;
    }
    this.panState = { pointerId: event.pointerId, startClientX: event.clientX, startClientY: event.clientY,
      left: viewport.scrollLeft, top: viewport.scrollTop, vertical, dragging: false };
    viewport.setPointerCapture(event.pointerId);
  }
  handleViewportPointerMove(event: PointerEvent, viewport: HTMLElement): void {
    const pan = this.panState;
    if (!pan || pan.pointerId !== event.pointerId) return;
    const x = event.clientX - pan.startClientX;
    const y = pan.vertical ? event.clientY - pan.startClientY : 0;
    if (!pan.dragging) {
      if (Math.hypot(x, y) < 4) {
        return;
      }
      pan.dragging = true;
      this.stopHorizontalScrollMotion(false);
      viewport.classList.add("is-panning");
    }
    viewport.scrollLeft = pan.left - x;
    if (pan.vertical) viewport.scrollTop = pan.top - y;
    event.preventDefault();
  }
  handleViewportPointerUp(event: PointerEvent, viewport: HTMLElement): void {
    if (this.panState?.pointerId === event.pointerId) {
      this.cleanupViewportPan(viewport, event.pointerId);
    }
  }

  handleViewportPointerCaptureLost(event: PointerEvent, viewport: HTMLElement): void {
    if (this.panState?.pointerId === event.pointerId) {
      this.cleanupViewportPan(viewport, event.pointerId, false);
    }
  }
  cleanupViewportPan(viewport = this.port.getElements().viewport, pointerId?: number, releaseCapture = true): void {
    const active = pointerId ?? this.panState?.pointerId;
    this.panState = null;
    viewport?.classList.remove("is-panning");
    if (releaseCapture && viewport && active !== undefined && viewport.hasPointerCapture(active)) {
      viewport.releasePointerCapture(active);
    }
  }

  reset(): void {
    this.pinch = null;
    this.cancelSelectionResize();
    this.clearFitAnchor();
    this.touchColumns.reset();
    this.alignments = new WeakMap();
    this.work.reset();
    this.focusFrame = null;
    this.layoutFrame = null;
    this.stopHorizontalScrollMotion();
    this.cleanupViewportPan();
  }

  private animateSelectedCard(blockId: BranchBlockId): void {
    const { columns, root } = this.port.getElements();
    root.querySelectorAll<HTMLElement>(".arbor-card.is-selection-entering").forEach((card) => {
      card.classList.remove("is-selection-entering");
    });

    if (this.getBranchAxes().depth === "y" || root.win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const card = columns?.querySelector<HTMLElement>(`.arbor-card[data-block-id="${blockId}"]`);
    if (!card) {
      return;
    }

    card.classList.add("is-selection-entering");
    card.addEventListener("animationend", () => card.classList.remove("is-selection-entering"), { once: true });
  }

  private releasePreservedSceneWidth(): void {
    this.port.getElements().columns?.setCssProps({ "--arbor-columns-min-width": "max-content" });
  }

  private animateViewportScrollTo(viewport: HTMLElement, left: number, top = viewport.scrollTop, deduplicate = false,
    maxTop = viewport.scrollHeight - viewport.clientHeight): void {
    const targetLeft = Math.max(0, Math.min(left, viewport.scrollWidth - viewport.clientWidth));
    const targetTop = Math.max(0, Math.min(top, maxTop));
    if (deduplicate && this.scrollFrame && this.scrollTarget?.viewport === viewport
      && Math.abs(this.scrollTarget.left - targetLeft) < 1 && Math.abs(this.scrollTarget.top - targetTop) < 1) return;
    this.stopHorizontalScrollMotion(false);
    const startLeft = viewport.scrollLeft;
    const startTop = viewport.scrollTop;
    const dx = targetLeft - startLeft;
    const dy = targetTop - startTop;
    const distance = Math.hypot(dx, dy);
    const position = (progress: number) => {
      viewport.scrollLeft = startLeft + dx * progress;
      if (dy !== 0) viewport.scrollTop = startTop + dy * progress;
    };
    if (distance < 1) {
      position(1);
      this.syncViewportEdgeFades();
      this.releasePreservedSceneWidth();
      return;
    }

    const duration = Math.max(180, Math.min(320, 170 + distance * 0.18));
    const win = viewport.win;
    const startedAt = win.performance.now();
    this.scrollTarget = { viewport, left: targetLeft, top: targetTop };
    const tick = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = progress < 0.5
        ? 4 * progress * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 3) / 2;

      position(eased);
      if (progress < 1) {
        this.scrollFrame = this.work.frame(win, tick);
        return;
      }

      this.scrollFrame = null;
      this.scrollTarget = null;
      this.syncViewportEdgeFades();
      this.releasePreservedSceneWidth();
    };
    this.scrollFrame = this.work.frame(win, tick);
  }

  private getElementOffsetTopWithin(element: HTMLElement, ancestor: HTMLElement): number {
    let offset = 0;
    let current: HTMLElement | null = element;
    while (current && current !== ancestor) {
      offset += current.offsetTop;
      current = current.offsetParent?.instanceOf(HTMLElement) ? current.offsetParent : null;
    }
    return offset;
  }
}
