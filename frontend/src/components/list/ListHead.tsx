import type { ReactNode } from "react";
import { useDocumentTitle } from "../useDocumentTitle";
import { KindTile, type Kind } from "../KindTile";

/** A list page's head: the kind's tile, the title, the count of everything (never of what a filter shows), actions. */
export function ListHead({ kind, title, count, actions }: { kind: Kind; title: string; count?: number | null; actions?: ReactNode }) {
  useDocumentTitle(title);
  return (
    <header className="list-head">
      <KindTile kind={kind} size="l" />
      <h1>{title}</h1>
      {count !== null && count !== undefined ? <span className="list-head__n">{count}</span> : null}
      {actions ? <div className="list-head__actions">{actions}</div> : null}
    </header>
  );
}

/** The row under the head: FilterChips first, then a page's own selects; `end` goes to the right. */
export function Filters({ children, end, label = "Filters" }: { children: ReactNode; end?: ReactNode; label?: string }) {
  return (
    <div className="filters" role="group" aria-label={label}>
      {children}
      {end ? <div className="filters__end">{end}</div> : null}
    </div>
  );
}

/** A filter that is on or off, with its count: All 16, Needs attention 3. */
export function FilterChip({ pressed, count, onClick, children }: { pressed: boolean; count?: number; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="fchip" aria-pressed={pressed} onClick={onClick}>
      {children}
      {count !== undefined ? <span className="fchip__n">{count}</span> : null}
    </button>
  );
}

/** A choice among a few, as a chip: Not grouped, By domain, By machine. */
export function FilterSelect<V extends string>({
  label,
  value,
  options,
  onChange,
  idle,
}: {
  label: string;
  value: V;
  options: readonly (readonly [V, string])[];
  onChange: (value: V) => void;
  /** The value that means "no choice made"; the chip is quiet then. */
  idle?: V;
}) {
  return (
    <select className="fchip fchip--select" aria-label={label} value={value} data-on={value !== idle || undefined} onChange={(e) => onChange(e.target.value as V)}>
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );
}
