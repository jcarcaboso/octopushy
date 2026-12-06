import { useId, type ReactNode } from "react";
import { statusStyle } from "../status";
import { StateMark } from "../StateMark";

interface SectionProps {
  title: string;
  /** A count beside the title. */
  count?: number | null;
  /** At the right of the head: a link such as "Vault", or a figure. */
  end?: ReactNode;
  /** Only in Advanced. The caller decides; this marks it for styling and tests. */
  advanced?: boolean;
  children: ReactNode;
}

/** One section of a panel or a full page: a small head, then its rows. */
export function DetailSection({ title, count, end, advanced, children }: SectionProps) {
  const id = useId();
  return (
    <section className="psec" aria-labelledby={id} data-advanced={advanced || undefined}>
      <div className="psec__head">
        <h3 id={id}>{title}</h3>
        {count !== null && count !== undefined ? <span className="n">{count}</span> : null}
        {end ? <span className="psec__end">{end}</span> : null}
      </div>
      {children}
    </section>
  );
}

interface WhyProps {
  /** A status from components/status.ts: its tone colours the block, its icon and word open it. */
  status: string;
  /** Another word than the status's own. */
  word?: string;
  /** At the right of the top line: the run and when. */
  meta?: ReactNode;
  /** The cause, in a sentence, large. */
  say?: ReactNode;
  /** The way out: Open run, Deploy again. */
  actions?: ReactNode;
  /** The last lines of the failed step's log, under the block. */
  log?: ReactNode;
}

/**
 * Why a thing is not fine, first in its panel and page: a block in the state's colour with the cause and the next
 * step, and the log's tail under it. Waiting uses the yellow block.
 */
export function WhyBlock({ status, word, meta, say, actions, log }: WhyProps) {
  const tone = statusStyle(status).state;
  return (
    <section className="why" aria-label={word ?? statusStyle(status).word}>
      <div className={`why__block${log ? " why__block--log" : ""}`} data-tone={tone}>
        <div className="why__top">
          <StateMark status={status} label={word} />
          {meta ? <span className="why__meta">{meta}</span> : null}
        </div>
        {say ? <div className={typeof say === "string" && say.length > 90 ? "why__say why__say--long" : "why__say"}>{say}</div> : null}
        {actions ? <div className="why__actions">{actions}</div> : null}
      </div>
      {log ? <pre className="why__log">{log}</pre> : null}
    </section>
  );
}

/** A quieter note in the same place, for a state that needs no decision: planning, applying, node offline. */
export function WhyNote({ status, word, children, actions }: { status: string; word?: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <section className="why why--note" aria-label={word ?? statusStyle(status).word}>
      <div className="why__note" data-tone={statusStyle(status).state}>
        <StateMark status={status} label={word} />
        {children ? <div className="why__notesay">{children}</div> : null}
        {actions ? <div className="why__actions">{actions}</div> : null}
      </div>
    </section>
  );
}
