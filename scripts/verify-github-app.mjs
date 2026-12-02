#!/usr/bin/env node
/**
 * Probe each endpoint HubHelper needs to produce DVSA Copilot reports, using
 * whatever auth is currently set (GitHub App preferred, PAT fallback). Prints
 * one line per probe and a final READY / NOT READY verdict.
 *
 * Run after installing the HubHelper GitHub App against the dvsa org:
 *   export GITHUB_APP_ID=…
 *   export GITHUB_APP_INSTALLATION_ID=…
 *   export GITHUB_APP_PRIVATE_KEY_PATH=~/.hubhelper/dvsa-app.pem
 *   node scripts/verify-github-app.mjs
 *
 * See docs/GITHUB_APP_SETUP.md for setup steps.
 */

import { createGitHubClientFromEnv, resolveAuthFromEnv, describeAuth } from '../dist/services/github-auth.js';

const ORG = process.env.GITHUB_ORG ?? 'dvsa';

const PROBES = [
  { route: 'GET /user', params: {}, must: true, why: 'Auth works at all' },
  { route: 'GET /orgs/{org}', params: { org: ORG }, must: true, why: 'Can see the org' },
  { route: 'GET /orgs/{org}/copilot/billing', params: { org: ORG }, must: true, why: 'Org Copilot admin visibility' },
  { route: 'GET /orgs/{org}/copilot/billing/seats', params: { org: ORG, per_page: 1 }, must: true, why: 'Per-user seat activity' },
  { route: 'GET /orgs/{org}/copilot/metrics/reports/organization-1-day', params: { org: ORG, day: today() }, must: true, why: 'Metrics API — the reason for using an App' },
  { route: 'GET /orgs/{org}/copilot/metrics/reports/users-1-day', params: { org: ORG, day: today() }, must: true, why: 'Per-user feature breakdown' },
  { route: 'GET /organizations/{org}/settings/billing/budgets', params: { org: ORG, per_page: 1 }, must: false, why: 'Multi-user budgets (optional — only if configured)' },
  { route: 'GET /organizations/{org}/settings/billing/ai_credit/usage', params: { org: ORG, year: yearNow(), month: monthNow() }, must: false, why: 'AI-credit billing (fine on PAT too)' },
];

function today() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1); // yesterday — today may not yet be generated
  return d.toISOString().slice(0, 10);
}
function yearNow() { return new Date().getUTCFullYear(); }
function monthNow() { return new Date().getUTCMonth() + 1; }

function describeAuthSafe() {
  try { return describeAuth(resolveAuthFromEnv()); }
  catch (e) { return `(no auth resolved: ${e.message})`; }
}

async function run() {
  console.log(`org:   ${ORG}`);
  console.log(`auth:  ${describeAuthSafe()}`);
  console.log('');

  const client = createGitHubClientFromEnv();
  let required = 0;
  let requiredOk = 0;

  for (const probe of PROBES) {
    if (probe.must) required++;
    let code;
    let note = '';
    try {
      const r = await client.request(probe.route, {
        ...probe.params,
        headers: { 'X-GitHub-Api-Version': '2022-11-28' },
      });
      code = r.status;
      if (probe.must) requiredOk++;
    } catch (err) {
      code = err.status ?? '???';
      note = ` — ${(err.message ?? '').split('\n')[0].slice(0, 70)}`;
    }
    const marker = probe.must ? '[req]' : '[opt]';
    const verdict = (code >= 200 && code < 300) ? 'ok '
                  : (code === 404 && !probe.must)       ? 'absent'
                  : (code === 403)                      ? 'FORBIDDEN'
                  : (code === 401)                      ? 'UNAUTHORIZED'
                  :                                       `FAIL(${code})`;
    console.log(`  ${marker}  ${String(code).padStart(3)}  ${verdict.padEnd(12)}  ${probe.route}${note}`);
    console.log(`              ${probe.why}`);
  }

  console.log('');
  if (requiredOk === required) {
    console.log(`READY — all ${required} required endpoints responded 2xx.`);
    process.exit(0);
  } else {
    console.log(`NOT READY — ${required - requiredOk}/${required} required endpoints failed. See docs/GITHUB_APP_SETUP.md for the fix.`);
    process.exit(1);
  }
}

run().catch((e) => {
  console.error('verify-github-app: unexpected error:', e);
  process.exit(2);
});
