import { getOverviewDirectionKeys, normalizeOverviewOrientation } from "./overviewOrientation";
import type { ArborBranchOrientation, ArborLayoutDirection } from "./types";

export interface BranchAxes {
  depth: "x" | "y";
  siblings: "x" | "y";
  depthSign: 1 | -1;
  siblingSign: 1 | -1;
}

export const normalizeBranchOrientation = normalizeOverviewOrientation;

export function resolveBranchOrientation(defaultValue: unknown, override: unknown): ArborBranchOrientation {
  return normalizeBranchOrientation(override) ?? normalizeBranchOrientation(defaultValue) ?? "horizontal";
}

export function getBranchAxes(orientation: ArborBranchOrientation, direction: ArborLayoutDirection): BranchAxes {
  const horizontalSign = direction === "rtl" ? -1 : 1;
  return orientation === "horizontal"
    ? { depth: "x", siblings: "y", depthSign: horizontalSign, siblingSign: 1 }
    : { depth: "y", siblings: "x", depthSign: orientation === "vertical-bottom-up" ? -1 : 1, siblingSign: horizontalSign };
}

export function getBranchDirectionKeys(orientation: ArborBranchOrientation, direction: ArborLayoutDirection) {
  return getOverviewDirectionKeys(direction, orientation);
}
