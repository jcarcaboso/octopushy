import { useState } from "react";
import type { ServiceSummary } from "../api/types";
import { knownMark, measureMark, type Mark } from "../lib/appearance";
import { KindTile, type TileSize } from "./KindTile";

interface Props {
  service: Pick<ServiceSummary, "name" | "icon">;
  /** A kind tile's size: 22, 28, 40 or 56px. */
  size?: TileSize;
  /** The older form: "l" when set, else "s". `size` wins. */
  large?: boolean;
}

/**
 * A service's icon in a kind tile's place: the picture the server gives (docs/service-icons.md) on a plate ringed in
 * the service hue, else its first letter on the solid service tile. The plate is light behind a dark mark and dark
 * behind a light one, measured in the browser once per picture; neutral until then.
 */
export function ServiceIcon({ service, size, large = false }: Props) {
  const src = service.icon?.url ?? null;
  const tile = size ?? (large ? "l" : "s");
  // Keyed by the source, so a new icon gets its own try and its own measure.
  const [failed, setFailed] = useState<string | null>(null);
  const [measured, setMeasured] = useState<{ src: string; mark: Mark } | null>(null);
  if (!src || failed === src) return <KindTile kind="service" size={tile} letter={service.name || "?"} />;
  const mark = (measured?.src === src ? measured.mark : knownMark(src)) ?? "mid";
  return (
    <span className={`tile tile--${tile} tile--logo`} data-kind="service" data-mark={mark} aria-hidden="true">
      <img
        src={src}
        alt=""
        loading="lazy"
        draggable={false}
        onLoad={(e) => setMeasured({ src, mark: measureMark(e.currentTarget, src) })}
        onError={() => setFailed(src)}
      />
    </span>
  );
}
