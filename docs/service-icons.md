# Service icons

Wherever the app lists a service, it shows the service's icon. It is the first of these that exists:

1. **A picture uploaded for the service**: a service's menu, Change icon, Upload a picture.
2. **An icon chosen for it** in the same dialog: a file of the icons directory or a built-in logo. A chosen file that is
   no longer there is skipped.
3. **The file named after the service** in the icons directory: `<name>.svg`, `.png`, `.webp`, `.jpg` or `.jpeg`, tried
   in that order. A service `web` gets `web.svg` with no setup.
4. **The built-in logo of its name.** A service `grafana` shows Grafana's logo with no setup.
5. Otherwise the page draws the service's first letter.

Removing a service's icon in the dialog (Use the default) drops its picture or chosen icon, and it goes back to the file
or built-in logo of its name.

**Decided by the owner on November 13, 2026:** an uploaded picture is kept in Octopushy's database, not in the lab
repository. It is used only to show the service and has nothing to do with deploying it. This is the one exception to
[changes from the UI](changes-from-the-ui.md), where everything a form changes is a commit.

## The built-in logos

**Decided by the owner on December 7, 2026:** Octopushy ships a set of logos, so a service has one without anyone
setting it, and still loads nothing from other hosts.

The set is the standard-colour SVG of every icon in [selfh.st/icons](https://selfh.st/icons) that has one, about 2,600
logos of self-hosted and other software, unchanged. It is one archive of about 2.6 MiB inside the backend, so it needs
no folder, no volume and no network.

- **Found by name.** A service takes the logo named exactly as it is, ignoring case. Failing that it takes the one
  logo whose name has the same letters and digits, so `pihole` and `pi_hole` find `pi-hole`. Nothing looser is tried:
  `grafana-internal` finds nothing, and neither does a name two logos would fit.
- **Chosen by hand.** Change icon lists the built-in logos under the files of your own folder and finds them as you
  type. Use it for a service whose folder is not named after the software, such as `auth` running Authelia, and for a
  service whose name finds the wrong logo.
- **Your files come first.** A file of the icons directory named after the service wins over the built-in logo, and a
  file with a built-in logo's name, such as your own `grafana.svg`, stands in for that logo everywhere.

The logos are licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) by selfh.st; the archive carries the
licence and a notice with the commit it was built from, and the Change icon dialog credits the source. The logos are
trademarks of their owners and are shown only to name the software a service runs.

`scripts/builtin-icons.sh <commit>` rebuilds the archive, `backend/src/Octopushy.Server/Icons/builtin-icons.zip`, from
a commit of [selfhst/icons](https://github.com/selfhst/icons). It leaves out, and names, any file that is not plain
SVG: one with a DTD, a script, an event handler or an address outside the file. The backend's tests read every logo of
the archive back and hold it to what an uploaded picture must pass.

## The icons directory

For logos of your own. The directory is `icons` under the data directory (`/var/lib/octopushy/icons` in the
[Compose project](../deploy/compose.yaml)); `Octopushy:Icons:Directory` (`Octopushy__Icons__Directory`) puts it elsewhere.
It may be missing or empty, and then only the built-in logos are there to choose from.

Map a folder of logos you already have, such as one on a NAS, into the backend read-only:

```yaml
  backend:
    volumes:
      - data:/var/lib/octopushy
      - /srv/icons:/var/lib/octopushy/icons:ro
```

Only files directly in it count, not those in subfolders, and not links. A name starts with a letter or digit, has at
most 128 characters of letters, digits, `.`, `_` and `-`, and ends in `.svg`, `.png`, `.webp`, `.jpg` or `.jpeg`. The
backend reads the directory again at most every 30 seconds, so a file added there shows up within half a minute.

## Pictures

A picture is a PNG, JPEG, WebP or SVG image of at most 1 MiB. Its bytes must be what its type says: an SVG must be XML
with an `svg` root element and no DTD. It is kept as it was sent, neither resized nor converted. Pictures live in the
database, so a database backup holds them.

## Where they load from

Every icon is served by Octopushy itself, under `/api/icons/` and `/api/services/<id>/icon`, to signed-in operators only.
Nothing is loaded from other hosts: no favicons and no icon URLs. An icon opened on its own is served as a sandboxed
document that runs no script, so an SVG cannot act in Octopushy's pages. That holds for the built-in logos too.
