import type { BranchBlockId } from "../../types";

export type HistoryDirection = "back" | "forward";

export interface NavigationCheckpoint {
  blockId: BranchBlockId;
  mode: "editor" | "overview";
  zoom: number;
  focusRootId: BranchBlockId | null;
  activeZoom: boolean;
  camera: { x: number; y: number; columns: [parentId: string, top: number][] };
}

function copy(point: NavigationCheckpoint): NavigationCheckpoint {
  return { ...point, camera: { ...point.camera, columns: point.camera.columns.map(([id, top]) => [id, top]) } };
}

export class NavigationHistory {
  private entries: NavigationCheckpoint[] = [];
  private cursor = -1;

  constructor(private readonly limit = 200) {}

  record(from: NavigationCheckpoint, to: NavigationCheckpoint): void {
    if (this.cursor < 0) this.cursor = 0;
    this.entries.splice(this.cursor, this.entries.length, copy(from), copy(to));
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit);
    this.cursor = this.entries.length - 1;
  }

  target(direction: HistoryDirection, exists: (id: BranchBlockId) => boolean): { index: number; checkpoint: NavigationCheckpoint } | null {
    const step = direction === "back" ? -1 : 1;
    for (let index = this.cursor + step; index >= 0 && index < this.entries.length; index += step) {
      const point = this.entries[index];
      if (exists(point.blockId)) return { index, checkpoint: copy(point) };
    }
    return null;
  }

  move(index: number, from: NavigationCheckpoint): void {
    this.entries[this.cursor] = copy(from);
    this.cursor = index;
  }

  clear(): void {
    this.entries = [];
    this.cursor = -1;
  }
}
