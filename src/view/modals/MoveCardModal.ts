import { FuzzySuggestModal, type App } from "obsidian";
import type { BranchBlockId } from "../../types";

type MoveDestination<Id> = { id: Id; label: string };

export class MoveCardModal<Id extends BranchBlockId | null> extends FuzzySuggestModal<MoveDestination<Id>> {
  constructor(app: App, private readonly destinations: MoveDestination<Id>[], private readonly move: (id: Id) => void) {
    super(app);
    this.setPlaceholder("Move as a child of…");
  }

  getItems(): MoveDestination<Id>[] { return this.destinations; }
  getItemText(item: MoveDestination<Id>): string { return item.label; }
  onChooseItem(item: MoveDestination<Id>): void { this.move(item.id); }
}
