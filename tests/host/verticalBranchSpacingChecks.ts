/** Run in a browser with Arbor's stylesheet loaded; DOM stubs do not calculate row heights. */
export function checkVerticalBranchSpacing(root: HTMLElement): { direction: string; width: number; gap: number }[] {
  const div = (parent: HTMLElement, classes: string, text = "") => {
    const node = root.ownerDocument.createElement("div");
    node.className = classes;
    node.textContent = text;
    parent.append(node);
    return node;
  };
  const outcomes = [];
  for (const width of [360, 900]) {
    for (const bottomUp of [false, true]) {
      root.className = "arbor-view is-vertical-branch is-content-height";
      root.classList.toggle("is-compact", width === 360);
      root.classList.toggle("is-bottom-up-branch", bottomUp);
      root.setAttribute("style", `width:${width}px;height:600px;--bw-zoom:1;--bw-content-zoom:1;--bw-card-width:280px;--bw-card-min-height:120px;--bw-card-gap:12px;--bw-column-gap:20px;--arbor-card-preview-max-height:260px`);
      root.replaceChildren();
      const viewport = div(root, "arbor-columns-viewport");
      const scene = div(viewport, "arbor-columns");
      const row = () => div(div(scene, "arbor-column"), "arbor-card-list");
      const parents = row();
      const parent = div(parents, "arbor-card is-active");
      div(parent, "arbor-card-content", "Lakeside trail");
      const sibling = div(parents, "arbor-card is-muted has-truncated-content");
      const preview = div(sibling, "arbor-card-content", "Forest approach");
      for (let i = 0; i < 30; i++) div(preview, "", "Follow the marked trail.");
      const child = div(row(), "arbor-card is-selectable");
      div(child, "arbor-card-content", "Morning light");
      const direction = bottomUp ? "bottom-up" : "top-down";
      const a = parent.getBoundingClientRect(), b = child.getBoundingClientRect();
      const gap = bottomUp ? a.top - b.bottom : b.top - a.bottom;
      if (Math.abs(gap - 20) > 1) throw Error(`${direction} / ${width}: expected 20px parent-child gap, got ${gap}px`);
      const bounds = viewport.getBoundingClientRect();
      const visibleBottom = bounds.top + viewport.clientHeight;
      const rootInset = bottomUp ? visibleBottom - a.bottom : a.top - bounds.top;
      const expectedInset = bottomUp ? 32 : 56;
      if (Math.abs(rootInset - expectedInset) > 1) throw Error(`${direction} / ${width}: root inset is ${rootInset}px, expected ${expectedInset}px`);
      if (preview.clientHeight <= 0 || preview.scrollHeight <= preview.clientHeight) throw Error("Expected readable, compact preview of the long sibling");

      parent.classList.replace("is-active", "is-muted");
      sibling.classList.replace("is-muted", "is-active");
      if (preview.clientHeight < 350 || preview.scrollHeight !== preview.clientHeight) {
        throw Error("Selecting the long sibling must reveal its content in Fit content mode");
      }
      sibling.classList.replace("is-active", "is-on-path");
      if (preview.clientHeight <= 150) throw Error("An ancestor on the active path must retain its ordinary preview");
      root.classList.remove("is-vertical-branch");
      sibling.classList.replace("is-on-path", "is-muted");
      if (preview.clientHeight <= 150) throw Error("Horizontal card previews must stay unchanged");
      outcomes.push({ direction, width, gap });
    }
  }
  return outcomes;
}
