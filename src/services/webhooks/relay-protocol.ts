import { z } from 'zod';

/**
 * Messages on the webhook relay between the hosted receiver and local
 * `hubhelper watch --mode webhook` clients.
 */
export const relayMessageSchema = z.object({
  type: z.literal('webhook'),
  deliveryId: z.string().min(1),
  event: z.string().min(1),
  /** The raw request body GitHub sent, already verified by the hosted receiver. */
  body: z.string(),
});

export type RelayMessage = z.infer<typeof relayMessageSchema>;

/** Sent by clients to keep API Gateway's 10-minute idle timeout from closing the socket. */
export const RELAY_HEARTBEAT = JSON.stringify({ action: 'ping' });

/** Parse a relay message, returning null for anything else (such as a heartbeat reply). */
export function parseRelayMessage(data: string): RelayMessage | null {
  try {
    const result = relayMessageSchema.safeParse(JSON.parse(data));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
