import { expect, it } from "vitest";
import { requireIndexedTemplateLinks } from "../src/storage/transferReferences";

it("refuses a stale cache that omits an active relative image or wiki link", () => {
  for (const token of ["![New](./pixel.png)", "[[./Other]]", "[open `code`](Other.md)"]) {
    expect(() => requireIndexedTemplateLinks(token, [])).toThrow(/index/i);
    expect(() => requireIndexedTemplateLinks(token, [{ start: 0, end: token.length, before: token, target: null }])).not.toThrow();
  }
});

it("leaves code, escaped syntax and ordinary external links untouched", () => {
  const content = "`![[sample]]`\n\n<!-- [[comment]] -->\n\n\\[[escaped]] [External](https://example.com)";
  expect(() => requireIndexedTemplateLinks(content, [])).not.toThrow();
});
