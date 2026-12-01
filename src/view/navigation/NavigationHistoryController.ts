import type { BranchBlockId } from "../../types";
import { NavigationHistory, type HistoryDirection, type NavigationCheckpoint } from "./NavigationHistory";

interface NavigationHistoryPort {
  capture(): NavigationCheckpoint | null;
  exists(id: BranchBlockId): boolean;
  save(): Promise<void>;
  visit(id: BranchBlockId): boolean;
  restore(point: NavigationCheckpoint, current: () => boolean): Promise<boolean>;
  changed(): void;
}

export class NavigationHistoryController {
  private readonly history = new NavigationHistory();
  private generation = 0;
  private pending = false;

  constructor(private readonly port: NavigationHistoryPort) {}

  canGo(direction: HistoryDirection): boolean {
    return !this.pending && this.history.target(direction, id => this.port.exists(id)) !== null;
  }

  jump(id: BranchBlockId): Promise<boolean> {
    return this.run(async (from, current) => {
      if (!this.port.exists(id)) return false;
      await this.port.save();
      if (!current() || !this.port.exists(id) || !this.port.visit(id)) return false;
      const to = this.port.capture();
      if (to && from.blockId !== to.blockId) this.history.record(from, to);
      return true;
    });
  }

  go(direction: HistoryDirection): Promise<boolean> {
    return this.run(async (from, current) => {
      if (!this.history.target(direction, id => this.port.exists(id))) return false;
      await this.port.save();
      if (!current()) return false;
      const target = this.history.target(direction, id => this.port.exists(id));
      if (!target || !await this.port.restore(target.checkpoint, current) || !current()) return false;
      this.history.move(target.index, from);
      return true;
    });
  }

  interrupt(): void {
    if (!this.pending) return;
    this.generation += 1;
    this.pending = false;
    this.port.changed();
  }

  reset(): void {
    this.history.clear();
    this.interrupt();
    this.port.changed();
  }

  private async run(action: (from: NavigationCheckpoint, current: () => boolean) => Promise<boolean>): Promise<boolean> {
    const from = this.port.capture();
    if (!from || this.pending) return false;
    const generation = ++this.generation;
    const current = () => generation === this.generation;
    this.pending = true;
    this.port.changed();
    try { return await action(from, current); }
    finally {
      if (current()) {
        this.pending = false;
        this.port.changed();
      }
    }
  }
}
