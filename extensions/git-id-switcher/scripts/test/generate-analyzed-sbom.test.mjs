/**
 * Tests of the analyzed BOM: it describes exactly the entries of a VSIX that
 * passes the contents check, with the digest of each, and no other VSIX gets one.
 * Every entry of the test VSIX holds content of its own, unlike its name, so a
 * digest taken of a name instead of the content is caught.
 *
 * Run: pnpm run test:scripts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as fc from 'fast-check';
import { buildAnalyzedSbom, generateAnalyzedSbom, parseVsixManifest, serialNumberOf, uuidV5 } from '../lib/analyzed-sbom.mjs';
import { buildExpectedEntries, compareCodeUnits, readManifest } from '../lib/vsix-contents.mjs';
import { buildZip } from './helpers/zip-fixtures.mjs';

const scriptsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const generateScript = path.join(scriptsDirectory, 'generate-analyzed-sbom.mjs');
const expectedEntries = buildExpectedEntries();
const workDirectory = mkdtempSync(path.join(tmpdir(), 'analyzed-sbom-'));
const UUID_V5_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA256_HEX = fc.stringMatching(/^[0-9a-f]{64}$/);

after(() => {
  rmSync(workDirectory, { recursive: true });
});

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

const MANIFEST_ENTRY = 'extension/package.json';

/** The package.json the test VSIX holds, unlike the one of the working tree in name, version and the rest. */
const vsixManifest = {
  name: 'packed-name',
  version: '9.8.7',
  publisher: 'packed-publisher',
  license: 'Apache-2.0',
  repository: { type: 'git', url: 'https://example.invalid/packed.git' },
};

/** The content the test VSIX holds for an entry: never its name, and valid JSON for its package.json. */
function contentOf(name, salt = '', manifest = vsixManifest) {
  return name === MANIFEST_ENTRY
    ? JSON.stringify({ ...manifest, salt })
    : `content #${salt} of the entry at ${name.length} characters, ${name.split('').toReversed().join('')}`;
}

function writeVsix(fileName, names, { salt = '', deflate = false, manifest = vsixManifest, manifestText } = {}) {
  const vsixPath = path.join(workDirectory, fileName);
  writeFileSync(
    vsixPath,
    buildZip(
      names.map((name) => ({
        name,
        data: name === MANIFEST_ENTRY && manifestText !== undefined ? manifestText : contentOf(name, salt, manifest),
        deflate,
      }))
    )
  );
  return vsixPath;
}

describe('the analyzed BOM of a VSIX', () => {
  test('describes every entry with the SHA-256 of its content, not of its name', async () => {
    const sbom = await generateAnalyzedSbom(writeVsix('exact.vsix', expectedEntries));

    assert.equal(sbom.bomFormat, 'CycloneDX');
    assert.equal(sbom.specVersion, '1.6');
    assert.equal(sbom.components.length, expectedEntries.length);
    assert.deepEqual(
      sbom.components.map((component) => component.name).toSorted(compareCodeUnits),
      expectedEntries.toSorted(compareCodeUnits)
    );
    for (const component of sbom.components) {
      assert.equal(component.type, 'file');
      assert.deepEqual(component.hashes, [{ alg: 'SHA-256', content: sha256Hex(contentOf(component.name)) }]);
      assert.notEqual(component.hashes[0].content, sha256Hex(component.name));
    }
  });

  test('takes the digest of a deflated entry from its content as well', async () => {
    const stored = await generateAnalyzedSbom(writeVsix('stored.vsix', expectedEntries));
    const deflated = await generateAnalyzedSbom(writeVsix('deflated.vsix', expectedEntries, { deflate: true }));
    assert.deepEqual(deflated.components, stored.components);
  });

  test('is a post-build BOM of the VSIX itself, with no library and no timestamp', async () => {
    const vsixPath = writeVsix('metadata.vsix', expectedEntries);
    const sbom = await generateAnalyzedSbom(vsixPath);

    assert.deepEqual(sbom.metadata.lifecycles, [{ phase: 'post-build' }]);
    assert.equal(sbom.metadata.timestamp, undefined);
    assert.equal(sbom.metadata.component.type, 'application');
    assert.equal(sbom.metadata.component.name, vsixManifest.name);
    assert.deepEqual(sbom.metadata.component.hashes, [{ alg: 'SHA-256', content: sha256Hex(readFileSync(vsixPath)) }]);
    assert.ok(sbom.components.every((component) => component.type !== 'library'));
    assert.deepEqual(sbom.dependencies, [{ ref: sbom.metadata.component['bom-ref'], dependsOn: [] }]);
  });

  test('says what the package is from the package.json inside the VSIX, not from the working tree', async () => {
    const local = readManifest();
    assert.notEqual(local.version, vsixManifest.version);
    const sbom = await generateAnalyzedSbom(writeVsix('identity.vsix', expectedEntries));
    const component = sbom.metadata.component;

    assert.equal(component.name, vsixManifest.name);
    assert.equal(component.version, vsixManifest.version);
    assert.equal(component['bom-ref'], `${vsixManifest.name}@${vsixManifest.version}`);
    assert.deepEqual(component.supplier, { name: vsixManifest.publisher });
    assert.deepEqual(component.licenses, [{ license: { id: vsixManifest.license } }]);
    assert.deepEqual(component.externalReferences, [{ type: 'vcs', url: vsixManifest.repository.url }]);
    assert.notEqual(component.name, local.name);
    assert.deepEqual(sbom.dependencies, [{ ref: `${vsixManifest.name}@${vsixManifest.version}`, dependsOn: [] }]);
  });

  test('takes the version of a VSIX of another version, and refuses it when another is expected', async () => {
    const otherVersion = writeVsix('other-version.vsix', expectedEntries, { manifest: { ...vsixManifest, version: '0.0.1' } });
    const unchecked = await generateAnalyzedSbom(otherVersion);
    const checked = await generateAnalyzedSbom(otherVersion, { expectedVersion: '0.0.1' });
    assert.equal(unchecked.metadata.component.version, '0.0.1');
    assert.equal(checked.metadata.component.version, '0.0.1');
    await assert.rejects(generateAnalyzedSbom(otherVersion, { expectedVersion: '1.2.3' }), /holds version 0\.0\.1, not the expected 1\.2\.3/);
  });

  test('is refused for a package.json in the VSIX that is broken, incomplete or missing', async () => {
    const broken = writeVsix('broken-manifest.vsix', expectedEntries, { manifestText: '{ "name": ' });
    await assert.rejects(generateAnalyzedSbom(broken), /extension\/package\.json in the VSIX is not valid JSON/);

    const notAnObject = writeVsix('null-manifest.vsix', expectedEntries, { manifestText: 'null' });
    await assert.rejects(generateAnalyzedSbom(notAnObject), /has no name/);

    for (const field of ['name', 'version', 'publisher', 'license']) {
      const incomplete = writeVsix(`no-${field}.vsix`, expectedEntries, { manifest: { ...vsixManifest, [field]: undefined } });
      await assert.rejects(generateAnalyzedSbom(incomplete), new RegExp(`has no ${field}$`));
    }
    const noRepository = writeVsix('no-repository.vsix', expectedEntries, { manifest: { ...vsixManifest, repository: 'a string' } });
    await assert.rejects(generateAnalyzedSbom(noRepository), /has no repository\.url/);
    const emptyName = writeVsix('empty-name.vsix', expectedEntries, { manifest: { ...vsixManifest, name: '' } });
    await assert.rejects(generateAnalyzedSbom(emptyName), /has no name/);

    // Without the entry the contents check refuses the VSIX before the manifest is looked at
    const withoutManifest = writeVsix('no-manifest-entry.vsix', expectedEntries.filter((name) => name !== MANIFEST_ENTRY));
    await assert.rejects(generateAnalyzedSbom(withoutManifest), /differ from the expected set/);
    assert.throws(() => parseVsixManifest(undefined), /extension\/package\.json is not in the VSIX/);
  });

  test('declares its list of files complete, by references that exist once each', async () => {
    const sbom = await generateAnalyzedSbom(writeVsix('compositions.vsix', expectedEntries));
    const componentRefs = sbom.components.map((component) => component['bom-ref']);

    assert.equal(new Set(componentRefs).size, componentRefs.length);
    assert.equal(sbom.compositions.length, 1);
    assert.equal(sbom.compositions[0].aggregate, 'complete');
    assert.deepEqual(sbom.compositions[0].assemblies.toSorted(compareCodeUnits), componentRefs.toSorted(compareCodeUnits));
  });

  test('lists the files in the order of their names by code unit, with no sorting in the test', () => {
    const manifest = { ...readManifest() };
    const names = ['b.js', 'B.js', 'a.js', 'é.js', 'Z.js', 'a/b.js', 'a.js.map'];
    const sbom = buildAnalyzedSbom({
      manifest,
      vsixSha256: sha256Hex('x'),
      entries: names.map((name) => ({ name, sha256: sha256Hex(name) })),
    });
    assert.deepEqual(
      sbom.components.map((component) => component.name),
      ['B.js', 'Z.js', 'a.js', 'a.js.map', 'a/b.js', 'b.js', 'é.js']
    );
  });

  test('gives the same VSIX the same BOM, and another VSIX another serial number', async () => {
    const first = await generateAnalyzedSbom(writeVsix('same-1.vsix', expectedEntries));
    const second = await generateAnalyzedSbom(writeVsix('same-2.vsix', expectedEntries));
    assert.deepEqual(first, second);

    const changed = await generateAnalyzedSbom(writeVsix('changed.vsix', expectedEntries, { salt: 'another' }));
    assert.notEqual(changed.serialNumber, first.serialNumber);
  });

  test('is refused for a VSIX with a compiled test, a missing file or a repeated path', async () => {
    const withTest = writeVsix('with-test.vsix', [...expectedEntries, 'extension/out/test/a.test.js']);
    await assert.rejects(generateAnalyzedSbom(withTest), /differ from the expected set/);

    const missingOne = writeVsix('missing-one.vsix', expectedEntries.slice(1));
    await assert.rejects(generateAnalyzedSbom(missingOne), /differ from the expected set/);

    const repeated = writeVsix('repeated.vsix', [...expectedEntries, expectedEntries[0]]);
    await assert.rejects(generateAnalyzedSbom(repeated), /differ from the expected set/);
  });
});

describe('the serial number', () => {
  test('is the UUIDv5 of the RFC 9562 example for its namespace and name', () => {
    // RFC 9562 appendix A.4: the DNS namespace and the name www.example.com
    assert.equal(uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'www.example.com'), '2ed6657d-e927-568b-95e1-2665a8aea6a2');
  });

  test('is a version 5, variant RFC UUID of the digest, whatever the digest', () => {
    fc.assert(
      fc.property(SHA256_HEX, (digest) => {
        const serial = serialNumberOf(digest);
        assert.match(serial, /^urn:uuid:/);
        assert.match(serial.slice('urn:uuid:'.length), UUID_V5_PATTERN);
        assert.equal(serialNumberOf(digest), serial);
      })
    );
  });

  test('differs for two different digests', () => {
    fc.assert(
      fc.property(SHA256_HEX, SHA256_HEX, (left, right) => {
        fc.pre(left !== right);
        assert.notEqual(serialNumberOf(left), serialNumberOf(right));
      })
    );
  });
});

describe('the command', () => {
  test('writes the BOM, and says how many files it lists', () => {
    const vsixPath = writeVsix('command.vsix', expectedEntries);
    const outputPath = path.join(workDirectory, 'command.json');
    const written = spawnSync(process.execPath, [generateScript, vsixPath, outputPath], { encoding: 'utf8' });
    assert.equal(written.status, 0, written.stderr);
    assert.equal(JSON.parse(readFileSync(outputPath, 'utf8')).metadata.lifecycles[0].phase, 'post-build');
    assert.match(written.stdout, /Analyzed SBOM written: \d+ file components, no library component/);
  });

  test('refuses a VSIX of another version than the one given, and writes no output', () => {
    const vsixPath = writeVsix('command-version.vsix', expectedEntries);
    const outputPath = path.join(workDirectory, 'command-version.json');
    const refused = spawnSync(process.execPath, [generateScript, vsixPath, outputPath, '1.2.3'], { encoding: 'utf8' });
    assert.equal(refused.status, 1);
    assert.ok(refused.stderr.includes(`::error::The VSIX holds version ${vsixManifest.version}, not the expected 1.2.3`));
    assert.equal(existsSync(outputPath), false);

    const accepted = spawnSync(process.execPath, [generateScript, vsixPath, outputPath, vsixManifest.version], { encoding: 'utf8' });
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(JSON.parse(readFileSync(outputPath, 'utf8')).metadata.component.version, vsixManifest.version);
  });

  test('fails without the right arguments', () => {
    for (const args of [[], ['a.vsix'], ['a.vsix', 'b.json', '1.2.3', 'd']]) {
      const result = spawnSync(process.execPath, [generateScript, ...args], { encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /::error::usage: node scripts\/generate-analyzed-sbom\.mjs <path-to\.vsix> <output\.json> \[expected-version\]/);
    }
  });

  test('refuses a bad VSIX, says why, and writes no output', () => {
    const badVsix = writeVsix('command-bad.vsix', [...expectedEntries, 'extension/out/test/a.test.js']);
    const outputPath = path.join(workDirectory, 'refused.json');
    const refused = spawnSync(process.execPath, [generateScript, badVsix, outputPath], { encoding: 'utf8' });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /unexpected: extension\/out\/test\/a\.test\.js/);
    assert.match(refused.stderr, /::error::VSIX contents differ from the expected set/);
    assert.equal(existsSync(outputPath), false);
  });

  test('tells a file that is not a zip from a file that does not exist, and writes no output', () => {
    const notZip = path.join(workDirectory, 'not-a-zip.vsix');
    writeFileSync(notZip, 'not a zip');
    const outputPath = path.join(workDirectory, 'never.json');

    const notZipResult = spawnSync(process.execPath, [generateScript, notZip, outputPath], { encoding: 'utf8' });
    assert.equal(notZipResult.status, 1);
    assert.match(notZipResult.stderr, /::error::End of central directory record signature not found/);

    const missing = spawnSync(process.execPath, [generateScript, path.join(workDirectory, 'absent.vsix'), outputPath], {
      encoding: 'utf8',
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /::error::ENOENT: no such file or directory/);
    assert.equal(existsSync(outputPath), false);
  });
});
