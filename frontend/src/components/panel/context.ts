import { createContext } from "react";

/** What a DataList tells the SidePanel it shows: how to close it, the row's full page, and whether to take focus. */
export interface PanelApi {
  close: () => void;
  pageHref: string | null;
  /** True once after the panel was opened by a click or Enter: it then moves focus to its heading. */
  takeFocus: () => boolean;
}

export const PanelContext = createContext<PanelApi | null>(null);
