#!/usr/bin/env bash
# Puts Octopushy's scheduled backups on a share this Proxmox host mounts, such as an NFS
# export on a NAS. Runs on the Proxmox host; install.sh installs it as
# /usr/local/sbin/octopushy-backup-share.
#
#   octopushy-backup-share <container-id> --storage <id> [--label <text>] [--yes]
#   octopushy-backup-share <container-id> --nfs <server>:<path> [--storage <id>] [--label <text>] [--yes]
#   octopushy-backup-share <container-id> --remove [--yes]          (also on a stopped container)
#   octopushy-backup-share <container-id> --check [--yes]
#
# --storage names a Proxmox storage with a directory on this host: NFS, CIFS, CephFS, or a
# plain directory. --nfs adds that export as an NFS storage for backups (named
# octopushy-backups unless --storage names it), or reuses the storage that already mounts it.
# The container is unprivileged and cannot mount NFS itself, so this host mounts the share
# and an optional bind mount (lxc.mount.entry in the container's configuration) passes its
# directory octopushy-ct<container-id> to /srv/octopushy-backups in the container. Container
# snapshots keep working, and the container starts without the share. The directory belongs
# to the backend's user as this host sees it (100000 + 1654 unless the container maps IDs
# otherwise), mode 0700, and holds the marker file .octopushy-backup-destination: without it
# the backend counts the share as missing and writes nothing. .env points the backend there.
# The container restarts to mount the share, after asking; otherwise only the backend does.
#
# --remove puts the backups back in /opt/octopushy/backups in the container. The share, its
# storage, the marker and the backups stay. On a stopped container, such as a fresh clone, it
# deletes only the mount entry. --check checks the share from this host, the
# container and the backend, and offers to restart a container that started without it.
# --label sets the destination the web interface shows.
# See deploy/proxmox/README.md#backups-to-a-nas.
# shellcheck disable=SC2016 # the sh -c and perl scripts here expand their own arguments
set -euo pipefail

repo=${OCTOPUSHY_REPO:-jcarcaboso/octopushy}
dir=/opt/octopushy
target=/srv/octopushy-backups
marker_name=.octopushy-backup-destination
# The backend image's `app` user (from mcr.microsoft.com/dotnet/runtime-deps).
backend_uid=1654
default_storage=octopushy-backups

die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
usage() { sed -n '/^# shellcheck/q; 2,$s/^# \{0,1\}//p' "$0"; exit 2; }

mode=set storage='' nfs='' label='' yes=0 args=()
while (($#)); do
  case $1 in
    --storage) storage=${2:?--storage needs a storage ID}; shift ;;
    --nfs) nfs=${2:?--nfs needs server:/path}; shift ;;
    --label) label=${2?--label needs a text}; shift ;;
    --remove) mode=remove ;;
    --check) mode=check ;;
    --yes | -y) yes=1 ;;
    -h | --help) usage ;;
    -*) die "unknown option $1" ;;
    *) args+=("$1") ;;
  esac
  shift
done
((${#args[@]} == 1)) || usage
ct=${args[0]}
[[ $ct =~ ^[0-9]+$ ]] || die "container ID must be a number"
if [[ $mode == set ]]; then
  [[ -n $storage || -n $nfs ]] || usage
else
  [[ -z $storage && -z $nfs && -z $label ]] || usage
fi
[[ $label != *[\'$'\n\r']* && ${#label} -le 200 ]] || die "the label must be one line of at most 200 characters, without '"

[[ $(id -u) == 0 ]] || die "run this as root on the Proxmox VE host"
for tool in pct pvesm pvesh perl setpriv mountpoint; do
  command -v "$tool" >/dev/null || die "$tool not found; run this on a Proxmox VE host"
done
status=$(pct status "$ct" 2>/dev/null) || die "container $ct not found"
running=0
[[ $status != *'status: running'* ]] || running=1
# A stopped container takes --remove alone, which then deletes only the mount entry: for a
# clone or restored copy, before its first start (README.md#clones-and-restores).
((running)) || [[ $mode == remove ]] || die "container $ct is not running"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# in_ct 'script': runs a bash script in the container's Octopushy directory.
in_ct() { pct exec "$ct" -- bash -c "set -euo pipefail; cd $dir; $1"; }

confirm() {
  ((yes)) && return 0
  [[ -t 0 ]] || die "no terminal to ask on; pass --yes"
  local answer
  read -r -p "$1 [y/N] " answer
  [[ $answer == [yY]* ]]
}

# lxc_entry get | set <entry> | delete: our lxc.mount.entry, the one whose target is
# $target, in the container's configuration. It goes through Proxmox's own parser and lock,
# so other lxc.* lines, pending changes and snapshot sections stay as they are.
lxc_entry() {
  CT=$ct TARGET=${target#/} ACTION=$1 VALUE=${2:-} perl -e '
    use strict;
    use warnings;
    use PVE::LXC::Config;
    my ($ct, $target, $action, $value) = @ENV{qw(CT TARGET ACTION VALUE)};
    my $ours = sub { $_[0][0] eq "lxc.mount.entry" && ((split " ", $_[0][1])[1] // "") eq $target };
    if ($action eq "get") {
      my $conf = PVE::LXC::Config->load_config($ct);
      print "$_->[1]\n" for grep { $ours->($_) } @{ $conf->{lxc} // [] };
      exit 0;
    }
    PVE::LXC::Config->lock_config($ct, sub {
      my $conf = PVE::LXC::Config->load_config($ct);
      my @lines = grep { !$ours->($_) } @{ $conf->{lxc} // [] };
      push @lines, ["lxc.mount.entry", $value] if $action eq "set";
      if (@lines) { $conf->{lxc} = \@lines } else { delete $conf->{lxc} }
      PVE::LXC::Config->write_config($ct, $conf);
    });'
}
current=$(lxc_entry get)
[[ $current != *$'\n'* ]] || die "container $ct has more than one lxc.mount.entry for $target; remove all but one from /etc/pve/lxc/$ct.conf"

# host_id u|g <id>: the ID on this host that <id> in the container is.
conf=$(pct config "$ct")
unprivileged=$(sed -n 's/^unprivileged: //p' <<<"$conf")
mapfile -t idmaps < <(sed -n 's/^lxc\.idmap: //p' <<<"$conf")
host_id() {
  local kind=$1 id=$2 map k c h n
  if [[ ${unprivileged:-0} != 1 ]]; then
    echo "$id"
    return
  fi
  if ((${#idmaps[@]} == 0)); then
    echo $((100000 + id))
    return
  fi
  for map in "${idmaps[@]}"; do
    read -r k c h n <<<"$map"
    if [[ $k == "$kind" ]] && ((id >= c && id < c + n)); then
      echo $((h + id - c))
      return
    fi
  done
  return 1
}
huid=$(host_id u "$backend_uid") || die "container $ct maps no host UID to $backend_uid (lxc.idmap)"
hgid=$(host_id g "$backend_uid") || die "container $ct maps no host GID to $backend_uid (lxc.idmap)"

# On NFS the server checks the uid, so root on this host or in the container may not even
# look into the directory: everything in it is done as the backend's user.
as_backend() { setpriv --reuid="$huid" --regid="$hgid" --clear-groups -- "$@"; }
as_backend_ct() { pct exec "$ct" -- setpriv --reuid="$backend_uid" --regid="$backend_uid" --clear-groups -- "$@"; }

marker_text="octopushy ct$ct"
# Whether the container sees the share at $target: the marker is there.
mounted_in_ct() {
  [[ $(as_backend_ct cat "$target/$marker_name" 2>/dev/null) == "$marker_text" ]]
}

# Fails unless the backend, as uid $backend_uid in the container, can write $target.
check_ct() {
  as_backend_ct sh -c ': >"$1" && rm -f "$1"' sh "$target/.octopushy-check-ct" ||
    die "uid $backend_uid cannot write $target in container $ct"
}

# check_backend [marker]: checks the backend can write its backup directory, once it answers,
# and with `marker`, that it sees the marker there.
check_backend() {
  if ! in_ct 'grep -q OCTOPUSHY_BACKUP_REQUIRE_MARKER compose.yaml'; then
    warn "$dir/compose.yaml in container $ct predates scheduled backups; the backend uses the share once octopushy-update moves it to a release with them"
    return 0
  fi
  local port
  port=$(in_ct "sed -n 's/^OCTOPUSHY_UI_PORT=//p' .env")
  for _ in $(seq 90); do
    in_ct "curl -fsS http://127.0.0.1:${port:-8081}/api/health" >/dev/null 2>&1 && break
    sleep 2
  done
  if [[ ${1:-} == marker ]]; then
    in_ct "docker compose exec -T backend test -f /var/lib/octopushy-backups/$marker_name" ||
      die "the backend does not see $marker_name in /var/lib/octopushy-backups, so it counts the share as missing"
    say "The backend sees the marker"
  fi
  in_ct 'docker compose exec -T backend sh -c '\'': >"$0" && rm -f "$0"'\'' /var/lib/octopushy-backups/.octopushy-check-backend' ||
    die "the backend cannot write /var/lib/octopushy-backups; see: pct exec $ct -- octopushy-compose logs backend"
  say "The backend can write its backup directory"
}

# write_env <line>...: .env without the backup settings, then the given lines.
write_env() {
  local env
  env=$(in_ct 'cat .env')
  {
    grep -v -e '^OCTOPUSHY_BACKUP_DIR=' -e '^OCTOPUSHY_BACKUP_LABEL=' \
      -e '^OCTOPUSHY_BACKUP_REQUIRE_MARKER=' -e '^# Set by octopushy-backup-share' <<<"$env" || true
    (($# == 0)) || printf '%s\n' "$@"
  } >"$work/env"
  pct push "$ct" "$work/env" "$dir/.env.new" --perms 0600
  in_ct 'mv .env.new .env'
}

ensure_local_dir() {
  in_ct "install -d -o $backend_uid -g $backend_uid -m 0700 backups"
}

# Stops Octopushy (the internal agent lets running applies finish), restarts the container so
# it mounts what its configuration says, and starts Octopushy again.
restart_ct() {
  say "Stopping Octopushy; the internal agent finishes running applies first"
  in_ct 'docker compose stop'
  say "Restarting container $ct"
  pct reboot "$ct"
  for _ in $(seq 60); do
    pct exec "$ct" -- docker info >/dev/null 2>&1 && break
    sleep 2
  done
  in_ct 'docker compose up -d'
}

restart_prompt="Octopushy stops for a minute or two; wait for running provision runs to finish first. Restart container $ct now?"

case $mode in
  check)
    if [[ -z $current ]]; then
      say "Container $ct has no backup share; the backend writes to $dir/backups in the container"
      check_backend
      exit 0
    fi
    say "Container $ct: lxc.mount.entry: $current"
    in_ct "grep -E '^OCTOPUSHY_BACKUP_(DIR|LABEL|REQUIRE_MARKER)=' .env" || true
    source=${current%% *}
    # pvesm status mounts the enabled network storages that are not mounted.
    pvesm status >/dev/null 2>&1 || true
    [[ $(as_backend cat "$source/$marker_name" 2>/dev/null) == "$marker_text" ]] ||
      die "this host does not see $source/$marker_name: the share is not mounted here (pvesm status), or not readable by uid $huid"
    say "This host sees the share and its marker"
    if ! mounted_in_ct; then
      warn "container $ct does not see the share at $target: it started while the share was missing. The backend counts it as missing and writes no backups."
      if [[ -t 0 || $yes == 1 ]] && confirm "$restart_prompt"; then
        restart_ct
        mounted_in_ct || die "container $ct still does not see the share at $target after the restart"
      else
        die "container $ct has to restart to mount the share; once no run is going: octopushy-backup-share $ct --check --yes"
      fi
    fi
    say "Container $ct sees the share"
    check_ct
    check_backend marker
    exit 0
    ;;

  remove)
    if ((!running)); then
      [[ -n $current ]] || { say "Container $ct has no backup share"; exit 0; }
      cat <<EOF

  container    $ct, stopped
  mount entry  ${current%% *}: deleted; the share and its files stay
  .env         unchanged: run this again once the container runs, to point it at $dir/backups

EOF
      confirm "Delete the mount entry?" || die "cancelled"
      lxc_entry delete
      say "Container $ct no longer mounts the share. Its backend finds no marker and writes no backups until you run: octopushy-backup-share $ct --remove (or --storage <another>) with the container running"
      exit 0
    fi
    share_line=none
    [[ -z $current ]] || share_line="${current%% *}: no longer mounted; the marker and the backups stay"
    [[ -n $current ]] || say "Container $ct has no backup share"
    cat <<EOF

  container    $ct
  backups      back to $dir/backups in the container, on this host
  share        $share_line
  restarts     the backend${current:+, and the container if you agree, to let go of the mount}

EOF
    confirm "Remove the backup share?" || die "cancelled"
    ensure_local_dir
    write_env
    [[ -z $current ]] || lxc_entry delete
    say "Restarting the backend"
    in_ct 'docker compose up -d --no-deps backend'
    check_backend
    if [[ -n $current ]] && pct exec "$ct" -- mountpoint -q "$target" 2>/dev/null; then
      if confirm "$target stays mounted, unused, until container $ct restarts. $restart_prompt"; then
        restart_ct
        check_backend
      else
        say "The share is let go at the next restart of container $ct"
      fi
    fi
    say "Backups of container $ct go to $dir/backups in the container again"
    exit 0
    ;;
esac

# Where the share comes from: an existing storage, or one for the NFS export.
storage_field() {
  pvesh get "/storage/$1" --output-format json 2>/dev/null |
    perl -MJSON::PP -0777 -ne "print decode_json(\$_)->{'$2'} // '' if length" || true
}
add_storage=0 server='' nfs_export=''
if [[ -n $nfs ]]; then
  [[ $nfs == *:/* ]] || die "give the export as server:/path, such as nas.home.arpa:/volume1/octopushy"
  server=${nfs%%:/*} nfs_export=/${nfs#*:/}
  server=${server#[} nfs_export=${nfs_export%/}
  server=${server%]} nfs_export=${nfs_export:-/}
  [[ $server =~ ^[A-Za-z0-9.:-]+$ ]] || die "not a server name or address: $server"
  [[ $nfs_export =~ ^/[^[:space:],]*$ ]] || die "not an export path: $nfs_export"
  existing=$(pvesh get /storage --output-format json | SERVER=$server EXPORT=$nfs_export perl -MJSON::PP -0777 -ne '
    for my $s (length ? @{ decode_json($_) } : ()) {
      print "$s->{storage}\n" if $s->{type} eq "nfs" && $s->{server} eq $ENV{SERVER} && $s->{export} eq $ENV{EXPORT};
    }' | head -n 1)
  if [[ -n $existing ]]; then
    [[ -z $storage || $storage == "$existing" ]] || die "storage $existing already mounts $server:$nfs_export; use --storage $existing"
    storage=$existing
  else
    storage=${storage:-$default_storage}
    [[ -z $(storage_field "$storage" type) ]] ||
      die "storage $storage already exists for something else; name a new one with --storage"
    add_storage=1
  fi
fi
[[ $storage =~ ^[A-Za-z][A-Za-z0-9._-]*$ ]] || die "not a storage ID: $storage"

if ((add_storage)); then
  stype=nfs spath=/mnt/pve/$storage
else
  stype=$(storage_field "$storage" type)
  spath=$(storage_field "$storage" path)
  [[ -n $stype ]] || die "storage $storage not found (pvesm status)"
  case $stype in
    nfs | cifs | cephfs | dir) ;;
    *) die "storage $storage ($stype) has no directory on this host; name an NFS, CIFS, CephFS or directory storage" ;;
  esac
  [[ -n $spath ]] || die "storage $storage has no path"
  if [[ $stype == nfs ]]; then
    server=$(storage_field "$storage" server) nfs_export=$(storage_field "$storage" export)
  fi
fi
share=$spath/octopushy-ct$ct
# An lxc.mount.entry is a line of fstab: fields are split at white space.
[[ $share =~ ^/[^[:space:]]+$ ]] || die "the storage path $spath holds white space, which lxc.mount.entry cannot take"
if [[ -z $label ]]; then
  if [[ $stype == nfs ]]; then label="nfs $server:${nfs_export%/}/octopushy-ct$ct"; else label="$stype $storage:octopushy-ct$ct"; fi
fi
[[ $label != *[\'$'\n\r']* ]] || die "the label would hold a ', give one with --label"

entry="$share ${target#/} none bind,optional,create=dir 0 0"
if [[ $current == "$entry" ]]; then
  entry_change="unchanged"
elif [[ -z $current ]]; then
  entry_change="added"
else
  entry_change="changed from ${current%% *}"
fi

cat <<EOF

  container    $ct
  storage      $storage ($stype)$( ((add_storage)) && echo ", added for NFS $server:$nfs_export with content backup")
  share        $share
  owner        uid $huid, gid $hgid (the backend's $backend_uid in the container), mode 0700
  marker       $marker_name, "$marker_text"
  mount        lxc.mount.entry to $target, optional: $entry_change
  label        $label
  restarts     the backend, and the container if it does not see the share yet (it asks)

EOF
confirm "Use this share for backups?" || die "cancelled"

if ((add_storage)); then
  say "Adding NFS storage $storage for $server:$nfs_export"
  # Content `backup` lets vzdump use the share too, in its own dump/ directory. No other
  # content type is offered, so Proxmox puts no disks, templates or ISOs there.
  pvesm add nfs "$storage" --server "$server" --export "$nfs_export" --content backup
fi

nfs_help() {
  cat >&2 <<EOF

The share must let uid $huid, gid $hgid write $share: that is the backend's uid
$backend_uid in container $ct, as this host sends it. For an NFS export, either
  - let this host's root keep its rights (no_root_squash; "no mapping" on most NAS) and
    run this again: it gives the directory to $huid:$hgid itself;
  - or create the directory on the NAS, owned by uid $huid and gid $hgid, mode 0700,
    or let that uid create it, in an export whose top directory it can write;
  - or map every user to that uid (all_squash,anonuid=$huid,anongid=$hgid), on an
    export kept for these backups.
See https://github.com/$repo/blob/main/deploy/proxmox/README.md#backups-to-a-nas
EOF
  exit 1
}

say "Preparing $share"
# pvesm status mounts a network storage that is not mounted yet.
pvesm status --storage "$storage" 2>/dev/null | awk 'NR > 1 { print $3 }' | grep -qx active ||
  die "storage $storage is not active on this host; see: pvesm status --storage $storage"
case $stype in
  nfs | cifs | cephfs) mountpoint -q "$spath" || die "$spath is not mounted; see: pvesm status --storage $storage" ;;
esac
[[ -d $spath && ! -L $spath ]] || die "$spath is not a directory"
[[ ! -L $share ]] || die "$share is a symbolic link"
# nfs_fail <message>: removes the directory this run created, while empty, and explains.
created=0
nfs_fail() {
  printf '\033[31merror:\033[0m %s\n' "$1" >&2
  if ((created)); then
    rmdir "$share" 2>/dev/null || as_backend rmdir "$share" 2>/dev/null || true
  fi
  nfs_help
}
if [[ ! -d $share ]]; then
  # As the backend's user first: under root_squash, a directory root made would belong to
  # the anonymous user, and nobody could give it to the backend.
  if as_backend mkdir "$share" 2>/dev/null || mkdir "$share" 2>/dev/null; then
    created=1
  else
    nfs_fail "cannot create $share"
  fi
fi
# Both fail under root_squash unless the backend's user owns the directory already.
chown "$huid:$hgid" "$share" 2>/dev/null || true
chmod 0700 "$share" 2>/dev/null || as_backend chmod 0700 "$share" 2>/dev/null || true
if ! as_backend sh -c ': >"$1" && rm -f "$1"' sh "$share/.octopushy-check-host" 2>/dev/null; then
  nfs_fail "uid $huid cannot write $share (owner and mode: $(stat -c '%u:%g %a' "$share"))"
fi
owner=$(stat -c '%u:%g %a' "$share")
[[ $owner == "$huid:$hgid 700" ]] ||
  warn "$share is $owner (uid:gid mode), not $huid:$hgid 700; the share maps owners itself"

say "Writing the marker $share/$marker_name"
as_backend sh -c 'umask 077 && printf "%s\n" "$2" >"$1.new" && mv -f "$1.new" "$1"' sh "$share/$marker_name" "$marker_text"

if [[ $current != "$entry" ]]; then
  say "Setting the lxc.mount.entry of container $ct"
  lxc_entry set "$entry"
fi

env_lines=("# Set by octopushy-backup-share." "OCTOPUSHY_BACKUP_DIR=$target"
  "OCTOPUSHY_BACKUP_LABEL='$label'" "OCTOPUSHY_BACKUP_REQUIRE_MARKER=true")
if mounted_in_ct && [[ $current == "$entry" ]]; then
  check_ct
  write_env "${env_lines[@]}"
  say "Restarting the backend"
  in_ct 'docker compose up -d --no-deps backend'
else
  # LXC mounts its entries when the container starts.
  confirm "Container $ct has to restart to mount the share. $restart_prompt" ||
    die "the share is mounted at the next start of container $ct; .env is unchanged until then. Once no run is going, run this command again"
  restart_ct
  # .env changes only once the share is there: the backend keeps its directory until then.
  mounted_in_ct || die "container $ct does not see the share at $target after the restart, so .env is unchanged; see: pct start $ct --debug, or the lxc.mount.entry in /etc/pve/lxc/$ct.conf"
  check_ct
  write_env "${env_lines[@]}"
  say "Restarting the backend"
  in_ct 'docker compose up -d --no-deps backend'
fi
check_backend marker
say "Backups of container $ct go to $share ($label)"
