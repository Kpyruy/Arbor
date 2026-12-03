import type { PaneType } from "obsidian";

export interface CardLinkPort {
  getSourcePath(): string;
  paneForEvent(event: MouseEvent): PaneType | boolean;
  openInternal(linktext: string, sourcePath: string, pane: PaneType | boolean): Promise<void>;
  selectLocalBlock(blockId: string): boolean;
  getBookNote?(): unknown;
  reportOpenError(error: unknown): void;
}

const CONTENT = ".arbor-card-content.markdown-rendered, .arbor-overview-card-content.markdown-rendered";

export function findRenderedCardLink(target: EventTarget | null, card: HTMLElement): HTMLAnchorElement | null {
  const node = target as Node | null;
  const element = node?.nodeType === 1 ? node as Element : node?.parentElement;
  const anchor = element?.closest<HTMLAnchorElement>("a") ?? null;
  const content = anchor?.closest(CONTENT);
  return anchor && content && card.contains(content) ? anchor : null;
}

export class CardLinkController {
  constructor(private readonly port: CardLinkPort) {}

  handleActivation(event: MouseEvent, card: HTMLElement): boolean {
    const anchor = findRenderedCardLink(event.target, card);
    if (!anchor) return false;
    if (event.defaultPrevented) return true;
    if (anchor.closest(".internal-embed")) return true;
    if (!anchor.classList.contains("internal-link")) {
      const href = anchor.getAttribute("href");
      if (event.type === "click" && event.button === 0 && href) {
        if (href.startsWith("obsidian://book-note?")) this.handleBookNoteLink(event, href);
        else if (href.startsWith("obsidian://arbor?")) this.handleLocalBlockLink(event, href);
      }
      return true;
    }
    const primary = event.type === "click" && event.button === 0;
    const middle = event.type === "auxclick" && event.button === 1;
    if (!primary && !middle) return true;
    const linktext = anchor.getAttribute("data-href") || anchor.getAttribute("href");
    if (!linktext) return true;
    event.preventDefault();
    event.stopPropagation();
    if (event.detail > 1) return true;

    try {
      const sourcePath = this.port.getSourcePath();
      if (!sourcePath) {
        this.reportError(new Error("Missing source path for Arbor link"));
        return true;
      }
      const opening = this.port.openInternal(linktext, sourcePath, this.port.paneForEvent(event));
      void Promise.resolve(opening).catch((error: unknown) => this.reportError(error));
    } catch (error) {
      this.reportError(error);
    }
    return true;
  }

  private handleBookNoteLink(event: MouseEvent, href: string): void {
    try {
      if (this.port.paneForEvent(event) !== false) return;
      const url = new URL(href);
      const file = url.searchParams.get("file");
      const id = url.searchParams.get("id");
      let params = 0;
      url.searchParams.forEach(() => { params++; });
      if (url.hash || params !== 2 || !file?.trim() || !id?.trim() || file.includes("\\") || file.includes("\0")
        || file.split("/").some(part => !part || part === "." || part === "..")) return;
      const plugin = this.port.getBookNote?.();
      const links = typeof plugin === "object" && plugin !== null && "annotationLinks" in plugin ? plugin.annotationLinks : null;
      if (typeof links !== "object" || links === null || !("open" in links) || typeof links.open !== "function") return;
      event.preventDefault();
      event.stopPropagation();
      // shortcut: Book Note exposes no public annotation API; replace this guarded bridge when it does.
      if (event.detail <= 1) {
        const service = links as { open(params: { file: string; id: string }): unknown };
        void Promise.resolve(service.open({ file, id })).catch((error: unknown) => this.reportError(error));
      }
    } catch (error) {
      this.reportError(error);
    }
  }

  private handleLocalBlockLink(event: MouseEvent, href: string): void {
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      return;
    }
    const blockId = url.searchParams.get("block");
    if (!blockId || url.hash || url.searchParams.has("vault")
      || url.searchParams.get("file") !== this.port.getSourcePath()
      || this.port.paneForEvent(event) !== false) return;

    try {
      if (event.detail <= 1 && !this.port.selectLocalBlock(blockId)) return;
      event.preventDefault();
      event.stopPropagation();
    } catch (error) {
      event.preventDefault();
      event.stopPropagation();
      this.reportError(error);
    }
  }

  private reportError(error: unknown): void {
    try {
      this.port.reportOpenError(error);
    } catch {
      // Error reporting must not leak into the card's own action handler.
    }
  }
}
