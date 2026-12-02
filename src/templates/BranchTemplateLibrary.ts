import { parseBranchTemplate, type BranchTemplate } from "../model/branchTemplates";
import { deepClone, generateBlockId } from "../utils";

const defaultTemplate: BranchTemplate = {
  id: "thesis-outline", name: "Thesis outline", version: 1, builtin: true,
  blocks: [
    { id: "thesis", parentId: null, order: 0, content: "Thesis", after: "\n\n" },
    { id: "arguments", parentId: "thesis", order: 0, content: "Arguments", after: "\n\n" },
    { id: "examples", parentId: "arguments", order: 0, content: "Examples", after: "\n\n" },
    { id: "conclusion", parentId: "thesis", order: 1, content: "Conclusion", after: "" }
  ]
};

export interface TemplateLibraryState { version: 1; templates: unknown[] }

export class BranchTemplateLibrary {
  readonly readOnly: boolean;
  private custom = new Map<string, BranchTemplate>();
  private unsupported: unknown[] = [];
  private writes: Promise<unknown> = Promise.resolve();

  constructor(raw: unknown, private readonly persist: (state: TemplateLibraryState) => Promise<void>) {
    const data = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
    this.readOnly = raw !== undefined && (data?.version !== 1 || !Array.isArray(data.templates));
    if (this.readOnly || !Array.isArray(data?.templates)) return;
    const used = new Set([defaultTemplate.id]);
    for (const entry of data.templates as unknown[]) {
      const template = parseBranchTemplate(entry);
      if (!template || template.builtin || used.has(template.id)) this.unsupported.push(entry);
      else {
        this.custom.set(template.id, template);
        used.add(template.id);
      }
    }
  }

  list(): BranchTemplate[] { return deepClone([defaultTemplate, ...this.custom.values()]); }

  async save(template: BranchTemplate): Promise<void> {
    if (template.id === defaultTemplate.id || template.builtin) throw new Error("Built-in templates cannot be edited.");
    const parsed = parseBranchTemplate(template);
    if (!parsed) throw new Error("Invalid branch template.");
    await this.change(next => { next.set(parsed.id, parsed); });
  }

  async rename(id: string, name: string): Promise<void> {
    if (id === defaultTemplate.id) throw new Error("Built-in templates cannot be edited.");
    await this.change(next => {
      const current = next.get(id);
      if (!current) throw new Error("That branch template no longer exists.");
      const title = name.trim();
      if (!title) throw new Error("Enter a template name.");
      next.set(id, { ...current, name: title });
    });
  }

  async duplicate(id: string, name?: string): Promise<BranchTemplate> {
    return this.change(next => {
      const source = id === defaultTemplate.id ? defaultTemplate : next.get(id);
      if (!source) throw new Error("That branch template no longer exists.");
      const template = parseBranchTemplate({ ...source, builtin: undefined, id: generateBlockId(), name: name ?? source.name + " copy" });
      if (!template || next.has(template.id)) throw new Error("Could not create a template copy.");
      next.set(template.id, template);
      return deepClone(template);
    });
  }

  async remove(id: string): Promise<void> {
    if (id === defaultTemplate.id) throw new Error("Built-in templates cannot be deleted.");
    await this.change(next => {
      if (!next.delete(id)) throw new Error("That branch template no longer exists.");
    }, id);
  }

  private change<T>(update: (next: Map<string, BranchTemplate>) => T, removedId?: string): Promise<T> {
    const job = this.writes.then(async () => {
      if (this.readOnly) throw new Error("This template library version is not supported. It was left unchanged.");
      const next = new Map(this.custom);
      const result = update(next);
      const unsupported = removedId
        ? this.unsupported.filter(entry => parseBranchTemplate(entry)?.id !== removedId)
        : this.unsupported;
      await this.persist({ version: 1, templates: deepClone([...next.values(), ...unsupported]) });
      this.custom = next;
      this.unsupported = unsupported;
      return result;
    });
    this.writes = job.catch(() => undefined);
    return job;
  }
}
