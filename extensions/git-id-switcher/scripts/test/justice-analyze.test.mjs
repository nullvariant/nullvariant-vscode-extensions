/**
 * Tests of Justice's review of the dependency changes of a pull request
 * (.github/actions/justice-analyze-dependencies/analyze.sh): what it finds in the manifests (never
 * in the patches, which the comparison may leave out), that the old side is read at the merge base
 * and the rules at the base, that every side the comparison says exists is read and checked, and
 * that a request that fails, or a file that does not parse, fails the review, so that nothing is
 * approved after it. gh is a stand-in that answers from the files of a fixture.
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
const analyzeScript = path.join(repositoryRoot, '.github', 'actions', 'justice-analyze-dependencies', 'analyze.sh');
const rules = readFileSync(path.join(repositoryRoot, '.github', 'justice-rules.json'), 'utf8');
const workDirectory = mkdtempSync(path.join(tmpdir(), 'justice-analyze-'));
const BASE = 'b'.repeat(40);
const HEAD = 'h'.repeat(40);
// Where the head branched from the base branch, which is not the head of the base branch
const MERGE = 'm'.repeat(40);
const MANIFEST = 'extensions/git-id-switcher/package.json';
const COMPARISON_LIMIT = 300;

// gh api: answers a file at a commit from the fixture (404 for a file that is not there, as gh prints it),
// the comparison and the labels from the fixture, and applies the --jq it is given; STUB_FAIL_MATCH makes
// every request whose URL holds it fail the way a server error does
const GH = `
url=""; jqexpr=""
while [ $# -gt 0 ]; do
  case "$1" in
    api|--paginate) ;;
    -H) shift ;;
    --jq) shift; jqexpr=$1 ;;
    *) url=$1 ;;
  esac
  shift
done
if [ -n "$STUB_FAIL_MATCH" ] && [[ "$url" == *"$STUB_FAIL_MATCH"* ]]; then echo "gh: Server Error (HTTP 502)" >&2; exit 1; fi
case "$url" in
  */contents/*)
    rest=$(sed 's|.*/contents/||' <<<"$url"); ref=$(sed 's|.*?ref=||' <<<"$rest"); file_path=$(sed 's|?ref=.*||' <<<"$rest")
    if [ -f "$STUB_FILES_DIR/$ref/$file_path" ]; then cat "$STUB_FILES_DIR/$ref/$file_path"; exit 0; fi
    echo "gh: Not Found (HTTP 404)" >&2; exit 1 ;;
  */compare/*) json=$(cat "$STUB_COMPARE_FILE") ;;
  */labels) json=$STUB_LABELS ;;
  *) echo "unexpected gh call: $url" >&2; exit 99 ;;
esac
if [ -n "$jqexpr" ]; then jq "$jqexpr" <<<"$json"; else echo "$json"; fi
`;

const stubBin = makeStubBin(workDirectory, { gh: GH });
// Stand-ins that put no YAML reader on the PATH: python3 cannot import yaml, and there is no yq
const noYamlBin = makeStubBin(path.join(workDirectory, 'no-yaml'), { python3: 'exit 1', yq: 'exit 1' });
// Whether this machine can read YAML the way the review does (PyYAML of python3, or mikefarah's yq)
const YAML_READER = spawnSync('python3', ['-I', '-c', 'import yaml']).status === 0 ? false : 'this machine has no YAML reader';

after(() => {
  rmSync(workDirectory, { recursive: true });
});

let runNumber = 0;

/**
 * Runs the review of a pull request that changed `changes` (comparison entries, with no patch: the
 * review does not read one), with `files` (commit to path to content) readable at the commits.
 * The old side of a manifest is at MERGE, the rules are at BASE and the new side is at HEAD.
 */
function review({ changes, files = {}, labels = [], env = {}, mergeBase = MERGE, binDirectory = stubBin }) {
  runNumber += 1;
  const directory = path.join(workDirectory, `run-${runNumber}`);
  const filesDirectory = path.join(directory, 'files');
  const allFiles = {
    [BASE]: { '.github/justice-rules.json': rules, ...files[BASE] },
    [MERGE]: { ...files[MERGE] },
    [HEAD]: { ...files[HEAD] },
  };
  for (const [commit, commitFiles] of Object.entries(allFiles)) {
    for (const [filePath, content] of Object.entries(commitFiles)) {
      const target = path.join(filesDirectory, commit, filePath);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, typeof content === 'string' ? content : JSON.stringify(content));
    }
  }
  const compareFile = path.join(directory, 'compare.json');
  const outputFile = path.join(directory, 'output');
  const findingsFile = path.join(directory, 'findings.md');
  writeFileSync(compareFile, JSON.stringify({ merge_base_commit: mergeBase === null ? undefined : { sha: mergeBase }, files: changes }));
  writeFileSync(outputFile, '');
  const result = spawnSync('bash', [analyzeScript], {
    encoding: 'utf8',
    env: {
      PATH: [binDirectory, stubBin, process.env.PATH].join(path.delimiter),
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_OUTPUT: outputFile,
      GH_TOKEN: 'token',
      PR_NUMBER: '7',
      BASE_SHA: BASE,
      HEAD_SHA: HEAD,
      FINDINGS_FILE: findingsFile,
      STUB_FILES_DIR: filesDirectory,
      STUB_COMPARE_FILE: compareFile,
      STUB_LABELS: JSON.stringify(labels.map((name) => ({ name }))),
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
  let findings = '';
  try {
    findings = readFileSync(findingsFile, 'utf8');
  } catch {
    // The script ended before it wrote any
  }
  return { result, outputs, findings };
}

const manifest = (dependencies, engines = '^1.100.0') => ({ engines: { vscode: engines }, dependencies });
const modified = () => ({ filename: MANIFEST, status: 'modified', previous_filename: null });
const added = (filename) => ({ filename, status: 'added', previous_filename: null });
const removed = (filename) => ({ filename, status: 'removed', previous_filename: null });
const bothSides = (before, after) => ({ files: { [MERGE]: { [MANIFEST]: before }, [HEAD]: { [MANIFEST]: after } } });

describe('what the review finds', { skip: LINUX_ONLY }, () => {
  test('a patch update of a manifest is approved', () => {
    const { result, outputs, findings } = review({
      changes: [modified()],
      ...bothSides(manifest({ lodash: '^4.17.20' }), manifest({ lodash: '^4.17.21' })),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(outputs, { should_comment: 'true', verdict: 'approve' });
    assert.match(findings, /APPROVED/);
  });

  test('a change with no package.json, or no file at all, has no verdict to post', () => {
    for (const changes of [[{ filename: 'README.md', status: 'modified', previous_filename: null }], []]) {
      const { result, outputs } = review({ changes });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(outputs, { should_comment: 'false' });
    }
  });

  test('a major update is a warning, and an ESLint one names the ESLint reason', () => {
    const { outputs, findings } = review({
      changes: [modified()],
      ...bothSides(
        manifest({ react: '^18.2.0', eslint: '^8.0.0', '@typescript-eslint/parser': '^7.0.0', lodash: '^4.0.0' }),
        manifest({ react: '^19.0.0', eslint: '^9.0.0', '@typescript-eslint/parser': '^8.0.0', lodash: '^4.1.0' })
      ),
    });
    assert.equal(outputs.verdict, 'warn');
    assert.match(findings, /Major update for `react` \(\^18\.2\.0 → \^19\.0\.0\)\. Major version updates may contain breaking changes/);
    assert.match(findings, /Major update for `eslint` .* ESLint ecosystem major updates/);
    assert.match(findings, /Major update for `@typescript-eslint\/parser` .* ESLint ecosystem major updates/);
    assert.doesNotMatch(findings, /lodash/);
  });

  test('a security label is a priority, and a major update does not lower it to a warning', () => {
    const { outputs, findings } = review({
      changes: [modified()],
      labels: ['dependencies', 'Security'],
      ...bothSides(manifest({ lodash: '^4.0.0' }), manifest({ lodash: '^4.0.1' })),
    });
    assert.equal(outputs.verdict, 'security');
    assert.match(findings, /PRIORITY/);
  });
});

describe('a blocked package', { skip: LINUX_ONLY }, () => {
  test('is blocked when its declaration changes, though the comparison gives no patch at all', () => {
    const { outputs, findings } = review({
      changes: [modified()],
      ...bothSides(manifest({ '@types/vscode': '^1.100.0' }), manifest({ '@types/vscode': '^1.101.0' })),
    });
    assert.equal(outputs.verdict, 'block');
    assert.match(findings, /BLOCKED\*\*: `@types\/vscode` update detected in `extensions\/git-id-switcher\/package\.json`/);
  });

  test('is blocked when it is declared in another section, or by an override, or by a manifest that was added', () => {
    const inDev = review({
      changes: [modified()],
      ...bothSides({ devDependencies: {} }, { devDependencies: { '@types/vscode': '^1.101.0' } }),
    });
    assert.equal(inDev.outputs.verdict, 'block');

    const override = review({
      changes: [modified()],
      ...bothSides({ pnpm: { overrides: {} } }, { pnpm: { overrides: { '@types/vscode': '1.101.0' } } }),
    });
    assert.equal(override.outputs.verdict, 'block');

    const newManifest = review({
      changes: [added('new/package.json')],
      files: { [HEAD]: { 'new/package.json': manifest({ '@types/vscode': '^1.101.0' }) } },
    });
    assert.equal(newManifest.outputs.verdict, 'block');
  });

  test('is not blocked when it is not touched, or is removed', () => {
    const untouched = review({
      changes: [modified()],
      ...bothSides(manifest({ '@types/vscode': '^1.100.0', lodash: '^4.0.0' }), manifest({ '@types/vscode': '^1.100.0', lodash: '^4.0.1' })),
    });
    assert.equal(untouched.outputs.verdict, 'approve');

    const dropped = review({
      changes: [modified()],
      ...bothSides(manifest({ '@types/vscode': '^1.100.0' }), manifest({})),
    });
    assert.notEqual(dropped.outputs.verdict, 'block');
  });
});

describe('a protected field', { skip: LINUX_ONLY }, () => {
  const engines = (vscode) => ({ engines: vscode === undefined ? {} : { vscode } });

  test('is blocked when its value changes, with both values in the finding', () => {
    const { outputs, findings } = review({
      changes: [modified()],
      ...bothSides(manifest({}), manifest({}, '^1.101.0')),
    });
    assert.equal(outputs.verdict, 'block');
    assert.match(findings, /`\.engines\.vscode` changed in `extensions\/git-id-switcher\/package\.json`\n- Base: `\["\^1\.100\.0"\]`\n- Head: `\["\^1\.101\.0"\]`/);
  });

  test('is blocked when the field is removed, or set to an empty string, or set to another type', () => {
    for (const after of [engines(undefined), engines(''), engines(null), { engines: { vscode: { range: '^1.100.0' } } }, {}]) {
      const { outputs } = review({ changes: [modified()], ...bothSides(engines('^1.100.0'), after) });
      assert.equal(outputs.verdict, 'block', JSON.stringify(after));
    }
  });

  test('is blocked when the field is added, and not when it is the same', () => {
    const verdictOf = (before, after) => review({ changes: [modified()], ...bothSides(before, after) }).outputs.verdict;
    assert.equal(verdictOf(engines(undefined), engines('^1.100.0')), 'block');
    assert.equal(verdictOf(engines('^1.100.0'), engines('^1.100.0')), 'approve');
  });

  test('is blocked when its file is removed, or renamed away', () => {
    const gone = review({ changes: [removed(MANIFEST)], files: { [MERGE]: { [MANIFEST]: manifest({}) } } });
    assert.equal(gone.outputs.verdict, 'block');

    const renamedAway = review({
      changes: [{ filename: 'extensions/git-id-switcher/other.json', status: 'renamed', previous_filename: MANIFEST }],
      files: { [MERGE]: { [MANIFEST]: manifest({}) }, [HEAD]: { 'extensions/git-id-switcher/other.json': manifest({}) } },
    });
    assert.equal(renamedAway.outputs.verdict, 'block');
  });
});

describe('an override', { skip: LINUX_ONLY }, () => {
  const SECTIONS = {
    overrides: (value) => ({ overrides: value }),
    resolutions: (value) => ({ resolutions: value }),
    'pnpm.overrides': (value) => ({ pnpm: { overrides: value } }),
  };
  const verdictOf = (before, after) => review({ changes: [modified()], ...bothSides(before, after) }).outputs.verdict;

  test('whose key is more than a package name needs a person, in every section', () => {
    const keys = ['foo@1.0.0', '@scope/foo@^2', '**/foo', 'parent/foo', 'parent>foo', 'foo@>=1 <2'];
    for (const [section, wrap] of Object.entries(SECTIONS)) {
      for (const key of keys) {
        const { outputs, findings } = review({ changes: [modified()], ...bothSides(wrap({}), wrap({ [key]: '1.0.0' })) });
        assert.equal(outputs.verdict, 'manual', `${section} ${key}`);
        assert.match(findings, /MANUAL REVIEW\*\*: The override `.*` in .* changed/, `${section} ${key}`);
      }
    }
  });

  test('that is removed, or changed in place, with such a key, needs a person too, and one that is the same does not', () => {
    for (const wrap of Object.values(SECTIONS)) {
      assert.equal(verdictOf(wrap({ 'foo@1': '1.0.0' }), wrap({})), 'manual');
      assert.equal(verdictOf(wrap({ 'foo@1': '1.0.0' }), wrap({ 'foo@1': '1.0.1' })), 'manual');
      assert.equal(verdictOf(wrap({ 'foo@1': '1.0.0' }), wrap({ 'foo@1': '1.0.0' })), 'approve');
    }
  });

  test('with a nested value needs a person, and a plain one is no more than a declaration', () => {
    for (const wrap of [SECTIONS.overrides, SECTIONS['pnpm.overrides']]) {
      assert.equal(verdictOf(wrap({ foo: { '.': '1.0.0', bar: '2.0.0' } }), wrap({ foo: { '.': '1.0.0', bar: '2.0.1' } })), 'manual');
      assert.equal(verdictOf(wrap({ foo: '1.0.0' }), wrap({ foo: { '.': '1.0.0' } })), 'manual');
      assert.equal(verdictOf(wrap({ foo: '1.0.0', '@scope/foo': '1.0.0' }), wrap({ foo: '1.0.1', '@scope/foo': '1.0.1' })), 'approve');
    }
  });

  test('of a blocked package, by its plain name, is blocked as before, and a qualified key beside it needs no more than a block', () => {
    for (const wrap of Object.values(SECTIONS)) {
      assert.equal(verdictOf(wrap({ '@types/vscode': '1.100.0' }), wrap({ '@types/vscode': '1.101.0' })), 'block');
    }
    const { outputs, findings } = review({
      changes: [modified()],
      ...bothSides({ overrides: {} }, { overrides: { '@types/vscode': '1.101.0', 'foo@1': '1.0.0' } }),
    });
    assert.equal(outputs.verdict, 'block');
    assert.match(findings, /BLOCKED/);
    assert.match(findings, /MANUAL REVIEW/);
  });
});

describe('a workspace file', { skip: LINUX_ONLY || YAML_READER }, () => {
  const WORKSPACE = 'pnpm-workspace.yaml';
  const workspaceReview = ({ before, after, change = { filename: WORKSPACE, status: 'modified', previous_filename: null }, ...rest }) =>
    review({
      changes: [change],
      files: { [MERGE]: before === undefined ? {} : { [WORKSPACE]: before }, [HEAD]: after === undefined ? {} : { [WORKSPACE]: after } },
      ...rest,
    });

  test('whose overrides, catalog or any other setting changes needs a person', () => {
    const cases = [
      ['packages:\n  - a\noverrides:\n  foo: 1.0.0\n', 'packages:\n  - a\noverrides:\n  foo: 1.0.1\n', /overrides/],
      ['packages:\n  - a\n', 'packages:\n  - a\noverrides:\n  "foo@1": 1.0.0\n', /overrides/],
      ['catalog:\n  react: ^18.0.0\n', 'catalog:\n  react: ^19.0.0\n', /catalog/],
      ['packages:\n  - a\n', 'packages:\n  - a\npackageExtensions:\n  foo:\n    dependencies:\n      bar: 1\n', /packageExtensions/],
      ['overrides:\n  foo: 1.0.0\n', 'packages:\n  - a\n', /overrides/],
    ];
    for (const [before, after, setting] of cases) {
      const { result, outputs, findings } = workspaceReview({ before, after });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(outputs.verdict, 'manual', after);
      assert.match(findings, setting);
    }
  });

  test('that is added or removed, with settings, needs a person', () => {
    const added = workspaceReview({ after: 'overrides:\n  foo: 1.0.0\n', change: { filename: WORKSPACE, status: 'added', previous_filename: null } });
    assert.equal(added.outputs.verdict, 'manual');
    const removed = workspaceReview({ before: 'overrides:\n  foo: 1.0.0\n', change: { filename: WORKSPACE, status: 'removed', previous_filename: null } });
    assert.equal(removed.outputs.verdict, 'manual');
  });

  test('of which only the packages change, or nothing that matters, needs no one', () => {
    const packagesOnly = workspaceReview({ before: 'packages:\n  - a\noverrides:\n  foo: 1.0.0\n', after: 'overrides:\n  foo: 1.0.0\npackages:\n  - a\n  - b\n' });
    assert.equal(packagesOnly.outputs.verdict, 'approve');
  });

  test('that cannot be read as YAML needs a person, and one that cannot be fetched fails the review', () => {
    const broken = workspaceReview({ before: 'packages: [a\n', after: 'packages:\n  - a\n' });
    assert.equal(broken.result.status, 0, broken.result.stderr);
    assert.equal(broken.outputs.verdict, 'manual');
    assert.match(broken.findings, /could not be read as YAML/);

    const notAMapping = workspaceReview({ before: '- a\n- b\n', after: 'packages:\n  - a\n' });
    assert.equal(notAMapping.outputs.verdict, 'manual');

    const missing = workspaceReview({ before: 'packages:\n  - a\n' });
    assert.notEqual(missing.result.status, 0);
    assert.equal(missing.outputs.verdict, undefined);

    const unreadable = workspaceReview({ before: 'packages:\n  - a\n', after: 'packages:\n  - a\n', env: { STUB_FAIL_MATCH: `pnpm-workspace.yaml?ref=${HEAD}` } });
    assert.notEqual(unreadable.result.status, 0);
    assert.equal(unreadable.outputs.verdict, undefined);
  });

  test('is not ruled by a blocked package or a protected field, and a person is still asked for its overrides', () => {
    const { outputs } = review({
      changes: [{ filename: WORKSPACE, status: 'modified', previous_filename: null }, modified()],
      files: {
        [MERGE]: { [WORKSPACE]: 'overrides:\n  foo: 1.0.0\n', [MANIFEST]: manifest({}) },
        [HEAD]: { [WORKSPACE]: 'overrides:\n  foo: 1.0.1\n', [MANIFEST]: manifest({}, '^1.101.0') },
      },
    });
    assert.equal(outputs.verdict, 'block');
  });
});

describe('a workspace file that no YAML reader can read', { skip: LINUX_ONLY }, () => {
  test('needs a person, and not a failed review', () => {
    const { result, outputs, findings } = review({
      changes: [{ filename: 'pnpm-workspace.yaml', status: 'modified', previous_filename: null }],
      files: { [MERGE]: { 'pnpm-workspace.yaml': 'packages:\n  - a\n' }, [HEAD]: { 'pnpm-workspace.yaml': 'packages:\n  - a\n  - b\n' } },
      binDirectory: noYamlBin,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.verdict, 'manual');
    assert.match(findings, /could not be read as YAML/);
  });
});

describe('a manifest that was a file of another name', { skip: LINUX_ONLY }, () => {
  test('has no old side when it was renamed from a name that is not a package.json, and the old file is not read', () => {
    // At the merge base config.json holds react 18 and is not in the fixture: reading it would fail
    const { result, outputs, findings } = review({
      changes: [{ filename: 'package.json', status: 'renamed', previous_filename: 'config.json' }],
      files: { [HEAD]: { 'package.json': manifest({ react: '^19.0.0' }) } },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.verdict, 'approve');
    assert.doesNotMatch(findings, /Major update/);
  });

  test('a blocked package in it is still blocked, being declared where nothing was', () => {
    const { outputs } = review({
      changes: [{ filename: 'package.json', status: 'renamed', previous_filename: 'config.json' }],
      files: { [HEAD]: { 'package.json': manifest({ '@types/vscode': '^1.100.0' }) } },
    });
    assert.equal(outputs.verdict, 'block');
  });

  test('a protected field is read at the exact path of the rule at each commit, not at the old name', () => {
    // The rule names extensions/git-id-switcher/package.json: it did not exist at the merge base, whatever it was renamed from
    const renamedTo = review({
      changes: [{ filename: MANIFEST, status: 'renamed', previous_filename: 'extensions/git-id-switcher/old.json' }],
      files: { [HEAD]: { [MANIFEST]: manifest({}) } },
    });
    assert.equal(renamedTo.result.status, 0, renamedTo.result.stderr);
    assert.equal(renamedTo.outputs.verdict, 'block');
    assert.match(renamedTo.findings, /- Base: `\[\]`\n- Head: `\["\^1\.100\.0"\]`/);
  });
});

describe('a protected field that is missing, and one that is null', { skip: LINUX_ONLY }, () => {
  const withEngines = (engines) => ({ engines });
  const verdictOf = (before, after) => review({ changes: [modified()], ...bothSides(before, after) });

  test('are not the same: missing to null, and null to missing, are both blocked', () => {
    const toNull = verdictOf(withEngines({}), withEngines({ vscode: null }));
    assert.equal(toNull.outputs.verdict, 'block');
    assert.match(toNull.findings, /- Base: `\[\]`\n- Head: `\[null\]`/);

    const toMissing = verdictOf(withEngines({ vscode: null }), withEngines({}));
    assert.equal(toMissing.outputs.verdict, 'block');
    assert.match(toMissing.findings, /- Base: `\[null\]`\n- Head: `\[\]`/);
  });

  test('are the same when both are null, or both missing, or when the path runs through something that is no object', () => {
    assert.equal(verdictOf(withEngines({ vscode: null }), withEngines({ vscode: null })).outputs.verdict, 'approve');
    assert.equal(verdictOf(withEngines({}), withEngines({})).outputs.verdict, 'approve');
    assert.equal(verdictOf(withEngines('a string'), withEngines('another string')).outputs.verdict, 'approve');
  });

  test('are compared as JSON values, so the order of the keys of an object does not matter', () => {
    const before = withEngines({ vscode: { a: 1, b: 2 } });
    assert.equal(verdictOf(before, withEngines({ vscode: { b: 2, a: 1 } })).outputs.verdict, 'approve');
    assert.equal(verdictOf(before, withEngines({ vscode: { b: 2, a: 3 } })).outputs.verdict, 'block');
  });
});

// A pnpm-lock.yaml of lockfileVersion 9.0: the importers hold the version each workspace package
// resolves, the packages hold every resolved version, the snapshots their dependencies
const lockfile = ({ vscode = '1.100.0', lodash = '4.17.20', version = "'9.0'", extraImporter = '' } = {}) => {
  const vscodeImporter = `      '@types/vscode':\n        specifier: ^1.85.0\n        version: ${vscode}\n`;
  const vscodePackage = `  '@types/vscode@${vscode}':\n    resolution: {integrity: sha512-aaa}\n\n`;
  const vscodeSnapshot = `  '@types/vscode@${vscode}': {}\n\n`;
  return `lockfileVersion: ${version}

settings:
  autoInstallPeers: true

importers:

  .:
    devDependencies:
${vscode === null ? '' : vscodeImporter}      lodash:
        specifier: ^4.17.0
        version: ${lodash}
${extraImporter}
packages:

${vscode === null ? '' : vscodePackage}  lodash@${lodash}:
    resolution: {integrity: sha512-bbb}

snapshots:

${vscode === null ? '' : vscodeSnapshot}  lodash@${lodash}: {}
`;
};
const LOCKFILE = 'pnpm-lock.yaml';
const lockfileChange = { filename: LOCKFILE, status: 'modified', previous_filename: null };
const lockfileReview = ({ before, after, changes = [lockfileChange], ...rest }) =>
  review({
    changes,
    files: { [MERGE]: before === undefined ? {} : { [LOCKFILE]: before }, [HEAD]: after === undefined ? {} : { [LOCKFILE]: after } },
    ...rest,
  });

describe('a lockfile', { skip: LINUX_ONLY || YAML_READER }, () => {
  test('whose change has nothing to do with a blocked package is approved', () => {
    const { result, outputs } = lockfileReview({ before: lockfile(), after: lockfile({ lodash: '4.17.21' }) });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.verdict, 'approve');
  });

  test('that moves a blocked package to another version is blocked, though the manifests only change something else', () => {
    // The manifest change is a lodash bump; the lockfile moves @types/vscode as well, in packages and in the importer
    const { result, outputs, findings } = review({
      changes: [modified(), lockfileChange],
      files: {
        [MERGE]: { [MANIFEST]: manifest({ lodash: '^4.17.20' }), [LOCKFILE]: lockfile() },
        [HEAD]: { [MANIFEST]: manifest({ lodash: '^4.17.21' }), [LOCKFILE]: lockfile({ vscode: '1.138.0', lodash: '4.17.21' }) },
      },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.verdict, 'block');
    assert.match(findings, /BLOCKED\*\*: `@types\/vscode` resolves to a new version in `pnpm-lock\.yaml`/);
  });

  test('that moves what one workspace package resolves, with the package set the same, is blocked', () => {
    const site = (version) => `  site:\n    devDependencies:\n      '@types/vscode':\n        specifier: ^1.85.0\n        version: ${version}\n`;
    const { outputs } = lockfileReview({
      before: lockfile({ extraImporter: site('1.100.0') }),
      after: lockfile({ extraImporter: site('1.100.1') }),
    });
    assert.equal(outputs.verdict, 'block');
  });

  test('that only lets a blocked package go is not blocked, and one that adds a lockfile with it is', () => {
    const dropped = lockfileReview({ before: lockfile(), after: lockfile({ vscode: null }) });
    assert.notEqual(dropped.outputs.verdict, 'block');

    const added = lockfileReview({ after: lockfile(), changes: [{ filename: LOCKFILE, status: 'added', previous_filename: null }] });
    assert.equal(added.outputs.verdict, 'block');
  });

  test('that is removed, or of a lockfileVersion this review does not know, or of a shape it does not know, needs a person', () => {
    const removed = lockfileReview({ before: lockfile(), changes: [{ filename: LOCKFILE, status: 'removed', previous_filename: null }] });
    assert.equal(removed.outputs.verdict, 'manual');
    assert.match(removed.findings, /was removed or renamed away/);

    for (const version of ["'6.0'", "'5.4'", "'10.0'", '9.0']) {
      const { outputs, findings } = lockfileReview({ before: lockfile(), after: lockfile({ version }) });
      assert.equal(outputs.verdict, 'manual', version);
      assert.match(findings, /not in a structure this review knows/);
    }

    const noVersion = lockfileReview({ before: lockfile(), after: lockfile().replace(/^lockfileVersion:.*\n/, '') });
    assert.equal(noVersion.outputs.verdict, 'manual');

    const noImporters = lockfileReview({ before: lockfile(), after: "lockfileVersion: '9.0'\npackages: {}\n" });
    assert.equal(noImporters.outputs.verdict, 'manual');

    const noVersionOfDependency = lockfileReview({ before: lockfile(), after: lockfile().replace(/\n {8}version: 4\.17\.20/, '') });
    assert.equal(noVersionOfDependency.outputs.verdict, 'manual');

    const wrongPackages = lockfileReview({ before: lockfile(), after: "lockfileVersion: '9.0'\nimporters: {}\npackages: [a]\n" });
    assert.equal(wrongPackages.outputs.verdict, 'manual');
  });

  test('that cannot be read as YAML needs a person, and one that cannot be fetched fails the review', () => {
    const broken = lockfileReview({ before: lockfile(), after: 'lockfileVersion: [\n' });
    assert.equal(broken.result.status, 0, broken.result.stderr);
    assert.equal(broken.outputs.verdict, 'manual');
    assert.match(broken.findings, /could not be read as YAML/);

    const missing = lockfileReview({ before: lockfile() });
    assert.notEqual(missing.result.status, 0);
    assert.equal(missing.outputs.verdict, undefined);

    const unreadable = lockfileReview({ before: lockfile(), after: lockfile(), env: { STUB_FAIL_MATCH: `pnpm-lock.yaml?ref=${MERGE}` } });
    assert.notEqual(unreadable.result.status, 0);
    assert.equal(unreadable.outputs.verdict, undefined);
  });
});

describe('a lockfile that no YAML reader can read', { skip: LINUX_ONLY }, () => {
  test('needs a person, and not a failed review', () => {
    const { result, outputs, findings } = lockfileReview({ before: 'lockfileVersion: x\n', after: 'lockfileVersion: y\n', binDirectory: noYamlBin });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.verdict, 'manual');
    assert.match(findings, /could not be read as YAML/);
  });
});

describe('a file is a manifest, a workspace file or a lockfile by the whole last element of its path', { skip: LINUX_ONLY }, () => {
  test('a file whose name only ends with package.json is no manifest, and is not looked at', () => {
    for (const filename of ['backup-package.json', 'a/old-package.json', 'package.json.bak', 'mypackage.json']) {
      const { result, outputs } = review({ changes: [{ filename, status: 'modified', previous_filename: null }] });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(outputs, { should_comment: 'false' }, filename);
    }
  });

  test('a rename from backup-package.json to package.json is a new manifest, and the old file is not read', () => {
    // backup-package.json is not in the fixture at the merge base: reading it would fail
    const { result, outputs } = review({
      changes: [{ filename: 'package.json', status: 'renamed', previous_filename: 'backup-package.json' }],
      files: { [HEAD]: { 'package.json': manifest({ '@types/vscode': '^1.101.0' }) } },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.verdict, 'block');

    const nested = review({
      changes: [{ filename: 'x/package.json', status: 'renamed', previous_filename: 'x/old-package.json' }],
      files: { [HEAD]: { 'x/package.json': manifest({ react: '^19.0.0' }) } },
    });
    assert.equal(nested.result.status, 0, nested.result.stderr);
    assert.equal(nested.outputs.verdict, 'approve');
  });

  test('a rename to a name that only ends with package.json leaves the old manifest gone, and it is read', () => {
    const away = review({
      changes: [{ filename: 'backup-package.json', status: 'renamed', previous_filename: 'package.json' }],
      files: { [MERGE]: { 'package.json': '{ not json' } },
    });
    assert.notEqual(away.result.status, 0);
    assert.equal(away.outputs.verdict, undefined);
  });

  test('a workspace file or a lockfile that only ends with the name is none', () => {
    for (const filename of ['old-pnpm-workspace.yaml', 'x/backup-pnpm-lock.yaml', 'pnpm-lock.yaml.bak', 'pnpm-workspace.yaml.orig']) {
      const { result, outputs } = review({ changes: [{ filename, status: 'modified', previous_filename: null }] });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(outputs, { should_comment: 'false' }, filename);
    }
  });
});


describe('the sides of a manifest', { skip: LINUX_ONLY }, () => {
  test('are read at the merge base on the old side, not at the base of the event, and the rules at the base', () => {
    // At the base of the event the manifest is react 17; at the merge base, which the comparison named, 18
    const { outputs, findings } = review({
      changes: [modified()],
      files: {
        [BASE]: { [MANIFEST]: manifest({ react: '^17.0.0' }) },
        [MERGE]: { [MANIFEST]: manifest({ react: '^18.0.0' }) },
        [HEAD]: { [MANIFEST]: manifest({ react: '^18.1.0' }) },
      },
    });
    assert.equal(outputs.verdict, 'approve');
    assert.doesNotMatch(findings, /Major update/);

    const major = review({
      changes: [modified()],
      files: {
        [BASE]: { [MANIFEST]: manifest({ react: '^18.0.0' }) },
        [MERGE]: { [MANIFEST]: manifest({ react: '^17.0.0' }) },
        [HEAD]: { [MANIFEST]: manifest({ react: '^18.1.0' }) },
      },
    });
    assert.match(major.findings, /Major update for `react` \(\^17\.0\.0 → \^18\.1\.0\)/);
  });

  test('read the rules at the base of the event, whatever the merge base holds', () => {
    const { outputs } = review({
      changes: [modified()],
      files: {
        [MERGE]: { '.github/justice-rules.json': { blocked_packages: [], blocked_field_changes: [], major_update_review: { eslint_packages: [], eslint_prefixes: [], eslint_reason: 'x', default_reason: 'y' } }, [MANIFEST]: manifest({ '@types/vscode': '^1.100.0' }) },
        [HEAD]: { [MANIFEST]: manifest({ '@types/vscode': '^1.101.0' }) },
      },
    });
    assert.equal(outputs.verdict, 'block');
  });

  test('that is added, is read at the head and checked, and its old side is empty', () => {
    const { result, outputs } = review({
      changes: [added('new/package.json')],
      files: { [HEAD]: { 'new/package.json': manifest({ lodash: '^4.0.0' }) } },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.verdict, 'approve');

    // Without the file at the head the read fails: the side is read, not skipped
    const missing = review({ changes: [added('new/package.json')] });
    assert.notEqual(missing.result.status, 0);
    assert.match(missing.result.stderr, /Not Found \(HTTP 404\)/);
    assert.equal(missing.outputs.verdict, undefined);

    const broken = review({ changes: [added('new/package.json')], files: { [HEAD]: { 'new/package.json': '{ not json' } } });
    assert.notEqual(broken.result.status, 0);
    assert.equal(broken.outputs.verdict, undefined);

    const notObject = review({ changes: [added('new/package.json')], files: { [HEAD]: { 'new/package.json': '[]' } } });
    assert.notEqual(notObject.result.status, 0);

    const unreadable = review({
      changes: [added('new/package.json')],
      files: { [HEAD]: { 'new/package.json': manifest({}) } },
      env: { STUB_FAIL_MATCH: `new/package.json?ref=${HEAD}` },
    });
    assert.notEqual(unreadable.result.status, 0);
    assert.match(unreadable.result.stderr, /HTTP 502/);
    assert.equal(unreadable.outputs.verdict, undefined);
  });

  test('that is removed, is read at the merge base and checked, and its new side is empty', () => {
    const { result, outputs } = review({
      changes: [removed('old/package.json')],
      files: { [MERGE]: { 'old/package.json': manifest({ lodash: '^4.0.0' }) } },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.verdict, 'approve');

    const missing = review({ changes: [removed('old/package.json')] });
    assert.notEqual(missing.result.status, 0);
    assert.equal(missing.outputs.verdict, undefined);

    const broken = review({ changes: [removed('old/package.json')], files: { [MERGE]: { 'old/package.json': '{ not json' } } });
    assert.notEqual(broken.result.status, 0);
    assert.equal(broken.outputs.verdict, undefined);

    const unreadable = review({
      changes: [removed('old/package.json')],
      files: { [MERGE]: { 'old/package.json': manifest({}) } },
      env: { STUB_FAIL_MATCH: `old/package.json?ref=${MERGE}` },
    });
    assert.notEqual(unreadable.result.status, 0);
    assert.equal(unreadable.outputs.verdict, undefined);
  });

  test('that is renamed, is read at its previous name on the old side, and one renamed away is read too', () => {
    const { result, outputs, findings } = review({
      changes: [{ filename: 'moved/package.json', status: 'renamed', previous_filename: 'package.json' }],
      files: { [MERGE]: { 'package.json': manifest({ react: '^18.0.0' }) }, [HEAD]: { 'moved/package.json': manifest({ react: '^19.0.0' }) } },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(outputs.verdict, 'warn');
    assert.match(findings, /Major update for `react`/);

    // A package.json renamed to a name that is not one is a manifest that is gone, and is still read
    const away = review({
      changes: [{ filename: 'docs/old-manifest.txt', status: 'renamed', previous_filename: 'package.json' }],
      files: { [MERGE]: { 'package.json': '{ not json' } },
    });
    assert.notEqual(away.result.status, 0);
    assert.equal(away.outputs.verdict, undefined);
  });

  test('that the comparison says is on both sides, is a failure when one is not there', () => {
    const missingOld = review({ changes: [modified()], files: { [HEAD]: { [MANIFEST]: manifest({}) } } });
    assert.notEqual(missingOld.result.status, 0);
    assert.match(missingOld.result.stderr, /Not Found \(HTTP 404\)/);

    const missingNew = review({ changes: [modified()], files: { [MERGE]: { [MANIFEST]: manifest({}) } } });
    assert.notEqual(missingNew.result.status, 0);
    assert.equal(missingNew.outputs.verdict, undefined);
  });
});

describe('a request that fails, or a file that does not parse', { skip: LINUX_ONLY }, () => {
  const sides = {
    changes: [modified()],
    ...bothSides(manifest({ react: '^18.0.0' }), manifest({ react: '^19.0.0' })),
  };

  test('fails the review, with no verdict, for each request it makes', () => {
    const requests = ['justice-rules.json', '/labels', '/compare/', `package.json?ref=${MERGE}`, `package.json?ref=${HEAD}`];
    for (const match of requests) {
      const { result, outputs } = review({ ...sides, env: { STUB_FAIL_MATCH: match } });
      assert.notEqual(result.status, 0, match);
      assert.match(result.stderr, /HTTP 502/, match);
      assert.equal(outputs.verdict, undefined, match);
      assert.equal(outputs.should_comment, undefined, match);
    }
  });

  test('fails the review for a manifest that is not JSON, at the old side or at the new', () => {
    for (const side of [MERGE, HEAD]) {
      const { result, outputs } = review({ ...sides, files: { ...sides.files, [side]: { [MANIFEST]: '{ not json' } } });
      assert.notEqual(result.status, 0, side);
      assert.equal(outputs.verdict, undefined, side);
    }
  });

  test('fails the review for a comparison with no merge base', () => {
    const { result, outputs } = review({ ...sides, mergeBase: null });
    assert.notEqual(result.status, 0);
    assert.equal(outputs.verdict, undefined);
  });

  test('fails the review for a comparison with no list of files', () => {
    const { result, outputs } = review({ changes: undefined });
    assert.notEqual(result.status, 0);
    assert.equal(outputs.verdict, undefined);
    assert.equal(outputs.should_comment, undefined);
  });

  test('fails the review for rules that do not have what the review reads', () => {
    const noReasons = review({
      ...sides,
      files: { ...sides.files, [BASE]: { '.github/justice-rules.json': { blocked_packages: [], blocked_field_changes: [], major_update_review: { eslint_packages: [], eslint_prefixes: [] } } } },
    });
    assert.notEqual(noReasons.result.status, 0);
    assert.equal(noReasons.outputs.verdict, undefined);

    const noBlockedPackages = review({
      ...sides,
      files: { ...sides.files, [BASE]: { '.github/justice-rules.json': {} } },
    });
    assert.notEqual(noBlockedPackages.result.status, 0);
    assert.equal(noBlockedPackages.outputs.verdict, undefined);
  });

  test('fails the review for a comparison that may be cut short at the limit of the API', () => {
    const changes = Array.from({ length: COMPARISON_LIMIT }, (_, index) => added(`f${index}.txt`));
    const { result, outputs } = review({ changes });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /::error::The comparison lists 300 files or more/);
    assert.equal(outputs.verdict, undefined);

    const below = review({ changes: changes.slice(1) });
    assert.equal(below.result.status, 0, below.result.stderr);
    assert.equal(below.outputs.should_comment, 'false');
  });
});

describe('the functions of the review', { skip: LINUX_ONLY }, () => {
  function call(snippet, changes) {
    return spawnSync('bash', ['-c', `source "${analyzeScript}"; COMPARISON='${JSON.stringify(changes)}'; ${snippet}`], {
      encoding: 'utf8',
      env: { PATH: `${stubBin}${path.delimiter}${process.env.PATH}` },
    });
  }
  const changes = [
    { filename: 'a/package.json', status: 'added', previous_filename: null },
    { filename: 'b/package.json', status: 'removed', previous_filename: null },
    { filename: 'c/package.json', status: 'renamed', previous_filename: 'old/package.json' },
    { filename: 'd/package.json', status: 'modified', previous_filename: null },
  ];

  test('say where a file is at each side, and whether the comparison lists it', () => {
    const where = (name) => call(`printf '%s|%s|' "$(old_path_of ${name})" "$(new_path_of ${name})"; is_involved ${name} && printf involved`, changes).stdout;
    assert.equal(where('a/package.json'), '|a/package.json|involved');
    assert.equal(where('b/package.json'), 'b/package.json||involved');
    assert.equal(where('c/package.json'), 'old/package.json|c/package.json|involved');
    assert.equal(where('old/package.json'), 'old/package.json||involved');
    assert.equal(where('d/package.json'), 'd/package.json|d/package.json|involved');
    assert.equal(where('e/package.json'), 'e/package.json|e/package.json|');
  });
});
