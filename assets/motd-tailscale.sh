#!/bin/bash
set -u

ESC="$(printf '\033')"
RESET="${ESC}[0m"
BOLD="${ESC}[1m"
CYAN="${ESC}[36m"
YELLOW="${ESC}[33m"
BLUE="${ESC}[94m"
GREEN="${ESC}[92m"
MAGENTA="${ESC}[35m"
RED="${ESC}[91m"

BUCKET="__BUCKET__"
REGION="__REGION__"
HOST="__TAILSCALE_HOSTNAME__"
ACCESS="__TAILSCALE_ACCESS__"
PORT="__TAILSCALE_HTTPS_PORT__"
STATE="__TAILSCALE_SERVE_STATE_PATH__"
SETUP="__TAILSCALE_SETUP_SCRIPT__"
AUTH_OBJ="__TAILSCALE_AUTH_KEY_OBJECT__"
SETUP_OBJ="__TAILSCALE_SETUP_SCRIPT_OBJECT__"
TARGET="http://127.0.0.1:__OPENCODE_PORT__"
HOSTPORT="${HOST}:${PORT}"
PASSWORD="$(awk '/^OPENCODE_PASSWORD=/{sub(/^OPENCODE_PASSWORD=/, ""); print; exit}' "__OPENCODE_SECRETS_PATH__" 2>/dev/null | tr -d '\r')"

MODE=""
if [ -f "${STATE}" ] && [ ! -L "${STATE}" ] && [ -O "${STATE}" ] &&
  state="$(cat "${STATE}" 2>/dev/null)" &&
  jq -e --arg h "${HOST}" --arg hp "${HOSTPORT}" --argjson p "${PORT}" --arg a "${ACCESS}" --arg t "${TARGET}" '
    .version==1 and .hostname==$h and .hostport==$hp and .port==$p
    and .access==$a and .target==$t
  ' <<<"${state}" >/dev/null 2>&1 &&
  live="$(timeout 3 tailscale serve status --json 2>/dev/null)"; then
  MODE="$(jq -r --arg h "${HOSTPORT}" --arg p "${PORT}" --arg t "${TARGET}" --arg a "${ACCESS}" '
    if type!="object" then empty else (.Web//{}) as $w | (.TCP//{}) as $c | (.AllowFunnel//{}) as $f | ($w[$h].Handlers//{}) as $x | ($t|sub("/+$";"")) as $tt
    | select(($w|keys|all(.==$h or(endswith(":"+$p)|not))) and ($c[$p].HTTPS==true) and (($x|keys)==["/"]) and ((($x["/"].Proxy//"")|sub("/+$";""))==$tt))
    | if $a=="serve" and $f[$h]!=true then "serve" elif $a=="funnel" and $f[$h]==true then "funnel" else empty end end
  ' <<<"${live}" 2>/dev/null)"
fi

printf '\n%s%sMOTD%s  %sOpenCode %s%s\n' "${BOLD}" "${CYAN}" "${RESET}" "${MAGENTA}" "__OPENCODE_VERSION__" "${RESET}"
printf '%s+--------------------------------------------------------------+%s\n' "${CYAN}" "${RESET}"
printf '%s|%s                    %sOpenCode Server Access%s                    %s|%s\n' "${CYAN}" "${RESET}" "${BOLD}" "${RESET}" "${CYAN}" "${RESET}"
printf '%s+--------------------------------------------------------------+%s\n\n' "${CYAN}" "${RESET}"

if [ "${MODE}" = "serve" ] || [ "${MODE}" = "funnel" ]; then
  URL="https://${HOST}"
  if [ "${PORT}" != "443" ]; then
    URL+=":${PORT}"
  fi
  printf '%sOpenCode URL:%s\n' "${YELLOW}" "${RESET}"
  printf '    %s%s%s\n\n' "${BLUE}" "${URL}" "${RESET}"
  if [ "${MODE}" = "funnel" ]; then
    printf '%sWARNING: Tailscale Funnel is public; anyone with the URL can reach OpenCode.%s\n\n' "${RED}" "${RESET}"
  fi
fi

printf '%sServer Password:%s\n' "${YELLOW}" "${RESET}"
printf '    %s%s%s\n\n' "${GREEN}" "${PASSWORD:-missing}" "${RESET}"

printf '%sService Status:%s\n' "${YELLOW}" "${RESET}"
for service in opencode.service tailscaled.service; do
  state="$(systemctl is-active "${service}" 2>/dev/null || true)"
  if [ "${state}" = "active" ]; then
    printf '    %s: %s%s%s\n' "${service}" "${GREEN}" "${state}" "${RESET}"
  else
    printf '    %s: %s%s%s\n' "${service}" "${RED}" "${state:-unknown}" "${RESET}"
  fi
done
printf '\n%sWorkspace:%s\n' "${YELLOW}" "${RESET}"
printf '    %s%s%s\n\n' "${BLUE}" "__OPENCODE_WORKSPACE__" "${RESET}"
printf '%s--------------------------------------------------------------%s\n\n' "${CYAN}" "${RESET}"

if [ "${MODE}" = "serve" ] || [ "${MODE}" = "funnel" ]; then
  printf '%sDevice Pairing%s\n' "${YELLOW}" "${RESET}"
  printf '   %sopencode pair --url %s%s\n' "${GREEN}" "${URL}" "${RESET}"
  printf "   %sOPENCODE_PASSWORD='<server-password>' opencode --server %s%s\n\n" "${GREEN}" "${URL}" "${RESET}"
else
  printf '%sTailscale Serve not configured%s\n\n' "${YELLOW}" "${RESET}"
  printf 'render setup: pnpm render:tailscale-setup with deploy context > tailscale-setup.rendered.sh\n'
  printf 'aws s3 cp tailscale-setup.rendered.sh s3://%s/%s --region %s\n' "${BUCKET}" "${SETUP_OBJ}" "${REGION}"
  printf 'aws s3 cp tailscale-auth.key s3://%s/%s --region %s\n' "${BUCKET}" "${AUTH_OBJ}" "${REGION}"
  printf 'sudo %s apply\n\n' "${SETUP}"
fi

exit 0
