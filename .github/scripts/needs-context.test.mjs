import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./needs-context.sh', import.meta.url));

function context(needs, extraTimes = '', more = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'needs-context-'));
  const output = join(directory, 'output');
  try {
    writeFileSync(output, '');
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        GITHUB_OUTPUT: output,
        NEEDS: typeof needs === 'string' ? needs : JSON.stringify(needs),
        EXTRA_TIMES: extraTimes,
        ...more,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const out = Object.fromEntries(readFileSync(output, 'utf8').trim().split('\n').map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1)];
    }));
    return { ...out, stdout: result.stdout };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const SHA = 'a'.repeat(40);
const job = (result, outputs = {}) => ({ result, outputs });

test('a cord deploy: build and deploy seconds, deploy link, build sha', () => {
  const c = context({
    resolve: job('success', { env: 'dev', channel: 'C1' }),
    notify: job('success', { ts: '1.2' }),
    build: job('success', { sha: SHA, seconds: '268', image: 'ghcr.io/x' }),
    approve: job('success', { go: 'true' }),
    deploy: job('success', { seconds: '42', url: 'https://github.com/o/r/actions/runs/1/job/2' }),
  });
  assert.equal(c.state, 'success');
  assert.deepEqual(JSON.parse(c.times), { Build: 268, Deploy: 42 });
  assert.deepEqual(JSON.parse(c.links), { Deploy: 'https://github.com/o/r/actions/runs/1/job/2' });
  assert.equal(c.sha, SHA);
});

test('a failed or cancelled job makes the state failure', () => {
  assert.equal(context({ build: job('success'), deploy: job('failure') }).state, 'failure');
  assert.equal(context({ build: job('cancelled'), deploy: job('skipped') }).state, 'failure');
  assert.equal(context({ build: job('success'), deploy: job('skipped') }).state, 'success');
});

test('times outputs with several objects are merged, empty values and Report dropped', () => {
  const c = context({
    deploy: job('success', { times: '{"Build":"300","Deploy":"60","Switch":""}' }),
    switch: job('success', { times: '{"Switch":"11"} {"Report":"5"}' }),
  });
  assert.deepEqual(JSON.parse(c.times), { Build: 300, Deploy: 60, Switch: 11 });
});

test('the extra times input wins and fills a stage the jobs do not give', () => {
  const c = context(
    { build: job('success', { seconds: '100' }), migrate: job('success', { seconds: '4' }), deploy: job('success') },
    '{"Deploy":"77"}',
  );
  assert.deepEqual(JSON.parse(c.times), { Build: 100, Migrate: 4, Deploy: 77 });
});

test('a job that did not run gives no time; nothing known gives an empty value', () => {
  const c = context({ build: job('success', { seconds: '' }), deploy: job('skipped', {}) });
  assert.equal(c.times, '');
  assert.equal(c.links, '{}');
});

test('malformed input is a warning, never an error', () => {
  const broken = context({ deploy: job('success', { times: '{"Deploy": oops' }), build: job('success', { seconds: '9' }) });
  assert.deepEqual(JSON.parse(broken.times), { Build: 9 });
  assert.match(broken.stdout, /ignored malformed times/);
  const notJson = context('not json');
  assert.equal(notJson.state, 'success');
  assert.match(notJson.stdout, /needs is not a JSON object/);
});

test('only a hex sha is passed on', () => {
  assert.equal(context({ build: job('success', { sha: 'main; rm -rf /' }) }).sha, '');
  assert.equal(context({ build: job('success', { sha: 'abc1234' }) }).sha, 'abc1234');
});

test('a link must be an https URL of a stage job', () => {
  const c = context({
    deploy: job('success', { url: 'javascript:alert(1)' }),
    migrate: job('success', { url: 'https://github.com/o/r/actions/runs/1/job/3' }),
    report: job('success', { url: 'https://github.com/o/r/actions/runs/1/job/4' }),
  });
  assert.deepEqual(JSON.parse(c.links), { Migrate: 'https://github.com/o/r/actions/runs/1/job/3' });
});

test('a matrix deploy without outputs gets its time from deploy-started-at', () => {
  const needs = { build: job('success', { seconds: '120' }), migrate: job('success', { seconds: '4', done_at: '1000' }), deploy: job('success') };
  const c = context(needs, '', { DEPLOY_STARTED_AT: '1000', NOW: '1095' });
  assert.deepEqual(JSON.parse(c.times), { Build: 120, Migrate: 4, Deploy: 95 });
  const given = context({ deploy: job('success', { seconds: '42' }) }, '', { DEPLOY_STARTED_AT: '1000', NOW: '1095' });
  assert.deepEqual(JSON.parse(given.times), { Deploy: 42 });
  const bad = context({ deploy: job('success') }, '', { DEPLOY_STARTED_AT: 'x', NOW: '1095' });
  assert.equal(bad.times, '');
});

test('job_url counts as the stage link, like url', () => {
  const c = context({
    deploy: job('success', { job_url: 'https://github.com/o/r/actions/runs/1/job/5' }),
    switch: job('success', { job_url: 'https://github.com/o/r/actions/runs/1/job/6' }),
  });
  assert.deepEqual(JSON.parse(c.links), {
    Deploy: 'https://github.com/o/r/actions/runs/1/job/5',
    Switch: 'https://github.com/o/r/actions/runs/1/job/6',
  });
});

test('an empty stage in a later job does not wipe an earlier job time (platform deploy, then switch)', () => {
  const c = context({
    build: job('success', { sha: SHA }),
    deploy: job('success', { times: '{"Build":"309","Deploy":"71","Switch":""}' }),
    switch: job('success', { times: '{"Build":"","Deploy":"","Switch":"7"}' }),
  });
  assert.deepEqual(JSON.parse(c.times), { Build: 309, Deploy: 71, Switch: 7 });
});
