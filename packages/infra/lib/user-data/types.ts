import type { ExposureMode, ResolvedConfig, TlsMode } from "../config/types.ts";

/** Public config values shared by all user-data renders; deliberately excludes secrets. */
export type UserDataConfig = Pick<
  ResolvedConfig,
  | "hostname"
  | "bucketName"
  | "secretsParameterName"
  | "region"
  | "opencodeVersion"
  | "backupRetentionDays"
  | "tlsMode"
  | "exposure"
  | "tailscale"
>;

/** Public values allowed in EC2 user-data tokens; deliberately excludes secrets. */
export type UserDataValues = UserDataConfig & {
  /** Deployment stack name used to signal the Instance creation policy. */
  readonly stackName: string;
};

/** Maps a token name to its string value for substitution. */
export interface TokenDefinition<Values> {
  readonly name: string;
  readonly resolve: (values: Values) => string;
}

/** Installed asset entry: source asset, target path, mode, optional TLS-specific variant. */
export interface InstalledFile {
  readonly asset: string;
  readonly target: string;
  readonly mode: string;
  readonly tlsVariant?: Partial<Record<TlsMode, string>>;
  readonly exposures?: readonly ExposureMode[];
}
