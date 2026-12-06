import type { CSSProperties } from "react";

interface Props {
  used: number;
  total: number;
  /** What a new machine would add: a lighter slice after the fill. */
  add?: number;
  /** A use meter in a kind's hue ("node"); without it, an allocation bar in the quiet text colour. */
  hue?: "node";
  /** Going past the total with `add` is a warning (cores), not a refusal (memory). */
  soft?: boolean;
}

/**
 * Deck's bar: how much of a total is used or given out, with the slice a new machine would add. It is a picture of the
 * figure printed beside it, so it is hidden from screen readers; the figure says it. A use meter at 85% or more turns
 * to the caution colour.
 */
export function Bar({ used, total, add = 0, hue, soft }: Props) {
  const pct = total > 0 ? Math.max(0, Math.min(100, (used / total) * 100)) : 0;
  const over = add > 0 && used + add > total;
  const addPct = total > 0 ? Math.min(100 - pct, (add / total) * 100) : 0;
  const tone = hue && pct >= 85 ? "hot" : hue ? "use" : "alloc";
  return (
    <span className="cbar" data-tone={tone} aria-hidden="true">
      <span className="cbar__fill" style={{ width: `${pct}%` }} />
      {add > 0 ? (
        <span
          className="cbar__add"
          data-over={over ? (soft ? "soft" : "hard") : undefined}
          style={{ left: `${Math.min(pct, 96)}%`, width: `${over ? Math.max(addPct, 4) : addPct}%` } as CSSProperties}
        />
      ) : null}
    </span>
  );
}
