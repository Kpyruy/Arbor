import { expect, it } from "vitest";
import { measureBranchRow, planBranchRows } from "../src/view/branch/branchAxisGeometry";

it("centres a single-card chain inside otherwise unused pane width", () => {
  const singleton = { before: 150, after: 150 };
  expect(planBranchRows([singleton, singleton], 900, 16)).toEqual({ width: 900, starts: [300, 300] });
});

it("aligns row pivots without clipping a wide off-centre sibling row", () => {
  const rows = [{ before: 150, after: 150 }, { before: 150, after: 782 }, { before: 466, after: 150 }];
  const result = planBranchRows(rows, 500, 16);
  expect(result).toEqual({ width: 1596, starts: [648, 648, 332] });
  expect(rows.map((row, i) => row.before + result.starts[i])).toEqual([798, 798, 798]);
});

it("measures from the inline start in both LTR and RTL", () => {
  const row = { left: 10, right: 650 };
  const card = { left: 350, right: 650 };
  expect(measureBranchRow(row, card, 1)).toEqual({ before: 490, after: 150 });
  expect(measureBranchRow(row, card, -1)).toEqual({ before: 150, after: 490 });
});
