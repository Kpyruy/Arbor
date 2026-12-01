import type { NavigationCheckpoint } from "../navigation/NavigationHistory";

type Camera = NavigationCheckpoint["camera"];

export function captureViewCamera(viewport: HTMLElement | null, columns: ArrayLike<HTMLElement>): Camera {
  return {
    x: viewport?.scrollLeft ?? 0,
    y: viewport?.scrollTop ?? 0,
    columns: Array.from(columns, column => [column.dataset.parentId ?? "", column.scrollTop])
  };
}

export function restoreViewCamera(camera: Camera, viewport: HTMLElement | null, columns: ArrayLike<HTMLElement>): void {
  // Let the owner element clamp to the current geometry, including RTL scroll ranges.
  viewport?.scrollTo({ left: camera.x, top: camera.y, behavior: "instant" });
  const positions = new Map(camera.columns);
  for (const column of Array.from(columns)) {
    const top = positions.get(column.dataset.parentId ?? "");
    if (top !== undefined) column.scrollTo({ top, behavior: "instant" });
  }
}
