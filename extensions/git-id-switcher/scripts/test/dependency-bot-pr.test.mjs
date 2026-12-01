/**
 * Tests of the check that decides whether Justice may review and approve a pull request
 * (.github/actions/verify-dependency-bot-pr/verify.sh): the pull request and every commit must
 * be a dependency bot's, and anything that cannot be checked is not. gh is a stand-in.
 *
 * Run: pnpm run test:scripts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeStubBin } from './helpers/stub-bin.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const checkScript = path.join(repositoryRoot, '.github', 'actions', 'verify-dependency-bot-pr', 'verify.sh');
const workDirectory = mkdtempSync(path.join(tmpdir(), 'dependency-bot-'));
const DEPENDABOT = '49699333';
const RENOVATE = '29139614';
const HEAD = 'h'.repeat(40);
// The scripts under test run on Linux runners (ubuntu-latest) only, and the stand-ins for gh and cosign
// are bash scripts found through PATH: Windows has no run to test
const LINUX_ONLY = process.platform === 'win32' ? 'the workflow scripts run on Linux runners only' : false;

// gh api: the pull request (the author and the head, or only the head), and the list of its commits,
// which prints the lines of STUB_COMMITS and then ends with the status STUB_COMMITS_STATUS
const GH = String.raw`
all="$*"
case "$all" in
  *"/commits"*)
    if [ -n "$STUB_COMMITS" ]; then printf '%s\n' "$STUB_COMMITS"; fi
    exit "$STUB_COMMITS_STATUS" ;;
  *"{author"*)
    if [ "$STUB_PULL_STATUS" != 0 ]; then echo "Error: HTTP 502" >&2; exit "$STUB_PULL_STATUS"; fi
    printf '{"author":%s,"head":"%s"}\n' "$STUB_AUTHOR" "$STUB_HEAD"
    exit 0 ;;
  *".head.sha"*)
    if [ "$STUB_HEAD_STATUS" != 0 ]; then echo "Error: HTTP 502" >&2; exit "$STUB_HEAD_STATUS"; fi
    printf '%s\n' "$STUB_CURRENT_HEAD"
    exit 0 ;;
esac
echo "unexpected gh call: $all" >&2
exit 99
`;

const stubBin = makeStubBin(workDirectory, { gh: GH });

after(() => {
  rmSync(workDirectory, { recursive: true });
});

const DEFAULTS = {
  STUB_AUTHOR: DEPENDABOT,
  STUB_HEAD: HEAD,
  STUB_CURRENT_HEAD: HEAD,
  STUB_COMMITS: `${DEPENDABOT}\n${RENOVATE}`,
  STUB_COMMITS_STATUS: '0',
  STUB_PULL_STATUS: '0',
  STUB_HEAD_STATUS: '0',
};

let runNumber = 0;

/** Runs the check and returns what it wrote to GITHUB_OUTPUT. */
function check(overrides = {}, eventHead = HEAD) {
  runNumber += 1;
  const outputFile = path.join(workDirectory, `output-${runNumber}`);
  writeFileSync(outputFile, '');
  const result = spawnSync('bash', ['-e', checkScript, '7', eventHead], {
    encoding: 'utf8',
    env: {
      PATH: `${stubBin}${path.delimiter}${process.env.PATH}`,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_OUTPUT: outputFile,
      GH_TOKEN: 'token',
      ...DEFAULTS,
      ...overrides,
    },
  });
  const outputs = Object.fromEntries(
    readFileSync(outputFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(/=(.*)/s).slice(0, 2))
  );
  return { result, outputs };
}

describe('a pull request of a dependency bot', { skip: LINUX_ONLY }, () => {
  test('is verified when it and every commit are Dependabot or Renovate, and reports the head', () => {
    const { result, outputs } = check();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(outputs, { is_bot: 'true', head_sha: HEAD });
  });

  test('is verified for Renovate as the author', () => {
    assert.deepEqual(check({ STUB_AUTHOR: RENOVATE }).outputs, { is_bot: 'true', head_sha: HEAD });
  });
});

describe('a pull request that is not verified', { skip: LINUX_ONLY }, () => {
  const notVerified = { is_bot: 'false', head_sha: '' };

  test('has an author that is not a bot', () => {
    assert.deepEqual(check({ STUB_AUTHOR: '1234' }).outputs, notVerified);
  });

  test('has a commit that is not a bot, or has no account', () => {
    assert.deepEqual(check({ STUB_COMMITS: `${DEPENDABOT}\n1234\n${RENOVATE}` }).outputs, notVerified);
    assert.deepEqual(check({ STUB_COMMITS: `${DEPENDABOT}\nnone` }).outputs, notVerified);
  });

  test('fails to list the commits at the first page', () => {
    const { result, outputs } = check({ STUB_COMMITS: '', STUB_COMMITS_STATUS: '1' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(outputs, notVerified);
  });

  test('fails to list the commits at a later page, after bot commits were listed', () => {
    const { result, outputs } = check({ STUB_COMMITS: `${DEPENDABOT}\n${DEPENDABOT}`, STUB_COMMITS_STATUS: '1' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(outputs, notVerified);
  });

  test('lists no commit at all', () => {
    assert.deepEqual(check({ STUB_COMMITS: '' }).outputs, notVerified);
  });

  test('has a list the API cut short at its limit', () => {
    assert.deepEqual(check({ STUB_COMMITS: Array.from({ length: 250 }, () => DEPENDABOT).join('\n') }).outputs, notVerified);
    assert.equal(check({ STUB_COMMITS: Array.from({ length: 249 }, () => DEPENDABOT).join('\n') }).outputs.is_bot, 'true');
  });

  test('cannot be read', () => {
    assert.deepEqual(check({ STUB_PULL_STATUS: '1' }).outputs, notVerified);
  });

  test('has a head that is not the head of the event, though the PR and its commits are a bot\'s', () => {
    const { result, outputs } = check({}, 'e'.repeat(40));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(outputs, notVerified);
    assert.match(result.stdout, /is not the head of the event/);
    assert.deepEqual(check({}, '').outputs, notVerified);
  });

  test('moved its head while the commits were listed, or its head cannot be read again', () => {
    assert.deepEqual(check({ STUB_CURRENT_HEAD: 'm'.repeat(40) }).outputs, notVerified);
    assert.deepEqual(check({ STUB_HEAD_STATUS: '1' }).outputs, notVerified);
  });
});

describe('the functions of the check', { skip: LINUX_ONLY }, () => {
  function call(snippet, overrides = {}) {
    return spawnSync('bash', ['-c', `source "${checkScript}"; ${snippet}`], {
      encoding: 'utf8',
      env: { PATH: `${stubBin}${path.delimiter}${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', GITHUB_OUTPUT: '/dev/null', ...DEFAULTS, ...overrides },
    });
  }

  test('is_bot_id knows the two accounts and nothing else', () => {
    assert.equal(call(`is_bot_id ${DEPENDABOT}`).status, 0);
    assert.equal(call(`is_bot_id ${RENOVATE}`).status, 0);
    assert.equal(call('is_bot_id 1234').status, 1);
    assert.equal(call('is_bot_id none').status, 1);
    assert.equal(call('is_bot_id ""').status, 1);
  });

  test('head_is_the_events is a success only for two equal heads that are not empty', () => {
    assert.equal(call('head_is_the_events abc abc').status, 0);
    assert.equal(call('head_is_the_events abc abd').status, 1);
    assert.equal(call('head_is_the_events "" ""').status, 1);
    assert.equal(call('head_is_the_events abc ""').status, 1);
  });

  test('all_commit_authors_are_bots is a success only for a whole list of bots', () => {
    assert.equal(call('all_commit_authors_are_bots 7').status, 0);
    assert.equal(call('all_commit_authors_are_bots 7', { STUB_COMMITS_STATUS: '1' }).status, 1);
    assert.equal(call('all_commit_authors_are_bots 7', { STUB_COMMITS: '' }).status, 1);
    assert.equal(call('all_commit_authors_are_bots 7', { STUB_COMMITS: `${DEPENDABOT}\n1234` }).status, 1);
  });
});
