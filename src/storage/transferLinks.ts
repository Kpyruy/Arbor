import { buildArborBlockHref, buildArborBlockLink } from "../blockLinks";
import { maskCodeExamples } from "./codeExamples";

export interface TransferLinkTarget {
  path: string;
  anchor?: string;
  // Host-verified owning card for native subpaths in the source note.
  blockId?: string;
}
export interface TransferReference { start: number; end: number; before: string; target: TransferLinkTarget | null }
export interface LinkReplacement { start: number; end: number; before: string; after: string }

export function applyLinkReplacements(text: string, edits: readonly LinkReplacement[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  for (let i = 0; i < sorted.length; i++) {
    const edit = sorted[i];
    if (!validRange(text, edit) || (i > 0 && sorted[i - 1].end > edit.start)) throw new Error("Link source changed or ranges overlap");
  }
  for (const edit of sorted.reverse()) text = text.slice(0, edit.start) + edit.after + text.slice(edit.end);
  return text;
}

function validRange(text: string, edit: TransferReference | LinkReplacement): boolean {
  return Number.isInteger(edit.start) && Number.isInteger(edit.end) && edit.start >= 0 && edit.end > edit.start && edit.end <= text.length
    && text.slice(edit.start, edit.end) === edit.before;
}

export function escapedAt(text: string, offset: number): boolean {
  let backslashes = 0;
  while (offset > 0 && text[--offset] === "\\") backslashes++;
  return backslashes % 2 === 1;
}

export function relativeMarkdownPath(targetPath: string, fromFilePath: string): string {
  const source = fromFilePath.split("/").slice(0, -1);
  const target = targetPath.split("/");
  while (source.length && source[0] === target[0]) { source.shift(); target.shift(); }
  return [...source.map(() => ".."), ...target].map(part => encodeURIComponent(part).replace(/\(/g, "%28").replace(/\)/g, "%29")).join("/");
}

interface MarkdownToken { prefix: string; href: string; suffix: string }
export function maskTransferExamples(text: string): string {
  return maskCodeExamples(text).replace(/<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?(?:%%|$)/g, part => part.replace(/[^\r\n]/g, " "));
}

export function markdownToken(token: string, visible = token): MarkdownToken | null {
  // Inline code is valid in a link label, but not around its delimiters or destination.
  const open = visible.match(/^!?\[(?:\\.|[^\]\\\r\n])*\]\([ \t]*/)?.[0];
  if (!open || !token.endsWith(")")) return null;
  const labelEnd = open.lastIndexOf("](");
  if (visible.slice(labelEnd) !== token.slice(labelEnd)) return null;
  let end = open.length;
  const angled = token[end] === "<";
  const start = end + (angled ? 1 : 0);
  end = start;
  let depth = 0;
  for (; end < token.length; end++) {
    const ch = token[end];
    if (ch === "\\") { end++; continue; }
    if (angled ? ch === ">" : (depth === 0 && /[\s)]/.test(ch))) break;
    if (!angled && ch === "(") depth++;
    if (!angled && ch === ")") depth--;
  }
  if (depth !== 0 || (angled && token[end] !== ">")) return null;
  const tail = token.slice(end + (angled ? 1 : 0), -1);
  if (!/^(?:[ \t]+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\)))?[ \t]*$/.test(tail)) return null;
  return { prefix: token.slice(0, start), href: token.slice(start, end), suffix: token.slice(end) };
}

function arborUri(href: string): URL | null {
  if (!href.startsWith("obsidian://arbor?")) return null;
  try {
    const url = new URL(href.replace(/&(?:amp|#0*38|#x0*26);/gi, "&").replace(/\\&/g, "&"));
    return url.protocol === "obsidian:" && url.hostname === "arbor" ? url : null;
  } catch { return null; }
}

function validTarget(target: TransferLinkTarget): boolean {
  return !!target.path && !/[\r\n\0?#|[\]\\]/.test(target.path) && !target.path.startsWith("/")
    && !target.path.split("/").some(part => part === "." || part === ".." || !part)
    && (target.anchor === undefined || /^#[^\r\n|[\]]*$/.test(target.anchor));
}

export function discoverArborTransferReferences(text: string): TransferReference[] {
  const masked = maskTransferExamples(text);
  const candidates: TransferReference[] = [];
  // Only this plugin-owned URI form is discoverable without host resolution.
  const uriLinks = /!?\[(?:\\.|[^\]\\\r\n])*\]\([ \t]*(?:<)?obsidian:\/\/arbor\?[^\s<>)]*(?:>)?(?:[ \t]+"(?:\\.|[^"\\])*")?[ \t]*\)/g;
  for (const match of masked.matchAll(uriLinks)) {
    const start = match.index;
    if (escapedAt(text, start)) continue;
    const before = text.slice(start, start + match[0].length);
    if (candidates.some(ref => ref.start === start && ref.end === start + before.length)) continue;
    const parsed = markdownToken(before, match[0]);
    const uri = parsed && arborUri(parsed.href);
    if (!uri || uri.searchParams.has("vault") || uri.hash) continue;
    const path = uri?.searchParams.get("file");
    const blockId = uri?.searchParams.get("block");
    const unambiguous = uri.searchParams.getAll("file").length === 1 && uri.searchParams.getAll("block").length === 1;
    candidates.push({ start, end: start + before.length, before, target: path && blockId && unambiguous ? { path, blockId } : null });
  }
  return candidates;
}

export function rewriteTransferLinks(
  text: string, references: readonly TransferReference[], destinationPath: string,
  mapTarget: (target: TransferLinkTarget) => TransferLinkTarget,
): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const masked = maskTransferExamples(text);
  const candidates = [...references];
  for (const ref of discoverArborTransferReferences(text)) {
    if (!candidates.some(candidate => candidate.start === ref.start && candidate.end === ref.end)) candidates.push(ref);
  }
  const edits: LinkReplacement[] = [];
  for (const ref of candidates) {
    const warn = (reason: string): void => { warnings.push(`Link at ${ref.start}: ${reason}`); };
    if (!validRange(text, ref)) { warn("stale or invalid source range"); continue; }
    if (escapedAt(text, ref.start)) { warn("escaped link syntax"); continue; }
    const visible = masked.slice(ref.start, ref.end);
    if (visible[0] !== ref.before[0]) continue;
    if (candidates.some(other => other !== ref && other.start < ref.end && other.end > ref.start)) { warn("overlapping or ambiguous references"); continue; }
    const wiki = visible === ref.before ? ref.before.match(/^(!?\[\[)([^\r\n[\]]*?)(\]\])$/) : null;
    const parsed = wiki ? null : markdownToken(ref.before, visible);
    const uri = parsed && arborUri(parsed.href);
    if (uri?.searchParams.has("vault") || uri?.hash) continue;
    if (uri && (uri.searchParams.getAll("file").length !== 1 || uri.searchParams.getAll("block").length !== 1)) {
      warn("ambiguous Arbor URI"); continue;
    }
    if (!ref.target) { warn("unresolved target"); continue; }
    if (!validTarget(ref.target)) { warn("unsupported target"); continue; }
    if (!wiki && !parsed) { warn("unsupported link syntax"); continue; }
    const target = mapTarget({ ...ref.target });
    if (!validTarget(target)) { warn("unsupported mapped target"); continue; }
    const anchor = target.anchor ?? "";
    let after: string;
    if (wiki) {
      const alias = wiki[2].indexOf("|");
      if (target.blockId && !anchor) {
        if (wiki[1].startsWith("!")) { warn("an Arbor card link cannot replace an embed"); continue; }
        after = buildArborBlockLink(target.path, target.blockId, alias < 0 ? wiki[2] : wiki[2].slice(alias + 1));
      } else {
        after = wiki[1] + target.path + anchor + (alias < 0 ? "" : wiki[2].slice(alias)) + wiki[3];
      }
    } else if (parsed) {
      let href: string;
      if (uri && target.blockId) {
        if (uri.searchParams.get("file") === target.path && uri.searchParams.get("block") === target.blockId) continue;
        uri.searchParams.set("file", target.path);
        uri.searchParams.set("block", target.blockId);
        href = uri.toString();
      } else if (target.blockId && !anchor) {
        if (parsed.prefix.startsWith("!")) { warn("an Arbor card link cannot replace an embed"); continue; }
        href = buildArborBlockHref(target.path, target.blockId);
      } else {
        if (!uri && /^[a-z][a-z\d+.-]*:/i.test(parsed.href)) { warn("unsupported URI"); continue; }
        const query = uri ? "" : parsed.href.split("#")[0].match(/\?.*$/)?.[0] ?? "";
        const oldFragment = uri ? undefined : parsed.href.match(/#.*$/)?.[0];
        const fragment = anchor && target.anchor === ref.target.anchor && oldFragment !== undefined ? oldFragment
          : encodeURI(anchor).replace(/%5E/gi, "^").replace(/\(/g, "%28").replace(/\)/g, "%29");
        href = (target.path === destinationPath && anchor ? "" : relativeMarkdownPath(target.path, destinationPath)) + query + fragment;
      }
      after = parsed.prefix + href + parsed.suffix;
    } else continue;
    edits.push({ ...ref, after });
  }
  return { text: applyLinkReplacements(text, edits), warnings };
}
