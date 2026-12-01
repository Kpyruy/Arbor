type Bounds = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

export function selectMarqueeCards(bounds: Bounds, viewport: Bounds, cards: Iterable<HTMLElement>): string[] {
  const left = Math.max(bounds.left, viewport.left);
  const right = Math.min(bounds.right, viewport.right);
  const top = Math.max(bounds.top, viewport.top);
  const bottom = Math.min(bounds.bottom, viewport.bottom);
  if (right <= left || bottom <= top) return [];

  const ids: string[] = [];
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (card.dataset.blockId && rect.left < right && rect.right > left && rect.top < bottom && rect.bottom > top) {
      ids.push(card.dataset.blockId);
    }
  }
  return ids;
}

function fromPoints(x: number, y: number, event: PointerEvent): Bounds {
  return {
    left: Math.min(x, event.clientX), right: Math.max(x, event.clientX),
    top: Math.min(y, event.clientY), bottom: Math.max(y, event.clientY)
  };
}

export class SelectionMarquee {
  private gesture: { viewport: HTMLElement; id: number; x: number; y: number; box: HTMLElement } | null = null;

  start(viewport: HTMLElement, event: PointerEvent): boolean {
    const stage = viewport.parentElement;
    if (!stage || event.button !== 0 || event.pointerType === "touch"
      || (event.target as Element | null)?.closest?.(".arbor-overview-card, button, a, input, textarea, [contenteditable]")) return false;

    this.cancel();
    const box = stage.createDiv({ cls: "arbor-selection-marquee", attr: { "aria-hidden": "true" } });
    this.gesture = { viewport, id: event.pointerId, x: event.clientX, y: event.clientY, box };
    viewport.setPointerCapture?.(event.pointerId);
    viewport.focus({ preventScroll: true });
    event.preventDefault();
    return true;
  }

  move(event: PointerEvent): boolean {
    const drag = this.gesture;
    if (!drag || drag.id !== event.pointerId) return false;
    const { left, right, top, bottom } = fromPoints(drag.x, drag.y, event);
    const stage = drag.box.parentElement!.getBoundingClientRect();
    const viewport = drag.viewport.getBoundingClientRect();
    const x = Math.max(left, viewport.left), y = Math.max(top, viewport.top);
    drag.box.setCssStyles({
      left: `${x - stage.left}px`, top: `${y - stage.top}px`,
      width: `${Math.max(0, Math.min(right, viewport.right) - x)}px`,
      height: `${Math.max(0, Math.min(bottom, viewport.bottom) - y)}px`
    });
    return true;
  }

  finish(event: PointerEvent, cards: Iterable<HTMLElement>): BranchSelectionResult | null {
    const drag = this.gesture;
    if (!drag || drag.id !== event.pointerId) return null;
    this.cancel();
    if (event.type === "pointercancel") return {};
    if (Math.hypot(drag.x - event.clientX, drag.y - event.clientY) < 4) return { ids: [] };
    return { ids: selectMarqueeCards(fromPoints(drag.x, drag.y, event), drag.viewport.getBoundingClientRect(), cards) };
  }

  cancel(): void {
    const drag = this.gesture;
    if (!drag) return;
    this.gesture = null;
    drag.box.remove();
    if (drag.viewport.hasPointerCapture?.(drag.id)) drag.viewport.releasePointerCapture(drag.id);
  }
}

type BranchSelectionResult = { ids?: string[] };
