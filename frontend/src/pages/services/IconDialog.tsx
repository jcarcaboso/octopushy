import { useState, type ChangeEvent } from "react";
import { useChangeServiceIcon, useIcons, type IconChange } from "../../api/queries";
import type { ServiceSummary } from "../../api/types";
import { Dialog } from "../../components/Dialog";
import { ServiceIcon } from "../../components/ServiceIcon";
import { ErrorMessage, Spinner } from "../../components/States";

// The server's limits for an uploaded picture.
const pictureTypes = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];
const maxPicture = 1024 * 1024;
const shown = 60;

const fileOf = (url: string) => decodeURIComponent(url.split("?")[0].split("/").pop() ?? "");
const withoutExtension = (name: string) => name.replace(/\.[^.]+$/, "");
/** Letters and digits alone, so "pi hole" and "pihole" both find pi-hole. */
const keyOf = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

function origin(icon: ServiceSummary["icon"]): string {
  if (!icon) return "No icon: the page shows its first letter";
  if (icon.source === "picture") return "Uploaded picture";
  if (icon.source === "chosen") return `Chosen: ${fileOf(icon.url)}`;
  if (icon.source === "builtin") return `Built-in logo: ${withoutExtension(fileOf(icon.url))}`;
  return `Matches the service's name: ${fileOf(icon.url)}`;
}

/** Up to 60 icons to choose from, each under its name; the rest are found by typing. */
function IconGrid({ title, names, disabled, onPick }: { title?: string; names: string[]; disabled: boolean; onPick: (name: string) => void }) {
  if (names.length === 0) return null;
  return (
    <div className="stack stack--small" role="group" aria-label={title}>
      {title ? <h4 className="icon-grid__title">{title}</h4> : null}
      <ul className="icon-grid">
        {names.slice(0, shown).map((name) => (
          <li key={name}>
            <button type="button" className="icon-grid__item" aria-label={name} title={name} disabled={disabled} onClick={() => onPick(name)}>
              <ServiceIcon service={{ name: withoutExtension(name), icon: { url: `/api/icons/${encodeURIComponent(name)}`, source: "predefined" } }} size="l" />
              <span className="icon-grid__name small">{withoutExtension(name)}</span>
            </button>
          </li>
        ))}
      </ul>
      {names.length > shown ? <p className="muted small">{names.length - shown} more: keep typing</p> : null}
    </div>
  );
}

/** Rendered only while open, so every opening starts with an empty search and no error. */
export function IconDialog({ service, onClose }: { service: ServiceSummary; onClose: () => void }) {
  const icons = useIcons();
  const change = useChangeServiceIcon(service.id);
  const [search, setSearch] = useState("");
  const [refused, setRefused] = useState<string | null>(null);

  const apply = (next: IconChange) => {
    setRefused(null);
    change.mutate(next, { onSuccess: onClose });
  };

  function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    // Cleared, so choosing the same file again after a refusal still fires.
    event.currentTarget.value = "";
    if (!file) return;
    if (!pictureTypes.includes(file.type)) setRefused("That is not a PNG, JPEG, WebP or SVG image.");
    else if (file.size > maxPicture) setRefused("That picture is larger than 1 MiB.");
    else apply({ picture: file });
  }

  // The operator's own files first, then the logos Octopushy ships.
  const folder = icons.data?.names ?? [];
  const builtIn = icons.data?.builtIn ?? [];
  const q = keyOf(search);
  const matching = (names: string[]) => (q ? names.filter((n) => keyOf(withoutExtension(n)).includes(q)) : names);
  const [inFolder, shipped] = [matching(folder), matching(builtIn)];
  const own = service.icon?.source === "picture" || service.icon?.source === "chosen";

  return (
    <Dialog open onClose={onClose} title={`Icon for ${service.name}`}>
      <div className="stack stack--large">
        <div className="inline-group">
          <ServiceIcon service={service} large />
          <span>{origin(service.icon)}</span>
          {own ? (
            <button type="button" className="button button--small" disabled={change.isPending} onClick={() => apply("default")}>
              Use the default
            </button>
          ) : null}
        </div>
        <ErrorMessage error={change.error} />

        <div className="field">
          <label htmlFor="icon-picture">Upload a picture</label>
          <input
            id="icon-picture"
            type="file"
            accept=".png,.jpg,.jpeg,.webp,.svg"
            disabled={change.isPending}
            onChange={pick}
            aria-invalid={refused ? true : undefined}
            aria-describedby="icon-picture-hint"
          />
          <div id="icon-picture-hint" className={refused ? "field__error" : "field__hint"}>
            {refused ?? "PNG, JPEG, WebP or SVG, up to 1 MiB"}
          </div>
        </div>

        <section className="field" aria-labelledby="icon-choose">
          <h3 id="icon-choose" className="field__label">
            Choose a logo
          </h3>
          {icons.isPending ? (
            <Spinner />
          ) : !icons.data ? (
            <ErrorMessage error={icons.error} title="The icons could not be loaded" />
          ) : folder.length + builtIn.length === 0 ? (
            <p className="muted small">There are no icons to choose from.</p>
          ) : (
            <div className="stack stack--small">
              <input type="search" aria-label="Find an icon" placeholder="Find an icon" value={search} onChange={(e) => setSearch(e.target.value)} data-autofocus />
              {/* The two are told apart only when the operator has files of their own. */}
              <IconGrid title={folder.length > 0 ? "Your icons folder" : undefined} names={inFolder} disabled={change.isPending} onPick={(name) => apply({ predefined: name })} />
              <IconGrid title={folder.length > 0 ? "Built in" : undefined} names={shipped} disabled={change.isPending} onPick={(name) => apply({ predefined: name })} />
              {inFolder.length + shipped.length === 0 ? <p className="muted small">No icon matches.</p> : null}
              {builtIn.length > 0 ? (
                <p className="muted small">
                  Built-in logos from{" "}
                  <a href="https://selfh.st/icons" target="_blank" rel="noreferrer">
                    selfh.st/icons
                  </a>
                  , CC BY 4.0.
                </p>
              ) : null}
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}
