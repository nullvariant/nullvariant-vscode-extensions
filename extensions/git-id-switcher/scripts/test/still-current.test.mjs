/**
 * Tests of the check made just before an approval
 * (.github/actions/verify-dependency-bot-pr/still-current/still-current.sh): the pull request must
 * still have the head that was judged and, when a base is given, the base the judgement was made
 * against; a request that fails fails the check. gh is a stand-in that answers from a fixture.
 *
 * Run: pnpm run test:scripts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeStubBin } from './helpers/stub-bin.mjs';

// The scripts under test run on Linux runners (ubuntu-latest) only, and the stand-in for gh is a
// bash script found through PATH: Windows has no run to test
const LINUX_ONLY = process.platform === 'win32' ? 'the workflow scripts run on Linux runners only' : false;

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const script = path.join(repositoryRoot, '.github', 'actions', 'verify-dependency-bot-pr', 'still-current', 'still-current.sh');
const workDirectory = mkdtempSync(path.join(tmpdir(), 'still-current-'));
const HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const BASE = 'c'.repeat(40);
const OTHER_BASE = 'd'.repeat(40);

// gh api: the pull request from the fixture, with the --jq it is given applied; STUB_FAIL makes it fail
const GH = `
jqexpr=""
while [ $# -gt 0 ]; do
  case "$1" in
    --jq) shift; jqexpr=$1 ;;
  esac
  shift
done
if [ -n "$STUB_FAIL" ]; then echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi
jq -r "$jqexpr" "$STUB_PULL_FILE"
`;

const stubBin = makeStubBin(workDirectory, { gh: GH });

after(() => {
  rmSync(workDirectory, { recursive: true });
});

let runNumber = 0;

/** Runs the check for a pull request that has `head` and `base` now. */
function check({ nowHead = HEAD, nowBase = BASE, head = HEAD, base = BASE, fail = '' }) {
  runNumber += 1;
  const directory = path.join(workDirectory, `run-${runNumber}`);
  mkdirSync(directory);
  const outputFile = path.join(directory, 'output');
  const pullFile = path.join(directory, 'pull.json');
  writeFileSync(outputFile, '');
  writeFileSync(pullFile, JSON.stringify({ head: { sha: nowHead }, base: { sha: nowBase } }));
  const result = spawnSync('bash', [script, '7', head, base], {
    encoding: 'utf8',
    env: {
      PATH: `${stubBin}${path.delimiter}${process.env.PATH}`,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_OUTPUT: outputFile,
      GH_TOKEN: 'token',
      STUB_PULL_FILE: pullFile,
      STUB_FAIL: fail,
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

describe('the check before an approval', { skip: LINUX_ONLY }, () => {
  test('passes when the pull request has the head and the base that were judged', () => {
    const { result, outputs } = check({});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.current, 'true');
  });

  test('fails the approval when only the base moved, and says so', () => {
    const { result, outputs } = check({ nowBase: OTHER_BASE });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.current, 'false');
    assert.match(outputs.reason, /The base of the PR is d+, not the c+ the judgement was made against/);
  });

  test('fails the approval when the head moved, with or without a base to check', () => {
    assert.equal(check({ nowHead: OTHER_HEAD }).outputs.current, 'false');
    assert.equal(check({ nowHead: OTHER_HEAD, base: '' }).outputs.current, 'false');
    assert.equal(check({ head: '' }).outputs.current, 'false');
  });

  test('does not look at the base when none is given, so a pull request with no review base is not held back by it', () => {
    assert.equal(check({ nowBase: OTHER_BASE, base: '' }).outputs.current, 'true');
  });

  test('fails the step, with no answer, when the request fails', () => {
    const { result, outputs } = check({ fail: '1' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /HTTP 502/);
    assert.equal(outputs.current, undefined);
  });
});
