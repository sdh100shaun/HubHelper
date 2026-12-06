import { describe, expect, it } from '@jest/globals';
import { readConnectionsTable, readHostedConfig } from '../hosted/config.js';

describe('readHostedConfig', () => {
  const valid = {
    WEBHOOK_SECRET_ID: 'hubhelper/webhook-secret',
    GITHUB_APP_ID: '123',
    GITHUB_APP_PRIVATE_KEY_SECRET_ID: 'hubhelper/app-key',
    ALERT_ROUTING_YAML: 'version: 1',
    CONNECTIONS_TABLE: 'conns',
  };

  it('applies defaults', () => {
    expect(readHostedConfig(valid)).toEqual({
      ...valid,
      NOTIFIER_SECRET_PREFIX: 'hubhelper/',
      COMPLIANCE_PROFILE: 'policies/branch-protection.yaml',
    });
  });

  it('names every problem', () => {
    expect(() =>
      readHostedConfig({ ...valid, GITHUB_APP_ID: 'abc', RELAY_ENDPOINT: 'nope' })
    ).toThrow(/GITHUB_APP_ID: must be the numeric App ID; RELAY_ENDPOINT/);
  });

  it('reads the connections table for the WebSocket handlers', () => {
    expect(readConnectionsTable({ CONNECTIONS_TABLE: 't' })).toBe('t');
    expect(() => readConnectionsTable({})).toThrow(/CONNECTIONS_TABLE/);
  });
});
