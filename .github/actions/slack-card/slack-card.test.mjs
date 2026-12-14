import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./slack-card.sh', import.meta.url));

function render(state, { enabled = true, version = '', outcome = '', reason = '', times = {} } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'slack-card-'));
  const capture = join(directory, 'requests');
  try {
    // Capture payloads locally. No request reaches Slack or GitHub.
    writeFileSync(join(directory, 'curl'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const index = args.indexOf('--data');
if (index >= 0) fs.appendFileSync(process.env.CAPTURE, args[index + 1] + '\\n');
process.stdout.write(JSON.stringify({ok: true, ts: '123.456'}));
`, { mode: 0o755 });
    const result = spawnSync('bash', [script, state], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${directory}:${process.env.PATH}`,
        CAPTURE: capture,
        SLACK_TOKEN: 'test-token',
        SLACK_CHANNEL: 'test-channel',
        SLACK_TS: '123.456',
        SLACK_META: JSON.stringify({
          app: 'api-py', environment: 'prod',
          stages: `Build Migrate Deploy${enabled ? ' Report' : ''}`,
          run_url: 'https://example.com/run',
        }),
        RELEASE_VERSION: version,
        REPORT_STATE: outcome,
        REPORT_REASON: reason,
        TIMES: JSON.stringify(times),
        LINKS: '{}', NOTE: '', APPROVE_URL: '', JOB_URL: '', APPROVERS: '',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    const requests = readFileSync(capture, 'utf8').trim().split('\n').map(JSON.parse);
    return {
      card: requests[0],
      stages: requests[0].blocks[1].text.text,
      reply: requests[1]?.text ?? '',
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('omits the report stage and version when reporting is disabled', () => {
  const result = render('done', { enabled: false, version: 'Like_1.10.0', outcome: 'success' });
  assert.doesNotMatch(result.stages, /Release page|Like_1\.10\.0/);
  assert.doesNotMatch(result.reply, /release page|Like_1\.10\.0/);
});

test('shows a pending report only when enabled', () => {
  const result = render('start');
  assert.match(result.stages, /▫️ Release page/);
});

test('shows the release page update in progress', () => {
  const result = render('running:Report', { outcome: 'running' });
  assert.match(result.card.text, /Updating release page/);
  assert.match(result.stages, /🔄 <[^>]+\|Release page>/);
  assert.equal(result.reply, '');
});

test('shows the actual release version in the final card and thread', () => {
  const result = render('done', {
    outcome: 'success', version: 'Like_1.10.0', times: { Deploy: '10', Report: '2' },
  });
  assert.match(result.stages, /✅ <[^>]+\|Release page \(Like_1\.10\.0\) in 2s>/);
  assert.match(result.stages, /Deployed in 10s/);
  assert.match(result.reply, /release page `Like_1\.10\.0`/);
});

test('a report failure warns without changing the successful deployment result', () => {
  const result = render('done', { outcome: 'failure', version: 'Like_1.10.0' });
  assert.match(result.card.text, /🟢 Deployed/);
  assert.match(result.stages, /⚠️ <[^>]+\|Release page \(Like_1\.10\.0\) \(report failed\)>/);
  assert.match(result.reply, /release page `Like_1\.10\.0` · release page report failed/);
});

test('a skipped report is not shown as successful', () => {
  const result = render('done', { outcome: 'skipped' });
  assert.match(result.stages, /⚪ <[^>]+\|Release page \(skipped\)>/);
  assert.match(result.reply, /release page report skipped/);
});

test('a failed deployment can still report its result to a release page', () => {
  const result = render('failed:Deploy', { outcome: 'success', version: 'Like_2.0.0' });
  assert.match(result.card.text, /Failed at Deploy/);
  assert.match(result.stages, /❌ <[^>]+\|Deploy>/);
  assert.match(result.stages, /✅ <[^>]+\|Release page \(Like_2\.0\.0\)>/);
  assert.match(result.reply, /release page `Like_2\.0\.0`/);
});

test('an absent report outcome never produces a green report stage', () => {
  const result = render('done');
  assert.match(result.stages, /⚪ <[^>]+\|Release page \(not run\)>/);
});

test('a refused report is red with its reason, the deployment stays green', () => {
  const result = render('done', { outcome: 'failure', reason: 'no release tag' });
  assert.match(result.card.text, /🟢 Deployed/);
  assert.match(result.stages, /🔴 <[^>]+\|Release page \(no release tag\)>/);
  assert.match(result.reply, /release page report failed: no release tag/);
});

test('a warning beside a successful report is shown after the stage', () => {
  const result = render('done', { outcome: 'success', version: 'Like_1.10.0', reason: 'page refresh not started' });
  assert.match(result.stages, /✅ <[^>]+\|Release page \(Like_1\.10\.0\)> ⚠️ page refresh not started/);
  assert.match(result.reply, /release page `Like_1\.10\.0` · page refresh not started/);
});

test('the reason is escaped for Slack', () => {
  const result = render('done', { outcome: 'failure', reason: '<!channel> & co' });
  assert.match(result.stages, /\(&lt;!channel&gt; &amp; co\)/);
});
