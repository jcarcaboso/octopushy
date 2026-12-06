import { useId, type ReactNode } from "react";
import { useDocumentTitle } from "../../components/useDocumentTitle";

/**
 * The line under System's tabs: a few words on the left, the tab's actions on the right. The tab row already names the
 * tab, so there is no second title; `title` only names the browser tab.
 */
export function TabHead({ title, lead, actions }: { title: string; lead?: ReactNode; actions?: ReactNode }) {
  useDocumentTitle(title);
  if (!lead && !actions) return null;
  return (
    <div className="sys-bar">
      <div className="sys-bar__lead">{lead}</div>
      {actions ? <div className="sys-bar__actions">{actions}</div> : null}
    </div>
  );
}

/** A section of a System tab: a heading, an optional count and something at its right, then its rows. */
export function SysSection({
  title,
  count,
  end,
  label,
  className,
  children,
}: {
  title: ReactNode;
  count?: number | null;
  end?: ReactNode;
  /** The section's name when `title` is not plain text. */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={className ? `sys-sec ${className}` : "sys-sec"} aria-labelledby={label ? undefined : id} aria-label={label}>
      <div className="sys-sec__head">
        <h2 id={id}>{title}</h2>
        {count !== null && count !== undefined ? <span className="sys-sec__n">{count}</span> : null}
        {end ? <div className="sys-sec__end">{end}</div> : null}
      </div>
      {children}
    </section>
  );
}
