#!/bin/bash
# Tailscale Serve/Funnel setup helper for an OpenCode instance.
# Template placeholders are substituted by the deployment renderer.

# Run with strict shell settings only when executed directly. Sourcing the file
# is supported so individual functions can be tested in isolation.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  set -euo pipefail
  umask 077
fi

# Rendered configuration values.
R="__REGION__"
K="__TAILSCALE_AUTH_KEY_PARAMETER_NAME__"
H="__TAILSCALE_HOSTNAME__"
A="__TAILSCALE_ACCESS__"
P="__TAILSCALE_HTTPS_PORT__"
S="__TAILSCALE_SERVE_STATE_PATH__"
L="__TAILSCALE_LOCK_PATH__"
W="__TAILSCALE_SETUP_SCRIPT__"

G="http://127.0.0.1:__OPENCODE_PORT__"
HP="$H:$P"
SHORT_NAME="${H%%.*}"
EXPECTED_SUFFIX="${H#*.}"

FS=()
DS=()

fail() {
  echo "$*" >&2
  exit 1
}

auth_fail() {
  cleanup
  fail "$1"
}

p() {
  echo "$1"
}

usage() {
  p "apply [--reauth]|remove|status"
}

# Evaluate a jq expression with jq's exit status reflecting the result.
J() {
  jq -e "${@:2}" >/dev/null 2>&1 <<<"$1"
}

TS() {
  tailscale status --json 2>/dev/null
}

# Remove sensitive temporary files, preferring secure shred when available.
cleanup() {
  local file
  for file in "${FS[@]}"; do
    if command -v shred >/dev/null 2>&1; then
      shred -u "$file" 2>/dev/null || rm -f "$file"
    else
      rm -f "$file"
    fi
  done
  rm -rf "${DS[@]}"
  FS=()
  DS=()
}

acquire_lock() {
  exec 9>"$L"
  flock -n 9 || fail "another tailscale-setup command is running; wait for it to finish"
}

# Validate and normalize tailscale serve status into a compact object with all
# three top-level maps present. Reject malformed or non-object input.
normalize_serve_status() {
  local normalized
  [[ ${1:-} == *[![:space:]]* ]] || set -- '{}'
  normalized="$(
    jq -ce '
      if type == "object"
         and all(.Web, .TCP, .AllowFunnel; . == null or type == "object")
      then {Web:(.Web//{}),TCP:(.TCP//{}),AllowFunnel:(.AllowFunnel//{})}
      else error
      end
    ' <<<"$1" 2>/dev/null
  )" || return 1
  p "$normalized"
}

# True only when the host has exactly one "/" handler with the expected target.
handler_is_exact() {
  J "$1" --arg h "$2" --arg t "$3" '
    ((.Web // {})[$h].Handlers // {}) as $x
    | ($x | keys) == ["/"]
      and (
        (($x["/"].Proxy // "") | sub("/+$"; ""))
        == ($t | sub("/+$"; ""))
      )
  '
}

# True when another web listener already claims the same HTTPS port.
port_has_foreign_web() {
  J "$1" --arg h "$2" --arg s ":$3" '
    (.Web // {})
    | keys
    | any(. != $h and endswith($s))
  '
}

# True when Funnel is explicitly enabled for this host.
funnel_enabled() {
  J "$1" --arg h "$2" '
    ((.AllowFunnel // {})[$h] == true)
  '
}

# Decide what must happen to reach the desired Serve/Funnel state without
# overwriting foreign listeners or unexpected handlers.
classify_live_state() {
  if [[ ! ${5:-} =~ ^(serve|funnel)$ ]]; then
    p refuse:invalid-access
    return
  fi

  jq -r --arg h "$2" --arg p "$3" --arg t "$4" --arg a "$5" '
    if type != "object" then
      "refuse:malformed"
    else
      (.Web // {}) as $w
      | (.TCP // {}) as $c
      | (.AllowFunnel // {}) as $f
      | ($w[$h].Handlers // {}) as $x
      | ($t | sub("/+$"; "")) as $tt
      | if ($w | keys | any(. != $h and endswith(":" + $p))) then
          "refuse:web-port-collision"
        elif ($c | has($p)) and ($c[$p].HTTPS != true) then
          "refuse:tcp-port-collision"
        elif ($c | has($p)) and ($w[$h] == null) then
          "refuse:orphan-tcp"
        elif $w[$h] == null then
          "create:" + $a
        elif (
          ($x | keys != ["/"])
          or (($x["/"].Proxy // "" | sub("/+$"; "")) != $tt)
        ) then
          "refuse:handler-drift"
        elif $c[$p].HTTPS != true then
          "refuse:inconsistent-tcp"
        elif $a == "serve" then
          (if $f[$h] == true then "refuse:funnel-public" else "adopt:serve" end)
        else
          (if $f[$h] == true then "adopt:funnel" else "enable:funnel" end)
        end
    end
  ' <<<"$1" 2>/dev/null || p refuse:malformed
}

# Check that the ownership state file describes exactly the desired config.
state_matches_desired() {
  local hostname="${2:-$H}"
  local hostport="${3:-$HP}"
  local port="${4:-$P}"
  local access="${5:-$A}"
  local target="${6:-$G}"

  [ -n "${1:-}" ] && J "$1" \
    --arg h "$hostname" \
    --arg hp "$hostport" \
    --argjson p "$port" \
    --arg a "$access" \
    --arg t "$target" '
      .version == 1
      and .hostname == $h
      and .hostport == $hp
      and .port == $p
      and .access == $a
      and .target == $t
    '
}

# Map the live classification to a safe removal decision.
classify_remove_state() {
  local classification
  classification="$(classify_live_state "$1" "$2" "$3" "$4" "$5")"
  case "$classification" in
    adopt:serve)
      p remove:serve
      ;;
    adopt:funnel)
      p remove:funnel
      ;;
    create:*|refuse:orphan-tcp)
      p refuse:handler-drift
      ;;
    enable:funnel|refuse:funnel-public)
      p refuse:visibility-mismatch
      ;;
    refuse:tcp-port-collision)
      p refuse:inconsistent-tcp
      ;;
    refuse:invalid-access)
      p refuse:malformed
      ;;
    *)
      p "$classification"
      ;;
  esac
}

# Does a certificate domain cover the configured hostname? Supports exact
# names, wildcard certificates, and label-boundary suffix matching.
cert_domain_covers() {
  local hostname="${1:-}"
  local domain="${2:-}"
  local suffix
  local query

  [[ -n $hostname && -n $domain ]] || return 1
  [[ $hostname == "$domain" ]] && return 0

  if [[ $domain == \*.* ]]; then
    suffix="${domain#*.}"
    query="${hostname%."$suffix"}"
    [[ -n $suffix \
      && $suffix != *"*"* \
      && $hostname == *."$suffix" \
      && -n $query \
      && ! $query =~ \. ]]
    return
  fi

  [[ $hostname == *."$domain" && -n ${hostname%."$domain"} ]]
}

# Compare semantic versions numerically, using dpkg when installed and a
# portable version sort otherwise. Returns 2 for malformed versions.
version_at_least() {
  local version="${1:-}"
  local minimum="${2:-1.52.0}"
  local semver_pattern='^[0-9]+\.[0-9]+\.[0-9]+$'

  version="${version%%[-+]*}"
  [[ $version =~ $semver_pattern && $minimum =~ $semver_pattern ]] || return 2

  if command -v dpkg >/dev/null; then
    dpkg --compare-versions "$version" ge "$minimum"
    return
  fi

  printf '%s\n%s\n' "$minimum" "$version" | sort -V -C
}

tailscale_version() {
  if command -v tailscale >/dev/null; then
    tailscale version | awk 'NR==1 {print $1}' || true
  fi
}

# Install or upgrade Tailscale through the official package repository.
install_tailscale() {
  local codename
  local temp_dir
  local entry
  local name
  local suffix

  codename="$(. /etc/os-release && echo "${VERSION_CODENAME:-}")"
  [[ "$codename" =~ ^[a-z]+$ ]] || fail

  temp_dir="$(mktemp -d)"
  DS+=("$temp_dir")

  for entry in key:.noarmor.gpg list:.tailscale-keyring.list; do
    IFS=: read -r name suffix <<<"$entry"
    curl -fsSL --retry 3 --retry-delay 2 \
      "https://pkgs.tailscale.com/stable/ubuntu/$codename$suffix" \
      -o "$temp_dir/$name"
    [ -s "$temp_dir/$name" ]
  done

  install -m 0644 -o root -g root \
    "$temp_dir/key" /usr/share/keyrings/tailscale-archive-keyring.gpg
  install -m 0644 -o root -g root \
    "$temp_dir/list" /etc/apt/sources.list.d/tailscale.list

  rm -rf "$temp_dir"
  export DEBIAN_FRONTEND=noninteractive
  apt-get -o DPkg::Lock::Timeout=300 update -y
  apt-get -o DPkg::Lock::Timeout=300 install -y tailscale
}

ensure_tailscale() {
  local version
  version="$(tailscale_version)"
  if [ -z "$version" ] || ! version_at_least "$version" 1.52.0; then
    install_tailscale
    version="$(tailscale_version)"
    [ -n "$version" ] && version_at_least "$version" 1.52.0 \
      || fail "need >=1.52.0; apt-cache policy tailscale"
  fi
}

# Poll tailscaled status until the jq predicate succeeds or the deadline passes.
# O is intentionally global so callers can inspect the last status payload.
wait_for() {
  local seconds="$1"
  local predicate="$2"
  local deadline=$((SECONDS + seconds))

  while [ "$SECONDS" -lt "$deadline" ]; do
    O="$(TS || true)"
    if jq -e "$predicate" >/dev/null 2>&1 <<<"$O"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# Verify that the node is running with the expected Tailscale identity, tag,
# MagicDNS suffix, and DNS settings.
verify_node() {
  local output
  output="$(TS)" || fail "journalctl -u tailscaled.service -n 100 --no-pager"

  jq -e --arg h "$H" --arg s "$EXPECTED_SUFFIX" '
    .BackendState == "Running"
    and ((.Self.DNSName // "") | rtrimstr(".")) == $h
    and ((.Self.Tags // []) | arrays | index("__TAILSCALE_NODE_TAG__"))
    and ((.CurrentTailnet.MagicDNSSuffix // "") | rtrimstr(".")) == $s
    and (.CurrentTailnet.MagicDNSEnabled | . == null or . == true)
  ' <<<"$output" >/dev/null 2>&1 && return 0

  {
    echo "expected $H $EXPECTED_SUFFIX __TAILSCALE_NODE_TAG__; got $(jq -c '[.Self.DNSName,.CurrentTailnet.MagicDNSSuffix,.Self.Tags]' <<<"$output" 2>/dev/null)"
    echo "delete old device (admin) or new tagged key: sudo $W apply --reauth; remove"
  } >&2
  exit 1
}

# Fetch the one-time auth key directly from Parameter Store into a root-only
# temporary directory, validate it, and strip CR/LF. The key is never printed
# or logged; temp files are shredded on exit.
fetch_auth_key() {
  local temp_dir
  local out_path
  local err_path
  local raw_path
  local key_path
  local error
  local parameter_type
  local value_file

  temp_dir="$(mktemp -d /run/opencode-tailscale.XXXXXX)" || fail "cannot create temp dir"
  chmod 0700 "$temp_dir"
  DS+=("$temp_dir")

  out_path="$temp_dir/out"
  err_path="$temp_dir/err"
  raw_path="$temp_dir/r"
  key_path="$temp_dir/k"
  : >"$out_path"
  : >"$err_path"
  : >"$raw_path"
  : >"$key_path"
  chmod 0600 "$out_path" "$err_path" "$raw_path" "$key_path"
  FS+=("$out_path" "$err_path" "$raw_path" "$key_path")

  if ! aws ssm get-parameter --name "$K" --with-decryption --output json --region "$R" >"$out_path" 2>"$err_path"; then
    error="$(cat "$err_path" 2>/dev/null || true)"
    if grep -q 'ParameterNotFound' <<<"$error"; then
      auth_fail "missing SSM Parameter Store auth key \"$K\" in $R; create it as a SecureString (for example: aws ssm put-parameter --name \"$K\" --type SecureString --value file://tailscale-auth.key --region $R), then run sudo $W apply"
    fi
    if grep -Eiq 'KMS|Decrypt|IncorrectKey|InvalidKey|KMSInvalidStateException' <<<"$error"; then
      auth_fail "cannot decrypt SSM parameter \"$K\" in $R; ensure the instance role has ssm:GetParameter on the exact parameter ARN and can decrypt with the default aws/ssm key: $error"
    fi
    if grep -Eiq 'AccessDenied|Access Denied|Forbidden|403|Unauthorized|NotAuthorized' <<<"$error"; then
      auth_fail "access denied reading SSM parameter \"$K\" in $R; ensure the instance role has ssm:GetParameter on the exact parameter ARN: $error"
    fi
    auth_fail "cannot read SSM auth key parameter \"$K\" in $R; check the instance role ssm:GetParameter permission and that the parameter exists: $error"
  fi

  parameter_type="$(jq -r '.Parameter.Type // empty' "$out_path" 2>/dev/null || true)"
  if [ -n "$parameter_type" ] && [ "$parameter_type" != "SecureString" ]; then
    auth_fail "SSM parameter \"$K\" in $R is type $parameter_type, not SecureString; store the Tailscale auth key as a SecureString (for example: aws ssm put-parameter --name \"$K\" --overwrite --type SecureString --value file://tailscale-auth.key --region $R)"
  fi

  value_file="$temp_dir/value"
  : >"$value_file"
  chmod 0600 "$value_file"
  FS+=("$value_file")
  if ! jq -er '.Parameter.Value' "$out_path" >"$value_file" 2>/dev/null; then
    auth_fail "SSM parameter \"$K\" in $R returned an unexpected response without Parameter.Value; store the Tailscale auth key as a SecureString"
  fi
  tr -d '\r\n' <"$value_file" >"$raw_path"
  if [ ! -s "$raw_path" ]; then
    auth_fail "SSM parameter \"$K\" in $R is empty; store the Tailscale auth key as a SecureString"
  fi
  tr -d '\r\n' <"$raw_path" >"$key_path"
  if [ ! -s "$key_path" ]; then
    auth_fail "SSM parameter \"$K\" in $R is empty after trimming CR/LF; store the Tailscale auth key as a SecureString"
  fi
  KEY_FILE="$key_path"
}

check_cert_domains() {
  local domain
  for domain in $(TS | jq -r '.CertDomains[]?' 2>/dev/null); do
    if cert_domain_covers "$H" "$domain"; then
      return 0
    fi
  done
  fail "enable MagicDNS and HTTPS Certificates in admin"
}

live_status() {
  local raw
  raw="$(timeout 90 tailscale serve status --json 2>/dev/null)" || return 1
  normalize_serve_status "$raw"
}

show_state_and_live() {
  {
    cat "$S" 2>/dev/null || echo absent
    live_status 2>/dev/null || echo unavailable
  } >&2
}

refuse() {
  show_state_and_live
  echo "no reset/overwrite;tailscaleHttpsPort=8443/10000;remove" >&2
  fail "$1"
}

warn_funnel() {
  echo "WARNING: Tailscale Funnel is public; anyone with the URL can reach OpenCode; Tailscale advises against Funnel for sensitive data; admin; --yes can't approve" >&2
}

write_state() {
  local temp_file
  temp_file="$(mktemp "$S.XXXXXX")"
  printf '{"version":1,"hostname":"%s","hostport":"%s","port":%s,"access":"%s","target":"%s"}\n' \
    "$H" "$HP" "$P" "$A" "$G" >"$temp_file"
  chmod 0600 "$temp_file"
  mv -f "$temp_file" "$S"
}

# Classify current live status for the configured desired access mode.
cl() {
  local normalized
  normalized="$(live_status)" || return 1
  classify_live_state "$normalized" "$HP" "$P" "$G" "$A"
}

apply_serve() {
  local initial
  local after

  if [ "$A" = funnel ]; then
    warn_funnel
  fi

  initial="$(cl)" || fail serve

  case "$initial" in
    create:*|enable:funnel)
      if [ "$A" = serve ]; then
        timeout 90 tailscale serve --bg --yes --https="$P" "$G" || fail serve
      else
        timeout 90 tailscale funnel --bg --yes --https="$P" "$G" || fail funnel
      fi

      after="$(cl)" || fail serve
      if [ "$A" = serve ]; then
        [ "$after" = adopt:serve ] || refuse "$after"
      else
        if [ "$after" != adopt:funnel ]; then
          case "$after" in
            refuse:*)
              refuse "$after"
              ;;
            *)
              warn_funnel
              fail funnel
              ;;
          esac
        fi
      fi
      write_state
      ;;
    adopt:*)
      after="$(cl)" || fail serve
      [ "$after" = "$initial" ] || refuse "$after"
      write_state
      ;;
    refuse:*)
      refuse "$initial"
      ;;
    *)
      fail "$initial"
      ;;
  esac
}

run_up() {
  tailscale up \
    --auth-key="file:${KEY_FILE}" \
    --hostname="${SHORT_NAME}" \
    --advertise-tags="__TAILSCALE_NODE_TAG__" \
    --timeout=60s \
    "$@"
}

run_apply() {
  local reauth=0
  local force_reauth=""
  local backend_state

  [ "$#" -le 1 ] || fail usage
  if [ "$#" = 1 ]; then
    [ "$1" = --reauth ] || fail option
    reauth=1
  fi

  case "$P" in
    443|8443|10000)
      ;;
    *)
      fail tailscaleHttpsPort
      ;;
  esac

  # An existing state path must be a regular, user-owned file that matches the
  # desired configuration; never overwrite foreign or stale ownership state.
  if [ -e "$S" ] || [ -L "$S" ]; then
    if ! { [ -f "$S" ] && [ ! -L "$S" ] && [ -O "$S" ] \
      && state_matches_desired "$(cat "$S" 2>/dev/null)"; }; then
      show_state_and_live
      fail state
    fi
  fi

  ensure_tailscale
  systemctl enable --now tailscaled.service

  if ! wait_for 60 '.BackendState=="Running" or .BackendState=="NeedsLogin"'; then
    echo "$O" >&2
    journalctl -u tailscaled.service -n 100 --no-pager >&2 || true
    exit 1
  fi

  backend_state="$(jq -r .BackendState <<<"$O" 2>/dev/null)"
  if [ "$reauth" = 0 ] && [ "$backend_state" = Running ]; then
    verify_node
  else
    fetch_auth_key
    if [ "$reauth" = 1 ]; then
      force_reauth=--force-reauth
    fi
    run_up $force_reauth || fail up
    wait_for 120 '.BackendState=="Running" and((.Self.DNSName//"")|length>0)' || fail timeout
    verify_node
  fi

  check_cert_domains
  apply_serve
}

run_remove() {
  local state_content
  local port
  local access
  local hostport
  local live
  local classification

  [ "$#" = 0 ] || fail args

  if [ ! -e "$S" ] && [ ! -L "$S" ]; then
    echo "no owned Tailscale Serve handler recorded"
    return 0
  fi

  state_content="$(cat "$S" 2>/dev/null)"
  if [ ! -f "$S" ] || [ -L "$S" ] || [ ! -O "$S" ] || [ -z "$state_content" ] \
    || ! J "$state_content" --arg h "$H" --arg t "$G" '
      .version == 1
      and .hostname == $h
      and (.port | IN(443, 8443, 10000))
      and (.access | IN("serve", "funnel"))
      and .target == $t
      and .hostport == ($h + ":" + (.port | tostring))
    '; then
    show_state_and_live
    fail state
  fi

  IFS=$'\t' read -r port access hostport <<<"$(jq -r '[.port,.access,.hostport] | @tsv' <<<"$state_content")"
  live="$(live_status)" || fail serve
  classification="$(classify_remove_state "$live" "$hostport" "$port" "$G" "$access")"

  case "$classification" in
    remove:serve)
      timeout 90 tailscale serve --https="$port" off || fail off
      ;;
    remove:funnel)
      timeout 90 tailscale funnel --https="$port" off || fail off
      ;;
    *)
      refuse "$classification"
      ;;
  esac

  live="$(live_status)" || fail serve
  J "$live" --arg h "$hostport" '((.Web // {}) | has($h)) | not' \
    || {
      show_state_and_live
      fail present
    }
  rm -f "$S"
}

main() {
  local c="${1:-}"

  case "$c" in
    --help|-h)
      usage
      return 0
      ;;
    apply|remove|status)
      ;;
    *)
      usage
      return 1
      ;;
  esac
  shift

  # Status is read-only and needs neither root nor the exclusive lock.
  if [ "$c" = status ]; then
    [ "$#" = 0 ] || fail args
    cat "$S" 2>/dev/null || true
    return
  fi

  [ "$(id -u)" = 0 ] || fail root
  trap cleanup EXIT
  acquire_lock
  "run_$c" "$@"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
