import { Check, RotateCcw } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Logo } from "../../components/Logo";
import { StateMark } from "../../components/StateMark";
import { lowColours, lowWords, prismNow, themeColours } from "../../lib/appearance";
import {
  logoPalettes,
  paletteNames,
  themeNames,
  themes,
  useViewPrefs,
  viewToggles,
  type CustomLogo,
  type LogoPalette,
  type Theme,
  type View,
} from "../../lib/viewPrefs";

/** Radio cards move with the arrow keys, as a radio group does. */
function arrows(event: KeyboardEvent<HTMLElement>) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  if (!step) return;
  const cards = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const at = cards.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  event.preventDefault();
  const next = cards[(at + step + cards.length) % cards.length];
  next.focus();
  next.click();
}

const InUse = ({ on }: { on: boolean }) => (on ? <Check className="appearance__tick" size={16} aria-hidden="true" /> : null);

/** A theme as a little page in its own colours: sidebar, rows of kinds, three states and the yellow pill. */
function ThemeCard({ theme, on, pick }: { theme: Theme; on: boolean; pick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className="thcard" onClick={pick}>
      <span className="thprev" data-theme={theme} aria-hidden="true">
        <span className="thprev__side">
          <i />
          <i />
          <i />
        </span>
        <span className="thprev__main">
          {(["node", "machine", "service"] as const).map((kind, i) => (
            <span key={kind} className="thprev__row">
              <b style={{ background: `var(--${kind})` }} />
              <span style={{ flex: [1, 0.7, 0.85][i] }} />
            </span>
          ))}
          <span className="thprev__mark">
            <i style={{ background: "var(--ok)" }} />
            <i style={{ background: "var(--caution)" }} />
            <i style={{ background: "var(--fail)" }} />
          </span>
          <span className="thprev__pill" />
        </span>
      </span>
      <span className="thcard__name">
        {themeNames[theme]}
        <InUse on={on} />
      </span>
    </button>
  );
}

function PaletteCard({ palette, on, pick }: { palette: LogoPalette; on: boolean; pick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className="thcard palcard" onClick={pick}>
      <span className="palcard__art" data-palette={palette}>
        <Logo size={60} variant="mark" label="" />
      </span>
      <span className="thcard__name">
        {paletteNames[palette]}
        <InUse on={on} />
      </span>
    </button>
  );
}

/** Custom: eight arms and the head as colour inputs, and in words each theme where one is under 3:1. */
function CustomEditor({ custom, theme, setCustom }: { custom: CustomLogo; theme: Theme; setCustom: (c: CustomLogo) => void }) {
  const low = lowColours(custom);
  const here = low.find((x) => x.theme === theme);
  const lowHere = new Set([...(here?.arms ?? []).map((n) => n - 1), ...(here?.head ? [8] : [])]);
  const head = custom.head ?? themeColours[theme].text;
  const swatches = [...custom.arms, head];
  return (
    <div className="custom">
      <div className="custom__art">
        <Logo size={112} variant="mark" label="Your logo" />
      </div>
      <div>
        <div className="custom__swatches">
          {swatches.map((colour, i) => {
            const name = i < 8 ? `Arm ${i + 1}` : "Head";
            return (
              <label key={name} className="cswatch" data-low={lowHere.has(i) || undefined}>
                <span>{name}</span>
                <input
                  type="color"
                  value={colour}
                  onChange={(e) => {
                    const value = e.currentTarget.value.toLowerCase();
                    setCustom(i < 8 ? { ...custom, arms: custom.arms.map((c, k) => (k === i ? value : c)) } : { ...custom, head: value });
                  }}
                />
              </label>
            );
          })}
        </div>
        <div className="custom__say" aria-live="polite">
          {low.length ? (
            lowWords(low).map((line) => <StateMark key={line} status="slow" label={line} />)
          ) : (
            <StateMark status="up" variant="quiet" label="Shows on all five themes" />
          )}
        </div>
        <div className="custom__actions">
          <button type="button" className="button button--small" onClick={() => setCustom({ arms: prismNow(), head: null })}>
            <RotateCcw size={15} aria-hidden="true" />
            Start from Prism
          </button>
          {custom.head ? (
            <button type="button" className="button button--small" onClick={() => setCustom({ ...custom, head: null })}>
              Head in the text colour
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** System, Appearance: the theme, the logo's colours and the view, all remembered by this browser. */
export function AppearanceTab() {
  const prefs = useViewPrefs();
  // Custom starts from Prism under the theme in use.
  const fromPrism = (): CustomLogo => ({ arms: prismNow(), head: null });
  const views: [View, string][] = [
    ["simple", "Simple"],
    ["advanced", "Advanced"],
  ];

  return (
    <div className="appearance">
      <section className="appearance__sec" aria-labelledby="appearance-theme">
        <h2 id="appearance-theme">Theme</h2>
        <div className="thcards" role="radiogroup" aria-labelledby="appearance-theme" onKeyDown={arrows}>
          {themes.map((theme) => (
            <ThemeCard key={theme} theme={theme} on={prefs.theme === theme} pick={() => prefs.setTheme(theme)} />
          ))}
        </div>
      </section>

      <section className="appearance__sec" aria-labelledby="appearance-logo">
        <h2 id="appearance-logo">Logo colours</h2>
        <div className="palcards" role="radiogroup" aria-labelledby="appearance-logo" onKeyDown={arrows}>
          {logoPalettes.map((palette) => (
            <PaletteCard
              key={palette}
              palette={palette}
              on={prefs.palette === palette}
              pick={() => (palette === "custom" && !prefs.custom ? prefs.setCustom(fromPrism()) : prefs.setPalette(palette))}
            />
          ))}
        </div>
        {prefs.palette === "custom" ? <CustomEditor custom={prefs.custom ?? fromPrism()} theme={prefs.theme} setCustom={prefs.setCustom} /> : null}
      </section>

      <section className="appearance__sec" aria-labelledby="appearance-view">
        <h2 id="appearance-view">View</h2>
        <div className="viewdef">
          <div className="seg" role="group" aria-label="How much detail">
            {views.map(([value, label]) => (
              <button key={value} type="button" aria-pressed={prefs.view === value} onClick={() => prefs.setView(value)}>
                {label}
              </button>
            ))}
          </div>
          <div className="viewdef__label">On top of {prefs.advanced ? "Advanced" : "Simple"}, show</div>
          {viewToggles.map(({ key, label }) => (
            <label key={key} className="viewdef__row">
              <span>{label}</span>
              <input type="checkbox" role="switch" className="switch" checked={prefs.show(key)} onChange={(e) => prefs.setToggle(key, e.currentTarget.checked)} />
            </label>
          ))}
        </div>
      </section>
    </div>
  );
}
