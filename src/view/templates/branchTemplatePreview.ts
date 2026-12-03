import { clampZoomLevel } from "../../mobile";
import type { BranchTemplate } from "../../model/branchTemplates";
import { buildOverviewLayout } from "../../model/overviewLayout";

const padding = 10;
const zoomBounds = { min: 0.5, max: 2 };

export function appendBranchTemplatePreview(parent: HTMLElement, template: BranchTemplate): () => void {
  const win = parent.ownerDocument.defaultView;
  const rtl = win?.getComputedStyle(parent).direction === "rtl";
  const { nodes, links, width, height } = buildOverviewLayout({ version: 1, prefix: "", blocks: template.blocks }, {
    direction: rtl ? "rtl" : "ltr", cardWidth: 120, cardHeight: 30, columnGap: 24, rowGap: 10, labelLength: 48, snippetLength: 64
  });
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edges = links.flatMap(({ parentId, childId }) => {
    const from = byId.get(parentId), to = byId.get(childId);
    if (!from || !to) return [];
    const x1 = rtl ? from.x : from.x + from.width;
    const x2 = rtl ? to.x + to.width : to.x;
    const y1 = from.y + from.height / 2, y2 = to.y + to.height / 2;
    const middle = (x1 + x2) / 2;
    return [{ x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1),
      path: `M ${x1} ${y1} H ${middle} V ${y2} H ${x2}` }];
  });

  const preview = parent.createDiv({ cls: "arbor-template-preview" });
  const viewport = preview.createDiv({ cls: "arbor-template-preview-viewport", attr: {
    role: "region", tabindex: "0", dir: "ltr", "aria-label": `Branch preview for ${template.name}`
  } });
  const extent = viewport.createDiv({ cls: "arbor-template-preview-extent" });
  const scene = extent.createDiv({ cls: "arbor-template-preview-scene" });
  scene.style.setProperty("--arbor-template-padding", `${padding}px`);
  const svg = scene.createSvg("svg", { cls: "arbor-template-preview-links", attr: { width, height, "aria-hidden": "true" } });
  const lines = svg.createSvg("path", { attr: { fill: "none", "vector-effect": "non-scaling-stroke" } });
  const bar = preview.createDiv({ cls: "arbor-template-preview-toolbar" });
  bar.createSpan({ text: `${nodes.length} ${nodes.length === 1 ? "card" : "cards"}` });
  const controls = bar.createDiv({ cls: "arbor-template-preview-zoom" });
  const minus = controls.createEl("button", { text: "−", attr: { type: "button", "aria-label": "Zoom out" } });
  const scale = controls.createSpan({ attr: { "aria-live": "polite" } });
  const plus = controls.createEl("button", { text: "+", attr: { type: "button", "aria-label": "Zoom in" } });
  const cards = new Map<string, HTMLElement>();
  let zoom = 1;
  let frame: number | undefined;

  const render = () => {
    // Keep an extra strip mounted so normal scroll doesn't reveal an empty frame.
    const gutter = 36;
    const left = (viewport.scrollLeft - padding) / zoom - gutter;
    const top = (viewport.scrollTop - padding) / zoom - gutter;
    const right = left + viewport.clientWidth / zoom + gutter * 2;
    const bottom = top + viewport.clientHeight / zoom + gutter * 2;
    const visible = (x: number, y: number, w: number, h: number) => x <= right && x + w >= left && y <= bottom && y + h >= top;
    for (const node of nodes) {
      const existing = cards.get(node.id);
      if (!visible(node.x, node.y, node.width, node.height)) {
        if (existing) { existing.remove(); cards.delete(node.id); }
      } else if (!existing) {
        const label = node.snippet ? node.label : "Empty card";
        const card = scene.createDiv({ cls: "arbor-template-preview-card", text: label, attr: { title: node.snippet || label, dir: "auto" } });
        if (node.parentId === null) card.addClass("is-root");
        card.setCssProps({
          "--arbor-template-card-x": `${node.x}px`, "--arbor-template-card-y": `${node.y}px`,
          "--arbor-template-card-width": `${node.width}px`, "--arbor-template-card-height": `${node.height}px`
        });
        cards.set(node.id, card);
      }
    }
    lines.setAttribute("d", edges.filter(edge => visible(edge.x, edge.y, edge.w, edge.h)).map(edge => edge.path).join(" "));
  };
  const schedule = () => {
    if (!win) { render(); return; }
    if (frame !== undefined) return;
    frame = win.requestAnimationFrame(() => { frame = undefined; render(); });
  };
  const size = () => {
    extent.setCssProps({
      "--arbor-template-width": `${width * zoom + padding * 2}px`,
      "--arbor-template-height": `${height * zoom + padding * 2}px`
    });
    scene.style.setProperty("--arbor-template-scale", String(zoom));
    scale.textContent = `${Math.round(zoom * 100)}%`;
    minus.disabled = zoom <= zoomBounds.min;
    plus.disabled = zoom >= zoomBounds.max;
  };
  const setZoom = (value: number, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) => {
    const next = clampZoomLevel(value, zoomBounds);
    if (next === zoom) return;
    const ratio = next / zoom;
    const left = (viewport.scrollLeft + x - padding) * ratio - x + padding;
    const top = (viewport.scrollTop + y - padding) * ratio - y + padding;
    zoom = next;
    size();
    viewport.scrollLeft = left;
    viewport.scrollTop = top;
    render();
  };
  minus.addEventListener("click", () => setZoom(zoom - 0.25));
  plus.addEventListener("click", () => setZoom(zoom + 0.25));
  viewport.addEventListener("wheel", event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const rect = viewport.getBoundingClientRect();
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
    setZoom(zoom * Math.exp(-delta / 300), event.clientX - rect.left, event.clientY - rect.top);
  }, { passive: false });
  viewport.addEventListener("scroll", schedule, { passive: true });
  let drag: { id: number; x: number; y: number; left: number; top: number } | undefined;
  viewport.addEventListener("pointerdown", event => {
    if (event.pointerType !== "mouse" || event.button !== 0 || drag) return;
    if (viewport.scrollWidth <= viewport.clientWidth && viewport.scrollHeight <= viewport.clientHeight) return;
    event.preventDefault();
    viewport.focus({ preventScroll: true });
    viewport.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
    viewport.addClass("is-panning");
  });
  viewport.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    viewport.scrollLeft = drag.left + drag.x - event.clientX;
    viewport.scrollTop = drag.top + drag.y - event.clientY;
  });
  viewport.addEventListener("lostpointercapture", event => {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    viewport.classList.remove("is-panning");
  });

  size();
  if (rtl) viewport.scrollLeft = extent.offsetWidth;
  if (nodes.length) viewport.scrollTop = Math.max(0, padding + nodes[0].y + nodes[0].height / 2 - viewport.clientHeight / 2);
  render();
  const observer = win?.ResizeObserver ? new win.ResizeObserver(schedule) : undefined;
  observer?.observe(viewport);
  return () => { observer?.disconnect(); if (frame !== undefined) win?.cancelAnimationFrame(frame); };
}
