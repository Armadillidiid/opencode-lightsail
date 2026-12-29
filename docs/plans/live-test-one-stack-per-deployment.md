# Live verification runbook: one stack per Deployment

Manual live test of the per-Deployment stack change using the default AWS credential chain (no `--profile` flag). This creates real, billable AWS resources and retained S3/SSM resources; run it in a disposable sandbox account, record every Deployment id, and complete cleanup.

## Scope

Verify end to end that:

- The Local connector generates a lowercase-UUID Deployment id and creates `OpenCodeBazook-<deploymentId>`, never the fixed `OpenCodeBazook` stack.
- Requests carrying `stackId` or `deploymentId` are rejected.
- Two Deployments create independent stacks, buckets, Secrets parameters, key pairs, and DLM policies scoped by `deployment=<deploymentId>`.
- Single-flight concurrency returns 409 while a Deployment is active.
- One-time password reveal works against each Deployment's own Secrets parameter.
- Manual CDK CLI synthesis requires `deploymentId` and produces the same per-Deployment names.
- Deleting one stack leaves the other Deployment running; retained resources are cleaned manually.

Out of scope for this earlier live-test plan: cancellation of an in-flight Deployment, restart persistence, parallel Deployments. Later Deployment management slices delivered the Deployment list/details screens and connector Deployment deletion; see [ADR 0006](../adr/0006-one-stack-per-deployment.md).

## Prerequisites

- Node.js 24 and pnpm 11.
- AWS CLI v2 with default credentials that can create and delete the resources in this stack.
- On the PR branch `feat/one-stack-per-deployment`, from the repository root: `pnpm install`.
- `jq`, `curl`, and `uuidgen` or `node` available.
- An existing VPC with an internet-gateway subnet for Caddy HTTP mode (or a Tailscale setup if you test Tailscale instead; this runbook uses Caddy HTTP to avoid DNS).
- Note: this runbook uses the default credential chain. Leave the connector's `AWS profile (optional)` prompt blank. If `AWS_PROFILE` or `AWS_DEFAULT_PROFILE` is exported and you want the literal `default` profile instead, unset it in the shell first.

> **Safety:** default credentials may point at a non-sandbox account. Confirm the account before creating anything. Do not paste revealed passwords, `secrets.env` values, or auth keys into logs or terminal scrollback you intend to share.

## Variables and preflight

```bash
export REGION="${CDK_DEFAULT_REGION:-eu-west-2}"
export ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
export ARN="$(aws sts get-caller-identity --query Arn --output text)"
echo "Account: $ACCOUNT Region: $REGION ARN: $ARN"
```

Confirm the resolved network and CDK bootstrap state before spending money:

```bash
aws ec2 describe-vpcs --region "$REGION" \
  --query 'Vpcs[].[VpcId,IsDefault,CidrBlock]' --output table

aws cloudformation describe-stacks --stack-name CDKToolkit --region "$REGION" \
  --query 'Stacks[0].[StackName,StackStatus]' --output table
# Stack does not exist is expected on a fresh account/region; the connector auto-bootstraps it.
```

If the account has no usable internet-gateway subnet, pick an explicit `subnetId` with the resolver rules in [the runbook](../../docs/runbook.md#existing-network-requirements), or use Tailscale exposure instead of Caddy HTTP.

## 1. Start the Local connector with default credentials

In a terminal:

```bash
pnpm --filter @opencode-bazook/server run dev -- --yes
```

At the interactive `AWS profile (optional)` prompt, press Enter to keep the default credential chain. Confirm the connector's clack box shows `Open: <handoff URL>` and `Or paste token manually: <token>`. Keep the connector terminal running.

In a second shell, set the token and port from the handoff (or capture the non-interactive stdout lines if running non-TTY):

```bash
export PORT=48456
export TOKEN=<paste-token-from-connector-box>
export BASE="http://127.0.0.1:${PORT}"
```

Verify the active identity matches the default chain and AWS CLI:

```bash
curl -sS -H "Authorization: Bearer $TOKEN" "$BASE/aws/identity" | jq .
# Expect profile: null for the default chain, same account/arn as aws sts get-caller-identity,
# and defaultRegion matching REGION (or the identity default).
```

Optional browser/UI check: in another terminal run `pnpm --filter @opencode-bazook/web run dev`, open the handoff URL, confirm the Connect gate connects, and check the active identity screen.

## 2. Contract rejection checks (no AWS resources)

```bash
# stackId must be rejected as an unknown request field (expect 400).
curl -sS -o /dev/null -w 'stackId status: %{http_code}\n' -X POST "$BASE/deployments" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"stackId":"OpenCodeBazook"}'

# deploymentId is connector-generated and must not be accepted from a request (expect 400).
curl -sS -o /dev/null -w 'deploymentId status: %{http_code}\n' -X POST "$BASE/deployments" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"deploymentId":"123e4567-e89b-12d3-a456-426614174000"}'
```

Both must be 400. Do not proceed to Deployment A if either is accepted.

## 3. Deployment A and single-flight check

Submit Deployment A over plain HTTP with a small instance:

```bash
BODY_A="$(jq -n --arg region "$REGION" '{exposure:"caddy",tlsMode:"http",instanceType:"t3.small",region:$region}')"
DEP_A="$(curl -sS -X POST "$BASE/deployments" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "$BODY_A" | tee /tmp/dep-a-created.json | jq -r .id)"
echo "DEP_A=$DEP_A"
cat /tmp/dep-a-created.json
# Expect 202 { "id": "<lowercase-UUID>" }; stackId must be OpenCodeBazook-<DEP_A>.
```

While A is still `queued` or `running`, attempt Deployment B; expect 409 `active_deployment` and no new id:

```bash
curl -sS -o /tmp/dep-conflict.json -w 'conflict status: %{http_code}\n' -X POST "$BASE/deployments" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "$BODY_A"
cat /tmp/dep-conflict.json
```

Poll A until terminal, without printing secrets:

```bash
curl -sS -H "Authorization: Bearer $TOKEN" "$BASE/deployments/$DEP_A" \
  | jq '{id, stackId, status, phase, lastSeq, outputs, passwordReveal, error}'
# Repeat until status is "succeeded" or "failed" (typically several minutes including first boot).
```

Verify on success:

- `stackId` is exactly `OpenCodeBazook-$DEP_A`.
- Phases progressed through bootstrapping if needed, synthesizing, deploying (waiting for CreationPolicy readiness), and finalizing.
- `outputs` contains `PublicIp`, `BucketName`, `Hostname`, `InstanceName`, `OpenCodeUrl`.
- `outputs.BucketName` is `opencode-bazook-$DEP_A`.
- `passwordReveal` is `{ "available": true }`.
- Events contain no secrets, credentials, or login output.

Optional reachability check for HTTP mode:

```bash
PUBLIC_IP_A="$(curl -sS -H "Authorization: Bearer $TOKEN" "$BASE/deployments/$DEP_A" | jq -r .outputs.PublicIp)"
curl -sS -o /dev/null -w 'OpenCode HTTP status: %{http_code}\n' "http://${PUBLIC_IP_A}/"
```

## 4. Verify Deployment A's AWS resources and tags

```bash
aws cloudformation describe-stacks --stack-name "OpenCodeBazook-$DEP_A" --region "$REGION" \
  --query 'Stacks[0].{StackName:StackName,StackStatus:StackStatus,Outputs:Outputs}' --output table

aws s3api head-bucket --bucket "opencode-bazook-$DEP_A"
aws s3api get-bucket-tagging --bucket "opencode-bazook-$DEP_A" \
  --query 'TagSet[?Key==`deployment`].[Key,Value]' --output text
# Expect deployment <DEP_A>.

aws ec2 describe-key-pairs --key-names "opencode-bazook-$DEP_A-key" --region "$REGION" \
  --query 'KeyPairs[].[KeyName,KeyType]' --output table

# Check the Secrets parameter exists and has a password line without printing the secret.
aws ssm get-parameter --name "/opencode-bazook/$DEP_A/secrets.env" --with-decryption --region "$REGION" \
  --query Parameter.Value --output text | grep -q '^OPENCODE_PASSWORD=' && echo 'secret line present'

INSTANCE_A="$(aws cloudformation describe-stack-resource --stack-name "OpenCodeBazook-$DEP_A" \
  --logical-resource-id Instance --region "$REGION" \
  --query 'StackResourceDetail.PhysicalResourceId' --output text)"

aws ec2 describe-volumes --region "$REGION" --filters Name=attachment.instance-id,Values="$INSTANCE_A" \
  --query 'Volumes[].[VolumeId,Tags]' --output json
# Root volume tags must include deployment=<DEP_A>, project=opencode-bazook, managed-by=cdk.

POLICY_A="$(aws cloudformation describe-stack-resources --stack-name "OpenCodeBazook-$DEP_A" --region "$REGION" \
  --query "StackResources[?ResourceType=='AWS::DLM::LifecyclePolicy'].PhysicalResourceId" --output text)"
aws dlm get-lifecycle-policy --policy-id "$POLICY_A" --region "$REGION" \
  --query 'PolicyDetails.TargetTags' --output json
# TargetTags must include deployment=<DEP_A> plus project and managed-by.
```

Verify one-time password reveal (do not echo the password; use the UI or write to a private file and delete it immediately after checking):

```bash
curl -sS -D /tmp/reveal-a.headers -o /tmp/reveal-a.json -X POST \
  -H "Authorization: Bearer $TOKEN" "$BASE/deployments/$DEP_A/password/reveal"
grep -i '^cache-control:' /tmp/reveal-a.headers
jq 'keys' /tmp/reveal-a.json

# Second reveal must fail with 409 and reason already_revealed.
curl -sS -o /tmp/reveal-a-second.json -w 'second reveal status: %{http_code}\n' -X POST \
  -H "Authorization: Bearer $TOKEN" "$BASE/deployments/$DEP_A/password/reveal"
cat /tmp/reveal-a-second.json
rm -f /tmp/reveal-a.json /tmp/reveal-a.headers /tmp/reveal-a-second.json
```

Also confirm `GET /deployments/$DEP_A`, summaries, and events never include the password.

## 5. Deployment B and isolation checks

After A is `succeeded`, create Deployment B with the same access mode and default `instanceName` (proving resources are id-namespaced, not instanceName-namespaced):

```bash
DEP_B="$(curl -sS -X POST "$BASE/deployments" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "$BODY_A" | jq -r .id)"
echo "DEP_B=$DEP_B"
[ "$DEP_A" != "$DEP_B" ] && echo 'distinct deployment ids'
```

Poll B until `succeeded`. Verify:

- `stackId` is `OpenCodeBazook-$DEP_B`, distinct from A.
- `outputs.BucketName` is `opencode-bazook-$DEP_B`.
- `/opencode-bazook/$DEP_B/secrets.env` exists and `/opencode-bazook/$DEP_A/secrets.env` still exists.
- `opencode-bazook-$DEP_B-key` exists; both key pairs exist.
- DLM policies for A and B each target their own `deployment=<DEP_A>` / `deployment=<DEP_B>` tag; confirm the volume tags of B use `DEP_B`.
- Both stacks are `CREATE_COMPLETE`; A's stack and Instance are untouched by B.
- `GET /deployments` lists B newest first, with both summaries exposing their generated `stackId` and no events/outputs/passwordReveal.
- Password reveal for B is available once and belongs to B's own Secrets parameter; optionally compare the revealed value in memory only to confirm it differs from A's, never print either.

```bash
curl -sS -H "Authorization: Bearer $TOKEN" "$BASE/deployments" \
  | jq '.[] | {id, stackId, status}'

aws cloudformation describe-stacks --stack-name "OpenCodeBazook-$DEP_A" --region "$REGION" \
  --query 'Stacks[0].StackStatus' --output text
aws cloudformation describe-stacks --stack-name "OpenCodeBazook-$DEP_B" --region "$REGION" \
  --query 'Stacks[0].StackStatus' --output text
```

## 6. Manual CDK CLI validation

In a fresh shell from the repo root, still using the default credential chain (no `--profile`):

```bash
export CDK_DEFAULT_ACCOUNT="$(aws sts get-caller-identity --query Account --output text)"
export CDK_DEFAULT_REGION="${CDK_DEFAULT_REGION:-eu-west-2}"

# Missing deploymentId must fail validation before any AWS resources are created.
pnpm --filter @opencode-bazook/infra run synth

# Malformed deploymentId must fail validation.
pnpm --filter @opencode-bazook/infra run synth -c deploymentId=not-a-uuid
# Expect an error mentioning Context "deploymentId".

# Valid lowercase UUID synth must use the per-Deployment stack/resources.
MANUAL_ID="$(node -e 'console.log(crypto.randomUUID())')"
pnpm --filter @opencode-bazook/infra run synth -c deploymentId="$MANUAL_ID"
jq -r '.artifacts | keys[]' packages/infra/cdk.out/manifest.json
# Expect OpenCodeBazook-<MANUAL_ID> as the stack artifact.
# Optionally inspect the template for bucket opencode-bazook-<MANUAL_ID>,
# Secrets parameter /opencode-bazook/<MANUAL_ID>/secrets.env, and deployment=<MANUAL_ID> tags.
```

Do not deploy the manual CLI template unless you specifically want a third stack; synth is enough to verify required id, generated stack name, namespaced defaults, and tags. Clean up `packages/infra/cdk.out` if desired (it is gitignored).

## 7. Isolation and cleanup

Destroy is not implemented in the connector in this slice. Delete Deployment A's stack manually and verify B is unaffected:

```bash
aws cloudformation delete-stack --stack-name "OpenCodeBazook-$DEP_A" --region "$REGION"
aws cloudformation wait stack-delete-complete --stack-name "OpenCodeBazook-$DEP_A" --region "$REGION"

# B must remain healthy and its resources untouched.
aws cloudformation describe-stacks --stack-name "OpenCodeBazook-$DEP_B" --region "$REGION" \
  --query 'Stacks[0].StackStatus' --output text
aws s3api head-bucket --bucket "opencode-bazook-$DEP_B" >/dev/null && echo 'B bucket intact'
```

After deleting A's stack, confirm retained resources still exist (S3 bucket is retained; Secrets parameter is not a stack resource):

```bash
aws s3api head-bucket --bucket "opencode-bazook-$DEP_A" >/dev/null && echo 'A bucket retained'
aws ssm get-parameter --name "/opencode-bazook/$DEP_A/secrets.env" --region "$REGION" \
  --query Parameter.Name --output text
```

Then delete B's stack and remove all test-owned retained resources for both Deployments (only disposable test resources; never touch a legacy `OpenCodeBazook` stack or other retained buckets):

```bash
aws cloudformation delete-stack --stack-name "OpenCodeBazook-$DEP_B" --region "$REGION"
aws cloudformation wait stack-delete-complete --stack-name "OpenCodeBazook-$DEP_B" --region "$REGION"

for ID in "$DEP_A" "$DEP_B"; do
  aws s3 rb "s3://opencode-bazook-$ID" --force --region "$REGION"
  aws ssm delete-parameter --name "/opencode-bazook/$ID/secrets.env" --region "$REGION"
done

# DLM snapshots are not deleted by stack deletion. If any were created, remove only those tagged
# deployment=<DEP_A> or deployment=<DEP_B> after inspecting them:
# aws ec2 describe-snapshots --owner-ids self --region "$REGION" \
#   --filters Name=tag:deployment,Values="$DEP_A" --query 'Snapshots[].SnapshotId' --output text
# aws ec2 delete-snapshot --snapshot-id <id> --region "$REGION"
```

Confirm no test stacks remain:

```bash
aws cloudformation list-stacks --region "$REGION" \
  --stack-status-filter CREATE_COMPLETE UPDATE_COMPLETE ROLLBACK_COMPLETE DELETE_FAILED \
  --query "StackSummaries[?starts_with(StackName,'OpenCodeBazook-')].[StackName,StackStatus]" --output table
```

Finally remove local test files, stop the connector (Ctrl+C), and confirm no secrets were left in logs or shell history.

## Pass checklist

- [ ] `GET /aws/identity` reflects the default credential chain (`profile: null` unless an env profile is set) and matches `aws sts get-caller-identity`.
- [ ] Requests with `stackId` or `deploymentId` return 400.
- [ ] Concurrent second Deployment returns 409 while active.
- [ ] Deployment A succeeds with private stack `OpenCodeBazook-$DEP_A`, bucket `opencode-bazook-$DEP_A`, secret `/opencode-bazook/$DEP_A/secrets.env`, key `opencode-bazook-$DEP_A-key`.
- [ ] Resource tags and DLM policy target include `deployment=$DEP_A`.
- [ ] Password reveal succeeds once, has `Cache-Control: no-store`, and second attempt returns 409.
- [ ] Deployment B gets distinct stack/resource names despite identical `instanceName`; A remains untouched.
- [ ] Manual CLI rejects missing/malformed `deploymentId` and synthesizes `OpenCodeBazook-$MANUAL_ID`.
- [ ] Deleting A leaves B running; retained A bucket/parameter survive until manual cleanup.
- [ ] All test stacks, buckets, parameters, snapshots, and connector process are cleaned up.
