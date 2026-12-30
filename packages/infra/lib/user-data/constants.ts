export const BOOTSTRAP_ASSET = "bootstrap.sh";
export const TAILSCALE_BOOTSTRAP_ASSET = "bootstrap-tailscale.sh";
export const TAILSCALE_SETUP_SCRIPT_ASSET = "tailscale-setup.sh";
export const COMMON_HELPER_ASSET = "opencode-common.sh";
export const CLOUDFORMATION_SIGNAL_ASSET = "cloudformation-signal.sh";
export const USER_DATA_STUB_ASSET = "user-data-stub.sh";
/** Placeholder comment in bootstrap.sh replaced with opencode-common.sh source. */
export const COMMON_HELPERS_PLACEHOLDER = "# __COMMON_HELPERS__";
/** Placeholder comment in bootstraps and the user-data stub replaced with the shared signal fragment. */
export const SIGNAL_HELPERS_PLACEHOLDER = "# __CLOUDFORMATION_SIGNAL_HELPERS__";
/** Path where the EC2 user-data stub writes and executes the bootstrap asset. */
export const BOOTSTRAP_PATH = "/usr/local/sbin/opencode-bootstrap.sh";
/** Path where the user-data stub logs its own progress. */
export const USER_DATA_LOG_PATH = "/var/log/opencode-user-data.log";
/** EC2 user-data size budgets (raw script and outer base64). */
export const MAX_USER_DATA_RAW_BYTES = 16 * 1024;
export const MAX_USER_DATA_ENCODED_BYTES = 16 * 1024;
/** Heredoc markers; rendering fails if asset content contains them. */
export const FILE_MARKER = "OPENCODE_FILE_EOF";
/** Placeholder comment in bootstrap.sh replaced with installed-file heredocs. */
export const FILES_PLACEHOLDER = "# __FILES__";
