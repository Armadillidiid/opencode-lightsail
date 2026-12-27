#!/bin/bash
set -euo pipefail
umask 077
B="__BUCKET__"
R="__REGION__"
K="__TAILSCALE_SETUP_SCRIPT_OBJECT__"
AK="__TAILSCALE_AUTH_KEY_OBJECT__"
SHA="__TAILSCALE_SETUP_SCRIPT_SHA256__"
W="__TAILSCALE_SETUP_SCRIPT__"
U="s3://$B/$K"
I="${K#*/}"
I="${I%%/*}"
N=40
M=20
D=15
fail() {
  echo "$*" >&2
  exit 1
}
usage() {
  {
    echo "$1"
    echo "render: pnpm render:tailscale-setup [same -c flags] > tailscale-setup.rendered.sh"
    echo "upload: aws s3 cp tailscale-setup.rendered.sh $U --region $R"
    echo "auth key: aws s3 cp tailscale-auth.key s3://$B/$AK --region $R"
    echo "then rerun: sudo $W ${2:-apply}"
  } >&2
  exit 1
}
command -v aws >/dev/null 2>&1 || fail "aws CLI missing; wait for bootstrap"
command -v sha256sum >/dev/null 2>&1 || fail "sha256sum missing"
T="$(mktemp -d "${TMPDIR:-/tmp}/opencode-tailscale-setup.XXXXXX")"
chmod 0700 "$T"
trap 'rm -rf "$T"' EXIT
P="$T/s"
access_attempts=0
missing_attempts=0
while :; do
  rm -f "$P"
  if e="$(aws s3 cp "$U" "$P" --region "$R" 2>&1 >/dev/null)"; then
    break
  fi
  if grep -qiE 'AccessDenied|Access Denied|Forbidden|403' <<<"$e"; then
    access_attempts=$((access_attempts + 1))
    [ "$access_attempts" -lt "$N" ] || usage "access denied reading $U after $N attempts; grant: aws lightsail set-resource-access-for-bucket --bucket-name $B --resource-name $I --access allow --region $R" "$*"
    echo "[tailscale-setup] access to $U denied while permissions propagate (attempt $access_attempts/$N); retrying" >&2
    sleep "$D"
    continue
  fi
  if grep -q '(404)' <<<"$e"; then
    missing_attempts=$((missing_attempts + 1))
    [ "$missing_attempts" -lt "$M" ] || usage "tailscale setup script missing at $U" "$*"
    echo "waiting for setup script upload ($missing_attempts/$M)" >&2
    sleep "$D"
    continue
  fi
  fail "cannot download $U: $e"
done
a="$(sha256sum "$P" | awk '{print $1}')"
[ "$a" = "$SHA" ] || usage "tailscale setup script at $U does not match this deployment (sha256 $a, expected $SHA); stale or wrong-context object" "$*"
chmod 0700 "$P"
bash "$P" "$@"
