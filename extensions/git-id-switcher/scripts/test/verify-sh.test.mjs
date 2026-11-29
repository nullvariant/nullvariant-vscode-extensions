/**
 * Tests of the verification script of the release path (.github/actions/verified-vsix/verify.sh):
 * what each verification passes, what it refuses for the ref or the identity (status 3), what
 * fails for any other reason (status 1), and that the refusal of the rehearsal is read the same
 * under errexit, which the steps of a workflow run with. gh and cosign are stand-ins.
 *
 * Run: pnpm run test:scripts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeStubBin } from './helpers/stub-bin.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const verifyScript = path.join(repositoryRoot, '.github', 'actions', 'verified-vsix', 'verify.sh');
const workDirectory = mkdtempSync(path.join(tmpdir(), 'verify-sh-'));
const GOOD_REF = 'refs/tags/git-id-switcher-v1.2.3';
const WRONG_REF = 'refs/pull/9/merge';
const KINDS = ['provenance', 'analyzed-sbom', 'build-sbom', 'cosign'];
// The scripts under test run on Linux runners (ubuntu-latest) only, and the stand-ins for gh and cosign
// are bash scripts found through PATH: Windows has no run to test
const LINUX_ONLY = process.platform === 'win32' ? 'the workflow scripts run on Linux runners only' : false;

// gh attestation verify: refuses a ref other than STUB_GOOD_REF with the message gh prints, fails with
// STUB_GH_ERROR when it is set, and answers the JSON of one attestation for the predicate type asked,
// whose predicate is a BOM of the phase with the components in STUB_COMPONENTS
const GH = String.raw`
good_ref=$STUB_GOOD_REF; ref=""; type=""; json=0
while [ $# -gt 0 ]; do
  case "$1" in
    --source-ref) ref=$2; shift ;;
    --predicate-type) type=$2; shift ;;
    --format) json=1; shift ;;
  esac
  shift
done
if [ -n "$STUB_GH_ERROR" ]; then echo "$STUB_GH_ERROR" >&2; exit 1; fi
if [ "$ref" != "$good_ref" ]; then echo "Error: expected SourceRepositoryRef to be $ref, got $good_ref" >&2; exit 1; fi
if [ "$json" = 1 ]; then
  phase=post-build
  if [ "$type" = "https://variant.fit/attestation/cyclonedx-build/v1" ]; then phase=build; fi
  if [ -n "$STUB_PHASE" ]; then phase=$STUB_PHASE; fi
  printf '[{"verificationResult":{"signature":{"certificate":{"runInvocationURI":"%s"}},"statement":{"predicateType":"%s","predicate":{"metadata":{"lifecycles":[{"phase":"%s"}%s]},"components":%s}}}}]\n' "$STUB_RUN_URI" "$type" "$phase" "$STUB_EXTRA_LIFECYCLE" "$STUB_COMPONENTS"
fi
`;

// cosign verify-blob: refuses an identity that does not end with the good ref, with the message cosign prints
const COSIGN = String.raw`
identity=""
while [ $# -gt 0 ]; do
  case "$1" in --certificate-identity) identity=$2; shift ;; esac
  shift
done
case "$identity" in
  *"@$STUB_GOOD_REF") ;;
  *) echo "error during command execution: failed to verify certificate identity: no matching CertificateIdentity found, last error: expected SAN value \"$identity\", got \"x@$STUB_GOOD_REF\"" >&2; exit 1 ;;
esac
`;

const stubBin = makeStubBin(workDirectory, { gh: GH, cosign: COSIGN });

// The SBOM files that are attached next to the VSIX: the BOM the stub attests, with its keys in
// another order, so that only a comparison of the JSON, not of the text, finds them equal
const DEFAULT_COMPONENTS = [{ name: 'a' }];
const SBOM_FILES = {
  'x.analyzed-sbom.cdx.json': { components: DEFAULT_COMPONENTS, metadata: { lifecycles: [{ phase: 'post-build' }] } },
  'x.build-sbom.cdx.json': { components: DEFAULT_COMPONENTS, metadata: { lifecycles: [{ phase: 'build' }] } },
};

function writeSbomFiles() {
  for (const [name, sbom] of Object.entries(SBOM_FILES)) {
    writeFileSync(path.join(workDirectory, name), `${JSON.stringify(sbom, null, 2)}\n`);
  }
}

writeSbomFiles();

after(() => {
  rmSync(workDirectory, { recursive: true });
});

function verify(args, environment = {}, { errexit = true } = {}) {
  return spawnSync('bash', [...(errexit ? ['-e'] : []), verifyScript, ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${stubBin}${path.delimiter}${process.env.PATH}`,
      VSIX: path.join(workDirectory, 'x.vsix'),
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_SHA: 'a'.repeat(40),
      STUB_GOOD_REF: GOOD_REF,
      STUB_GH_ERROR: '',
      STUB_PHASE: '',
      STUB_RUN_URI: 'https://github.com/o/r/actions/runs/7/attempts/1',
      STUB_COMPONENTS: JSON.stringify(DEFAULT_COMPONENTS),
      STUB_EXTRA_LIFECYCLE: '',
      ...environment,
    },
  });
}

describe('a verification of the right ref', { skip: LINUX_ONLY }, () => {
  for (const kind of KINDS) {
    test(`passes: ${kind}`, () => {
      const result = verify([kind, GOOD_REF]);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, new RegExp(`Verified: ${kind} for ${GOOD_REF}`));
    });
  }

  test('passes all four in order', () => {
    const result = verify(['all', GOOD_REF]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.matchAll(/Verified: (\S+) for/g).map((match) => match[1]).toArray(), KINDS);
  });
});

describe('a verification of the wrong ref', { skip: LINUX_ONLY }, () => {
  for (const kind of KINDS) {
    test(`is refused with status 3 under errexit: ${kind}`, () => {
      const result = verify([kind, WRONG_REF]);
      assert.equal(result.status, 3, result.stderr);
      assert.match(result.stderr, /expected (SourceRepositoryRef|SAN value)/);
    });
  }

  test('stops `all` at the first refusal', () => {
    const result = verify(['all', WRONG_REF]);
    assert.equal(result.status, 3);
    assert.doesNotMatch(result.stdout, /Verified:/);
  });
});

describe('a failure for another reason', { skip: LINUX_ONLY }, () => {
  test('is status 1, never a refusal', () => {
    for (const kind of ['provenance', 'analyzed-sbom', 'build-sbom']) {
      const result = verify([kind, GOOD_REF], { STUB_GH_ERROR: 'Error: HTTP 404: Not Found' });
      assert.equal(result.status, 1, kind);
    }
  });

  test('is status 1 for a BOM of another lifecycle phase, and for none from this run', () => {
    assert.equal(verify(['analyzed-sbom', GOOD_REF], { STUB_PHASE: 'build' }).status, 1);
    assert.equal(verify(['build-sbom', GOOD_REF], { STUB_PHASE: 'post-build' }).status, 1);
    const sameRun = { EXPECTED_RUN_URI_PREFIX: 'https://github.com/o/r/actions/runs/7/' };
    assert.equal(verify(['analyzed-sbom', GOOD_REF], sameRun).status, 0);
    assert.equal(verify(['analyzed-sbom', GOOD_REF], { EXPECTED_RUN_URI_PREFIX: 'https://github.com/o/r/actions/runs/8/' }).status, 1);
  });

  test('is status 2 for a call that is not understood', () => {
    assert.equal(verify([]).status, 2);
    assert.equal(verify(['bogus', GOOD_REF]).status, 2);
    assert.equal(verify(['provenance']).status, 2);
    assert.equal(verify(['provenance', GOOD_REF], { VSIX: '' }).status, 2);
    // An expected run that is set to nothing would select every run
    assert.equal(verify(['analyzed-sbom', GOOD_REF], { EXPECTED_RUN_URI_PREFIX: '' }).status, 2);
  });
});

describe('the SBOM attested and the SBOM attached', { skip: LINUX_ONLY }, () => {
  const SBOM_KINDS = ['analyzed-sbom', 'build-sbom'];

  test('are the same JSON whatever the order of the keys and the layout of the text', () => {
    for (const kind of SBOM_KINDS) {
      assert.equal(verify([kind, GOOD_REF]).status, 0, kind);
    }
  });

  test('are not the same when the components differ, though the VSIX, the type and the phase are right', () => {
    for (const kind of SBOM_KINDS) {
      const result = verify([kind, GOOD_REF], { STUB_COMPONENTS: JSON.stringify([{ name: 'other' }]) });
      assert.equal(result.status, 1, kind);
      assert.match(result.stderr, /No attestation of predicate type \S+ holds the SBOM .* as its predicate/);
    }
    assert.equal(verify(['all', GOOD_REF], { STUB_COMPONENTS: '[]' }).status, 1);
  });

  test('are not the same when the attached file is changed after the build', () => {
    const file = path.join(workDirectory, 'x.analyzed-sbom.cdx.json');
    try {
      writeFileSync(file, JSON.stringify({ ...SBOM_FILES['x.analyzed-sbom.cdx.json'], components: [{ name: 'a' }, { name: 'added' }] }));
      assert.equal(verify(['analyzed-sbom', GOOD_REF]).status, 1);
      assert.equal(verify(['build-sbom', GOOD_REF]).status, 0);
    } finally {
      writeSbomFiles();
    }
  });

  test('are not the same when the attached file holds a second JSON value after the right one, or none', () => {
    const file = path.join(workDirectory, 'x.analyzed-sbom.cdx.json');
    try {
      writeFileSync(file, `${JSON.stringify(SBOM_FILES['x.analyzed-sbom.cdx.json'])}\n${JSON.stringify({ appended: true })}\n`);
      const appended = verify(['analyzed-sbom', GOOD_REF]);
      assert.equal(appended.status, 1);
      assert.match(appended.stderr, /must be exactly one JSON value/);

      writeFileSync(file, `${JSON.stringify(SBOM_FILES['x.analyzed-sbom.cdx.json'])}${JSON.stringify(SBOM_FILES['x.analyzed-sbom.cdx.json'])}`);
      assert.equal(verify(['analyzed-sbom', GOOD_REF]).status, 1);

      writeFileSync(file, '\n');
      assert.equal(verify(['analyzed-sbom', GOOD_REF]).status, 1);
    } finally {
      writeSbomFiles();
    }
  });

  test('are not the same when the BOM names another lifecycle phase besides the right one', () => {
    for (const kind of SBOM_KINDS) {
      assert.equal(verify([kind, GOOD_REF], { STUB_EXTRA_LIFECYCLE: ',{"phase":"operations"}' }).status, 1, kind);
    }
  });

  test('cannot be compared when the attached file is missing or is not JSON', () => {
    const file = path.join(workDirectory, 'x.build-sbom.cdx.json');
    try {
      rmSync(file);
      const missing = verify(['build-sbom', GOOD_REF]);
      assert.equal(missing.status, 1);
      assert.match(missing.stderr, /is not there to compare with the attestation/);
      writeFileSync(file, 'not json');
      assert.equal(verify(['build-sbom', GOOD_REF]).status, 1);
    } finally {
      writeSbomFiles();
    }
  });
});

describe('the refusal the rehearsal expects', { skip: LINUX_ONLY }, () => {
  test('is seen for all four kinds under errexit, none of them stopping the step', () => {
    const result = verify(['expect-refusal', WRONG_REF]);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.matchAll(/Refused as expected: (\S+) for/g).map((match) => match[1]).toArray(), KINDS);
  });

  test('fails when a verification is not refused, naming it', () => {
    const result = verify(['expect-refusal', GOOD_REF]);
    assert.equal(result.status, 1);
    for (const kind of KINDS) {
      assert.ok(result.stderr.includes(`::error::${kind} for ${GOOD_REF} ended with status 0, not the refusal (3)`));
    }
  });

  test('fails when a verification fails for another reason', () => {
    const result = verify(['expect-refusal', WRONG_REF], { STUB_GH_ERROR: 'Error: HTTP 404: Not Found' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /::error::provenance for .* ended with status 1, not the refusal \(3\)/);
    assert.match(result.stdout, /Refused as expected: cosign/);
  });

  test('is the same without errexit', () => {
    assert.equal(verify(['expect-refusal', WRONG_REF], {}, { errexit: false }).status, 0);
    assert.equal(verify(['provenance', WRONG_REF], {}, { errexit: false }).status, 3);
  });
});

describe('the scripts and workflows of the release path', () => {
  function filesUnder(directory) {
    return readdirSync(directory).flatMap((name) => {
      const file = path.join(directory, name);
      return statSync(file).isDirectory() ? filesUnder(file) : [file];
    });
  }

  test('read no exit status on a line after a bare command, which errexit would end first', () => {
    const files = [
      ...filesUnder(path.join(repositoryRoot, '.github')),
      ...filesUnder(path.join(repositoryRoot, '.husky')),
    ].filter((file) => /\.(ya?ml|sh)$|pre-commit$|pre-push$|commit-msg$/.test(file));
    assert.ok(files.length > 0);
    const offenders = files.filter((file) => readFileSync(file, 'utf8').split('\n').some((line) => /^\s*\w+=\$\?$|^\s*if \[ \$\? /.test(line)));
    assert.deepEqual(offenders, []);
  });

  test('the rehearsal runs the refusal check through the script', () => {
    const rehearsal = readFileSync(path.join(repositoryRoot, '.github', 'workflows', 'release-rehearsal.yml'), 'utf8');
    assert.match(rehearsal, /verify\.sh|VERIFY_SCRIPT" expect-refusal/);
  });
});
