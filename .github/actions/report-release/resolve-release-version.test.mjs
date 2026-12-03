import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('./resolve-release-version.sh', import.meta.url));

function resolveTags(tags, { annotated = [], unavailable = false } = {}) {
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
  ['minor versions', ['1.9.99', '1.10.0', '1.2.100'], '1.10.0'],
  ['major versions', ['2.99.99', '10.0.0', '9.9.9'], '10.0.0'],
  ['patch versions', ['1.1.9', '1.1.100', '1.1.99'], '1.1.100'],
  ['numeric comparison within every component', ['1.99.99', '2.0.0'], '2.0.0'],
  ['zero version', ['0.0.0'], '0.0.0'],
  ['strict version tags', ['1.2.3', 'v99.0.0', 'Like_99.0.0', '99.0.0-rc.1',
    '99.0.0+build.1', '99.0', '99.0.0.1', '099.0.0', '99.00.0', '99.0.00'], '1.2.3'],
  ['large numbers without floating point rounding',
    ['9007199254740992.0.0', '9007199254740993.0.0'], '9007199254740993.0.0'],
  ['more than one API page of tags',
    Array.from({ length: 125 }, (_, index) => `1.0.${index}`), '1.0.124'],
]) {
  test(`selects the highest version: ${name}`, () => {
    const result = resolveTags(tags);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, `version=Like_${expected}\n`);
  });
}

test('includes annotated tags without treating peeled refs as versions', () => {
  const result = resolveTags(['1.9.0'], { annotated: ['1.10.0'] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=Like_1.10.0\n');
});

for (const tags of [[], ['v1.2.3', '1.2.3-rc.1', 'Like_1.2.3']]) {
  test(`warns and skips when no numeric version exists: ${JSON.stringify(tags)}`, () => {
    const result = resolveTags(tags);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, '');
    assert.match(result.stdout, /::warning::No X\.Y\.Z release tags/);
  });
}

test('a failed tag lookup cannot produce a release version', () => {
  const result = resolveTags([], { unavailable: true });
  assert.notEqual(result.status, 0);
  assert.equal(result.output, '');
});
