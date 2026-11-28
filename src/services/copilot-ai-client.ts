/**
 * CopilotAIClient
 *
 * Thin wrapper around @github/copilot-sdk that adds:
 * - Configurable model (default: auto)
 * - Retry with exponential backoff on transient failures
 * - Single-use session lifecycle management
 *
 * @module services/copilot-ai-client
 */

import type { AssistantMessageEvent } from '@github/copilot-sdk';
import { approveAll, CopilotClient } from '@github/copilot-sdk';

/**
 * Copilot model ID, e.g. `auto` or `claude-sonnet-5`. Available models depend
 * on the user's Copilot plan, so any ID is accepted and validated by Copilot.
 */
export type AIModel = string;

/** `auto` lets Copilot pick an available model, so it never goes stale. */
export const DEFAULT_AI_MODEL: AIModel = 'auto';

export interface CopilotAIClientOptions {
  /** Model to use for completions. Defaults to auto. */
  model?: AIModel;
  /** Maximum number of attempts (including the first). Defaults to 3. */
  maxAttempts?: number;
}

const DEFAULT_MODEL: AIModel = DEFAULT_AI_MODEL;
const DEFAULT_MAX_ATTEMPTS = 3;
const BACKOFF_BASE_MS = 2000;

export class CopilotAIClient {
  private readonly model: AIModel;
  private readonly maxAttempts: number;
  private client: CopilotClient | null = null;
  private initPromise: Promise<boolean> | null = null;

  constructor(options: CopilotAIClientOptions = {}) {
    this.model = options.model ?? DEFAULT_MODEL;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  private async init(): Promise<boolean> {
    try {
      this.client = new CopilotClient();
      await this.client.start();
      return true;
    } catch {
      this.client = null;
      return false;
    }
  }

  private ensureClient(): Promise<boolean> {
    if (!this.initPromise) {
      this.initPromise = this.init();
    }
    return this.initPromise;
  }

  /** Returns true if the Copilot SDK is available and authenticated. */
  async isAvailable(): Promise<boolean> {
    return this.ensureClient();
  }

  /**
   * Send a prompt and return the assistant's response text.
   * Returns null if the SDK is unavailable or all retries fail.
   */
  async complete(prompt: string): Promise<string | null> {
    const available = await this.ensureClient();
    if (!available || !this.client) {
      return null;
    }

    let lastError: unknown;

    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      if (attempt > 0) {
        await sleep(BACKOFF_BASE_MS * 2 ** (attempt - 1));
      }

      // Session creation must be inside the try/catch so auth/network/SDK
      // errors during createSession() count as retryable failures rather
      // than escaping as an uncaught rejection.
      let session: Awaited<ReturnType<CopilotClient['createSession']>> | undefined;
      try {
        session = await this.client.createSession({
          model: this.model,
          onPermissionRequest: approveAll,
        });
        const event: AssistantMessageEvent | undefined = await session.sendAndWait({ prompt });
        if (event?.data.content) {
          return event.data.content;
        }
        return null;
      } catch (err) {
        lastError = err;
      } finally {
        if (session) {
          await session.disconnect().catch(() => {});
        }
      }
    }

    // All attempts failed — log for diagnostics without exposing secrets
    if (lastError instanceof Error) {
      console.error(
        `CopilotAIClient: all ${this.maxAttempts} attempts failed: ${lastError.message}`
      );
    }
    return null;
  }

  /** Release the underlying CopilotClient. Safe to call multiple times. */
  async dispose(): Promise<void> {
    if (this.client) {
      await this.client.stop().catch(() => {});
      this.client = null;
      this.initPromise = null;
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
