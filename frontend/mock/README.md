# Mock API

A small Node server that answers every `/api` call the web app makes with realistic data, so the whole app can be
browsed without the backend, a database or an agent. Use it for UI work and for showing changes. **It is not the real
backend:** it checks nothing and runs nothing, and its rules are rough copies of the server's.

```bash
just mock          # API on 127.0.0.1:18280 (MOCK_PORT), app on http://127.0.0.1:5176; Ctrl-C stops both
```

You are signed in as `ops` from the start. Any user name and password sign in again after Sign out. State lives in
memory: approving, rejecting or cancelling changes it until the server restarts.

- Approve: the step records the decision and every later step succeeds at once, so the run succeeds.
- Reject: the step is cancelled with "Rejected.", and the run ends as cancelled ("Rejected by ops."), as on the server.
- Plan now, Configure, Deploy, Run again: a new run starts and stays queued, since nothing executes it.
- Updating an agent: it shows as updating for 8 seconds (`MOCK_UPDATE_SECONDS`), with a configure run on its guest, then
  runs the latest version. A second update waits in the queue until the first is done, and Cancel takes it out.
- Other changes (variables, agents, drafts, forms) answer with a plausible body and are kept in memory.
- An unknown route answers 404 with problem+json, and the console names the route.

## Scenarios

One lab, `home`, with the Proxmox installation `home/pve01`, seven guests, the service `home/pve01/web/app` and seven
more services with links, four agents, variables and a lab repository with revisions and drafts. A second installation,
`home/korriban`, has been offline for two days, with its one machine, `nas`.

[/inventory](http://127.0.0.1:5176/inventory) shows uptime from `GET /api/uptime` (mock/uptime.ts): korriban and nas are
down, jellyfin on media is degraded (its first link answers 502 since 40 minutes ago), proxmox-backup on pbs is down
(503 since 12 minutes ago), and dns has no answers yet. Its Needs attention strip adds media's and jellyfin's failed runs
and the guests and service waiting for approval.
[/services](http://127.0.0.1:5176/services) lists the links under home.example.org, ops.example.org (fleet's three
links, and open-webui) and No domain (technitium's address).

Notifications: a month of them, about 115. Nothing is read at first: the bell counts the latest fifty as unread until it
is closed, or until Mark all read on the inbox. To see pop-ups, add some while a page is open; they show within ten
seconds, and more than three at once fold into one line:

```bash
curl -X POST 'http://127.0.0.1:18280/api/mock/notifications?count=5'
```

`GET /api/notifications` pages and filters as the server does (`before`, `after`, `limit`, `kind`, `q`, `nextBefore`).
The [Notifications](http://127.0.0.1:5176/notifications) inbox shows today's runs awaiting approval, `home/pve01/dns`
going down three times this morning (one folded line), korriban losing power two days ago, `home/pve01/old-proxy`, a
machine since removed (its lines lead nowhere: "Gone"), and before that a month of the laptop agent sleeping and dns
flapping, so "Load older" has a second page.

The [webhook](http://127.0.0.1:5176/notifications/webhook) page shows a webhook set to `hooks.example.org`, whose last
try failed with a 503. Saving a URL shows a made-up signing secret once. A test event is delivered, unless the URL's host
has `down` in it.

Backups: the [Backup tab of Settings](http://127.0.0.1:5176/settings?tab=backup). Its **This computer** place counts 14
secret entries, 9 `system/` keys and 4 agents, and lists the runs not settled. Any password but `wrong` downloads a small
fake `.opyb` file.
Start with `MOCK_SETUP=1 just mock` to see the [setup page](http://127.0.0.1:5176/setup) of a new installation. Restoring
needs any setup code (sent in the `X-Octopushy-Setup-Code` header) and a file named `*.opyb`, and answers 404 once setup is done; the passphrase `wrong` is refused, and one containing `nosecrets` answers
as a backup without secrets. After a restore the server does not answer for 4 seconds, as if it started again.
The plan is a daily schedule writing to an available NAS directory (in use), with six files of this installation,
three other backup files and a failure three days ago that a later success settled. Back up now writes a new file after 5
seconds. Every save asks for a password: any but `wrong` is taken, `wrong` shows the 403 in the prompt; a cron whose minute field is not a single number is refused as more than
once an hour. `MOCK_BACKUP_DESTINATION=missing just mock` starts with the share not mounted: two failures in a row, a last
success three days ago and no files. `MOCK_BACKUP_DESTINATION=s3` starts on an S3 bucket that answers, `s3-auth-failed` on
one that refuses its access key, with two failures in a row, and `s3-http` on a bucket over plain http whose last run could
not delete old backups. The S3 settings saved decide how the bucket answers: no secret key stored, an endpoint host with
`down` in it, an access key ID starting with `wrong`, or a bucket with `missing` in it look and fail as the server would, and
a bucket with `lock` in it refuses deletes. The secret key is never returned.

Icons: `GET /api/icons` lists twelve predefined files, each drawn as a coloured square with its first two letters.
traefik, jellyfin, samba, fleet and open-webui match one by name; app, technitium and proxmox-backup show their letter.
Change icon on a service's page chooses a file, uploads a picture (kept in memory and served back) or goes back to the
default.

| Run | What it shows |
|---|---|
| [/runs/configure-diff](http://127.0.0.1:5176/runs/configure-diff) | #53, ns waiting for approval: technitium-dns-lxc 1.5→1.6, the files that changed (guest.yaml and three of the workflow's), 90 tasks by role |
| [/runs/deployed](http://127.0.0.1:5176/runs/deployed) | #52, fleet deployed: three images bumped (fleet-manager 0.12.4→0.13.0), postgres unchanged |
| [/runs/pipeline-failed](http://127.0.0.1:5176/runs/pipeline-failed) | #51, jellyfin 10.10.7→10.11.0: the `dns` stage applied, the `deploy` playbook failed with an error and a log; offers Retry this stage |
| [/runs/provision-approval](http://127.0.0.1:5176/runs/provision-approval) | #49, bb (VM 112) waiting for approval: disk scsi0 32→64 GiB, memory 4→8 GiB, tags +agents, a sensitive bridge, a new firewall rule |
| [/runs/configure-approval](http://127.0.0.1:5176/runs/configure-approval) | #48, pve01-ai waiting for approval: prepared values against the last run (codex, claude-code, +fzf, −neofetch, release 2.1.0), 2 changed files, 1 secret |
| [/runs/outcome-approval](http://127.0.0.1:5176/runs/outcome-approval) | #46, dev at "Decide on the outcome": the playbook reported `deferred`; approving adds `machine_tools_allow_busy` |
| [/runs/pipeline-approval](http://127.0.0.1:5176/runs/pipeline-approval) | #47, the app's pipeline: one approval for the `infra` plan and the `deploy` preview; app 1.8.2→2.0.0 (major), a new nginx image |
| [/runs/running](http://127.0.0.1:5176/runs/running) | #50, the dns container being created, with a live log |
| [/runs/succeeded](http://127.0.0.1:5176/runs/succeeded) | #45, pbs set up |
| [/runs/failed](http://127.0.0.1:5176/runs/failed) | #44, media's disk resize that ran out of space; offers Run again |
| [/runs/tools-updated](http://127.0.0.1:5176/runs/tools-updated) | bb's scheduled `update-tools`: each tool is prepared as a download address and its checksum, and two of three moved to a new release |
| [/runs/tools-same-4](http://127.0.0.1:5176/runs/tools-same-4) | the same run a day earlier, which prepared the same values as the run before it |

bb has a week of these runs, one each morning, most of which found nothing new, after a first `setup` run with nothing to
compare with. The runs older than the scenarios above are numbered by when they were made.

Lists of runs (`GET /api/runs`, and the Runs card of a guest or service) get each run's `action` (a configure run's
first preview action, null for any other run) and `changes`, worked out as the server does in `summary()`: each
preview's prepared values against the last run's (`preparedChanges`), each plan's readable attributes plus one
`resources` line for the resources they leave unnamed, then a service's images. A run that compared nothing (the
`setup` run, the hand-started run with no previous values, a run with no plan, preview baseline or images) has none.
On [/guests/bb](http://127.0.0.1:5176/guests/bb) the three scheduled runs in a row that found nothing new fold into one
row; the one between two changes stays a row of its own.

Also worth a look: [/guests/bb](http://127.0.0.1:5176/guests/bb), [/services/web-app](http://127.0.0.1:5176/services/web-app),
[/installations/pve01](http://127.0.0.1:5176/installations/pve01), [/changes/change-bb-resize](http://127.0.0.1:5176/changes/change-bb-resize)
and [/editor/draft-pbs-schedule](http://127.0.0.1:5176/editor/draft-pbs-schedule).
[/variables?folder=proxmox/moraband/apps-mrb-01/outline](http://127.0.0.1:5176/variables?folder=proxmox/moraband/apps-mrb-01/outline)
holds an env file and a YAML file stored as secrets, with previous, candidate and revoked versions. Revealing returns the
stored value, saving a value makes it active at once, and a stale `expectedCurrentVersion` answers 409.

## Adding a scenario

1. In `runs.ts`, add a block to `scenarios()` that pushes a `run({...})`, building steps with `ran()` (an agent step with
   an attempt and its log), `awaiting()`, `decided()` and `pending()`. Give it a readable `id`; that is its URL.
2. If it needs a new guest, add it to `resources` in `runs.ts` and to `guests` in `data.ts`. Its status, active run and
   counts follow from its runs.
3. Run `pnpm run typecheck`: the fixtures are typed against `src/api/types.ts`, so an API change shows up here.
4. Add a row to the table above.

`server.ts` holds the routes. A new endpoint in `src/api/queries.ts` needs one `on(...)` line there.
