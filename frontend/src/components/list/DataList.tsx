import { ArrowDown, ArrowUp } from "lucide-react";
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useRef, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useViewPrefs, type ViewToggle } from "../../lib/viewPrefs";
import { EmptyState } from "../States";
import { overlayOpen } from "../topbar/popoverState";
import { PanelContext } from "../panel/context";
import { sortRows, type SortValue } from "./sort";
import type { ListUrl } from "./useListUrl";

export interface Column<T> {
  /** Also the value of `?sort=`. */
  id: string;
  /** The head's text. Empty for a column of controls, which then needs `name`. */
  label: string;
  /** The accessible name of a column without a label, such as "Actions". */
  name?: string;
  /** Its CSS grid track: "minmax(180px, 1.6fr)", "120px". */
  width: string;
  cell: (row: T) => ReactNode;
  /** Makes the head a sort button. Return an array to break ties: `[rank, name]`. */
  sort?: (row: T) => SortValue;
  /** Shown only in Advanced, or only while a view toggle is on. Left out: always. */
  when?: "advanced" | ViewToggle;
  /** Kept while the side panel narrows the list. The first column always is. */
  key?: boolean;
  /** At phone width (under 720px): kept as a column, folded under the first column's content, or dropped. Default "hide". */
  phone?: "keep" | "fold" | "hide";
  /** Dropped on a middling width (720 to 1279px), where a long Advanced row would not fit. */
  wideOnly?: boolean;
  /** Right-aligned, for controls and figures. */
  end?: boolean;
}

interface RowInfo {
  id: string;
  href: string;
  current: boolean;
  open: () => void;
}

const RowContext = createContext<RowInfo | null>(null);

/**
 * The row's name as a link to its side panel (`?peek=<id>`). Put it in the first column's cell: it is what Tab, `j`,
 * `k` and Escape move focus to, and a middle click opens the panel in a new tab.
 */
export function RowLink({ children, className = "row__title" }: { children: ReactNode; className?: string }) {
  const row = useContext(RowContext);
  if (!row) return <span className={className}>{children}</span>;
  return (
    <Link
      to={row.href}
      className={`${className} dl__link`}
      data-row-link={row.id}
      aria-current={row.current || undefined}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        row.open();
      }}
    >
      {children}
    </Link>
  );
}

interface Group<T> {
  key: string;
  rows: T[];
}

export interface DataListProps<T> {
  /** The table's accessible name, such as "Services". */
  label: string;
  /** The rows to show, filtered; the list sorts them. */
  rows: readonly T[];
  columns: readonly Column<T>[];
  /** The row's id in `?peek=`. */
  rowId: (row: T) => string;
  /** From useListUrl: the sort, the panel and the page's own parameters. */
  list: ListUrl;
  /** Puts rows under a heading each. Groups follow `groupOrder`, else their names; rows keep the sort within. */
  groupBy?: (row: T) => string;
  groupOrder?: (a: string, b: string) => number;
  /** What an empty list says. */
  empty?: ReactNode;
  /** The row's side panel: a <SidePanel>. Without it, rows open nothing. */
  panel?: (row: T) => ReactNode;
  /** The row of `?peek=` when it is not among `rows`, for example filtered out. */
  lookup?: (id: string) => T | undefined;
  /** The row's full page: the panel's open control and the `o` key. */
  pageHref?: (row: T) => string | null;
  /** Under the table, such as "3 more without a link". */
  footer?: ReactNode;
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);

/** Leaves the controls in a row (links, buttons, menus, fields) to themselves; the rest of the row opens its panel. */
const insideControl = (target: EventTarget | null, row: HTMLElement) => {
  const hit = target instanceof Element ? target.closest("a, button, input, select, textarea, label, [role='menu']") : null;
  return hit !== null && hit !== row && row.contains(hit);
};

/**
 * A flat list: sortable heads, rows, optional groups, and the side panel of the row in `?peek=`. `j` and `k` move
 * through the rows in the order shown and the panel follows, Escape closes the panel and returns focus to its row,
 * `o` opens the row's full page. While the panel is open only the first column and those marked `key` show.
 */
export function DataList<T>({ label, rows, columns, rowId, list, groupBy, groupOrder, empty, panel, lookup, pageHref, footer }: DataListProps<T>) {
  const prefs = useViewPrefs();
  const navigate = useNavigate();
  const focusPanel = useRef(false);
  const focusRow = useRef<string | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);

  const peekRow = list.peek !== null && panel ? (rows.find((r) => rowId(r) === list.peek) ?? lookup?.(list.peek)) : undefined;
  const open = peekRow !== undefined;

  const wanted = columns.filter((c) => !c.when || (c.when === "advanced" ? prefs.advanced : prefs.show(c.when)));
  const shown = open ? wanted.filter((c, i) => i === 0 || c.key) : wanted;
  const folded = shown.filter((c, i) => i > 0 && c.phone === "fold");
  const style = {
    "--cols": shown.map((c) => c.width).join(" "),
    "--cols-mid": shown.filter((c) => !c.wideOnly).map((c) => c.width).join(" "),
    "--cols-phone": shown.filter((c, i) => i === 0 || c.phone === "keep").map((c) => c.width).join(" "),
  } as CSSProperties;

  const sortColumn = columns.find((c) => c.id === list.sort.by && c.sort);
  const sorted = sortColumn?.sort ? sortRows(rows, sortColumn.sort, list.sort.desc) : [...rows];
  let groups: Group<T>[] = [{ key: "", rows: sorted }];
  if (groupBy) {
    const byKey = new Map<string, T[]>();
    for (const row of sorted) {
      const key = groupBy(row);
      byKey.set(key, [...(byKey.get(key) ?? []), row]);
    }
    groups = [...byKey.entries()].map(([key, part]) => ({ key, rows: part })).sort((a, b) => (groupOrder ?? ((x, y) => x.localeCompare(y)))(a.key, b.key));
  }
  const order = groups.flatMap((g) => g.rows.map(rowId));

  const openRow = (id: string, focus = true) => {
    if (!panel) return;
    focusPanel.current = focus;
    list.openPeek(id);
  };

  // The page leaves room for the panel beside the list (panel.css reads this attribute).
  useEffect(() => {
    if (!open) return;
    document.documentElement.setAttribute("data-peek", "");
    return () => document.documentElement.removeAttribute("data-peek");
  }, [open]);

  useLayoutEffect(() => {
    const id = focusRow.current;
    if (id === null) return;
    focusRow.current = null;
    const link = tableRef.current?.querySelector<HTMLElement>(`[data-row-link="${CSS.escape(id)}"]`);
    link?.focus();
    link?.scrollIntoView?.({ block: "nearest" });
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
      if (overlayOpen()) return;
      const active = document.activeElement;
      const onRow = active instanceof HTMLElement && active.dataset.rowLink !== undefined ? active.dataset.rowLink : null;
      if (event.key === "Escape" && list.peek !== null && open) {
        event.preventDefault();
        focusRow.current = list.peek;
        list.closePeek();
        return;
      }
      const page = peekRow !== undefined && pageHref ? pageHref(peekRow) : null;
      if (event.key === "o" && page) {
        event.preventDefault();
        navigate(page);
        return;
      }
      if (event.key !== "j" && event.key !== "k") return;
      if (order.length === 0) return;
      event.preventDefault();
      const from = open ? list.peek : onRow;
      const at = from === null ? -1 : order.indexOf(from);
      const step = event.key === "j" ? 1 : -1;
      const next = order[at < 0 ? (step > 0 ? 0 : order.length - 1) : Math.max(0, Math.min(order.length - 1, at + step))];
      // Focus follows on the list; in the panel it stays where it is.
      if (!open || onRow !== null) focusRow.current = next;
      if (open) list.openPeek(next, { replace: true });
      else {
        const link = tableRef.current?.querySelector<HTMLElement>(`[data-row-link="${CSS.escape(next)}"]`);
        link?.focus();
        link?.scrollIntoView?.({ block: "nearest" });
        focusRow.current = null;
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const head = (
    <div className="dl__head" role="row">
      {shown.map((c, i) => {
        const sorting = list.sort.by === c.id && Boolean(c.sort);
        const Arrow = list.sort.desc ? ArrowUp : ArrowDown;
        return (
          <div
            key={c.id}
            role="columnheader"
            className={`dl__h${c.end ? " dl__h--end" : ""}`}
            data-phone={i === 0 ? "keep" : (c.phone ?? "hide")}
            data-wide={c.wideOnly || undefined}
            aria-sort={c.sort ? (sorting ? (list.sort.desc ? "descending" : "ascending") : "none") : undefined}
          >
            {c.sort ? (
              <button type="button" onClick={() => list.setSort(c.id)}>
                {c.label}
                {sorting ? <Arrow size={13} aria-hidden="true" /> : null}
              </button>
            ) : c.label ? (
              c.label
            ) : (
              <span className="visually-hidden">{c.name ?? "Actions"}</span>
            )}
          </div>
        );
      })}
    </div>
  );

  const line = (row: T) => {
    const id = rowId(row);
    const current = list.peek === id && open;
    const info: RowInfo = { id, href: list.peekHref(id), current, open: () => (current ? list.closePeek() : openRow(id)) };
    const onClick = (event: MouseEvent<HTMLDivElement>) => {
      if (!panel || insideControl(event.target, event.currentTarget)) return;
      info.open();
    };
    return (
      <RowContext.Provider key={id} value={info}>
        <div className="dl__row" role="row" data-selected={current || undefined} data-clickable={panel ? "" : undefined} onClick={onClick}>
          {shown.map((c, i) => (
            <div
              key={c.id}
              role="cell"
              className={`dl__c dl__c--${c.id}${c.end ? " dl__c--end" : ""}`}
              data-phone={i === 0 ? "keep" : (c.phone ?? "hide")}
              data-wide={c.wideOnly || undefined}
            >
              {c.cell(row)}
              {i === 0 && folded.length > 0 ? (
                <div className="dl__fold">
                  {folded.map((f) => (
                    <span key={f.id} className="dl__fold-item">
                      {f.cell(row)}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </RowContext.Provider>
    );
  };

  return (
    <PanelContext.Provider
      value={{
        close: () => {
          if (list.peek !== null) focusRow.current = list.peek;
          list.closePeek();
        },
        pageHref: peekRow !== undefined && pageHref ? pageHref(peekRow) : null,
        takeFocus: () => {
          const take = focusPanel.current;
          focusPanel.current = false;
          return take;
        },
      }}
    >
      <div className="dl-wrap" data-open={open || undefined}>
        {rows.length === 0 ? (
          <EmptyState compact title={empty ?? "Nothing here"} />
        ) : (
          <div className="dl" role="table" aria-label={label} style={style} ref={tableRef}>
            <div role="rowgroup" className="dl__headgroup">
              {head}
            </div>
            {groups.map((g) =>
              groupBy ? (
                <div role="rowgroup" key={g.key} className="dl__group" aria-label={g.key}>
                  <div role="row" className="dl__grouphead">
                    <div role="cell" className="dl__groupcell">
                      <span className="dl__groupname">{g.key}</span>
                      <span className="n">{g.rows.length}</span>
                    </div>
                  </div>
                  {g.rows.map(line)}
                </div>
              ) : (
                <div role="rowgroup" key="rows">
                  {g.rows.map(line)}
                </div>
              ),
            )}
          </div>
        )}
        {footer}
      </div>
      {/* Keyed by the row: moving to another row starts a new panel, so nothing one row's panel holds (a revealed
          secret, a failed request's message, an open confirmation) is carried to the next. */}
      {peekRow !== undefined && panel ? <Fragment key={list.peek}>{panel(peekRow)}</Fragment> : null}
    </PanelContext.Provider>
  );
}
