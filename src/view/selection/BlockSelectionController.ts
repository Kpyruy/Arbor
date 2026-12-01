import type { BranchBlockId } from "../../types";

export class BlockSelectionController {
  private ids = new Set<BranchBlockId>();
  explicit = false;
  revision = 0;

  get active(): boolean { return this.explicit || this.ids.size > 0; }
  getIds(): ReadonlySet<BranchBlockId> { return this.ids; }

  start(): void { this.explicit = true; this.revision++; }

  toggle(id: BranchBlockId, primaryId: BranchBlockId | null): void {
    if (!this.active && primaryId && primaryId !== id) this.ids.add(primaryId);
    if (!this.ids.delete(id)) this.ids.add(id);
    this.revision++;
  }

  replace(ids: readonly BranchBlockId[]): void { this.ids = new Set(ids); this.revision++; }

  reconcile(validIds: ReadonlySet<BranchBlockId>): void {
    for (const id of this.ids) if (!validIds.has(id)) { this.ids.delete(id); this.revision++; }
  }

  clear(): void { this.explicit = false; this.replace([]); }
}
