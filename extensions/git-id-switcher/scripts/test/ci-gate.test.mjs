/**
 * Tests of the gate on the approval that follows a passing CI run
 * (.github/actions/verify-dependency-bot-pr/ci-gate/ci-gate.sh): the pull request of a dependency
 * bot is approved only when Justice's verdict for the very commit CI passed on is approve or
 * security, a verdict that is not by Justice's account or not for that commit does not count, and
 * a request that fails fails the gate. gh is a stand-in that answers from a fixture.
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

// The scripts under test run on Linux runners (ubuntu-latest) only, and the stand-in for gh is a
// bash script found through PATH: Windows has no run to test
const LINUX_ONLY = process.platform === 'win32' ? 'the workflow scripts run on Linux runners only' : false;

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const gateScript = path.join(repositoryRoot, '.github', 'actions', 'verify-dependency-bot-pr', 'ci-gate', 'ci-gate.sh');
const workDirectory = mkdtempSync(path.join(tmpdir(), 'ci-gate-'));
const DEPENDABOT = 49_699_333;
const RENOVATE = 29_139_614;
const SOMEONE = 1234;
const TESTED = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const BASE = 'c'.repeat(40);
const NEWER_BASE = 'd'.repeat(40);
const JUSTICE = 'nullvariant-justice[bot]';

// gh api: the pull request and its comments from the fixture, with the --jq it is given applied;
// STUB_FAIL_MATCH makes every request whose URL holds it fail the way a server error does
const GH = `
url=""; jqexpr=""
while [ $# -gt 0 ]; do
  case "$1" in
    api|--paginate) ;;
    --jq) shift; jqexpr=$1 ;;
    *) url=$1 ;;
  esac
  shift
done
if [ -n "$STUB_FAIL_MATCH" ] && [[ "$url" == *"$STUB_FAIL_MATCH"* ]]; then echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi
case "$url" in
  */comments) json=$(cat "$STUB_COMMENTS_FILE") ;;
  */pulls/*) json=$(cat "$STUB_PULL_FILE") ;;
  *) echo "unexpected gh call: $url" >&2; exit 99 ;;
esac
jq "$jqexpr" <<<"$json"
`;

const stubBin = makeStubBin(workDirectory, { gh: GH });

after(() => {
  rmSync(workDirectory, { recursive: true });
});

const mark = (sha, verdict, base = BASE) => `<!-- justice-verdict: sha=${sha} base=${base} verdict=${verdict} -->\n## Justice's Dependency Verdict\n`;
const comment = (body, { login = JUSTICE, type = 'Bot' } = {}) => ({ user: { login, type }, body });
/** A comment by Justice that holds a mark for the commit. */
const verdictComment = (sha, verdict, who, base) => comment(mark(sha, verdict, base), who);
const STRANGER = { login: 'someone', type: 'User' };

let runNumber = 0;

/** Runs the gate for a pull request by `author`, whose head is `head`, with these comments. */
function gate({ author = DEPENDABOT, head = TESTED, base = BASE, comments = [], tested = TESTED, env = {} } = {}) {
  runNumber += 1;
  const directory = path.join(workDirectory, `run-${runNumber}`);
  const outputFile = path.join(directory, 'output');
  const pullFile = path.join(directory, 'pull.json');
  const commentsFile = path.join(directory, 'comments.json');
  spawnSync('mkdir', ['-p', directory]);
  writeFileSync(outputFile, '');
  writeFileSync(pullFile, JSON.stringify({ user: { id: author }, head: { sha: head }, base: { sha: base } }));
  writeFileSync(commentsFile, JSON.stringify(comments));
  const result = spawnSync('bash', [gateScript, '7', tested], {
    encoding: 'utf8',
    env: {
      PATH: `${stubBin}${path.delimiter}${process.env.PATH}`,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_OUTPUT: outputFile,
      GH_TOKEN: 'token',
      STUB_PULL_FILE: pullFile,
      STUB_COMMENTS_FILE: commentsFile,
      STUB_FAIL_MATCH: '',
      ...env,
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

describe('the pull request of a dependency bot', { skip: LINUX_ONLY }, () => {
  test('is approved when Justice judged the commit approve or security, for Dependabot and for Renovate', () => {
    for (const author of [DEPENDABOT, RENOVATE]) {
      for (const verdict of ['approve', 'security']) {
        const { result, outputs } = gate({ author, comments: [comment(mark(TESTED, verdict))] });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(outputs.may_approve, 'true', `${author} ${verdict}`);
      }
    }
  });

  test('is not approved for any other verdict', () => {
    for (const verdict of ['warn', 'block', 'manual', 'unknown']) {
      const { result, outputs } = gate({ comments: [comment(mark(TESTED, verdict))] });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(outputs.may_approve, 'false', verdict);
      assert.ok(outputs.reason.includes(`is not approve or security (${verdict} )`), outputs.reason);
    }
  });

  test('is not approved when there is no verdict: no comment, or a comment with no mark', () => {
    for (const comments of [[], [comment("## Justice's Dependency Verdict\nno mark")], [comment('a mark that is not formed <!-- justice-verdict: sha=abc verdict=approve -->')]]) {
      const { outputs } = gate({ comments });
      assert.equal(outputs.may_approve, 'false');
      assert.match(outputs.reason, /no dependency verdict for/);
    }
  });

  test('is not approved on the verdict of another commit, newer or older', () => {
    const { outputs } = gate({ comments: [comment(mark(OTHER, 'approve'))] });
    assert.equal(outputs.may_approve, 'false');
    assert.match(outputs.reason, /no dependency verdict for/);
  });

  test('is not approved on a mark that is not by Justice: another user, a user whose login only looks alike, a user that quotes the mark', () => {
    const forged = [
      comment(mark(TESTED, 'approve'), { login: 'someone', type: 'User' }),
      comment(mark(TESTED, 'approve'), { login: JUSTICE, type: 'User' }),
      comment(mark(TESTED, 'approve'), { login: 'nullvariant-justice-bot', type: 'Bot' }),
      comment(mark(TESTED, 'approve'), { login: 'dependabot[bot]', type: 'Bot' }),
      comment(`quoted:\n${mark(TESTED, 'approve')}`),
    ];
    for (const one of forged) {
      assert.equal(gate({ comments: [one] }).outputs.may_approve, 'false', JSON.stringify(one.user));
    }
  });

  test('is not approved when a mark for the commit says anything but approve or security, among others that do', () => {
    const approves = (comments) => gate({ comments }).outputs.may_approve;
    assert.equal(approves([verdictComment(TESTED, 'approve'), verdictComment(TESTED, 'block')]), 'false');
    assert.equal(approves([verdictComment(TESTED, 'approve'), verdictComment(TESTED, 'security')]), 'true');
    // A forged mark beside the real one is ignored, and so is a mark for another commit
    assert.equal(approves([verdictComment(TESTED, 'approve'), verdictComment(TESTED, 'block', STRANGER), verdictComment(OTHER, 'block')]), 'true');
  });

  test('is not approved when its head is not the commit CI passed on, or no commit is given', () => {
    const moved = gate({ head: OTHER, comments: [comment(mark(TESTED, 'approve'))] });
    assert.equal(moved.outputs.may_approve, 'false');
    assert.match(moved.outputs.reason, /is not the commit CI passed on/);
    const noCommit = gate({ tested: '', comments: [verdictComment(TESTED, 'approve')] });
    assert.equal(noCommit.outputs.may_approve, 'false');
  });

  test('is not approved when the review was made against another base than the PR has now, and the base is handed on when it is', () => {
    const moved = gate({ base: NEWER_BASE, comments: [verdictComment(TESTED, 'approve')] });
    assert.equal(moved.outputs.may_approve, 'false');
    assert.match(moved.outputs.reason, /against another base/);
    assert.equal(moved.outputs.base_sha, '');

    // One mark of the right base does not stand for another of the wrong base
    const mixed = gate({ comments: [verdictComment(TESTED, 'approve'), verdictComment(TESTED, 'approve', undefined, NEWER_BASE)] });
    assert.equal(mixed.outputs.may_approve, 'false');

    const same = gate({ comments: [verdictComment(TESTED, 'approve')] });
    assert.equal(same.outputs.may_approve, 'true');
    assert.equal(same.outputs.base_sha, BASE);
  });

  test('is not approved on a mark of the older form, with no base', () => {
    const noBase = comment(`<!-- justice-verdict: sha=${TESTED} verdict=approve -->\n`);
    const { outputs } = gate({ comments: [noBase] });
    assert.equal(outputs.may_approve, 'false');
    assert.match(outputs.reason, /no dependency verdict for/);
  });

  test('fails the gate, with no answer, when a request fails', () => {
    for (const match of ['/pulls/7', '/comments']) {
      const { result, outputs } = gate({ comments: [comment(mark(TESTED, 'approve'))], env: { STUB_FAIL_MATCH: match } });
      assert.notEqual(result.status, 0, match);
      assert.match(result.stderr, /HTTP 502/, match);
      assert.equal(outputs.may_approve, undefined, match);
    }
  });
});

describe('the pull request of anyone else', { skip: LINUX_ONLY }, () => {
  test('passes the gate unchanged, whatever Justice said, as long as its head is the commit CI passed on', () => {
    for (const comments of [[], [comment(mark(TESTED, 'block'))]]) {
      const { result, outputs } = gate({ author: SOMEONE, comments });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(outputs.may_approve, 'true');
      assert.equal(outputs.base_sha, '');
      assert.match(outputs.reason, /not a dependency bot's/);
    }
    assert.equal(gate({ author: SOMEONE, head: OTHER }).outputs.may_approve, 'false');
  });
});

describe('the functions of the gate', { skip: LINUX_ONLY }, () => {
  const call = (snippet) =>
    spawnSync('bash', ['-c', `source "${gateScript}"; ${snippet}`], { encoding: 'utf8', env: { PATH: `${stubBin}${path.delimiter}${process.env.PATH}` } }).status;

  test('all_verdicts_approve is a success for a list that is not empty and holds approve and security only', () => {
    assert.equal(call("all_verdicts_approve $'approve'"), 0);
    assert.equal(call(String.raw`all_verdicts_approve $'approve\nsecurity'`), 0);
    assert.equal(call(String.raw`all_verdicts_approve $'approve\nwarn'`), 1);
    assert.equal(call("all_verdicts_approve ''"), 1);
    assert.equal(call(String.raw`all_verdicts_approve $'\n'`), 1);
  });
});

describe('the workflow that gives the approvals', () => {
  const workflow = readFileSync(path.join(repositoryRoot, '.github', 'workflows', 'justice-bot.yml'), 'utf8');
  const approveSteps = workflow.split('      - name: ✅ Approve PR').slice(1);

  test('has two approvals, each given only when the pull request is still what was judged', () => {
    assert.equal(approveSteps.length, 2);
    for (const step of approveSteps) {
      assert.match(step.split('\n').slice(0, 3).join('\n'), /if: steps\.still-current\.outputs\.current == 'true'/);
    }
  });

  test('has both checks of the pull request look at the base as well as the head, and the mark carry the base', () => {
    const checks = workflow.split('uses: $/.github/actions/verify-dependency-bot-pr/still-current').slice(1);
    assert.equal(checks.length, 2);
    for (const step of checks) {
      assert.match(step.split('token:', 1)[0], /head-sha: .+\n\s+base-sha: .+/);
    }
    assert.match(workflow, /justice-verdict: sha=%s base=%s verdict=%s/);
  });
});
