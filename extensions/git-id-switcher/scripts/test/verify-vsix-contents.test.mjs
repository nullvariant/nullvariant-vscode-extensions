/**
 * Tests of the VSIX contents check: each way a VSIX can differ from the
 * expected set must fail. Most tests simulate the VSIX by its entry list,
 * built from the expected set of the extension in this repository; the zip
 * tests write real zip files, with repeated paths, alias names, comments,
 * compression and truncated directories, and read them with the same reader as
 * the check.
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
import { extensionDirectory } from '../lib/paths.mjs';
import {
  assertExpectedEntries,
  buildExpectedEntries,
  findContentMismatches,
  readManifest,
  readZipEntries,
  verifyVsixContents,
  vsixPathOf,
} from '../lib/vsix-contents.mjs';
import { buildZip, unicodePathField } from './helpers/zip-fixtures.mjs';

const scriptsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const verifyScript = path.join(scriptsDirectory, 'verify-vsix-contents.mjs');
const expectedEntries = buildExpectedEntries();
const entryPoint = 'extension/out/core/extension.js';
const workDirectory = mkdtempSync(path.join(tmpdir(), 'verify-vsix-'));

after(() => {
  rmSync(workDirectory, { recursive: true });
});

function mismatchesOf(vsixEntries) {
  return findContentMismatches({ vsixEntries, expectedEntries });
}

function firstEntryMatching(pattern) {
  const entry = expectedEntries.find((candidate) => pattern.test(candidate));
  assert.ok(entry, `no expected entry matches ${pattern}`);
  return entry;
}

function writeVsix(fileName, content) {
  const vsixPath = path.join(workDirectory, fileName);
  writeFileSync(vsixPath, content);
  return vsixPath;
}

function runVerify(vsixPath) {
  return spawnSync(process.execPath, [verifyScript, vsixPath], { encoding: 'utf8' });
}

/** An extension directory written for a test: `package.json`, `src/` files and other files. */
function makeExtension(name, { manifest, sources = ['core/extension.ts'], files = {} }) {
  const directory = path.join(workDirectory, name);
  mkdirSync(path.join(directory, 'src'), { recursive: true });
  const fullManifest = { name: 'demo', version: '1.0.0', icon: 'images/icon.png', ...manifest };
  writeFileSync(path.join(directory, 'package.json'), JSON.stringify(fullManifest));
  for (const source of sources) {
    const sourcePath = path.join(directory, 'src', source);
    mkdirSync(path.dirname(sourcePath), { recursive: true });
    writeFileSync(sourcePath, '');
  }
  for (const [file, content] of Object.entries(files)) {
    const filePath = path.join(directory, file);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
  }
  return directory;
}

describe('the expected entries', () => {
  test('hold compiled runtime files, translations and the files vsce adds', () => {
    assert.ok(expectedEntries.includes(entryPoint));
    assert.ok(expectedEntries.includes('extension/package.nls.json'));
    assert.ok(expectedEntries.includes('extension/l10n/bundle.l10n.json'));
    assert.ok(expectedEntries.includes('extension/readme.md'));
    assert.ok(expectedEntries.includes('extension.vsixmanifest'));
    assert.ok(expectedEntries.every((entry) => !entry.includes('out/test/')));
  });

  test('hold every literal entry of package.json files, as vsce names it, and the icon', () => {
    const manifest = readManifest();
    const literal = manifest.files.filter((pattern) => !/[*?![(]/.test(pattern));
    assert.ok(literal.length > 0);
    const packedNames = { 'CHANGELOG.md': 'changelog.md', LICENSE: 'LICENSE.txt' };
    for (const file of literal) {
      assert.ok(expectedEntries.includes(`extension/${packedNames[file] ?? file}`), file);
    }
    assert.ok(expectedEntries.includes(`extension/${manifest.icon}`));
  });

  test('hold no entry that package.json files does not name or src does not yield', () => {
    const manifest = readManifest();
    const named = new Set([
      ...manifest.files.filter((pattern) => !/[*?![(]/.test(pattern)).map((file) => file.replace('CHANGELOG.md', 'changelog.md').replace(/^LICENSE$/, 'LICENSE.txt')),
      'package.json',
      'readme.md',
    ]);
    const extra = expectedEntries
      .filter((entry) => entry.startsWith('extension/') && !entry.startsWith('extension/out/'))
      .map((entry) => entry.slice('extension/'.length))
      .filter((file) => !named.has(file) && !file.startsWith('l10n/') && !file.startsWith('package.nls'));
    assert.deepEqual(extra, []);
  });

  test('turn a source file into its compiled file, and leave declarations and top-level tests out', () => {
    const directory = makeExtension('boundaries', {
      manifest: { files: ['out/!(test)/**/*.js'] },
      sources: ['core/extension.ts', 'core/types.d.ts', 'test/helper.ts', 'x/test/inner.ts', 'x/notes.txt'],
    });
    const entries = buildExpectedEntries(directory);
    assert.ok(entries.includes('extension/out/core/extension.js'));
    assert.ok(entries.includes('extension/out/x/test/inner.js'));
    assert.ok(entries.every((entry) => !entry.includes('types')));
    assert.ok(entries.every((entry) => !entry.includes('out/test/')));
    assert.ok(entries.every((entry) => !entry.includes('notes')));
  });

  test('expand a pattern with one star in its last segment, and only what matches', () => {
    const directory = makeExtension('patterns', {
      manifest: { files: ['out/!(test)/**/*.js', 'package.nls*.json', 'l10n/*.json'] },
      files: {
        'package.nls.json': '{}',
        'package.nls.ja.json': '{}',
        'package.nls.txt': 'x',
        'package.json.bak': 'x',
        'l10n/bundle.l10n.json': '{}',
        'l10n/readme.txt': 'x',
        'l10n/sub/deep.json': '{}',
      },
    });
    const entries = buildExpectedEntries(directory);
    assert.ok(entries.includes('extension/package.nls.json'));
    assert.ok(entries.includes('extension/package.nls.ja.json'));
    assert.ok(entries.includes('extension/l10n/bundle.l10n.json'));
    for (const absent of ['package.nls.txt', 'package.json.bak', 'l10n/readme.txt', 'l10n/sub/deep.json']) {
      assert.ok(!entries.includes(`extension/${absent}`), absent);
    }
  });

  test('refuse a files pattern they cannot expand, a missing folder, a missing icon and no sources', () => {
    assert.throws(
      () => buildExpectedEntries(makeExtension('bad-pattern', { manifest: { files: ['a/*/b.json'] } })),
      /unsupported pattern in package\.json files: a\/\*\/b\.json/
    );
    assert.throws(
      () => buildExpectedEntries(makeExtension('two-stars', { manifest: { files: ['*.*'] } })),
      /unsupported pattern/
    );
    assert.throws(
      () => buildExpectedEntries(makeExtension('no-l10n', { manifest: { files: ['l10n/*.json'] } })),
      /l10n\/ not found/
    );
    assert.throws(
      () => buildExpectedEntries(makeExtension('no-icon', { manifest: { icon: '' } })),
      /package\.json has no icon/
    );
    assert.throws(
      () => buildExpectedEntries(makeExtension('no-ts', { manifest: {}, sources: [] })),
      /src\/ yields no compiled runtime file/
    );
    assert.throws(() => buildExpectedEntries(path.join(workDirectory, 'does-not-exist')), /src\/ not found/);
  });
});

describe('the entry list', () => {
  test('passes when the entries are exactly the expected set', () => {
    assert.deepEqual(mismatchesOf([...expectedEntries]), {
      unexpectedEntries: [],
      missingEntries: [],
      duplicateEntries: [],
    });
  });

  test('fails when a compiled test is added', () => {
    const { unexpectedEntries, missingEntries } = mismatchesOf([...expectedEntries, 'extension/out/test/sshSigning.test.js']);
    assert.deepEqual(unexpectedEntries, ['extension/out/test/sshSigning.test.js']);
    assert.deepEqual(missingEntries, []);
  });

  test('fails when a compiled runtime file is removed', () => {
    const removed = firstEntryMatching(/^extension\/out\/ssh\/.*\.js$/);
    const { unexpectedEntries, missingEntries } = mismatchesOf(expectedEntries.filter((entry) => entry !== removed));
    assert.deepEqual(unexpectedEntries, []);
    assert.deepEqual(missingEntries, [removed]);
  });

  test('fails when a compiled file without a source is added', () => {
    const { unexpectedEntries } = mismatchesOf([...expectedEntries, 'extension/out/ssh/removedSource.js']);
    assert.deepEqual(unexpectedEntries, ['extension/out/ssh/removedSource.js']);
  });

  test('fails when a file that is not expected is added', () => {
    for (const entry of ['extension/tsconfig.tsbuildinfo', 'extension/out/core/extension.js.map', 'extension/.c8rc.json']) {
      const { unexpectedEntries } = mismatchesOf([...expectedEntries, entry]);
      assert.deepEqual(unexpectedEntries, [entry]);
    }
  });

  test('fails when a translation is removed', () => {
    for (const pattern of [/^extension\/package\.nls\..+\.json$/, /^extension\/l10n\/.+\.json$/]) {
      const removed = firstEntryMatching(pattern);
      const { unexpectedEntries, missingEntries } = mismatchesOf(expectedEntries.filter((entry) => entry !== removed));
      assert.deepEqual(unexpectedEntries, []);
      assert.deepEqual(missingEntries, [removed]);
    }
  });

  test('fails when the entry point is listed twice, once however often it is repeated', () => {
    const { unexpectedEntries, missingEntries, duplicateEntries } = mismatchesOf([...expectedEntries, entryPoint]);
    assert.deepEqual(unexpectedEntries, []);
    assert.deepEqual(missingEntries, []);
    assert.deepEqual(duplicateEntries, [entryPoint]);
    assert.deepEqual(mismatchesOf([...expectedEntries, entryPoint, entryPoint]).duplicateEntries, [entryPoint]);
  });

  test('prints each difference and throws', () => {
    assert.throws(
      () => assertExpectedEntries([...expectedEntries, 'extension/out/test/a.test.js']),
      /1 unexpected, 0 missing, 0 duplicate/
    );
    assert.match(assertExpectedEntries([...expectedEntries]), /^VSIX contents verified: \d+ compiled runtime files/);
  });
});

describe('the zip reader', () => {
  test('lists the entries of a zip in order, a repeated path included, with the digest of each', async () => {
    const zip = buildZip([
      { name: 'a.txt', data: 'alpha' },
      { name: 'dir/b.txt', data: 'beta' },
      { name: 'a.txt', data: 'gamma' },
    ]);
    const entries = await readZipEntries(zip);
    assert.deepEqual(
      entries.map((entry) => entry.name),
      ['a.txt', 'dir/b.txt', 'a.txt']
    );
    assert.equal(entries[0].sha256, '8ed3f6ad685b959ead7022518e1af76cd816f8e8ec7ccdda1ed4018e8f2223f8');
  });

  test('reads a deflated entry to the same digest as the stored one', async () => {
    const content = 'a'.repeat(5000);
    const [stored] = await readZipEntries(buildZip([{ name: 'x', data: content }]));
    const [deflated] = await readZipEntries(buildZip([{ name: 'x', data: content, deflate: true }]));
    assert.equal(deflated.sha256, stored.sha256);
  });

  test('reads a directory entry by its name, with no digest', async () => {
    const [entry] = await readZipEntries(buildZip(['extension/out/']));
    assert.deepEqual(entry, { name: 'extension/out/', sha256: undefined });
  });

  test('reads an empty zip as no entries', async () => {
    assert.deepEqual(await readZipEntries(buildZip([])), []);
  });

  test('lists an entry under its Unicode Path name, the name a reader uses', async () => {
    const hiddenName = 'extension/out/test/hidden.test.js';
    const zip = buildZip([{ name: entryPoint, extra: unicodePathField(entryPoint, hiddenName) }]);
    const entries = await readZipEntries(zip);
    assert.deepEqual(
      entries.map((entry) => entry.name),
      [hiddenName]
    );
  });

  test('keeps the header name when the Unicode Path field does not match it', async () => {
    const zip = buildZip([{ name: entryPoint, extra: unicodePathField(entryPoint, 'extension/out/test/hidden.test.js', 0) }]);
    const entries = await readZipEntries(zip);
    assert.deepEqual(
      entries.map((entry) => entry.name),
      [entryPoint]
    );
  });

  test('reads backslashes as slashes, and keeps case as it is', async () => {
    const zip = buildZip([String.raw`extension\out\core\extension.js`, 'Extension/out/core/Extension.js']);
    const entries = await readZipEntries(zip);
    assert.deepEqual(
      entries.map((entry) => entry.name),
      [entryPoint, 'Extension/out/core/Extension.js']
    );
  });

  test('refuses a zip whose comment holds an end of central directory signature that does not end the file', async () => {
    const fakeEnd = Buffer.alloc(30);
    fakeEnd.writeUInt32LE(0x06_05_4B_50, 0);
    await assert.rejects(readZipEntries(buildZip(['a.txt'], { comment: fakeEnd })), /comment length/i);
  });

  test('lists a zip whose comment is a complete end record as that record says: no entries', async () => {
    const fakeEnd = Buffer.alloc(22);
    fakeEnd.writeUInt32LE(0x06_05_4B_50, 0);
    assert.deepEqual(await readZipEntries(buildZip(['a.txt'], { comment: fakeEnd })), []);
  });

  test('does not list a zip with a truncated central directory as the zip it was', async () => {
    const names = expectedEntries;
    const whole = buildZip(names);
    const endStart = whole.length - 22;
    const lastEntryStart = endStart - (46 + names.at(-1).length);
    const cases = {
      'without the end record': whole.subarray(0, endStart),
      'cut inside the last entry': Buffer.concat([whole.subarray(0, endStart - 8), whole.subarray(endStart)]),
      'more entries declared than present': (() => {
        const declared = Buffer.from(whole);
        declared.writeUInt16LE(names.length + 2, endStart + 10);
        return declared;
      })(),
      'a last entry whose extra field runs past the end record': (() => {
        const long = Buffer.from(whole);
        long.writeUInt16LE(500, lastEntryStart + 30);
        return long;
      })(),
    };
    for (const [description, content] of Object.entries(cases)) {
      let isSameNames = false;
      try {
        const listed = await readZipEntries(content);
        isSameNames = JSON.stringify(listed.map((entry) => entry.name)) === JSON.stringify(names);
      } catch {
        // A reader that refuses the zip does not list it as the zip it was
      }
      assert.ok(!isSameNames, description);
      const result = runVerify(writeVsix('truncated.zip', content));
      assert.equal(result.status, 1, description);
    }
  });
});

describe('the command', () => {
  test('passes a zip of exactly the expected entries', async () => {
    const vsixPath = writeVsix('exact.vsix', buildZip(expectedEntries));
    assert.match(await verifyVsixContents(vsixPath), /^VSIX contents verified: \d+ compiled runtime files/);
    const result = runVerify(vsixPath);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /VSIX contents verified: \d+ compiled runtime files, no compiled tests or development files/);
  });

  test('fails, naming the path, when the entry point is in the zip twice', () => {
    const result = runVerify(writeVsix('duplicate.vsix', buildZip([...expectedEntries, entryPoint])));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /duplicate: extension\/out\/core\/extension\.js/);
    assert.match(result.stderr, /::error::VSIX contents differ from the expected set \(0 unexpected, 0 missing, 1 duplicate\)/);
  });

  test('fails when a backslash name and a slash name are one path', () => {
    const entries = expectedEntries.filter((entry) => entry !== entryPoint);
    const result = runVerify(writeVsix('alias-duplicate.vsix', buildZip([...entries, entryPoint, String.raw`extension\out\core\extension.js`])));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /duplicate: extension\/out\/core\/extension\.js/);
  });

  test('fails on a directory entry, a changed case and an empty zip', () => {
    const withDirectory = runVerify(writeVsix('directory.vsix', buildZip([...expectedEntries, 'extension/out/'])));
    assert.match(withDirectory.stderr, /unexpected: extension\/out\//);

    const changedCase = expectedEntries.map((entry) => (entry === entryPoint ? entry.toUpperCase() : entry));
    const withCase = runVerify(writeVsix('case.vsix', buildZip(changedCase)));
    assert.match(withCase.stderr, /unexpected: EXTENSION\/OUT\/CORE\/EXTENSION\.JS/);
    assert.match(withCase.stderr, /missing: extension\/out\/core\/extension\.js/);

    const empty = runVerify(writeVsix('empty.vsix', buildZip([])));
    assert.equal(empty.status, 1);
    assert.match(empty.stderr, /0 unexpected, \d+ missing, 0 duplicate/);
  });

  test('fails when the zip holds a compiled test', () => {
    const result = runVerify(writeVsix('test-included.vsix', buildZip([...expectedEntries, 'extension/out/test/sshSigning.test.js'])));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unexpected: extension\/out\/test\/sshSigning\.test\.js/);
  });

  test('fails on an entry whose Unicode Path name is not expected', () => {
    const entries = expectedEntries.map((name) =>
      name === entryPoint ? { name, extra: unicodePathField(name, 'extension/out/test/hidden.test.js') } : name
    );
    const result = runVerify(writeVsix('alias.vsix', buildZip(entries)));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /unexpected: extension\/out\/test\/hidden\.test\.js/);
    assert.match(result.stderr, /missing: extension\/out\/core\/extension\.js/);
  });

  test('tells a file that is not a zip, a file that does not exist and a bad call apart', () => {
    const notZip = runVerify(writeVsix('not-a-zip.vsix', 'not a zip'));
    assert.equal(notZip.status, 1);
    assert.match(notZip.stderr, /::error::End of central directory record signature not found/);

    const missing = runVerify(path.join(workDirectory, 'no-such-file.vsix'));
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /::error::ENOENT: no such file or directory/);

    for (const args of [[], ['a.vsix', 'b.vsix']]) {
      const result = spawnSync(process.execPath, [verifyScript, ...args], { encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /::error::usage: node scripts\/verify-vsix-contents\.mjs <path-to\.vsix>/);
    }
  });

  test('has the VSIX path pnpm run package writes', () => {
    const manifest = readManifest();
    assert.equal(vsixPathOf(), path.join(extensionDirectory, `${manifest.name}-${manifest.version}.vsix`));
    assert.ok(readFileSync(path.join(extensionDirectory, 'package.json'), 'utf8').includes('"package": "node scripts/package.mjs"'));
  });
});
