interface HorizontalBounds { left: number; right: number }
interface RowExtent { before: number; after: number }

export function measureBranchRow(row: HorizontalBounds, target: HorizontalBounds, sign: 1 | -1): RowExtent {
  const center = (target.left + target.right) / 2;
  const left = Math.max(0, center - row.left);
  const right = Math.max(0, row.right - center);
  return sign === 1 ? { before: left, after: right } : { before: right, after: left };
}

export function planBranchRows(rows: readonly RowExtent[], viewportWidth: number, gutter: number) {
  const half = rows.reduce((width, row) => Math.max(width, row.before + gutter, row.after + gutter), viewportWidth / 2);
  return { width: half * 2, starts: rows.map(row => half - row.before) };
}
