import { logoArms } from "./logoArt";

/** The eight arm colours, head and eyes. By default each is a custom property, so a theme or logo palette recolours it. */
export interface LogoColors {
  arms: readonly [string, string, string, string, string, string, string, string];
  head: string;
  eye: string;
}

const themed: LogoColors = {
  arms: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `var(--logo-arm-${n})`) as unknown as LogoColors["arms"],
  head: "var(--logo-head)",
  eye: "var(--logo-eye)",
};

interface Props {
  /** Width and height in pixels. */
  size?: number;
  /** "mark" is the full drawing with eight arms; "small" has four thick arms. By default 24px and under is small. */
  variant?: "mark" | "small";
  /** One colour for head and arms (the mono form); the eyes take the ink, or the text colour on an ink-coloured mono. */
  mono?: string;
  /** Colours other than the theme's, such as a palette shown as a choice. */
  colors?: LogoColors;
  /** The accessible name; empty when a word beside the logo already names it. */
  label?: string;
}

/** Octopushy's logo, from Deck: a round head and eight arms, each arm one colour of the system. */
export function Logo({ size = 28, variant, mono, colors = themed, label = "Octopushy" }: Props) {
  const small = variant ? variant === "small" : size <= 24;
  const head = mono ?? colors.head;
  const eye = mono ? (mono === "var(--ink)" ? "var(--text)" : "var(--ink)") : colors.eye;
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  const arms = logoArms(small, mono ? (Array<string>(8).fill(mono) as unknown as LogoColors["arms"]) : colors.arms);

  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" data-variant={small ? "small" : "mark"} {...a11y}>
      <g fill="none" strokeWidth={small ? 8 : 4.6} strokeLinecap="round" strokeLinejoin="round">
        {arms.map(({ d, color }) => (
          // Inline style, since an SVG presentation attribute cannot read a custom property.
          <path key={d} d={d} style={{ stroke: color }} />
        ))}
      </g>
      {small ? (
        <>
          <circle cx="32" cy="24" r="19" style={{ fill: head }} />
          <circle cx="25" cy="27" r="3.6" style={{ fill: eye }} />
          <circle cx="39" cy="27" r="3.6" style={{ fill: eye }} />
        </>
      ) : (
        <>
          <circle cx="32" cy="23" r="17" style={{ fill: head }} />
          <circle cx="26" cy="26" r="2.7" style={{ fill: eye }} />
          <circle cx="38" cy="26" r="2.7" style={{ fill: eye }} />
        </>
      )}
    </svg>
  );
}
