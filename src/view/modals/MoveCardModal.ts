import { FuzzySuggestModal, type App } from "obsidian";
import type { BranchBlockId } from "../../types";

type MoveDestination = { id: BranchBlockId; label: string };

export class MoveCardModal extends FuzzySuggestModal<MoveDestination> {
  constructor(app: App, private readonly destinations: MoveDestination[], private readonly move: (id: BranchBlockId) => void) {
    super(app);
    this.setPlaceholder("Move as a child of…");
  }

  getItems(): MoveDestination[] { return this.destinations; }
  getItemText(item: MoveDestination): string { return item.label; }
  onChooseItem(item: MoveDestination): void { this.move(item.id); }
}
