import { describe, expect, it, jest } from '@jest/globals';
import type { Octokit } from '@octokit/rest';
import {
  type MembershipClient,
  type MembershipRole,
  OctokitMembershipClient,
  OwnerLookup,
} from '../services/webhooks/owner-lookup.js';

const user = { login: 'Owner-User', type: 'User' };

function fakeMembership(role: MembershipRole | Error) {
  const getRole = jest.fn(
    async (_org: string, _login: string, _installationId?: number): Promise<MembershipRole> => {
      if (role instanceof Error) throw role;
      return role;
    }
  );
  return { client: { getRole } as MembershipClient, getRole };
}

describe('OwnerLookup', () => {
  it.each<[MembershipRole, string]>([
    ['admin', 'owner'],
    ['member', 'member'],
    [null, 'non-member'],
  ])('maps membership %s to %s', async (membership, expected) => {
    const { client } = fakeMembership(membership);
    await expect(new OwnerLookup(client).resolveRole('org', user)).resolves.toBe(expected);
  });

  it('classes bots without calling the API', async () => {
    const { client, getRole } = fakeMembership('admin');
    const role = await new OwnerLookup(client).resolveRole('org', {
      login: 'dependabot[bot]',
      type: 'Bot',
    });
    expect(role).toBe('bot');
    expect(getRole).not.toHaveBeenCalled();
  });

  it('passes the installation ID through to the client', async () => {
    const { client, getRole } = fakeMembership('admin');
    await new OwnerLookup(client).resolveRole('org', user, 42);
    expect(getRole).toHaveBeenCalledWith('org', 'Owner-User', 42);
  });

  it('caches roles case-insensitively until they expire', async () => {
    let now = 1_000;
    const { client, getRole } = fakeMembership('admin');
    const lookup = new OwnerLookup(client, { ttlMs: 100, now: () => now });

    await lookup.resolveRole('Org', user);
    await lookup.resolveRole('org', { ...user, login: 'owner-user' });
    expect(getRole).toHaveBeenCalledTimes(1);

    now += 101;
    await lookup.resolveRole('org', user);
    expect(getRole).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest entry when full', async () => {
    const { client, getRole } = fakeMembership('member');
    const lookup = new OwnerLookup(client, { maxEntries: 1 });
    await lookup.resolveRole('org', { login: 'a', type: 'User' });
    await lookup.resolveRole('org', { login: 'b', type: 'User' });
    await lookup.resolveRole('org', { login: 'a', type: 'User' });
    expect(getRole).toHaveBeenCalledTimes(3);
  });

  it('returns unknown on lookup failure and does not cache it', async () => {
    const { client, getRole } = fakeMembership(new Error('boom'));
    const lookup = new OwnerLookup(client);
    await expect(lookup.resolveRole('org', user)).resolves.toBe('unknown');
    await lookup.resolveRole('org', user);
    expect(getRole).toHaveBeenCalledTimes(2);
  });

  it('treats a lookup slower than the timeout as unknown, without caching it', async () => {
    jest.useFakeTimers();
    try {
      const getRole = jest.fn(
        () => new Promise<MembershipRole>((resolve) => setTimeout(() => resolve('admin'), 5_000))
      );
      const lookup = new OwnerLookup({ getRole }, { timeoutMs: 1_000 });
      const role = lookup.resolveRole('org', user);
      await jest.advanceTimersByTimeAsync(1_000);
      await expect(role).resolves.toBe('unknown');
      const again = lookup.resolveRole('org', user);
      await jest.advanceTimersByTimeAsync(1_000);
      await expect(again).resolves.toBe('unknown');
      expect(getRole).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('returns a lookup that finishes within the timeout', async () => {
    const { client } = fakeMembership('admin');
    const lookup = new OwnerLookup(client, { timeoutMs: 1_000 });
    await expect(lookup.resolveRole('org', user)).resolves.toBe('owner');
  });

  it('can be cleared', async () => {
    const { client, getRole } = fakeMembership('admin');
    const lookup = new OwnerLookup(client);
    await lookup.resolveRole('org', user);
    lookup.clear();
    await lookup.resolveRole('org', user);
    expect(getRole).toHaveBeenCalledTimes(2);
  });
});

describe('OctokitMembershipClient', () => {
  function clientReturning(impl: (_params: unknown) => Promise<unknown>) {
    const getMembershipForUser = jest.fn(impl);
    const octokit = { rest: { orgs: { getMembershipForUser } } } as unknown as Octokit;
    const clientFor = jest.fn((_id?: number) => octokit);
    return { membership: new OctokitMembershipClient(clientFor), getMembershipForUser, clientFor };
  }

  it('returns admin for an active owner using the installation client', async () => {
    const { membership, getMembershipForUser, clientFor } = clientReturning(async () => ({
      data: { state: 'active', role: 'admin' },
    }));
    await expect(membership.getRole('org', 'u', 7)).resolves.toBe('admin');
    expect(clientFor).toHaveBeenCalledWith(7);
    expect(getMembershipForUser).toHaveBeenCalledWith({ org: 'org', username: 'u' });
  });

  it('returns member for an active member', async () => {
    const { membership } = clientReturning(async () => ({
      data: { state: 'active', role: 'member' },
    }));
    await expect(membership.getRole('org', 'u')).resolves.toBe('member');
  });

  it('treats a pending invitation as not a member', async () => {
    const { membership } = clientReturning(async () => ({
      data: { state: 'pending', role: 'admin' },
    }));
    await expect(membership.getRole('org', 'u')).resolves.toBeNull();
  });

  it('treats 404 as not a member', async () => {
    const { membership } = clientReturning(async () => {
      throw Object.assign(new Error('Not Found'), { status: 404 });
    });
    await expect(membership.getRole('org', 'u')).resolves.toBeNull();
  });

  it('rethrows other errors', async () => {
    const { membership } = clientReturning(async () => {
      throw Object.assign(new Error('Forbidden'), { status: 403 });
    });
    await expect(membership.getRole('org', 'u')).rejects.toThrow('Forbidden');
  });
});
