/**
 * Tuning values and platform limits for webhook org monitoring, in one place.
 *
 * The hosted receiver's time budget is derived from GitHub's delivery timeout,
 * so changing one value cannot quietly push the receiver past the deadline;
 * `webhook-defaults.test.ts` checks the budget still adds up.
 *
 * @module services/webhooks/defaults
 */

// ---------------------------------------------------------------------------
// Platform limits (set by GitHub and AWS, not by HubHelper)
// ---------------------------------------------------------------------------

/** GitHub abandons a webhook delivery that has not been answered in 10 seconds. */
export const GITHUB_DELIVERY_TIMEOUT_MS = 10_000;

/** API Gateway WebSocket messages are limited to 128 KB. */
export const API_GATEWAY_MAX_MESSAGE_BYTES = 128 * 1024;

/** API Gateway closes WebSocket connections that have been idle for 10 minutes. */
export const API_GATEWAY_IDLE_TIMEOUT_MS = 10 * 60_000;

/** API Gateway closes every WebSocket connection after 2 hours. */
export const API_GATEWAY_MAX_CONNECTION_SECONDS = 2 * 60 * 60;

// ---------------------------------------------------------------------------
// Hosted receiver time budget, all inside GITHUB_DELIVERY_TIMEOUT_MS
// ---------------------------------------------------------------------------

/** Reserved for signature checks, the owner lookup, cold starts and the response. */
export const HOSTED_PROCESSING_HEADROOM_MS = 1_500;

/**
 * Longest the owner lookup may take, within the headroom. A slower lookup
 * counts as `unknown`, which alerts.
 */
export const HOSTED_OWNER_LOOKUP_TIMEOUT_MS = 1_000;

/** Longest the compliance verdict may hold up an alert. */
export const HOSTED_VERDICT_TIMEOUT_MS = 2_500;

/** Time left for delivering to Slack and Teams, retries included. */
export const HOSTED_NOTIFIER_BUDGET_MS =
  GITHUB_DELIVERY_TIMEOUT_MS - HOSTED_PROCESSING_HEADROOM_MS - HOSTED_VERDICT_TIMEOUT_MS;

/** One notifier request in hosted mode; short enough that a retry can still fit. */
export const HOSTED_NOTIFIER_HTTP_TIMEOUT_MS = 2_500;

// ---------------------------------------------------------------------------
// Notifier defaults (local CLI and anywhere without a delivery deadline)
// ---------------------------------------------------------------------------

export const NOTIFIER_HTTP_TIMEOUT_MS = 5_000;
export const NOTIFIER_RETRY_ATTEMPTS = 3;
export const NOTIFIER_RETRY_BASE_DELAY_MS = 500;
export const NOTIFIER_RETRY_BUDGET_MS = 15_000;

// ---------------------------------------------------------------------------
// Local `watch --mode webhook`
// ---------------------------------------------------------------------------

/** Locally there is no delivery deadline, so the verdict may take longer. */
export const LOCAL_VERDICT_TIMEOUT_MS = 30_000;

/** Half of API Gateway's idle timeout, so one missed heartbeat is not fatal. */
export const RELAY_HEARTBEAT_MS = API_GATEWAY_IDLE_TIMEOUT_MS / 2;
export const RELAY_INITIAL_BACKOFF_MS = 1_000;
export const RELAY_MAX_BACKOFF_MS = 60_000;
/** How long a signed relay URL may be used to connect. */
export const RELAY_SIGNED_URL_EXPIRY_SECONDS = 60;

// ---------------------------------------------------------------------------
// Caches and state
// ---------------------------------------------------------------------------

export const OWNER_ROLE_CACHE_TTL_MS = 5 * 60_000;
export const OWNER_ROLE_CACHE_MAX_ENTRIES = 1_000;
export const SECRET_CACHE_TTL_MS = 5 * 60_000;
/** Delivery IDs remembered for spotting redeliveries. */
export const DELIVERY_DEDUPE_WINDOW = 1_000;
/** Relay connection rows outlive API Gateway's 2-hour limit by an hour, then expire. */
export const RELAY_CONNECTION_TTL_SECONDS = API_GATEWAY_MAX_CONNECTION_SECONDS + 60 * 60;
/** How long GitHub keeps a delivery available to redeliver. */
export const GITHUB_REDELIVERY_WINDOW_SECONDS = 3 * 24 * 60 * 60;
/** Handled-delivery rows outlive GitHub's redelivery window by a day, then expire. */
export const DELIVERY_LEDGER_TTL_SECONDS = GITHUB_REDELIVERY_WINDOW_SECONDS + 24 * 60 * 60;
