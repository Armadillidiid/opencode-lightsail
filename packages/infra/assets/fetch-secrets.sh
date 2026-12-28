#!/bin/bash
set -euo pipefail
umask 077

PARAMETER_NAME="__SECRETS_PARAMETER_NAME__"
REGION="__REGION__"
TARGET="__OPENCODE_SECRETS_PATH__"
ATTEMPTS=40
SLEEP_SECONDS=15
TMP_FILE=""

log() { printf '%s [secrets] %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() {
  echo "[secrets] ERROR: $*" >&2
  exit 1
}

cleanup() {
  if [ -n "${TMP_FILE}" ]; then
    rm -f "${TMP_FILE}"
  fi
}
trap cleanup EXIT

is_parameter_not_found() {
  grep -q "ParameterNotFound" <<<"$1"
}

is_already_exists() {
  grep -q "ParameterAlreadyExists" <<<"$1"
}

is_access_denied() {
  grep -Eiq "AccessDenied|Access Denied|Forbidden|403|UnauthorizedOperation" <<<"$1"
}

write_target_value() {
  local value="$1"
  local tmp
  tmp="$(mktemp "${TARGET}.XXXXXX")"
  chmod 0600 "${tmp}"
  printf '%s\n' "${value}" >"${tmp}"
  mv -f "${tmp}" "${TARGET}"
  chmod 0600 "${TARGET}"
}

create_parameter() {
  local password
  TMP_FILE="$(mktemp "${TARGET}.XXXXXX")"
  chmod 0600 "${TMP_FILE}"
  password="$(openssl rand -hex 32)"
  printf 'OPENCODE_PASSWORD=%s\n' "${password}" >"${TMP_FILE}"
  unset password
}

mode="read"
read_attempt=0
create_attempt=0

while true; do
  if [ "${mode}" = "read" ]; then
    read_attempt=$((read_attempt + 1))
    if [ "${read_attempt}" -gt "${ATTEMPTS}" ]; then
      fail "cannot read SSM parameter \"${PARAMETER_NAME}\" after ${ATTEMPTS} attempts; check the instance role ssm:GetParameter permission and region ${REGION}"
    fi
    if output="$(aws ssm get-parameter --name "${PARAMETER_NAME}" --with-decryption --region "${REGION}" --output json 2>&1)"; then
      if ! value="$(printf '%s\n' "${output}" | jq -er '.Parameter.Value')"; then
        fail "SSM parameter \"${PARAMETER_NAME}\" returned an unexpected response without Parameter.Value"
      fi
      if [ -z "${value}" ]; then
        fail "SSM parameter \"${PARAMETER_NAME}\" is empty; set OPENCODE_PASSWORD and provider keys with aws ssm put-parameter --overwrite --type SecureString --name \"${PARAMETER_NAME}\" --value file://secrets.env"
      fi
      write_target_value "${value}"
      unset value output
      log "loaded secrets from SSM parameter ${PARAMETER_NAME}"
      exit 0
    fi
    if is_parameter_not_found "${output}"; then
      mode="create"
      continue
    fi
    if is_access_denied "${output}" && [ "${read_attempt}" -lt "${ATTEMPTS}" ]; then
      log "access to SSM parameter ${PARAMETER_NAME} denied while permissions propagate (attempt ${read_attempt}/${ATTEMPTS}); retrying"
      sleep "${SLEEP_SECONDS}"
      continue
    fi
    if grep -Eiq "KMS|Decrypt|IncorrectKey|InvalidKey" <<<"${output}"; then
      fail "cannot decrypt SSM parameter \"${PARAMETER_NAME}\"; ensure the instance role can call ssm:GetParameter on the exact parameter ARN and decrypt with the default aws/ssm key: ${output}"
    fi
    fail "cannot read SSM parameter \"${PARAMETER_NAME}\" in ${REGION}; check the instance role ssm:GetParameter and ssm:PutParameter permissions on the exact parameter ARN: ${output}"
  else
    create_attempt=$((create_attempt + 1))
    if [ "${create_attempt}" -gt "${ATTEMPTS}" ]; then
      fail "cannot create SSM parameter \"${PARAMETER_NAME}\" after ${ATTEMPTS} attempts; check the instance role ssm:GetParameter and ssm:PutParameter permissions"
    fi
    if [ -z "${TMP_FILE}" ]; then
      create_parameter
    fi
    if put_output="$(aws ssm put-parameter --name "${PARAMETER_NAME}" --type SecureString --value "file://${TMP_FILE}" --region "${REGION}" 2>&1)"; then
      install -m 0600 "${TMP_FILE}" "${TARGET}"
      chmod 0600 "${TARGET}"
      rm -f "${TMP_FILE}"
      TMP_FILE=""
      unset put_output
      log "created SSM parameter ${PARAMETER_NAME} with a generated OPENCODE_PASSWORD"
      exit 0
    fi
    if is_already_exists "${put_output}"; then
      log "SSM parameter ${PARAMETER_NAME} already exists; loading existing value"
      rm -f "${TMP_FILE}"
      TMP_FILE=""
      mode="read"
      continue
    fi
    if is_access_denied "${put_output}" && [ "${create_attempt}" -lt "${ATTEMPTS}" ]; then
      log "access to create SSM parameter ${PARAMETER_NAME} denied while permissions propagate (attempt ${create_attempt}/${ATTEMPTS}); retrying"
      sleep "${SLEEP_SECONDS}"
      continue
    fi
    fail "cannot create SSM parameter \"${PARAMETER_NAME}\" in ${REGION}; check the instance role ssm:GetParameter and ssm:PutParameter permissions on the exact parameter ARN: ${put_output}"
  fi
done
