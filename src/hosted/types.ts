/**
 * Minimal shapes of the API Gateway Lambda events the hosted receiver uses.
 * Defined here rather than pulling in @types/aws-lambda for a handful of fields.
 */

/** HTTP API (payload format 2.0) request. */
export interface HttpApiEvent {
  headers?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
}

export interface HttpApiResult {
  statusCode: number;
  headers?: Record<string, string>;
  body: string;
}

/** WebSocket API route event ($connect, $disconnect, $default). */
export interface WebSocketEvent {
  requestContext: {
    connectionId: string;
    routeKey: string;
    domainName?: string;
    stage?: string;
    identity?: { userArn?: string | null; sourceIp?: string };
  };
  body?: string;
}

export interface WebSocketResult {
  statusCode: number;
  body?: string;
}

/** Message the relay pushes to each listening `hubhelper watch --mode webhook` client. */
export interface RelayMessage {
  type: 'webhook';
  deliveryId: string;
  event: string;
  /** The raw request body GitHub sent, already verified by the receiver. */
  body: string;
}
