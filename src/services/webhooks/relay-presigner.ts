/**
 * Signs the relay's WebSocket URL with the developer's AWS credentials
 * (SigV4 query-string signing), which the relay's IAM-authorised `$connect`
 * route requires. Browsers and Node's WebSocket cannot send custom headers on
 * the upgrade request, so the signature travels in the query string.
 *
 * The AWS modules are imported lazily so other commands never load them.
 */

import { RELAY_SIGNED_URL_EXPIRY_SECONDS } from './defaults.js';

const RELAY_HOST = /^[a-z0-9]+\.execute-api\.([a-z0-9-]+)\.amazonaws\.com$/;

export interface RelayEndpoint {
  url: URL;
  region: string;
}

/** Validate a relay URL and read its region from the host name. */
export function parseRelayUrl(relayUrl: string): RelayEndpoint {
  let url: URL;
  try {
    url = new URL(relayUrl);
  } catch {
    throw new Error(`Relay URL is not a valid URL: ${relayUrl}`);
  }
  if (url.protocol !== 'wss:') {
    throw new Error('Relay URL must start with wss://');
  }
  const match = RELAY_HOST.exec(url.hostname);
  if (!match) {
    throw new Error(
      'Relay URL must be an API Gateway WebSocket endpoint (wss://<id>.execute-api.<region>.amazonaws.com/<stage>)'
    );
  }
  return { url, region: match[1] };
}

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

export interface PresignOptions {
  /** Defaults to the AWS SDK's provider chain: env, SSO, shared config, IMDS and so on. */
  credentials?: AwsCredentials | (() => Promise<AwsCredentials>);
  /** How long the signed URL may be used to connect. Default 60 seconds. */
  expiresInSeconds?: number;
  signingDate?: Date;
}

/** Return a `wss://` URL carrying a SigV4 signature for `execute-api`. */
export async function presignRelayUrl(
  relayUrl: string,
  options: PresignOptions = {}
): Promise<string> {
  const { url, region } = parseRelayUrl(relayUrl);
  const [{ SignatureV4 }, { Hash }, { HttpRequest }] = await Promise.all([
    import('@smithy/signature-v4'),
    import('@smithy/hash-node'),
    import('@smithy/protocol-http'),
  ]);
  const credentials =
    options.credentials ?? (await import('@aws-sdk/credential-provider-node')).defaultProvider();

  const signer = new SignatureV4({
    service: 'execute-api',
    region,
    credentials,
    sha256: Hash.bind(null, 'sha256'),
  });

  const query: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    query[key] = value;
  });

  const signed = await signer.presign(
    new HttpRequest({
      method: 'GET',
      protocol: 'wss:',
      hostname: url.hostname,
      path: url.pathname,
      query,
      headers: { host: url.hostname },
    }),
    {
      expiresIn: options.expiresInSeconds ?? RELAY_SIGNED_URL_EXPIRY_SECONDS,
      signingDate: options.signingDate,
    }
  );

  const result = new URL(`wss://${url.hostname}${url.pathname}`);
  for (const [key, value] of Object.entries(signed.query ?? {})) {
    if (typeof value === 'string') result.searchParams.set(key, value);
  }
  return result.toString();
}
