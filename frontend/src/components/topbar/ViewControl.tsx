import { Check, ChevronRight, RotateCcw, SlidersHorizontal } from "lucide-react";
import { Link } from "react-router";
import { paths } from "../../lib/paths";
import { radioArrows } from "../radioArrows";
import { themeNames, themes, useViewPrefs, viewToggles, type View } from "../../lib/viewPrefs";
import { Popover } from "./Popover";
import { triggerProps, usePopover } from "./popoverState";

const views: [View, string][] = [
  ["simple", "Simple"],
  ["advanced", "Advanced"],
];

/** Simple or Advanced, for the whole app. Shift A flips it from anywhere but a text field. */
export function ViewSwitch() {
  const { view, setView } = useViewPrefs();
  return (
    <div className="seg seg--s" role="group" aria-label="How much detail" title="Shift A">
      {views.map(([value, label]) => (
        <button key={value} type="button" aria-pressed={view === value} onClick={() => setView(value)}>
          {label}
        </button>
      ))}
    </div>
  );
}

/** The five themes as small squares in their own colours, named; the chosen one has a tick and a ring. */
export function ThemeSwatches() {
  const { theme, setTheme } = useViewPrefs();
  return (
    <div className="tswatches" role="radiogroup" aria-label="Theme" onKeyDown={radioArrows}>
      {themes.map((id) => (
        <button key={id} type="button" className="tswatch" role="radio" aria-checked={id === theme} tabIndex={id === theme ? 0 : -1} onClick={() => setTheme(id)}>
          <span className="tswatch__art" data-theme={id} aria-hidden="true">
            {id === theme ? <Check size={15} strokeWidth={2.5} /> : <i />}
          </span>
          <span className="tswatch__n">{themeNames[id]}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * Simple or Advanced, and beside it the view popover: the four things a view can show on top of itself, the themes and
 * a link to Appearance. On a phone the switch moves into the popover.
 */
export function ViewControl() {
  const { advanced, show, setToggle, customised, resetToggles } = useViewPrefs();
  const pop = usePopover();
  const name = advanced ? "Advanced" : "Simple";
  return (
    <div className="viewctl">
      <div className="viewctl__seg">
        <ViewSwitch />
      </div>
      <button
        type="button"
        className={customised ? "viewctl__more is-on" : "viewctl__more"}
        {...triggerProps(pop)}
        aria-label="View and theme"
        title="View and theme"
      >
        <SlidersHorizontal size={16} aria-hidden="true" />
      </button>
      <Popover pop={pop} label="View and theme" className="pop--view" dim={false}>
        <div className="pop__view">
          <ViewSwitch />
        </div>
        <div className="pop__head pop__head--small">
          <h2>On top of {name}, show</h2>
        </div>
        {viewToggles.map(({ key, label }) => (
          <label key={key} className="menu__switch">
            <span>{label}</span>
            <input className="switch" type="checkbox" role="switch" checked={show(key)} onChange={(e) => setToggle(key, e.target.checked)} />
          </label>
        ))}
        {customised ? (
          <button type="button" className="menu__item" onClick={resetToggles}>
            <RotateCcw size={15} aria-hidden="true" />
            <span>Back to plain {name}</span>
          </button>
        ) : null}
        <div className="menu__sep" />
        <div className="pop__head pop__head--small">
          <h2>Theme</h2>
          <Link className="pop__link" to={paths.appearance}>
            Appearance
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
        </div>
        <ThemeSwatches />
      </Popover>
    </div>
  );
}
