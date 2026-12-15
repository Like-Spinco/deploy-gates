import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('./resolve-release-version.sh', import.meta.url));

function resolveTags(tags, { annotated = [], unavailable = false, override = '' } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'release-version-'));
  const repository = join(directory, 'tags.git');
  const output = join(directory, 'output');
  try {
    const git = (...args) => execFileSync('git', [
      '-c', 'user.name=Release test', '-c', 'user.email=release@example.com',
      ...args,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '--quiet', repository);
    git('-C', repository, 'commit', '--quiet', '--allow-empty', '-m', 'Test tags');
    for (const tag of tags) git('-C', repository, 'tag', tag);
    for (const tag of annotated) git('-C', repository, 'tag', '-a', tag, '-m', tag);
    writeFileSync(output, '');
    const remote = unavailable ? join(directory, 'missing.git') : repository;
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_OUTPUT: output,
        RELEASE_VERSION: override,
        // Run the real Git tag query against a local fixture, without network access.
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: `url.${pathToFileURL(remote).href}.insteadOf`,
        GIT_CONFIG_VALUE_0: 'https://github.com/Like-Spinco/deploy-gates.git',
      },
    });
    return { ...result, output: readFileSync(output, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const [name, tags, expected] of [
  ['minor versions', ['1.9.99', '1.10.0', '1.2.100'], '1.2.100'],
  ['major versions', ['2.99.99', '10.0.0', '9.9.9'], '2.99.99'],
  ['patch versions', ['1.1.9', '1.1.100', '1.1.99'], '1.1.9'],
  ['numeric comparison within every component', ['1.10.0', '1.9.99'], '1.9.99'],
  ['an open hotfix wins over the next minor', ['7.1.0', '7.0.2'], '7.0.2'],
  ['zero version', ['0.0.0'], '0.0.0'],
  ['strict version tags', ['1.2.3', 'v0.0.1', 'Like_0.0.1', '0.0.1-rc.1',
    '0.0.1+build.1', '0.1', '0.0.1.1', '00.0.1', '0.00.1', '0.0.01'], '1.2.3'],
  ['large numbers without floating point rounding',
    ['9007199254740993.0.0', '9007199254740992.0.0'], '9007199254740992.0.0'],
  ['more than one API page of tags',
    Array.from({ length: 125 }, (_, index) => `1.0.${124 - index}`), '1.0.0'],
]) {
  test(`selects the lowest open version: ${name}`, () => {
    const result = resolveTags(tags);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, `version=Like_${expected}\n`);
  });
}

test('includes annotated tags without treating peeled refs as versions', () => {
  const result = resolveTags(['1.10.0'], { annotated: ['1.9.0'] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=Like_1.9.0\n');
});

for (const tags of [[], ['v1.2.3', '1.2.3-rc.1', 'Like_1.2.3']]) {
  test(`reports the missing tag as the reason: ${JSON.stringify(tags)}`, () => {
    const result = resolveTags(tags);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, 'reason=no release tag\n');
    assert.match(result.stdout, /::error::No X\.Y\.Z release tags/);
  });
}

test('a failed tag lookup cannot produce a release version', () => {
  const result = resolveTags([], { unavailable: true });
  assert.notEqual(result.status, 0);
  assert.equal(result.output, '');
});

test('the release-version input wins over a higher tag and needs no tag lookup', () => {
  const result = resolveTags(['9.9.9'], { unavailable: true, override: 'Like_7.0.2' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=Like_7.0.2\n');
});

for (const override of ['7.0.2', 'Like_7.0', 'Like_07.0.2', 'Like_7.0.2; rm -rf /']) {
  test(`a malformed release-version is refused: ${override}`, () => {
    const result = resolveTags(['7.0.2'], { override });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, 'reason=bad release-version\n');
  });
}

const outcomeScript = fileURLToPath(new URL('./report-outcome.sh', import.meta.url));

function outcome(env) {
  const directory = mkdtempSync(join(tmpdir(), 'report-outcome-'));
  const output = join(directory, 'output');
  try {
    writeFileSync(output, '');
    const result = spawnSync('bash', [outcomeScript], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...env },
    });
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(output, 'utf8');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const reported = { RESOLVED: 'success', CHECKED_OUT: 'success', REPORTED: 'success' };
for (const [name, env, expected] of [
  ['a report without refresh', reported, 'outcome=success\nreason=\n'],
  ['a refreshed page', { ...reported, REFRESH: 'true', REFRESHED: 'success' }, 'outcome=success\nreason=\n'],
  ['a refresh that did not start', { ...reported, REFRESH: 'true', REFRESHED: 'failure' },
    'outcome=success\nreason=page refresh not started\n'],
  ['no release tag', { RESOLVED: 'success', RESOLVE_REASON: 'no release tag', CHECKED_OUT: 'skipped', REPORTED: 'skipped' },
    'outcome=failure\nreason=no release tag\n'],
  ['a failed tag lookup', { RESOLVED: 'failure', CHECKED_OUT: 'skipped', REPORTED: 'skipped' },
    'outcome=failure\nreason=tag lookup failed\n'],
  ['qa-tests not readable', { RESOLVED: 'success', CHECKED_OUT: 'failure', REPORTED: 'skipped' },
    'outcome=failure\nreason=qa-tests not readable\n'],
  ['a released version', { ...reported, REPORTED: 'failure', REPORT_REASON: 'release already released' },
    'outcome=failure\nreason=release already released\n'],
  ['an unexplained report error', { ...reported, REPORTED: 'failure' }, 'outcome=failure\nreason=\n'],
]) {
  test(`report outcome: ${name}`, () => assert.equal(outcome(env), expected));
}
