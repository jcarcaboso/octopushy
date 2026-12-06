import { ArrowUpCircle, ArrowUpRight, Ellipsis, FilePen, Image, Maximize2, Pencil, Pin, PinOff, Rocket, Trash2, Unlink } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "../../api/client";
import { useChangeForm } from "../../api/queries";
import type { ServiceSummary } from "../../api/types";
import { Menu, MenuItem, MenuLink, MenuSeparator } from "../../components/Menu";
import { opensInBrowser } from "../../lib/inventory";
import { paths } from "../../lib/paths";
import { usePins } from "../../lib/pins";
import { useViewPrefs } from "../../lib/viewPrefs";
import { IconDialog } from "./IconDialog";
import { useDeploy } from "./useDeploy";

/** What the change form allows, read only while the menu is open: Upgrade, Detach, Remove. Each opens the form at `base`. */
export function ChangeItems({ id, base = paths.serviceChange(id) }: { id: string; base?: string }) {
  const { data: form } = useChangeForm(id);
  const upgrade = form?.upgrade ? `${form.upgrade.id}@${form.upgrade.version.split(".")[0]}` : null;
  return (
    <>
      {upgrade ? (
        <MenuLink icon={<ArrowUpCircle size={15} aria-hidden="true" />} to={`${base}?mode=upgrade`}>
          Upgrade to {upgrade}
        </MenuLink>
      ) : null}
      {form?.canDetach ? (
        <MenuLink icon={<Unlink size={15} aria-hidden="true" />} to={`${base}?mode=detach`}>
          Detach
        </MenuLink>
      ) : null}
      {form?.canRemove ? (
        <>
          <MenuSeparator />
          <MenuLink icon={<Trash2 size={15} aria-hidden="true" />} to={`${base}?mode=remove`} danger>
            Remove
          </MenuLink>
        </>
      ) : null}
    </>
  );
}

interface Props {
  service: ServiceSummary;
  /** Offer Open link and Deploy in the menu: on a row, where they are not buttons beside it. */
  row?: boolean;
  /** The trigger's class; the page uses a full-size button. */
  className?: string;
}

/**
 * A service's more menu, the same on its row, its panel and its page: Deploy and Open link (on a row), Change and what
 * its change form allows (Upgrade, Detach, Remove), Pin, Change icon, Open as a page (on a row), and in Advanced Edit
 * files.
 */
export function ServiceMenu({ service, row = false, className }: Props) {
  const { advanced } = useViewPrefs();
  const { isPinned, toggle } = usePins();
  const deploy = useDeploy(service.id);
  const [icon, setIcon] = useState(false);
  const pinned = isPinned(service.id);
  const managed = !["missing", "retired", "detached"].includes(service.status);
  const link = service.links[0];

  return (
    <>
      <Menu label={`More for ${service.name}`} trigger={<Ellipsis size={17} aria-hidden="true" />} className={className} heading={row ? service.name : undefined}>
        {row && link && opensInBrowser(link) ? (
          <MenuLink icon={<ArrowUpRight size={15} aria-hidden="true" />} to={link} external>
            Open link
          </MenuLink>
        ) : null}
        {row && managed ? (
          <MenuItem icon={<Rocket size={15} aria-hidden="true" />} disabled={deploy.pending} onSelect={() => deploy.deploy()}>
            {deploy.pending ? "Starting…" : "Deploy"}
          </MenuItem>
        ) : null}
        {managed ? (
          <MenuLink icon={<Pencil size={15} aria-hidden="true" />} to={paths.serviceChange(service.id)}>
            Change
          </MenuLink>
        ) : null}
        <MenuItem icon={pinned ? <PinOff size={15} aria-hidden="true" /> : <Pin size={15} aria-hidden="true" />} onSelect={() => toggle(service.id)}>
          {pinned ? "Unpin from Home" : "Pin to Home"}
        </MenuItem>
        <MenuItem icon={<Image size={15} aria-hidden="true" />} onSelect={() => setIcon(true)}>
          Change icon
        </MenuItem>
        {row ? (
          <MenuLink icon={<Maximize2 size={15} aria-hidden="true" />} to={paths.service(service.id)}>
            Open as a page
          </MenuLink>
        ) : null}
        {advanced ? (
          <MenuLink icon={<FilePen size={15} aria-hidden="true" />} to={paths.editor}>
            Edit files
          </MenuLink>
        ) : null}
        {managed ? <ChangeItems id={service.id} /> : null}
      </Menu>
      {row && deploy.error ? (
        <span className="row-alert" role="alert">
          {errorMessage(deploy.error)}
        </span>
      ) : null}
      {icon ? <IconDialog service={service} onClose={() => setIcon(false)} /> : null}
    </>
  );
}
