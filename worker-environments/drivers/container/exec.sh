# The container driver's exec face:
#   sh exec.sh <runtime> <state folder> exec [--env NAME]... [--failure-file PATH] <id> -- <command> [argument]...
# A shell script, so that an orchestrator needs no Node program for each
# command it runs. This process's own streams become the command's, and its
# exit code comes back.
WORKENV_RUNTIME=$1
WORKENV_STATE=$2
if [ "$3" != exec ]; then
  echo "sh exec.sh <runtime> <state folder> exec ..." >&2
  exit 64
fi
shift 3
. "${0%/*}/../exec-arguments.sh"

# The name and the files are the ledger's (ledger.ts, nameOf and FileLedger).
WORKENV_CONTAINER=workenv-$(printf %s "$WORKENV_ID" | { sha256sum 2>/dev/null || shasum -a 256; } | cut -c1-32)
WORKENV_KEPT=$WORKENV_STATE/$WORKENV_CONTAINER
[ ! -e "$WORKENV_KEPT/destroyed" ] || refused id "this environment was destroyed"
WORKENV_USER=
[ ! -e "$WORKENV_KEPT/user" ] || WORKENV_USER=$(cat "$WORKENV_KEPT/user")
WORKENV_TAG=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')

# Ends every process that carries this exec's tag. A runtime's client leaves
# its command running when the client ends, and a command can have children,
# which inherit the tag.
# shellcheck disable=SC2016
WORKENV_SWEEP='
sweep() {
  hit=1
  for process in /proc/[0-9]*; do
    if grep -qs "WORKENV_EXEC=$1" "$process/environ"; then
      kill "-$2" "${process#/proc/}" 2>/dev/null && hit=0
    fi
  done
  return $hit
}
sweep "$1" TERM || exit 1
for turn in 1 2 3 4 5 6 7 8 9 10; do
  sleep 0.1
  sweep "$1" 0 || exit 0
done
sweep "$1" KILL
exit 0
'
# As the command's own user: root in a container cannot read the variables of
# another user's processes, so it would not find the tag.
sweep() {
  "$WORKENV_RUNTIME" exec ${WORKENV_USER:+--user "$WORKENV_USER"} "$WORKENV_CONTAINER" /bin/sh -c "$WORKENV_SWEEP" workenv "$WORKENV_TAG" \
    </dev/null >/dev/null 2>&1
}

stop() {
  trap '' TERM INT HUP
  sweep
  WORKENV_FOUND=$?
  # A moment for the client to pass on the command's last output.
  for WORKENV_TURN in 1 2 3 4 5; do
    kill -0 "$WORKENV_CLIENT" 2>/dev/null || break
    sleep 0.1
  done
  kill -9 "$WORKENV_CLIENT" 2>/dev/null
  # The runtime may still have been starting the command.
  [ "$WORKENV_FOUND" = 0 ] || sweep
  exit "$1"
}

# The shell inside gives a command that is missing its usual 127, where runtimes differ.
# shellcheck disable=SC2016
set -- "$WORKENV_CONTAINER" /bin/sh -c 'cd -- "$WORKENV_WORKSPACE" && exec "$@"' workenv "$@"
for WORKENV_NAME in $WORKENV_NAMES; do set -- --env "$WORKENV_NAME" "$@"; done
[ -z "$WORKENV_USER" ] || set -- --user "$WORKENV_USER" "$@"

WORKENV_CLIENT=
trap 'stop 143' TERM
trap 'stop 130' INT
trap 'stop 129' HUP
# A background command loses its input unless it is named.
exec 3<&0
"$WORKENV_RUNTIME" exec --interactive --env "WORKENV_EXEC=$WORKENV_TAG" "$@" <&3 3<&- &
WORKENV_CLIENT=$!
exec 3<&-
wait "$WORKENV_CLIENT"
WORKENV_CODE=$?
[ "$WORKENV_CODE" != 0 ] || exit 0

# Any other code can be the command's own or the runtime's, so ask whether the environment is still there.
[ ! -e "$WORKENV_KEPT/destroyed" ] || refused id "this environment was destroyed"
if WORKENV_ABOUT=$("$WORKENV_RUNTIME" inspect "$WORKENV_CONTAINER" 2>&1 </dev/null); then
  # Docker and Podman write "Running": true, and Apple's runtime "state": "running".
  if printf %s "$WORKENV_ABOUT" | grep -Eq '"Running": ?true|"state" ?: ?"running"'; then exit "$WORKENV_CODE"; fi
  lost "the environment has stopped" false
fi
if printf %s "$WORKENV_ABOUT" | grep -Eiq 'no such (container|object)|not found'; then
  refused id "no such environment"
fi
lost "$WORKENV_RUNTIME does not answer" true
