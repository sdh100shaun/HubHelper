import { describe, expect, it, jest } from '@jest/globals';
import type { FetchLike } from '../services/webhooks/notifiers/http.js';
import { postJson } from '../services/webhooks/notifiers/http.js';
import { NotifierHttpError, withRetry } from '../services/webhooks/notifiers/retry.js';
import { buildSlackMessage, SlackNotifier } from '../services/webhooks/notifiers/slack-notifier.js';
import { buildTeamsMessage, TeamsNotifier } from '../services/webhooks/notifiers/teams-notifier.js';
import { sampleAlert } from './helpers/webhook-alerts.js';

const SLACK_URL = 'https://hooks.slack.com/services/T000/B000/XXXX';
const TEAMS_URL = 'https://prod-00.westeurope.logic.azure.com/workflows/abc/triggers/manual';

function fakeFetch(...statuses: number[]) {
  const queue = [...statuses];
  return jest.fn<FetchLike>(async () => {
    const status = queue.shift() ?? 200;
    return { ok: status >= 200 && status < 300, status };
  });
}

describe('buildSlackMessage', () => {
  it('renders a Block Kit message with fields and links', () => {
    const message = buildSlackMessage(sampleAlert()) as { text: string; blocks: unknown[] };
    expect(message.text).toBe(
      ':rotating_light: Branch protection rule "main" deleted in example-org/api'
    );
    const json = JSON.stringify(message.blocks);
    expect(json).toContain('*Changed by*\\nowner-user (owner)');
    expect(json).toContain('<https://github.com/example-org/api/settings/branches|View setting>');
    expect(json).toContain('|Audit log>');
    expect(json).not.toContain('Changed fields');
  });

  it('escapes Slack control characters in user-controlled text', () => {
    const message = buildSlackMessage(
      sampleAlert({ summary: 'rule <!channel> & co', changedFields: ['a<b'] })
    );
    const json = JSON.stringify(message);
    expect(json).toContain('rule &lt;!channel&gt; &amp; co');
    expect(json).toContain('Changed fields: a&lt;b');
    expect(json).not.toContain('<!channel>');
  });

  it('escapes the title in the notification fallback text', () => {
    const message = buildSlackMessage(sampleAlert({ title: 'Ruleset "<!channel>" deleted' }));
    expect(message.text).toBe(':rotating_light: Ruleset "&lt;!channel&gt;" deleted');
  });

  it('uses a warning icon for medium severity and handles organisation-wide changes', () => {
    const message = buildSlackMessage(
      sampleAlert({ severity: 'medium', repository: undefined, links: { auditLog: 'https://x' } })
    ) as { text: string };
    expect(message.text.startsWith(':warning:')).toBe(true);
    const json = JSON.stringify(message);
    expect(json).toContain('(organisation-wide)');
    expect(json).not.toContain('View setting');
  });
});

describe('buildTeamsMessage', () => {
  it('wraps an Adaptive Card in a message envelope', () => {
    const message = buildTeamsMessage(sampleAlert({ changedFields: ['enforcement'] })) as {
      type: string;
      attachments: Array<{ contentType: string; content: Record<string, unknown> }>;
    };
    expect(message.type).toBe('message');
    const [attachment] = message.attachments;
    expect(attachment.contentType).toBe('application/vnd.microsoft.card.adaptive');
    expect(attachment.content.type).toBe('AdaptiveCard');
    const json = JSON.stringify(attachment.content);
    expect(json).toContain('"color":"Attention"');
    expect(json).toContain('"title":"Changed fields","value":"enforcement"');
    expect(json).toContain('"title":"View setting"');
  });

  it('omits the setting link when there is none', () => {
    const json = JSON.stringify(
      buildTeamsMessage(sampleAlert({ severity: 'medium', links: { auditLog: 'https://x' } }))
    );
    expect(json).not.toContain('View setting');
    expect(json).toContain('"color":"Warning"');
  });
});

describe('SlackNotifier', () => {
  it('posts JSON to the webhook URL', async () => {
    const fetchImpl = fakeFetch(200);
    await new SlackNotifier('sec', SLACK_URL, fetchImpl).send(sampleAlert());
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(SLACK_URL);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body).blocks).toBeDefined();
  });

  it('refuses URLs that are not Slack incoming webhooks', () => {
    expect(() => new SlackNotifier('sec', 'https://evil.example/hook')).toThrow(/hooks.slack.com/);
  });

  it('reports HTTP failures without the URL', async () => {
    const notifier = new SlackNotifier('sec', SLACK_URL, fakeFetch(403));
    const error = await notifier.send(sampleAlert()).catch((e: Error) => e);
    expect(error).toBeInstanceOf(NotifierHttpError);
    expect((error as Error).message).toBe('Slack webhook responded with HTTP 403');
    expect((error as Error).message).not.toContain('hooks.slack.com');
  });
});

describe('TeamsNotifier', () => {
  it('posts the card to the Workflows URL', async () => {
    const fetchImpl = fakeFetch(202);
    await new TeamsNotifier('sec', TEAMS_URL, fetchImpl).send(sampleAlert());
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).type).toBe('message');
  });

  it('requires https', () => {
    expect(() => new TeamsNotifier('sec', 'http://insecure.example')).toThrow(/https/);
  });
});

describe('postJson', () => {
  it('uses global fetch by default and applies a timeout signal', async () => {
    const original = globalThis.fetch;
    const mock = jest.fn(async () => new Response(null, { status: 204 }));
    globalThis.fetch = mock as unknown as typeof fetch;
    try {
      await postJson('Test', 'https://example.test', { a: 1 });
      const init = (mock.mock.calls[0] as unknown[])[1] as { signal: AbortSignal };
      expect(init.signal).toBeInstanceOf(AbortSignal);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe('notifier request timeouts', () => {
  it.each([
    ['Slack', (fetchImpl: FetchLike) => new SlackNotifier('sec', SLACK_URL, fetchImpl, 1234)],
    ['Teams', (fetchImpl: FetchLike) => new TeamsNotifier('sec', TEAMS_URL, fetchImpl, 1234)],
  ])('%s passes its timeout to the request', async (_name, create) => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    try {
      await create(fakeFetch(200)).send(sampleAlert());
      expect(timeout).toHaveBeenCalledWith(1234);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe('withRetry', () => {
  const noSleep = jest.fn(async (_ms: number) => {});

  it('returns the first success', async () => {
    await expect(withRetry(async () => 'ok', { sleep: noSleep })).resolves.toBe('ok');
  });

  it('retries transient failures with doubling delays', async () => {
    const sleep = jest.fn(async (_ms: number) => {});
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw new NotifierHttpError('Slack', 503);
        return calls;
      },
      { sleep, baseDelayMs: 100 }
    );
    expect(result).toBe(3);
    expect(sleep.mock.calls.map((call) => call[0])).toEqual([100, 200]);
  });

  it('retries network errors and rate limits', async () => {
    let calls = 0;
    await withRetry(
      async () => {
        calls++;
        if (calls === 1) throw new TypeError('fetch failed');
        if (calls === 2) throw new NotifierHttpError('Teams', 429);
      },
      { sleep: noSleep }
    );
    expect(calls).toBe(3);
  });

  it('does not retry client errors', async () => {
    const operation = jest.fn(async () => {
      throw new NotifierHttpError('Slack', 404);
    });
    await expect(withRetry(operation, { sleep: noSleep })).rejects.toThrow('HTTP 404');
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('gives up after the attempt limit', async () => {
    const operation = jest.fn(async () => {
      throw new NotifierHttpError('Slack', 500);
    });
    await expect(withRetry(operation, { attempts: 2, sleep: noSleep })).rejects.toThrow();
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it('stops when the next delay would overrun the time budget', async () => {
    const operation = jest.fn(async () => {
      throw new NotifierHttpError('Slack', 500);
    });
    await expect(
      withRetry(operation, { attempts: 5, baseDelayMs: 600, budgetMs: 1000, sleep: noSleep })
    ).rejects.toThrow();
    // 600 ms fits in the budget; the next 1200 ms delay does not.
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it('stops when the next delay plus one attempt would overrun the budget', async () => {
    const operation = jest.fn(async () => {
      throw new NotifierHttpError('Slack', 500);
    });
    await expect(
      withRetry(operation, {
        attempts: 5,
        baseDelayMs: 100,
        budgetMs: 1000,
        attemptTimeoutMs: 950,
        sleep: noSleep,
        now: () => 0,
      })
    ).rejects.toThrow();
    // A 100 ms delay fits on its own, but not with a 950 ms attempt after it.
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('retries when the delay and one attempt fit in the budget', async () => {
    const operation = jest.fn(async () => {
      throw new NotifierHttpError('Slack', 500);
    });
    await expect(
      withRetry(operation, {
        attempts: 2,
        baseDelayMs: 100,
        budgetMs: 1000,
        attemptTimeoutMs: 900,
        sleep: noSleep,
        now: () => 0,
      })
    ).rejects.toThrow();
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it('does not start an attempt when the backoff timer fires late', async () => {
    let clock = 0;
    const operation = jest.fn(async () => {
      clock += 2_500;
      throw new NotifierHttpError('Slack', 500);
    });
    await expect(
      withRetry(operation, {
        baseDelayMs: 500,
        budgetMs: 6_000,
        attemptTimeoutMs: 2_500,
        // Asked for 500 ms, woken after 1.5 s: 2.5 + 1.5 + 2.5 would overrun 6 s.
        sleep: async () => {
          clock += 1_500;
        },
        now: () => clock,
      })
    ).rejects.toThrow('HTTP 500');
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('really waits between attempts by default', async () => {
    let calls = 0;
    const started = Date.now();
    await withRetry(
      async () => {
        calls++;
        if (calls === 1) throw new NotifierHttpError('Slack', 502);
      },
      { baseDelayMs: 20 }
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(15);
  });
});
