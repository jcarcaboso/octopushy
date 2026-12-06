import type { LogoColors } from "./Logo";

/** The logo's geometry, shared by components/Logo.tsx and the favicon. */
const X = (x: number, m: 1 | -1) => (m === 1 ? x : 64 - x);
const sweep = (m: 1 | -1) => (m === 1 ? 1 : 0);

/** The arms' paths and colours: four thick arms when small, else eight. */
export function logoArms(small: boolean, arms: LogoColors["arms"]): { d: string; color: string }[] {
  if (small) {
    // Four thick arms: the outer and the inner pair, mirrored. Colours from the ends of the eight.
    const r = 5;
    const paths = [
      (m: 1 | -1) => `M${X(16, m)} 30H${X(10, m)}a5 5 0 0 ${sweep(m)} ${-5 * m} -5V22`,
      (m: 1 | -1) => `M${X(26, m)} 34V50a${r} ${r} 0 0 ${sweep(m)} ${-2 * r * m} 0`,
    ];
    const c = [arms[0], arms[3], arms[4], arms[7]];
    return paths.flatMap((f, i) => [
      { d: f(1), color: c[i] },
      { d: f(-1), color: c[3 - i] },
    ]);
  }
  const r = 3.6;
  const paths = [
    (m: 1 | -1) => `M${X(18, m)} 27H${X(9.5, m)}a${r} ${r} 0 0 ${sweep(m)} ${-r * m} ${-r}V20`,
    (m: 1 | -1) => `M${X(18.5, m)} 30V41a${r} ${r} 0 0 ${sweep(m)} ${-2 * r * m} 0`,
    (m: 1 | -1) => `M${X(24, m)} 34V48a${r} ${r} 0 0 ${sweep(m)} ${-2 * r * m} 0`,
    (m: 1 | -1) => `M${X(29.4, m)} 34V55a${r} ${r} 0 0 ${sweep(m)} ${-2 * r * m} 0`,
  ];
  return paths.flatMap((f, i) => [
    { d: f(1), color: arms[i] },
    { d: f(-1), color: arms[7 - i] },
  ]);
}

/** The favicon: the small logo on a rounded square of `ground`, as SVG markup. Colours must be literal, not var(). */
export function faviconSvg(colors: LogoColors, ground: string): string {
  const arms = logoArms(true, colors.arms)
    .map(({ d, color }) => `<path d="${d}" stroke="${color}"/>`)
    .join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${ground}"/>` +
    `<g transform="translate(6 7) scale(.8125)"><g fill="none" stroke-width="8" stroke-linecap="round">${arms}</g>` +
    `<circle cx="32" cy="24" r="19" fill="${colors.head}"/><circle cx="25" cy="27" r="3.6" fill="${colors.eye}"/>` +
    `<circle cx="39" cy="27" r="3.6" fill="${colors.eye}"/></g></svg>`
  );
}
