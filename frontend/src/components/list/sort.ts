/** What a column sorts by. An array compares item by item, so `[rank, name]` sorts by rank and then name. */
export type SortValue = string | number | null | undefined | readonly (string | number | null | undefined)[];

export interface SortState {
  /** A column's id. */
  by: string;
  desc: boolean;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function compareOne(a: string | number | null | undefined, b: string | number | null | undefined): number {
  const none = (v: unknown) => v === null || v === undefined || v === "";
  if (none(a) || none(b)) return none(a) === none(b) ? 0 : none(a) ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return collator.compare(String(a), String(b));
}

/** Compares two sort values; an empty one goes last. */
export function compareValues(a: SortValue, b: SortValue): number {
  const xs = Array.isArray(a) ? a : [a as string | number | null | undefined];
  const ys = Array.isArray(b) ? b : [b as string | number | null | undefined];
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    const c = compareOne(xs[i], ys[i]);
    if (c !== 0) return c;
  }
  return 0;
}

/** Rows sorted by `value`, rows that tie kept in the order given. Empty values stay last in both directions. */
export function sortRows<T>(rows: readonly T[], value: (row: T) => SortValue, desc = false): T[] {
  return rows
    .map((row, i) => ({ row, i, v: value(row) }))
    .sort((x, y) => {
      const empty = (v: SortValue) => v === null || v === undefined || v === "";
      if (empty(x.v) !== empty(y.v)) return empty(x.v) ? 1 : -1;
      const c = compareValues(x.v, y.v);
      return (desc ? -c : c) || x.i - y.i;
    })
    .map((x) => x.row);
}

/** `name` or `-name` in the URL. */
export function parseSort(text: string | null, fallback: SortState): SortState {
  if (!text) return fallback;
  return text.startsWith("-") ? { by: text.slice(1), desc: true } : { by: text, desc: false };
}

export const formatSort = (sort: SortState) => (sort.desc ? `-${sort.by}` : sort.by);
