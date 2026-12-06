import { ArrowLeft, Maximize2, X } from "lucide-react";
import { useContext, useEffect, useId, useRef, type ReactNode } from "react";
import { Link } from "react-router";
import { PanelContext } from "./context";

interface SidePanelProps {
  /** The thing's name: the panel's heading and the region's name. */
  title: string;
  /** Its tile or logo, size "l". */
  tile: ReactNode;
  /** Its state, a <StateMark>. */
  state?: ReactNode;
  /** One quiet line under the name: where it runs, its address. */
  sub?: ReactNode;
  /** Controls before Open as a page and Close, such as Pin. */
  controls?: ReactNode;
  /** The main actions, as small buttons, with a more menu last. */
  actions?: ReactNode;
  /** The sections, in Deck's order: why it is not fine, what you came for, history; Advanced's at the end. */
  children: ReactNode;
}

/**
 * The detail of a list's row beside the list, about 500px wide; on a phone the whole screen, with a back arrow. Render
 * it from DataList's `panel`: it reads from there how to close and where the row's full page is.
 */
export function SidePanel({ title, tile, state, sub, controls, actions, children }: SidePanelProps) {
  const panel = useContext(PanelContext);
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();

  useEffect(() => {
    if (panel?.takeFocus()) heading.current?.focus({ preventScroll: true });
  });

  return (
    <section className="peek" aria-labelledby={id}>
      <header className="peek__head">
        <button type="button" className="icon-button peek__back" onClick={() => panel?.close()} aria-label="Back to the list">
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        {tile}
        <div className="peek__id">
          <div className="peek__title">
            <h2 id={id} ref={heading} tabIndex={-1}>
              {title}
            </h2>
            {state}
          </div>
          {sub ? <div className="peek__sub">{sub}</div> : null}
        </div>
        <div className="peek__ctl">
          {controls}
          {panel?.pageHref ? (
            <Link to={panel.pageHref} className="icon-button" aria-label="Open as a page" title="Open as a page (O)">
              <Maximize2 size={16} aria-hidden="true" />
            </Link>
          ) : null}
          <button type="button" className="icon-button peek__x" onClick={() => panel?.close()} aria-label="Close" title="Close (Esc)">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      {actions ? <div className="peek__actions">{actions}</div> : null}
      <div className="peek__body">{children}</div>
    </section>
  );
}
