import { ConnectorOrigin } from "@opencode-bazook/contracts";

export {
  ConnectorCredentialsSchema,
  ConnectorFragmentError,
  ConnectorHost,
  ConnectorOrigin,
  ConnectorPortSchema,
  ConnectorPortStringSchema,
  ConnectorTokenSchema,
  DefaultConnectorPort,
  InvalidConnectorCredentials,
  decodeConnectorFragment,
  encodeConnectorFragment,
  isValidConnectorPort,
  isValidConnectorToken,
  type ConnectorCredentials,
  type ConnectorFragmentErrorReason,
} from "@opencode-bazook/contracts";

export const connectorBaseUrl = (port: number): string =>
  `${ConnectorOrigin}:${port}`;
