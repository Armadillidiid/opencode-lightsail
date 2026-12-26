#!/bin/bash
set -u
PF="__OPENCODE_SECRETS_PATH__"; WS="__OPENCODE_WORKSPACE__"; U="s3://__BUCKET__/__TAILSCALE_AUTH_KEY_OBJECT__"; R="__REGION__"
source "__TAILSCALE_SETUP_SCRIPT__" 2>/dev/null||true
PW="$(awk '/^OPENCODE_PASSWORD=/{sub(/^OPENCODE_PASSWORD=/, ""); print; exit}' "${PF}" 2>/dev/null|tr -d '\r')"; C=0; F=0
if declare -F state_matches_desired >/dev/null&&st="$(cat "$S" 2>/dev/null)"&&state_matches_desired "$st"&&live="$(timeout 3 tailscale serve status --json 2>/dev/null)"&&n="$(normalize_serve_status "$live" 2>/dev/null)"; then a="$(classify_live_state "$n" "$HP" "$P" "$G" "$A")"; case "$a" in adopt:serve) C=1;; adopt:funnel) funnel_enabled "$n" "$HP"&&{ C=1; F=1; };; esac; fi
printf 'Server Password: %s\nWorkspace: %s\nService Status:\nopencode.service: %s\ntailscaled.service: %s\n' "${PW:-unavailable}" "$WS" "$(systemctl is-active opencode.service 2>/dev/null||true)" "$(systemctl is-active tailscaled.service 2>/dev/null||true)"
if [ "$C" = 1 ]; then URL="https://${H}"; [ "$P" = 443 ]||URL+=":${P}"; [ "$F" = 1 ]&&printf 'WARNING: Tailscale Funnel is public; anyone with the URL can reach OpenCode.\n'; printf "OpenCode URL: %s\nopencode pair --url %s\nOPENCODE_PASSWORD='<server-password>' opencode --server %s\n" "${URL}" "${URL}" "${URL}"; else printf 'Tailscale Serve not configured\naws s3 cp <key> %s --region %s\nsudo __TAILSCALE_SETUP_SCRIPT__ apply\n' "${U}" "${R}"; fi
exit 0
