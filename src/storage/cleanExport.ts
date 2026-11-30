import { updateBlockContent } from "../model/tree";
import { projectOutput } from "../outputProjection";
import { ArborOutputProjection, ArborOutputState, BranchBlockId, BranchTreeMetadata } from "../types";
import { normalizeMetadata } from "./serializer";

export type CleanExportLayout = "flat" | "nested";

export interface CleanExportOptions {
  frontmatter: "keep" | "omit";
  excluded: "omit" | "comment";
  layout?: CleanExportLayout;
}

export interface PendingCleanExportEdit {
  blockId: BranchBlockId;
  content: string;
}

function commentBlock(content: string): string {
  return `<!--\n${content.replace(/--/g, "&#45;&#45;")}\n-->`;
}

function buildNestedOutline(projection: ArborOutputProjection, excluded: CleanExportOptions["excluded"]): string {
  const childDepths = new Map<BranchBlockId, number>();
  const parts: string[] = [];
  let continuationIndent = "";
  for (const { block, resolution } of projection.entries) {
    const depth = block.parentId === null ? 0 : (childDepths.get(block.parentId) ?? 0);
    childDepths.set(block.id, depth + Number(resolution.included));
    if (!resolution.included) {
      if (excluded === "comment") {
        // Keep comments between cards without breaking the Markdown list.
        parts.push(commentBlock(block.content).replace(/^(?=[^\r\n])/gm, continuationIndent));
      }
      continue;
    }

    const indent = "  ".repeat(depth);
    continuationIndent = indent + "  ";
    const content = block.content.replace(/^(?:[ \t]*\r?\n)+/, "").replace(/(?:\r?\n[ \t]*)+$/, "");
    // Keep 1–3 leading spaces from changing the Markdown list marker's indent.
    const marker = /^ {1,3}\S/.test(content) ? "- <!-- -->\n" + continuationIndent : "- ";
    parts.push(indent + marker + content.replace(/\n(?=[^\r\n])/g, "\n" + continuationIndent));
  }
  const { prefix } = projection;
  const separator = !prefix || parts.length === 0 || /(?:^|\n)[ \t]*\r?\n$/.test(prefix)
    ? "" : prefix.endsWith("\n") ? "\n" : "\n\n";
  return prefix + separator + parts.join("\n\n");
}

function buildFlatBody(projection: ArborOutputProjection, excluded: CleanExportOptions["excluded"]): string {
  const blocks = projection.entries.map((entry, index) => {
    if (entry.resolution.included) {
      return entry.block.content + entry.block.after;
    }
    if (excluded === "omit") {
      return "";
    }
    const after = entry.block.after || (index < projection.entries.length - 1 ? "\n" : "");
    return commentBlock(entry.block.content) + after;
  }).join("");
  return projection.prefix + blocks;
}

export function buildCleanExportDocument(
  frontmatter: string,
  metadata: BranchTreeMetadata,
  outputState: ArborOutputState,
  options: CleanExportOptions,
  pendingEdit?: PendingCleanExportEdit
): string {
  const exportMetadata = pendingEdit
    ? normalizeMetadata(updateBlockContent(metadata, pendingEdit.blockId, pendingEdit.content))
    : metadata;
  const projection = projectOutput(exportMetadata, outputState);
  const body = (options.layout === "nested"
    ? buildNestedOutline(projection, options.excluded)
    : buildFlatBody(projection, options.excluded)).trimEnd();
  return options.frontmatter === "keep" ? frontmatter + body : body;
}
