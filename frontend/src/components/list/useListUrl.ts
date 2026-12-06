import { useCallback, useMemo } from "react";
import { useLocation, useNavigate } from "react-router";
import { formatSort, parseSort, type SortState } from "./sort";

/** History state of an entry the list pushed to open its panel: Back, or closing the panel, returns to the list. */
interface PeekState {
  peekFrom?: string;
}

export interface ListUrl {
  sort: SortState;
  /** Sorts by a column; the column already sorted by flips its direction. */
  setSort: (by: string) => void;
  /** A page's own parameter, such as `show` or `group`. */
  get: (name: string) => string | null;
  /** Sets or (with null) removes a parameter, in place: filters do not fill the history. */
  set: (name: string, value: string | null) => void;
  /** The id in `?peek=`, whose side panel is open. */
  peek: string | null;
  /** This list's address with the panel of `id` open, keeping the sort and filters. */
  peekHref: (id: string) => string;
  /**
   * Opens the panel of `id`. From a closed panel it adds a history entry, so Back closes it; moving between rows
   * (`replace`) does not.
   */
  openPeek: (id: string, options?: { replace?: boolean }) => void;
  /** Closes the panel: back to the entry before it when the list opened it, else the same address without `peek`. */
  closePeek: () => void;
}

const PEEK = "peek";
const SORT = "sort";

/**
 * A list's state in its address: `sort` (`name`, or `-name` descending; left out at the list's default), the page's
 * own filters, and `peek`.
 */
export function useListUrl(defaultSort: SortState): ListUrl {
  const location = useLocation();
  const navigate = useNavigate();
  const params = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const state = (location.state ?? null) as PeekState | null;

  const go = useCallback(
    (next: URLSearchParams, replace: boolean, nextState: PeekState | null) => {
      const search = next.toString();
      navigate({ pathname: location.pathname, search: search ? `?${search}` : "", hash: location.hash }, { replace, state: nextState });
    },
    [navigate, location.pathname, location.hash],
  );

  const sort = parseSort(params.get(SORT), defaultSort);

  const setSort = useCallback(
    (by: string) => {
      const next = new URLSearchParams(params);
      const current = parseSort(params.get(SORT), defaultSort);
      const chosen = { by, desc: current.by === by ? !current.desc : false };
      if (chosen.by === defaultSort.by && chosen.desc === defaultSort.desc) next.delete(SORT);
      else next.set(SORT, formatSort(chosen));
      // The panel's entry no longer matches the one before it, so closing it later stays here.
      go(next, true, null);
    },
    [params, defaultSort, go],
  );

  const set = useCallback(
    (name: string, value: string | null) => {
      const next = new URLSearchParams(params);
      if (value === null) next.delete(name);
      else next.set(name, value);
      go(next, true, null);
    },
    [params, go],
  );

  const peekHref = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params);
      next.set(PEEK, id);
      return `${location.pathname}?${next.toString()}`;
    },
    [params, location.pathname],
  );

  const peek = params.get(PEEK);

  const openPeek = useCallback(
    (id: string, options: { replace?: boolean } = {}) => {
      const next = new URLSearchParams(params);
      next.set(PEEK, id);
      const replace = options.replace ?? peek !== null;
      // An entry this list pushed is marked, so closing can step back to the list instead of adding another entry.
      go(next, replace, replace ? state : { peekFrom: location.pathname });
    },
    [params, peek, go, state, location.pathname],
  );

  const closePeek = useCallback(() => {
    if (state?.peekFrom === location.pathname) {
      navigate(-1);
      return;
    }
    const next = new URLSearchParams(params);
    next.delete(PEEK);
    go(next, true, null);
  }, [state, location.pathname, navigate, params, go]);

  return { sort, setSort, get: (name) => params.get(name), set, peek, peekHref, openPeek, closePeek };
}
