import { Logo } from "../components/Logo";
import type { ReactNode } from "react";

/**
 * Sign-in and setup, as Deck's sign-in page: the logo large on the left, the name and the form on the right; stacked on
 * a phone. Without a title the name is the page's heading (sign-in); with one, the title is (setup, restore).
 */
export function AuthFrame({ title, intro, children }: { title?: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <main className="signin">
      <div className="signin__art">
        <Logo size={340} variant="mark" label="" />
      </div>
      <div className="signin__form">
        <div className={title ? "signin__body signin__body--wide" : "signin__body"}>
          {title ? <p className="signin__word">octopushy</p> : <h1 className="signin__word">octopushy</h1>}
          {title ? <h1 className="signin__title">{title}</h1> : null}
          {intro ? <div className="signin__intro">{intro}</div> : null}
          {children}
        </div>
      </div>
    </main>
  );
}
