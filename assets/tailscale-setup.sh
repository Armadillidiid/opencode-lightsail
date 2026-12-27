#!/bin/bash
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then set -euo pipefail; umask 077; fi
B="__BUCKET__"; R="__REGION__"; K="__TAILSCALE_AUTH_KEY_OBJECT__"; H="__TAILSCALE_HOSTNAME__"; A="__TAILSCALE_ACCESS__"; P="__TAILSCALE_HTTPS_PORT__"; S="__TAILSCALE_SERVE_STATE_PATH__"; L="__TAILSCALE_LOCK_PATH__"; W="__TAILSCALE_SETUP_SCRIPT__"
U="s3://$B/$K"; G="http://127.0.0.1:__OPENCODE_PORT__"; HP="$H:$P"; SHORT_NAME="${H%%.*}"; EXPECTED_SUFFIX="${H#*.}"; I="${K#*/}"; I="${I%%/*}"; ATTEMPTS=40; SLEEP_SECONDS=15; FS=(); DS=()
fail(){ echo "$*" >&2; exit 1; }
p(){ echo "$1"; }
usage(){ p "apply [--reauth]|remove|status"; }
J(){ jq -e "${@:2}" >/dev/null 2>&1<<<"$1"; }
TS(){ tailscale status --json 2>/dev/null; }
cleanup(){ for f in "${FS[@]}"; do command -v shred >/dev/null&&shred -u "$f" 2>/dev/null||rm -f "$f"; done; rm -rf "${DS[@]}"; }
acquire_lock(){ exec 9>"$L"; flock -n 9||fail "another tailscale-setup command is running; wait for it to finish"; }
normalize_serve_status(){ [[ ${1:-} == *[![:space:]]* ]]||set -- '{}'; o=$(jq -ce 'if type=="object"and all(.Web,.TCP,.AllowFunnel;.==null or type=="object")then{Web:(.Web//{}),TCP:(.TCP//{}),AllowFunnel:(.AllowFunnel//{})}else error end'<<<"$1" 2>/dev/null)||return 1; p "$o"; }
handler_is_exact(){ J "$1" --arg h "$2" --arg t "$3" '((.Web//{})[$h].Handlers//{}) as $x|($x|keys)==["/"]and((($x["/"].Proxy//"")|sub("/+$";""))==($t|sub("/+$";"")))'; }
port_has_foreign_web(){ J "$1" --arg h "$2" --arg s ":$3" '(.Web//{})|keys|any(.!=$h and endswith($s))'; }
funnel_enabled(){ J "$1" --arg h "$2" '((.AllowFunnel//{})[$h]==true)'; }
classify_live_state(){
[[ $5 =~ ^(serve|funnel)$ ]]||{ p refuse:invalid-access; return; }
jq -r --arg h "$2" --arg p "$3" --arg t "$4" --arg a "$5" '
if type!="object"then"refuse:malformed"else(.Web//{})as$w|(.TCP//{})as$c|(.AllowFunnel//{})as$f|($w[$h].Handlers//{})as$x|($t|sub("/+$";""))as$tt|
if($w|keys|any(.!=$h and endswith(":"+$p)))then"refuse:web-port-collision"
elif($c|has($p))and($c[$p].HTTPS!=true)then"refuse:tcp-port-collision"
elif($c|has($p))and($w[$h]==null)then"refuse:orphan-tcp"
elif($w[$h]==null)then"create:"+$a
elif(($x|keys!=["/"])or(($x["/"].Proxy//""|sub("/+$";""))!=$tt))then"refuse:handler-drift"
elif($c[$p].HTTPS!=true)then"refuse:inconsistent-tcp"
elif $a=="serve"then(if$f[$h]==true then"refuse:funnel-public"else"adopt:serve"end)
else(if$f[$h]==true then"adopt:funnel"else"enable:funnel"end)end end'<<<"$1" 2>/dev/null||p refuse:malformed
}
state_matches_desired(){ h=${2:-$H} hp=${3:-$HP} p=${4:-$P} a=${5:-$A} t=${6:-$G}; [ -n "${1:-}" ]&&J "$1" --arg h "$h" --arg hp "$hp" --argjson p "$p" --arg a "$a" --arg t "$t" '.version==1 and .hostname==$h and .hostport==$hp and .port==$p and .access==$a and .target==$t'; }
classify_remove_state(){ x="$(classify_live_state "$1" "$2" "$3" "$4" "$5")"; case "$x" in adopt:serve) p remove:serve;; adopt:funnel) p remove:funnel;; create:*|refuse:orphan-tcp) p refuse:handler-drift;; enable:funnel|refuse:funnel-public) p refuse:visibility-mismatch;; refuse:tcp-port-collision) p refuse:inconsistent-tcp;; refuse:invalid-access) p refuse:malformed;; *) p "$x";; esac; }
cert_domain_covers(){ [[ -n $1&&-n $2 ]]||return 1; [[ $1 == "$2" ]]&&return 0; if [[ $2 == \*.* ]]; then b="${2#*.}"; q="${1%."$b"}"; [[ -n $b && $b != *"*"* && $1 == *."$b" && -n $q && ! $q =~ \. ]]; return; fi; [[ $1 == *."$2" && -n ${1%."$2"} ]]; }
version_at_least(){ v=${1:-} m=${2:-1.52.0} re='^[0-9]+\.[0-9]+\.[0-9]+$'; v=${v%%[-+]*}; [[ $v =~ $re && $m =~ $re ]]||return 2; command -v dpkg >/dev/null&&{ dpkg --compare-versions "$v" ge "$m"; return; }; printf '%s\n%s\n' $m $v|sort -V -C; }
tailscale_version(){ command -v tailscale >/dev/null&&tailscale version | awk 'NR==1 {print $1}'||true; }
install_tailscale(){
 c="$(. /etc/os-release&&echo "${VERSION_CODENAME:-}")"; [[ "$c" =~ ^[a-z]+$ ]]||fail; t="$(mktemp -d)"; DS+=("$t")
for x in key:.noarmor.gpg list:.tailscale-keyring.list; do IFS=: read -r n z<<<"$x"; curl -fsSL --retry 3 --retry-delay 2 "https://pkgs.tailscale.com/stable/ubuntu/$c$z" -o "$t/$n"; [ -s "$t/$n" ]; done
install -m 0644 -o root -g root "$t/key" /usr/share/keyrings/tailscale-archive-keyring.gpg; install -m 0644 -o root -g root "$t/list" /etc/apt/sources.list.d/tailscale.list
rm -rf "$t"; export DEBIAN_FRONTEND=noninteractive; apt-get -o DPkg::Lock::Timeout=300 update -y; apt-get -o DPkg::Lock::Timeout=300 install -y tailscale
}
ensure_tailscale(){ v="$(tailscale_version)"; if [ -z "$v" ]||! version_at_least "$v" 1.52.0; then install_tailscale; v="$(tailscale_version)"; [ -n "$v" ]&&version_at_least "$v" 1.52.0||fail "need >=1.52.0; apt-cache policy tailscale"; fi; }
wait_for(){ secs="$1" e="$2" end=$((SECONDS+secs)); while [ "$SECONDS" -lt "$end" ]; do O="$(TS||true)"; jq -e "$e" >/dev/null 2>&1<<<"$O"&&return 0; sleep 2; done; return 1; }
verify_node(){
o="$(TS)"||fail "journalctl -u tailscaled.service -n 100 --no-pager"
jq -e --arg h "$H" --arg s "$EXPECTED_SUFFIX" '.BackendState=="Running"and((.Self.DNSName//"")|rtrimstr("."))==$h and((.Self.Tags//[])|arrays|index("tag:opencode-lightsail"))and((.CurrentTailnet.MagicDNSSuffix//"")|rtrimstr("."))==$s and(.CurrentTailnet.MagicDNSEnabled|.==null or .==true)' <<<"$o" >/dev/null 2>&1&&return 0
{ echo "expected $H $EXPECTED_SUFFIX tag:opencode-lightsail; got $(jq -c '[.Self.DNSName,.CurrentTailnet.MagicDNSSuffix,.Self.Tags]'<<<"$o" 2>/dev/null)"; echo "delete old device (admin) or new tagged key: sudo $W apply --reauth; remove"; } >&2; exit 1
}
fetch_auth_key(){
n=1; t="$(mktemp -d /run/opencode-tailscale.XXXXXX)"; chmod 0700 "$t"; DS+=("$t"); rw="$t/r"; k="$t/k"; :>"$rw"; :>"$k"; chmod 0600 "$rw" "$k"; FS+=("$rw" "$k")
while :; do e="$(aws s3api head-object --bucket "$B" --key "$K" --region "$R" 2>&1 >/dev/null)"&&break; if grep -q '(404)'<<<"$e"; then fail "missing; aws s3 cp tailscale-auth.key $U --region $R; sudo $W apply"; fi; if grep -Eiq 'AccessDenied|Access Denied|Forbidden|403'<<<"$e"; then [ "$n" -lt "$ATTEMPTS" ]||fail "aws lightsail set-resource-access-for-bucket --bucket-name $B --resource-name $I --access allow --region $R"; sleep "$SLEEP_SECONDS"; n=$((n+1)); else fail "$e"; fi; done
aws s3 cp "$U" "$rw" --region "$R" >/dev/null 2>&1||exit 1; tr -d '\r\n'<"$rw">"$k"; KEY_FILE="$k"
}
check_cert_domains(){ for d in $(TS|jq -r '.CertDomains[]?' 2>/dev/null); do cert_domain_covers "$H" "$d"&&return 0; done; fail "enable MagicDNS and HTTPS Certificates in admin"; }
live_status(){ raw="$(timeout 90 tailscale serve status --json 2>/dev/null)"||return 1; normalize_serve_status "$raw"; }
show_state_and_live(){ { cat "$S" 2>/dev/null||echo absent; live_status 2>/dev/null||echo unavailable; } >&2; }
refuse(){ show_state_and_live; echo "no reset/overwrite;tailscaleHttpsPort=8443/10000;remove" >&2; fail "$1"; }
warn_funnel(){ echo "WARNING: Tailscale Funnel is public; anyone with the URL can reach OpenCode; Tailscale advises against Funnel for sensitive data; admin; --yes can't approve" >&2; }
write_state(){ t="$(mktemp "$S.XXXXXX")"; printf '{"version":1,"hostname":"%s","hostport":"%s","port":%s,"access":"%s","target":"%s"}\n' "$H" "$HP" "$P" "$A" "$G" >"$t"; chmod 0600 "$t"; mv -f "$t" "$S"; }
cl(){ n="$(live_status)"||return 1; classify_live_state "$n" "$HP" "$P" "$G" "$A"; }
apply_serve(){
 [ "$A" = funnel ]&&warn_funnel; a="$(cl)"||fail serve; case "$a" in
create:*|enable:funnel) if [ "$A" = serve ]; then timeout 90 tailscale serve --bg --yes --https="$P" "$G"||fail serve; else timeout 90 tailscale funnel --bg --yes --https="$P" "$G"||fail funnel; fi; x="$(cl)"||fail serve; if [ "$A" = serve ]; then [ "$x" = adopt:serve ]||refuse "$x"; else [ "$x" = adopt:funnel ]||{ case "$x" in refuse:*) refuse "$x";; *) warn_funnel; fail funnel;; esac; }; fi; write_state;;
adopt:*) x="$(cl)"||fail serve; [ "$x" = "$a" ]||refuse "$x"; write_state;;
refuse:*) refuse "$a";; *) fail "$a";; esac
}
run_up(){ tailscale up --auth-key="file:${KEY_FILE}" --hostname="${SHORT_NAME}" --advertise-tags="tag:opencode-lightsail" --timeout=60s "$@"; }
run_apply(){
reauth=0; f=; [ "$#" -le 1 ]||fail usage; if [ "$#" = 1 ]; then [ "$1" = --reauth ]||fail option; reauth=1; fi; case "$P" in 443|8443|10000);; *) fail tailscaleHttpsPort;; esac; if [ -e "$S" ]||[ -L "$S" ]; then [ -f "$S" ]&&[ ! -L "$S" ]&&[ -O "$S" ]&&state_matches_desired "$(cat "$S" 2>/dev/null)"||{ show_state_and_live; fail state; }; fi
ensure_tailscale; systemctl enable --now tailscaled.service; if ! wait_for 60 '.BackendState=="Running" or .BackendState=="NeedsLogin"'; then echo "$O" >&2; journalctl -u tailscaled.service -n 100 --no-pager >&2||true; exit 1; fi; st=$(jq -r .BackendState<<<"$O" 2>/dev/null); if [ "$reauth" = 0 ]&&[ "$st" = Running ]; then verify_node; else fetch_auth_key; [ "$reauth" = 1 ]&&f=--force-reauth; run_up $f||fail up; wait_for 120 '.BackendState=="Running" and((.Self.DNSName//"")|length>0)'||fail timeout; verify_node; fi; check_cert_domains; apply_serve
}
run_remove(){
[ "$#" = 0 ]||fail args; [ -e "$S" ]||[ -L "$S" ]||{ echo "no owned Tailscale Serve handler recorded"; return 0; }; c="$(cat "$S" 2>/dev/null)"; if [ ! -f "$S" ]||[ -L "$S" ]||[ ! -O "$S" ]||[ -z "$c" ]||! J "$c" --arg h "$H" --arg t "$G" '.version==1 and .hostname==$h and (.port|IN(443,8443,10000)) and (.access|IN("serve","funnel")) and .target==$t and .hostport==($h+":"+(.port|tostring))'; then show_state_and_live; fail state; fi; IFS=$'\t' read -r p a h<<<"$(jq -r '[.port,.access,.hostport]|@tsv'<<<"$c")"; l="$(live_status)"||fail serve; x="$(classify_remove_state "$l" "$h" "$p" "$G" "$a")"; case "$x" in remove:serve) timeout 90 tailscale serve --https="$p" off||fail off;; remove:funnel) timeout 90 tailscale funnel --https="$p" off||fail off;; *) refuse "$x";; esac; l="$(live_status)"||fail serve; J "$l" --arg h "$h" '((.Web//{})|has($h))|not'||{ show_state_and_live; fail present; }; rm -f "$S"
}
main(){ c="${1:-}"; case "$c" in --help|-h) usage; return 0;; apply|remove|status);; *) usage; return 1;; esac; shift; [ "$c" = status ]&&{ [ "$#" = 0 ]||fail args; cat "$S" 2>/dev/null||true; return; }; [ "$(id -u)" = 0 ]||fail root; trap cleanup EXIT; acquire_lock; "run_$c" "$@"; }
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
