#!/bin/bash

set -euo pipefail
umask 077

# pw-session.sh — shared resource lock for playwright-cli browser sessions.
#
# Playwright disables normal background throttling, so a hidden Bitsocial client
# page keeps doing P2P and rendering work after a check finishes. Agents
# verifying in parallel therefore stack whole browser engines on one machine.
# This wrapper permits one active Playwright browser at a time and records who
# holds it.
#
# The lock is machine-wide, not per-repository: the contended resource is RAM and
# CPU, so every checkout that ships this script shares a single slot. Set
# PLAYWRIGHT_RESOURCE_LOCK_DIR to isolate a lock (tests, or a deliberate second
# slot on a machine with headroom).
#
# Liveness comes from `playwright-cli list --all`, which reports `status: open`
# for a running browser. A lock whose recorded session is no longer open is
# stale, and is reclaimed automatically rather than blocking every later
# workflow. When playwright-cli cannot be queried the lock is left alone, so a
# broken CLI never silently disables the budget.
#
# The CLI lists a browser only once it is up, so a lock is also held while it is
# starting: its owner is not written yet, or the `open` that took it is still
# running. Both are bounded by a launch grace, so a crash or a reused PID cannot
# hold the slot for longer.
#
# PW_SESSION_POLL_SECONDS overrides how often `--wait` re-checks the slot.

usage() {
  cat <<'EOF'
Usage:
  ./scripts/pw-session.sh open [--wait[=SECONDS]] <session> [playwright-cli open arguments...]
  ./scripts/pw-session.sh close <session>
  ./scripts/pw-session.sh status
  ./scripts/pw-session.sh release <session>

One browser slot is shared by every worktree and repository on this machine.
Slot operations require Perl with its core flock support on macOS or Linux.

  open     Acquire the slot, then start the browser. Allows one second for a
           concurrent slot operation. Exits 75 if the slot is still busy.
           --wait polls until it frees (default 300s).
           A slot whose browser is gone is reclaimed automatically.
  close    Stop the named browser, then release its slot. A failed close keeps
           the reservation and returns the CLI exit status. If the lock was
           already lost, the browser close is still attempted. A same-named
           browser held from another workspace stays running.
  status   Report the holder and whether its browser is still running.
  release  Drop a lock without closing a browser. Normal cleanup uses `close`.
EOF
}

playwright_cli="${PLAYWRIGHT_CLI_BIN:-playwright-cli}"

# Resolved in order so an explicit override never depends on HOME being set:
# some sandboxes, CI runners, and test harnesses start without it.
if [ -n "${PLAYWRIGHT_RESOURCE_LOCK_DIR:-}" ]; then
  lock_dir="$PLAYWRIGHT_RESOURCE_LOCK_DIR"
elif [ -n "${XDG_CACHE_HOME:-}" ]; then
  lock_dir="$XDG_CACHE_HOME/bitsocial/playwright-session.lock"
elif [ -n "${HOME:-}" ]; then
  lock_dir="$HOME/.cache/bitsocial/playwright-session.lock"
else
  echo "pw-session: set HOME, XDG_CACHE_HOME, or PLAYWRIGHT_RESOURCE_LOCK_DIR so the lock has a home" >&2
  exit 1
fi

owner_file="$lock_dir/owner"
started_file="$lock_dir/started-at"
workspace_file="$lock_dir/workspace"
reclaim_dir="${lock_dir}.reclaim"
default_wait_seconds=300
poll_seconds="${PW_SESSION_POLL_SECONDS:-5}"
launch_grace_seconds=120

# The checkout that takes the lock; one outside a Git worktree is unusual but not
# an error. Agents in two worktrees can pick the same session name, and
# playwright-cli's session registry is shared between them, so `close` and
# `release` also require the lock to be held from this workspace.
workspace="$(git rev-parse --show-toplevel 2>/dev/null || pwd -P)"

validate_session() {
  local session="$1"

  if [[ ! "$session" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$ ]]; then
    echo "pw-session: session must be 1-40 characters using letters, numbers, '.', '_', or '-'" >&2
    exit 1
  fi
}

current_owner() {
  if [ -f "$owner_file" ]; then
    sed -n '1p' "$owner_file"
  fi
}

# Echoes `live`, `dead`, or `unknown` for a session name. `unknown` means the
# browser list could not be read, and callers must treat the lock as held.
session_state() {
  local session="$1" listing line current=''

  if ! listing="$("$playwright_cli" list --all 2>/dev/null)"; then
    echo unknown
    return 0
  fi

  # `playwright-cli list --all` prints a `- <session>:` header per browser,
  # followed by indented fields including `  - status: open|closed`.
  while IFS= read -r line; do
    case "$line" in
      '- '*':')
        current="${line#- }"
        current="${current%:}"
        ;;
      '  - status: open')
        if [ "$current" = "$session" ]; then
          echo live
          return 0
        fi
        ;;
    esac
  done <<<"$listing"

  echo dead
}

opener_pid() {
  sed -n '2p' "$owner_file" 2>/dev/null || true
}

# Prints the holder's workspace when the lock was taken from another checkout.
held_elsewhere() {
  local held

  held="$(sed -n '1p' "$workspace_file" 2>/dev/null || true)"
  [ -n "$held" ] && [ "$held" != "$workspace" ] && echo "$held"
}

lock_mtime() {
  local dir="${1:-$lock_dir}"

  stat -c %Y "$dir" 2>/dev/null || stat -f %m "$dir" 2>/dev/null
}

# Seconds since the lock directory last changed, which is when its metadata was
# written. Fails when the lock is gone.
lock_age() {
  local modified

  modified="$(lock_mtime)" || return 1
  echo $(($(date +%s) - modified))
}

# Identifies one lock instance, so a reclaim can tell the lock it judged stale
# from a fresh one created at the same path since. Empty when there is no lock.
# Takes the directory to read, the lock itself by default.
lock_record() {
  local dir="${1:-$lock_dir}" modified

  modified="$(lock_mtime "$dir")" || return 0
  printf '%s|%s|%s' "$modified" "$(cat "$dir/owner" 2>/dev/null || true)" "$(cat "$dir/started-at" 2>/dev/null || true)"
}

# Succeeds while a lock is within its launch grace and either has no owner yet
# or its opener is still running.
lock_starting() {
  local owner="$1" pid="$2" age

  age="$(lock_age)" || return 1
  [ "$age" -lt "$launch_grace_seconds" ] || return 1
  [ -z "$owner" ] && return 0
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] && kill -0 "$pid" 2>/dev/null
}

# Echoes `starting`, `live`, `dead`, or `unknown` for the current lock.
lock_state() {
  local owner="$1" pid="$2"

  if lock_starting "$owner" "$pid"; then
    echo starting
  elif [ -z "$owner" ]; then
    echo dead
  else
    session_state "$owner"
  fi
}

# Line 2 of the owner file is the PID of the `open` that took the lock; older
# copies of this script read line 1 only.
write_lock_metadata() {
  printf '%s\n%s\n' "$1" "$$" >"$owner_file" || return 1
  date -u '+%Y-%m-%dT%H:%M:%SZ' >"$started_file" || return 1
  printf '%s\n' "$workspace" >"$workspace_file"
}

print_status() {
  local owner started held_workspace state

  if [ ! -d "$lock_dir" ]; then
    echo "pw-session: browser slot is available"
    return 0
  fi

  owner="$(current_owner)"
  started="$(sed -n '1p' "$started_file" 2>/dev/null || true)"
  held_workspace="$(sed -n '1p' "$workspace_file" 2>/dev/null || true)"
  state="${1:-$(lock_state "$owner" "$(opener_pid)")}"

  case "$state" in
    starting) echo "pw-session: browser slot is held (browser starting)" ;;
    live) echo "pw-session: browser slot is held" ;;
    dead) echo "pw-session: browser slot is held by a stale lock" ;;
    *) echo "pw-session: browser slot is held (browser state unverifiable)" ;;
  esac

  echo "Session: ${owner:-unknown}"
  echo "Started: ${started:-unknown}"
  echo "Workspace: ${held_workspace:-unknown}"
  echo "Lock: $lock_dir"

  case "$state" in
    starting) echo "Browser: starting — the 'open' that took this slot is still launching it" ;;
    live) echo "Browser: running" ;;
    dead)
      echo "Browser: not running — the next 'open' reclaims this slot automatically"
      ;;
    *)
      echo "Browser: unverifiable — '$playwright_cli list --all' failed, so the lock is left alone"
      ;;
  esac
}

# Hold a kernel lock only during each slot operation. Perl's core flock works
# on macOS and Linux. The shell keeps the open file description and the kernel
# unlocks it on exit, even after SIGKILL. The stable guard file is never removed.
with_slot_guard() (
  local mode="$1"
  shift
  mkdir -p "$(dirname "$lock_dir")" || exit 1
  exec 9>>"${lock_dir}.flock" || exit 1
  perl -MFcntl=:flock -e '
    if ($ARGV[0] eq "try") {
      $SIG{ALRM} = sub { warn "pw-session: another slot operation is still in progress\n"; exit 75 };
      alarm 1;
    }
    flock(STDIN, LOCK_EX) or die "pw-session: could not lock slot guard: $!\n";
    alarm 0;
  ' "$mode" <&9 || exit $?
  "$@" 9>&-
)

# Other checkouts may still use the directory-based reclaim turn. Recheck
# identity on both sides of the rename when interoperating with older wrappers.
reclaim_stale_lock() {
  local owner="$1" judged="$2" staged="${lock_dir}.stale.$$"

  mkdir "$reclaim_dir" 2>/dev/null || return 0
  if [ -n "$judged" ] && [ "$(lock_record)" = "$judged" ] && mv "$lock_dir" "$staged" 2>/dev/null; then
    if [ "$(lock_record "$staged")" = "$judged" ]; then
      rm -rf "$staged"
      echo "pw-session: reclaimed stale slot from '$owner' (its browser is no longer running)" >&2
    elif [ -e "$lock_dir" ] || ! mv "$staged" "$lock_dir" 2>/dev/null; then
      echo "pw-session: a lock that replaced the stale one could not be put back; it is at $staged" >&2
    fi
  fi
  rmdir "$reclaim_dir"
}

try_acquire() {
  local session="$1" record owner state

  if [ -d "$lock_dir" ]; then
    record="$(lock_record)"
    owner="$(current_owner)"
    state="$(lock_state "$owner" "$(opener_pid)")"
    if [ "$state" != dead ]; then
      print_status "$state" >&2
      return 75
    fi
    reclaim_stale_lock "${owner:-unknown}" "$record"
  fi

  if ! mkdir "$lock_dir" 2>/dev/null; then
    print_status >&2
    echo "pw-session: could not reclaim the stale slot at $lock_dir; inspect it before retrying" >&2
    if [ -d "$reclaim_dir" ]; then
      echo "pw-session: another reclaim is running or was interrupted: $reclaim_dir" >&2
    fi
    return 75
  fi
  if ! write_lock_metadata "$session"; then
    echo "pw-session: could not record the owner at $lock_dir" >&2
    rm -f "$owner_file" "$started_file" "$workspace_file"
    rmdir "$lock_dir"
    return 1
  fi
  echo "pw-session: acquired browser slot for '$session'"
}

acquire() {
  local session="$1" wait_seconds="$2" status

  validate_session "$session"
  SECONDS=0
  while true; do
    if with_slot_guard try try_acquire "$session"; then
      return 0
    else
      status=$?
    fi
    [ "$status" -eq 75 ] || return "$status"

    if [ "$wait_seconds" -gt 0 ] && [ "$SECONDS" -lt "$wait_seconds" ]; then
      echo "pw-session: retrying in ${poll_seconds}s (waited ${SECONDS}s of ${wait_seconds}s)" >&2
      sleep "$poll_seconds"
      continue
    fi

    if [ "$wait_seconds" -gt 0 ]; then
      echo "pw-session: gave up after ${wait_seconds}s; do not bypass the lock" >&2
    else
      echo "pw-session: slot unavailable; do not bypass the lock" >&2
    fi
    return 75
  done
}

release() {
  local session="$1" owner elsewhere

  validate_session "$session"
  if [ ! -d "$lock_dir" ]; then
    echo "pw-session: browser slot is already available"
    return 0
  fi

  owner="$(current_owner)"
  if [ "$owner" != "$session" ]; then
    echo "pw-session: '$session' cannot release the slot held by '${owner:-unknown}'" >&2
    if [ -n "$owner" ] && [ "$(lock_state "$owner" "$(opener_pid)")" = dead ]; then
      echo "pw-session: that lock is stale; the next 'open' reclaims it automatically" >&2
    fi
    return 1
  fi

  if elsewhere="$(held_elsewhere)"; then
    echo "pw-session: '$session' is held from another workspace ($elsewhere); release it from there" >&2
    return 1
  fi

  rm -f "$owner_file" "$started_file" "$workspace_file"
  rmdir "$lock_dir"
  echo "pw-session: released browser slot for '$session'"
}

close_session() {
  local session="$1" owner elsewhere close_status
  validate_session "$session"

  # Cleanup must always stop the browser, even when the lock was lost, so a
  # failed workflow cannot strand a running engine.
  owner="$(current_owner)"
  # The same name held from another workspace is that holder's browser.
  if [ "$owner" = "$session" ] && elsewhere="$(held_elsewhere)"; then
    echo "pw-session: '$session' is held from another workspace ($elsewhere); not closing it from $workspace" >&2
    exit 1
  fi
  close_status=0
  "$playwright_cli" -s="$session" close || close_status=$?
  if [ "$close_status" -ne 0 ]; then
    echo "pw-session: closing browser '$session' exited $close_status" >&2
    return "$close_status"
  fi

  if [ -z "$owner" ]; then
    echo "pw-session: browser slot was already free; closed '$session' anyway"
  elif [ "$owner" = "$session" ]; then
    release "$session"
  else
    echo "pw-session: closed '$session'; left the slot held by '$owner' untouched" >&2
  fi
}

command="${1:-}"
case "$command" in
  open)
    shift
    wait_seconds=0
    session=''
    open_args=()

    # `--wait` is accepted anywhere so `open <session> --wait` is not a silent
    # no-op. `playwright-cli open` has no --wait of its own, so nothing that
    # belongs to it is swallowed here. The first bare argument is the session;
    # the rest pass through untouched.
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --wait)
          wait_seconds="$default_wait_seconds"
          ;;
        --wait=*)
          wait_seconds="${1#--wait=}"
          if [[ ! "$wait_seconds" =~ ^[0-9]+$ ]]; then
            echo "pw-session: --wait expects a whole number of seconds" >&2
            exit 1
          fi
          ;;
        *)
          if [ -z "$session" ]; then
            session="$1"
          else
            open_args+=("$1")
          fi
          ;;
      esac
      shift
    done

    if [ -z "$session" ]; then
      usage >&2
      exit 1
    fi

    acquire "$session" "$wait_seconds"
    # Guarded expansion: Bash 3.2 (macOS /bin/bash) errors on an empty array
    # under `set -u`.
    if ! "$playwright_cli" -s="$session" open ${open_args[@]+"${open_args[@]}"}; then
      with_slot_guard wait release "$session"
      exit 1
    fi
    ;;
  close)
    session="${2:-}"
    if [ -z "$session" ] || [ "$#" -ne 2 ]; then
      usage >&2
      exit 1
    fi
    with_slot_guard wait close_session "$session"
    ;;
  status)
    if [ "$#" -ne 1 ]; then
      usage >&2
      exit 1
    fi
    with_slot_guard wait print_status
    ;;
  release)
    session="${2:-}"
    if [ -z "$session" ] || [ "$#" -ne 2 ]; then
      usage >&2
      exit 1
    fi
    with_slot_guard wait release "$session"
    ;;
  *)
    usage >&2
    exit 1
    ;;
esac
