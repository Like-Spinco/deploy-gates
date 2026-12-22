import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('./version-tag.sh', import.meta.url));
const RELEASES = 'dev dev-to-main-* main-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]';

// tags: {name: 'old' | 'head'} lightweight tags; annotated: same, annotated.
// pulls: the API answer for the head commit; createStatus: HTTP answer of the tag creation.
function run({ tags = {}, annotated = {}, pulls = [], branch = '', createStatus = 201, sha } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'version-tag-'));
  const repository = join(directory, 'repo.git');
  const output = join(directory, 'output');
  const created = join(directory, 'created');
  const bin = join(directory, 'bin');
  try {
    const git = (...args) => execFileSync('git', [
      '-c', 'user.name=Version test', '-c', 'user.email=version@example.com', ...args,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '--quiet', repository);
    git('-C', repository, 'commit', '--quiet', '--allow-empty', '-m', 'old');
    const old = git('-C', repository, 'rev-parse', 'HEAD');
    git('-C', repository, 'commit', '--quiet', '--allow-empty', '-m', 'head');
    const head = git('-C', repository, 'rev-parse', 'HEAD');
    const at = { old, head };
    for (const [tag, commit] of Object.entries(tags)) git('-C', repository, 'tag', tag, at[commit]);
    for (const [tag, commit] of Object.entries(annotated)) {
      git('-C', repository, 'tag', '-a', tag, '-m', tag, at[commit]);
    }
    // curl stand-in: GET answers the pulls fixture, POST records the body.
    execFileSync('mkdir', [bin]);
    // "HEAD" in the fixture stands for the head commit, made only here.
    writeFileSync(join(directory, 'pulls.json'), JSON.stringify(pulls).replaceAll('"HEAD"', `"${head}"`));
    writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash
if [[ " $* " == *" -X POST "* ]]; then
  cat > ${JSON.stringify(created)}
  [ ${createStatus} -lt 300 ] || { echo "curl: (22) The requested URL returned error: ${createStatus}" >&2; exit 22; }
  echo '{}'
else
  cat ${JSON.stringify(join(directory, 'pulls.json'))}
fi
`);
    chmodSync(join(bin, 'curl'), 0o755);
    writeFileSync(output, '');
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: '',
        SHA: sha ?? head,
        REPOSITORY: 'Like-Spinco/api-py',
        GH_TOKEN: 'test-token',
        BRANCH: branch,
        RELEASE_BRANCHES: RELEASES,
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: `url.${pathToFileURL(repository).href}.insteadOf`,
        GIT_CONFIG_VALUE_0: 'https://github.com/Like-Spinco/api-py.git',
      },
    });
    return {
      ...result,
      head,
      output: readFileSync(output, 'utf8'),
      created: existsSync(created) ? JSON.parse(readFileSync(created, 'utf8')) : null,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const merged = (ref, sha = 'HEAD') => ({ merged_at: '2026-12-22T10:00:00Z', merge_commit_sha: sha, head: { ref } });

test('the first version is v1.0.0', () => {
  const result = run({ branch: 'dev' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=v1.0.0\ncreated=true\nkind=release\n');
  assert.deepEqual(result.created, { ref: 'refs/tags/v1.0.0', sha: result.head });
});

for (const [branch, expected, kind] of [
  ['dev', 'v1.3.0', 'release'],
  ['dev-to-main-2026-12-08', 'v1.3.0', 'release'],
  ['main-2026-12-21', 'v1.3.0', 'release'],
  ['DTL-1083-main', 'v1.2.5', 'hotfix'],
  ['main-hotfix', 'v1.2.5', 'hotfix'],
  ['', 'v1.2.5', 'hotfix'],
]) {
  test(`branch '${branch}' is a ${kind}`, () => {
    const result = run({ tags: { 'v1.2.4': 'old' }, branch });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, `version=${expected}\ncreated=true\nkind=${kind}\n`);
  });
}

test('the branch comes from the PR merged as this commit', () => {
  const result = run({ tags: { 'v1.2.4': 'old' }, pulls: [
    { ...merged('dev'), merged_at: null },
    merged('DTL-9-main', '0'.repeat(40)),
    merged('main-2026-12-21'),
  ] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=v1.3.0\ncreated=true\nkind=release\n');
});

test('a hotfix PR bumps the last digit', () => {
  const result = run({ tags: { 'v1.2.4': 'old' }, pulls: [merged('DTL-1083-main')] });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=v1.2.5\ncreated=true\nkind=hotfix\n');
});

test('numeric order picks the highest version', () => {
  const result = run({ tags: { 'v1.9.0': 'old', 'v1.10.0': 'old', 'v1.10.2': 'old' }, branch: 'DTL-1-main' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=v1.10.3\ncreated=true\nkind=hotfix\n');
});

test('non-version tags are ignored', () => {
  const result = run({ tags: { '7.1.0': 'old', 'v1.2': 'old', 'v01.0.0': 'old', 'v2.0.0-rc.1': 'old' }, branch: 'dev' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=v1.0.0\ncreated=true\nkind=release\n');
});

test('a tagged commit keeps its version and nothing is created', () => {
  const result = run({ tags: { 'v1.2.0': 'head', 'v1.3.0': 'old' }, branch: 'dev' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=v1.2.0\ncreated=false\nkind=existing\n');
  assert.equal(result.created, null);
});

test('an annotated tag on the commit counts as its version', () => {
  const result = run({ annotated: { 'v2.0.0': 'head' }, branch: 'dev' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output, 'version=v2.0.0\ncreated=false\nkind=existing\n');
});

test('an existing tag is never moved: a refused creation fails without output', () => {
  const result = run({ tags: { 'v1.2.4': 'old' }, branch: 'dev', createStatus: 422 });
  assert.notEqual(result.status, 0);
  assert.equal(result.output, '');
});

for (const sha of ['abc123', 'main', '']) {
  test(`a sha that is not a full commit is refused: '${sha}'`, () => {
    const result = run({ sha });
    assert.notEqual(result.status, 0);
    assert.equal(result.output, '');
    assert.equal(result.created, null);
  });
}
