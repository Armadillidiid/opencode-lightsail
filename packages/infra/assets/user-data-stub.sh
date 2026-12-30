#!/bin/bash
set -euo pipefail
exec > >(tee -a __USER_DATA_LOG__) 2>&1
echo "[user-data] start $(date -u +%FT%TZ) host=__HOSTNAME__"
export DEBIAN_FRONTEND=noninteractive
ensure_ssm_agent() {
  if systemctl is-active --quiet amazon-ssm-agent.service 2>/dev/null; then
    return 0
  fi
  if ! command -v amazon-ssm-agent >/dev/null 2>&1; then
    apt-get update -y || true
    if ! apt-get install -y amazon-ssm-agent; then
      if command -v snap >/dev/null 2>&1; then
        snap install amazon-ssm-agent --classic || true
      fi
    fi
  fi
  systemctl enable --now amazon-ssm-agent.service >/dev/null 2>&1 || true
}
ensure_ssm_agent
echo "[user-data] ensuring AWS CLI v2 for bootstrap asset download"
aws_cli_major_version() {
  aws --version 2>&1 | sed -n 's/^aws-cli\/\([0-9][0-9]*\)\..*/\1/p' | head -n1
}
if ! command -v aws >/dev/null 2>&1 || [ "$(aws_cli_major_version)" != "2" ]; then
  apt-get update -y
  apt-get install -y ca-certificates curl unzip
  awscli_tmp="$(mktemp -d)"
  trap 'rm -rf "${awscli_tmp}"' EXIT
  curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip" -o "${awscli_tmp}/awscliv2.zip"
  unzip -q "${awscli_tmp}/awscliv2.zip" -d "${awscli_tmp}"
  "${awscli_tmp}/aws/install" --update
  rm -rf "${awscli_tmp}"
  trap - EXIT
fi
if [ "$(aws_cli_major_version)" != "2" ]; then
  echo "[user-data] ERROR: AWS CLI v2 installation failed" >&2
  exit 1
fi
# __CLOUDFORMATION_SIGNAL_HELPERS__
signal_user_data_failure() { bootstrap_signal_resource FAILURE || true; }
BOOTSTRAP_PATH="__BOOTSTRAP_PATH__"
BOOTSTRAP_SHA256="__ASSET_SHA256__"
BOOTSTRAP_URI="s3://__ASSET_BUCKET__/__ASSET_KEY__"
install -d -m 0755 "$(dirname "${BOOTSTRAP_PATH}")"
echo "[user-data] downloading bootstrap asset ${BOOTSTRAP_URI}"
if ! aws s3 cp "${BOOTSTRAP_URI}" "${BOOTSTRAP_PATH}" --region "__REGION__" --only-show-errors; then
  echo "[user-data] ERROR: failed to download bootstrap asset ${BOOTSTRAP_URI}; check the instance role S3 read policy and asset bucket" >&2
  signal_user_data_failure
  exit 1
fi
if [ -n "${BOOTSTRAP_SHA256}" ]; then
  actual_sha256="$(sha256sum "${BOOTSTRAP_PATH}" | awk '{print $1}')"
  if [ "${actual_sha256}" != "${BOOTSTRAP_SHA256}" ]; then
    echo "[user-data] ERROR: bootstrap asset checksum mismatch: got ${actual_sha256}, expected ${BOOTSTRAP_SHA256}" >&2
    signal_user_data_failure
    exit 1
  fi
fi
chmod 0700 "${BOOTSTRAP_PATH}"
echo "[user-data] executing bootstrap asset"
exec /bin/bash "${BOOTSTRAP_PATH}"
