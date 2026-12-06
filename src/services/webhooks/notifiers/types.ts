import type { ProtectionAlert } from '../types.js';

export type NotifierChannel = 'slack' | 'teams';

/** Sends an alert to one destination, such as a Slack channel or a Teams channel. */
export interface AlertNotifier {
  readonly channel: NotifierChannel;
  /** The destination's name from the routing config; safe to log. */
  readonly destination: string;
  send(alert: ProtectionAlert): Promise<void>;
}

export interface DeliveryResult {
  destination: string;
  channel: NotifierChannel;
  ok: boolean;
  error?: string;
}
