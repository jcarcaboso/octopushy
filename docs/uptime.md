# Uptime

Nodes, Machines and Services show whether each node, machine and service answers, and how often it did over the last 24 hours, 7 days
and 30 days. Nothing is configured for it: what is checked comes from the definitions.

## What is checked

From the head revision of the current repository source, when it is valid, and only for installations an operator trusted
in the mode they are in now (see [installation trust](installation-trust.md)):

| Check | Of | How | Up when |
| --- | --- | --- | --- |
| `proxmox-api` | each host's Proxmox API endpoint the trust covers | a TLS handshake, any certificate | the handshake completes |
| `guest-ssh` | each active guest with an address (`access.address`, or its static or reserved address) | the SSH identification line, on `access.port` or 22 | an SSH server answers |
| `guest-http` | each active guest's `http` or `https` link with `check: true` | one `GET` of the URL, its status line only | the status is 2xx, 3xx, 401 or 403 |
| `service-http` | each of a service's `http` and `https` links, and `https://<name>/` for each [name its stages set](workflows.md#names-a-stage-sets) that no link already opens | one `GET` of the URL, its status line only | the status is 2xx, 3xx, 401 or 403 |
| `service-tcp` | each of a service's `tcp://` links | a TCP connection, closed at once with nothing sent | the connection opens |

An API endpoint several hosts share, such as a cluster's, is checked once and speaks for the installation, not for one
host.

A service's links are where people open it. They are listed in its `service.yaml`, are shown on the service's
panel and page and in Home's launcher, grouped by the domain their host is under, and change nothing a run does:

```yaml
schemaVersion: 1
workflow: vaultwarden@1
links:
  - https://vault.home.example.org/
```

Each link must be an absolute `http` or `https` URL with a host and no credentials, or `tcp://host:port`; at most 16. An
`http` or `https` link is checked as a browser would see it: over TLS, the certificate must be trusted by the agent's own
trust store. A guest's own `links` in `guest.yaml`, such as an admin console, are display-only unless the link sets
`check: true` ([guest](workflows.md#guest)):

```yaml
links:
  - label: HomeAssistant
    url: "http://10.15.40.180/"
    check: true
```

This works for attached and managed guests, needs no SSH access or agent inside the guest, and uses the same agent
HTTP probes and history as services. It shows whether the web endpoint answers, not whether every application function
works. Duplicate URLs on one guest are checked once. Omitting `check` or setting it to `false` leaves a link display-only.
An SSH address still creates its own SSH check; leave it unset for an HTTP-only appliance. Changing links starts no run.
Retiring the guest or disabling its check stops probing it. A machine's panel and page show the checks, and the Machines
list counts them in its state. Deploy a backend and frontend containing this feature before adding `check`
to a configuration repository; earlier backends reject the field. No agent upgrade is needed.

**A `tcp://` link is for a service that does not speak HTTP,** such as a database: `tcp://10.15.30.3:5432`. It names a
host and a port, and nothing else. It is checked, shown on the service's panel, and never offered to open. Up says that
something listens there, not that the service answers its own protocol: a database's readiness is its container's
healthcheck and its workflow's verification. A `tcp://` link with the host of a name a stage sets stands for that name,
as any link does, so a database's name is not also checked over https. [ADR 0008](adr/0008-tcp-links.md) records why
the check is a plain connection.

A workflow can also declare the host names a stage sets, such as the DNS records of compose's `dns` stage ([names a stage
sets](workflows.md#names-a-stage-sets)). Each is opened and checked as `https://<name>/`, so its certificate too must be
one the agent trusts. A name served over `http`, on another port or path, or with a certificate the agent does not trust
is better written as a link with that host: the link then stands for the name.

## Who checks

Agents do, as they do all network work; the server never connects anywhere itself. An agent that announces `uptime-v1`
answers uptime probes from its own process: an SSH banner read, and `http`, one HTTP/1.1 `GET` whose status line alone is
read and reported. Nothing else is sent: no credential, cookie or body. One that also announces `uptime-tcp-v1`, from
0.9.3, answers `tcp`, a connection opened and closed with nothing sent. **A `tcp://` link goes only to such agents:**
while none is connected it stays pending, and nothing is recorded.

- **The agents that reach it.** Each check keeps a pool: the agents that connected to its target and spoke its protocol
  in the last day. A check goes to the one of them that reached it last, then to the rest of the pool, then to the
  other agents by name. One agent at a time; the first that connects settles it, whatever the target answers, so an
  HTTP 503 is down without asking anyone else.
- **A failed connection moves on.** An agent that cannot connect (a timeout, a refused or unreachable address) may only
  lack a route, so the next agent is asked at once. The check is down when every connected agent failed and one of
  them is in the pool, with what that agent saw; or when nobody is in the pool, so no agent has reached the target at
  all. When the agents in the pool are not connected, or one of them did not answer or could not check, and the
  others all fail, nothing is recorded.
- **The pool is in memory.** It starts empty when the server starts, and is learned again from the first answers.
- **About once a minute.** New checks are spread over the minute. At most 8 uptime probes are awaited per agent, and none
  is sent while 32 messages are queued for it, so assignments always have room.
- **No answer is not down.** A probe the agent does not answer within its timeout plus 30 seconds is dropped, and the next
  agent is asked. So is an agent that says it cannot check faithfully (`unsupported`), such as when its environment would
  send the request through a proxy. Neither counts as a failed connection.
- **No agent, no history.** While no connected agent announces `uptime-v1`, nothing is checked, the top bar's Down
  control says Not checked instead of All up, Down now on Home carries a row for it that leads to Agents, and the
  history has a gap.

Uptime probes share the reachability probe messages but never count as reachability evidence, and reachability answers
never count as uptime: their probe IDs differ (`up-…`). See [worker routing](worker-routing.md).

## What is kept

- **The current state** of each check: up or down, since when, what the agent last said, how long it took, and which
  agent.
- **Quarter hours** for 30 days: how many answers said up and down, and the response time of those that said up.

`GET /api/uptime` returns every check with its state, the 24h, 7d and 30d percentages of answers that said up, the last
96 quarter hours, the average response time of each, and the last 30 days. A check whose address, endpoint or link
changes is a new check with its own history.

## What it does not prove

- **Up is a route and a protocol.** It does not show that a credential works or that the service does what it should. A
  service whose health needs more than its status code says so in its own workflow's verification.
- **It is what the agents see.** Down means none of the connected agents could reach the target, among them one that
  used to; a failure may still be the network between them and the target.
- **The Proxmox check does not verify identity.** It accepts any certificate, so it says that something answers at the
  endpoint, not that it is the installation. Work that uses credentials still goes through trust and reachability.
