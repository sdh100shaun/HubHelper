import type { Octokit } from '@octokit/rest';
import { OWNER_ROLE_CACHE_MAX_ENTRIES, OWNER_ROLE_CACHE_TTL_MS } from './defaults.js';
import type { ChangeSender, SenderRole } from './types.js';

/** Organisation membership as the monitor needs it; `null` means not a member. */
export type MembershipRole = 'admin' | 'member' | null;

export interface MembershipClient {
  getRole(org: string, username: string, installationId?: number): Promise<MembershipRole>;
}

/** Returns a client for an installation (one per organisation), or the only client with a PAT. */
export type ClientForInstallation = (installationId?: number) => Octokit;

/**
 * Reads membership through `GET /orgs/{org}/memberships/{username}`.
 * The GitHub App needs the organisation "Members: read" permission.
 */
export class OctokitMembershipClient implements MembershipClient {
  constructor(private readonly clientFor: ClientForInstallation) {}

  async getRole(org: string, username: string, installationId?: number): Promise<MembershipRole> {
    try {
      const { data } = await this.clientFor(installationId).rest.orgs.getMembershipForUser({
        org,
        username,
      });
      // A pending invitation grants nothing yet.
      if (data.state !== 'active') return null;
      return data.role === 'admin' ? 'admin' : 'member';
    } catch (error) {
      if ((error as { status?: number }).status === 404) return null;
      throw error;
    }
  }
}

export interface OwnerLookupOptions {
  /** How long a role is trusted before it is looked up again. Default 5 minutes. */
  ttlMs?: number;
  /** Upper bound on cached entries; the oldest is evicted first. Default 1000. */
  maxEntries?: number;
  /**
   * Give up on a membership lookup after this long and treat the role as
   * `unknown`, which alerts. Default: no limit.
   */
  timeoutMs?: number;
  now?: () => number;
}

interface CacheEntry {
  role: SenderRole;
  expiresAt: number;
}

/**
 * Resolves a webhook sender's role in an organisation, caching briefly so a
 * burst of changes by one owner costs one API call rather than one per event.
 */
export class OwnerLookup {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly timeoutMs?: number;
  private readonly now: () => number;

  constructor(
    private readonly membership: MembershipClient,
    options: OwnerLookupOptions = {}
  ) {
    this.ttlMs = options.ttlMs ?? OWNER_ROLE_CACHE_TTL_MS;
    this.maxEntries = Math.max(1, options.maxEntries ?? OWNER_ROLE_CACHE_MAX_ENTRIES);
    this.timeoutMs = options.timeoutMs;
    this.now = options.now ?? Date.now;
  }

  /**
   * Bots and apps are never organisation members, so they are classed without
   * an API call. Lookup failures return `unknown` and are not cached, so the
   * next event retries.
   */
  async resolveRole(
    org: string,
    sender: ChangeSender,
    installationId?: number
  ): Promise<SenderRole> {
    if (sender.type === 'Bot') return 'bot';

    const key = `${org.toLowerCase()}:${sender.login.toLowerCase()}`;
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > this.now()) {
      return cached.role;
    }

    let role: SenderRole;
    try {
      const membership = await this.withTimeout(
        this.membership.getRole(org, sender.login, installationId)
      );
      role = membership === 'admin' ? 'owner' : membership === 'member' ? 'member' : 'non-member';
    } catch {
      return 'unknown';
    }

    this.cache.delete(key);
    this.cache.set(key, { role, expiresAt: this.now() + this.ttlMs });
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value as string;
      this.cache.delete(oldest);
    }
    return role;
  }

  private async withTimeout<T>(lookup: Promise<T>): Promise<T> {
    if (this.timeoutMs === undefined) return lookup;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('membership lookup timed out')), this.timeoutMs);
    });
    try {
      return await Promise.race([lookup, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  clear(): void {
    this.cache.clear();
  }
}
