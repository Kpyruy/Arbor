import { expect, it } from "vitest";
import { getBranchAxes, getBranchDirectionKeys, resolveBranchOrientation } from "../src/branchOrientation";

it("maps vertical depth and sibling keys independently, including RTL", () => {
  expect(getBranchDirectionKeys("vertical-top-down", "ltr")).toEqual({
    parent: "ArrowUp", child: "ArrowDown", previous: "ArrowLeft", next: "ArrowRight"
  });
  expect(getBranchDirectionKeys("vertical-bottom-up", "rtl")).toEqual({
    parent: "ArrowDown", child: "ArrowUp", previous: "ArrowRight", next: "ArrowLeft"
  });
  expect(getBranchDirectionKeys("horizontal", "rtl")).toEqual({
    parent: "ArrowRight", child: "ArrowLeft", previous: "ArrowUp", next: "ArrowDown"
  });
  expect(getBranchAxes("vertical-bottom-up", "rtl")).toEqual({ depth: "y", siblings: "x", depthSign: -1, siblingSign: -1 });
});

it("uses the note override, then the global default, then horizontal", () => {
  expect(resolveBranchOrientation("vertical-top-down", "horizontal")).toBe("horizontal");
  expect(resolveBranchOrientation("vertical-top-down", undefined)).toBe("vertical-top-down");
  expect(resolveBranchOrientation("invalid", "invalid")).toBe("horizontal");
});
