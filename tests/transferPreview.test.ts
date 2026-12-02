import { expect, it } from "vitest";
import { prepareTransferPreview } from "../src/storage/transferPreview";
import { buildBranchDocument } from "../src/storage/document";
import { linearizeTree } from "../src/storage/serializer";
import { loadImportedBranchDocument } from "../src/storage/reconcile";
import { fixtureOutput, fixtureTree } from "./helpers/arborFixtures";

it("keeps inbound link writes separate from an unapproved move, including links inside the source", () => {
  const tree = fixtureTree();
  const old = "[leaf](obsidian://arbor?file=Source.md&block=leaf)";
  tree.blocks[2].content = old;
  const render = (tree: ReturnType<typeof fixtureTree>) => buildBranchDocument("", linearizeTree(tree).body, tree, fixtureOutput());
  const source = { path: "Source.md", text: render(tree), cache: null };
  const neighborTree = fixtureTree();
  neighborTree.blocks[1].content = old;
  const others = [{ path: "Other.md", text: render(neighborTree), cache: null }];
  const result = prepareTransferPreview({ source, metadata: tree, outputState: fixtureOutput(), others,
    options: { rootId: "first", destinationPath: "Branches/New note.md", operation: "move", format: "arbor" },
    resolve: () => null, createId: (() => { let n = 0; return () => `new-${++n}`; })() });
  const card = (text: string, id: string) => loadImportedBranchDocument(text).metadata.blocks.find(block => block.id === id)?.content;
  expect(result.links.map(link => link.path)).toEqual(["Source.md", "Other.md"]);
  expect(card(result.sourceAfter, "second")).toBe(old);
  expect(card(result.sourceAfterWithLinks, "second")).toContain("Branches%2FNew+note.md&block=leaf");
  expect(card(result.externalLinks[0].after, "first")).toContain("Branches%2FNew+note.md&block=leaf");
  expect(loadImportedBranchDocument(result.externalLinks[0].after).origin).toBe("metadata");
});

it.each([false, true])("handles a relative link with inline code in its label (stale cache: %s)", stale => {
  const tree = fixtureTree();
  const token = "[open `photo`](./pixel.png)";
  tree.blocks.find(block => block.id === "first")!.content = token + "\n\n`[example](./sample.png)`";
  const outputState = fixtureOutput();
  const text = buildBranchDocument("", linearizeTree(tree).body, tree, outputState);
  const offset = text.indexOf(token) + (stale ? 1 : 0);
  const exampleOffset = text.indexOf("[example]");
  const entry = (original: string, link: string, start: number) => ({
    original, link, position: { start: { offset: start, line: 0, col: 0 }, end: { offset: start + original.length, line: 0, col: 0 } }
  });
  let id = 0;
  const result = prepareTransferPreview({
    source: { path: "Old/Tree.md", text, cache: { links: [
      entry(token, "./pixel.png", offset), entry("[example](./sample.png)", "./sample.png", exampleOffset)
    ] } },
    metadata: tree, outputState, others: [],
    options: { rootId: "first", destinationPath: "New/Branch.md", operation: "move", format: "arbor" },
    resolve: () => ({ path: "Old/pixel.png" }), createId: () => `test-${++id}`
  });
  const content = loadImportedBranchDocument(result.destinationText).metadata.blocks[0].content;
  expect(content).toBe((stale ? token : "[open `photo`](../Old/pixel.png)") + "\n\n`[example](./sample.png)`");
  expect(result.warnings).toHaveLength(stale ? 1 : 0);
});
