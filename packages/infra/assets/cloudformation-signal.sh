# CloudFormation creation-policy signaling.
BOOTSTRAP_STACK_NAME="__STACK_NAME__"
BOOTSTRAP_REGION="__REGION__"
_D=0
_L=""
_I=""
bootstrap_signal_instance_id() { local t; t=$(curl -fsS --max-time 2 -X PUT http://169.254.169.254/latest/api/token -H X-aws-ec2-metadata-token-ttl-seconds:21600) || return 1; curl -fsS --max-time 2 -H "X-aws-ec2-metadata-token: $t" http://169.254.169.254/latest/meta-data/instance-id; }
bootstrap_signal_resolve_target() {
  [[ -n $_L && -n $_I ]] && return 0
  local n i l
  for n in 1 2 3 4 5; do
    i=$(bootstrap_signal_instance_id 2>/dev/null) || continue
    [[ -n $i ]] || continue
    l=$(aws cloudformation list-stack-resources --stack-name "$BOOTSTRAP_STACK_NAME" --region "$BOOTSTRAP_REGION" --query "StackResourceSummaries[?PhysicalResourceId=='$i'&&ResourceType=='AWS::EC2::Instance'].LogicalResourceId" --output text 2>/dev/null | awk 'NF{print $1;exit}')
    [[ -n $l && $l != None ]] && { _I=$i; _L=$l; return 0; }
    sleep 2
  done
  return 1
}
bootstrap_signal_resource() { local s=$1; [[ $_D == 1 ]] && return 0; _D=1; bootstrap_signal_resolve_target || return 1; aws cloudformation signal-resource --stack-name "$BOOTSTRAP_STACK_NAME" --logical-resource-id "$_L" --unique-id "$_I" --status "$s" --region "$BOOTSTRAP_REGION" >/dev/null 2>&1; }
bootstrap_signal_on_exit() { local s=$?; trap - EXIT; set +e; if [[ $s == 0 ]]; then bootstrap_signal_resource SUCCESS; else bootstrap_signal_resource FAILURE; fi; exit $s; }
bootstrap_signal_install_trap() { trap 'bootstrap_signal_on_exit' EXIT; }
