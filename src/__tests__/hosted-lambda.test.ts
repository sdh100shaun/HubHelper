import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { signedRequest, TEST_WEBHOOK_SECRET } from './helpers/webhook-fixtures.js';

const secretValues: Record<string, string> = {};
const dynamoSend = jest.fn(async (_command: unknown): Promise<unknown> => ({ Items: [] }));
const relaySend = jest.fn(async (_command: unknown) => ({}));
const relayEndpoints: string[] = [];
const getMembershipForUser = jest.fn(async () => ({ data: { state: 'active', role: 'admin' } }));

jest.mock('@aws-sdk/client-secrets-manager', () => {
  const actual = jest.requireActual<typeof import('@aws-sdk/client-secrets-manager')>(
    '@aws-sdk/client-secrets-manager'
  );
  return {
    ...actual,
    SecretsManagerClient: jest.fn().mockImplementation(() => ({
      send: async (command: { input: { SecretId: string } }) => {
        const value = secretValues[command.input.SecretId];
        if (value === undefined) throw new Error(`no secret ${command.input.SecretId}`);
        return { SecretString: value };
      },
    })),
  };
});

jest.mock('@aws-sdk/client-dynamodb', () => {
  const actual = jest.requireActual<typeof import('@aws-sdk/client-dynamodb')>(
    '@aws-sdk/client-dynamodb'
  );
  return { ...actual, DynamoDBClient: jest.fn().mockImplementation(() => ({ send: dynamoSend })) };
});

jest.mock('@aws-sdk/client-apigatewaymanagementapi', () => {
  const actual = jest.requireActual<typeof import('@aws-sdk/client-apigatewaymanagementapi')>(
    '@aws-sdk/client-apigatewaymanagementapi'
  );
  return {
    ...actual,
    ApiGatewayManagementApiClient: jest.fn().mockImplementation((config: unknown) => {
      relayEndpoints.push((config as { endpoint: string }).endpoint);
      return { send: relaySend };
    }),
  };
});

jest.mock('@octokit/rest', () => {
  const Octokit = jest.fn().mockImplementation(() => ({
    rest: { orgs: { getMembershipForUser } },
  }));
  return { Octokit: Object.assign(Octokit, { plugin: () => Octokit }) };
});

const ENV = {
  WEBHOOK_SECRET_ID: 'infra/webhook',
  GITHUB_APP_ID: '123',
  GITHUB_APP_PRIVATE_KEY_SECRET_ID: 'infra/key',
  ALERT_ROUTING_YAML: `version: 1
destinations:
  s: { type: slack, webhook-url-secret: SLACK }
routes:
  - organisations: ["*"]
    destinations: [s]
`,
  CONNECTIONS_TABLE: 'conns',
  DELIVERIES_TABLE: 'deliveries',
  RELAY_ENDPOINT: 'https://abc.execute-api.eu-west-2.amazonaws.com/prod',
};

function httpEvent() {
  const request = signedRequest('branch_protection_rule', 'branch-protection-rule-deleted');
  return { headers: request.headers, body: request.rawBody.toString() };
}

describe('hosted Lambda entry points', () => {
  const savedEnv = { ...process.env };
  const fetchMock = jest.fn(async () => new Response(null, { status: 200 }));
  const originalFetch = globalThis.fetch;
  let stdout: ReturnType<typeof jest.spyOn>;
  let stderr: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    jest.resetModules();
    Object.assign(process.env, ENV);
    Object.assign(secretValues, {
      'infra/webhook': TEST_WEBHOOK_SECRET,
      'infra/key': 'pem',
      'hubhelper/SLACK': 'https://hooks.slack.com/services/x',
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    stderr = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    globalThis.fetch = originalFetch;
    stdout.mockRestore();
    stderr.mockRestore();
    for (const key of Object.keys(secretValues)) delete secretValues[key];
    jest.clearAllMocks();
  });

  it('builds the receiver from the environment and alerts on an owner change', async () => {
    dynamoSend.mockResolvedValue({ Items: [{ connectionId: { S: 'c1' } }] });
    const { webhookHandler } = await import('../hosted/lambda.js');
    const result = await webhookHandler(httpEvent());
    expect(result.statusCode).toBe(202);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://hooks.slack.com/services/x',
      expect.objectContaining({ method: 'POST' })
    );
    expect(relayEndpoints).toEqual([ENV.RELAY_ENDPOINT]);
    expect(relaySend).toHaveBeenCalledTimes(1);
    expect(stdout).toHaveBeenCalledWith(expect.stringContaining('sent to 1/1 destinations'));
    // The delivery is checked against, then recorded in, the shared ledger.
    const tables = dynamoSend.mock.calls.map(
      (call) => (call[0] as { input: { TableName: string } }).input.TableName
    );
    expect(tables.filter((table) => table === 'deliveries')).toHaveLength(2);

    // Warm invocations reuse the receiver.
    const second = await webhookHandler({ ...httpEvent(), headers: { ...httpEvent().headers } });
    expect(JSON.parse(second.body).message).toBe('duplicate delivery');
  });

  it('answers 500 and rebuilds on the next call when a secret is missing', async () => {
    delete secretValues['infra/key'];
    const { webhookHandler } = await import('../hosted/lambda.js');
    const failed = await webhookHandler(httpEvent());
    expect(failed.statusCode).toBe(500);
    expect(failed.body).not.toContain('infra/key');
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('no secret infra/key'));

    secretValues['infra/key'] = 'pem';
    expect((await webhookHandler(httpEvent())).statusCode).toBe(202);
  });

  it('runs without a relay endpoint', async () => {
    delete process.env.RELAY_ENDPOINT;
    const { webhookHandler } = await import('../hosted/lambda.js');
    expect((await webhookHandler(httpEvent())).statusCode).toBe(202);
    expect(relaySend).not.toHaveBeenCalled();
  });

  it('routes WebSocket events to the connection store', async () => {
    dynamoSend.mockResolvedValue({});
    const { connectHandler, disconnectHandler, messageHandler } = await import(
      '../hosted/lambda.js'
    );
    const event = (body?: string) => ({
      requestContext: { connectionId: 'c1', routeKey: '$connect' },
      body,
    });
    await expect(connectHandler(event())).resolves.toEqual({ statusCode: 200 });
    await expect(disconnectHandler(event())).resolves.toEqual({ statusCode: 200 });
    await expect(messageHandler(event('{"action":"ping"}'))).resolves.toEqual({
      statusCode: 200,
      body: 'pong',
    });
    expect(dynamoSend).toHaveBeenCalledTimes(2);
  });
});
