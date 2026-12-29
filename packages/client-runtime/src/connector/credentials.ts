import { ConnectorOrigin } from "@opencode-bazook/contracts";

export {
  ConnectorCredentials,
  ConnectorFragmentError,
  ConnectorHost,
  ConnectorOrigin,
  ConnectorPort,
  ConnectorPortString,
  ConnectorToken,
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
  type ConnectorFragmentErrorReason,
  type ConnectorPortInputResult,
} from "@opencode-bazook/contracts";

export const connectorBaseUrl = (port: number): string =>
  `${ConnectorOrigin}:${port}`;
