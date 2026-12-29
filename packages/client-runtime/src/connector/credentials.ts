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
  InvalidConnectorPort,
  decodeConnectorFragment,
  encodeConnectorFragment,
  isValidConnectorPort,
  isValidConnectorToken,
  parseConnectorPortInput,
  parseConnectorPortString,
  parseConnectorTokenString,
  type ConnectorCredentials,
  type ConnectorFragmentErrorReason,
  type ConnectorPortInputResult,
} from "@opencode-bazook/contracts";

export const connectorBaseUrl = (port: number): string =>
  `${ConnectorOrigin}:${port}`;
