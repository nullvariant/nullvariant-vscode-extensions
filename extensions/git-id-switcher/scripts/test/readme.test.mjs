/**
 * Tests of the README generator: each link transformation does what its comment says, the
 * command writes the README of an extension from its English README, and the README of this
 * extension is what the generator makes of its English README. The command runs on a fixture
 * extension in a temporary directory, so no test writes a file of the repository; the check of
 * the real README only reads it.
 *
 * Run: pnpm run test:scripts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { extensionDirectory } from '../lib/paths.mjs';
import { applyTransformations, AUTO_GENERATED_HEADER } from '../lib/readme.mjs';

const BASE = 'https://github.com/nullvariant/nullvariant-vscode-extensions/blob/main';
const workDirectory = mkdtempSync(path.join(tmpdir(), 'readme-'));

after(() => {
  rmSync(workDirectory, { recursive: true });
});

/** An extension in a temporary directory: its English README when `englishReadme` is given, and nothing else. */
function makeExtension(name, englishReadme) {
  const directory = path.join(workDirectory, name);
  mkdirSync(directory, { recursive: true });
  if (englishReadme !== undefined) {
    mkdirSync(path.join(directory, 'docs', 'i18n', 'en'), { recursive: true });
    writeFileSync(path.join(directory, 'docs', 'i18n', 'en', 'README.md'), englishReadme);
  }
  return directory;
}

/** Runs the command of this extension on the extension in `directory`. */
function runGenerator(directory) {
  return spawnSync(process.execPath, [path.join(extensionDirectory, 'scripts', 'generate-root-readme.mjs'), directory], { encoding: 'utf8' });
}

test('turns the relative link of a language README into an absolute URL', () => {
  assert.equal(
    applyTransformations('<a href="../ja/README.md">ja</a> <a href="../pt-BR/README.md">pt</a>'),
    `<a href="${BASE}/extensions/git-id-switcher/docs/i18n/ja/README.md">ja</a> <a href="${BASE}/extensions/git-id-switcher/docs/i18n/pt-BR/README.md">pt</a>`
  );
});

test('turns the links to LANGUAGES.md, CONTRIBUTING.md, LICENSE and DESIGN_PHILOSOPHY.md into absolute URLs', () => {
  assert.equal(
    applyTransformations('href="../../LANGUAGES.md"'),
    `href="${BASE}/extensions/git-id-switcher/docs/LANGUAGES.md"`
  );
  assert.equal(applyTransformations('[CONTRIBUTING.md](../../CONTRIBUTING.md)'), `[CONTRIBUTING.md](${BASE}/CONTRIBUTING.md)`);
  assert.equal(applyTransformations('[LICENSE](../../LICENSE)'), `[LICENSE](${BASE}/LICENSE)`);
  assert.equal(
    applyTransformations('(../../DESIGN_PHILOSOPHY.md)'),
    `(${BASE}/extensions/git-id-switcher/docs/DESIGN_PHILOSOPHY.md)`
  );
  assert.equal(
    applyTransformations('href="../../DESIGN_PHILOSOPHY.md"'),
    `href="${BASE}/extensions/git-id-switcher/docs/DESIGN_PHILOSOPHY.md"`
  );
});

test('drops the -en suffix of image names, and leaves other text as it is', () => {
  assert.equal(applyTransformations('demo-en.png and other-en.png'), 'demo.png and other.png');
  assert.equal(applyTransformations('plain text, [a link](https://example.com)'), 'plain text, [a link](https://example.com)');
});

test('the command writes the README of the extension it is given, from its English README, and says where from', () => {
  const english = '<a href="../ja/README.md">ja</a> ![demo](demo-en.png)\n';
  const directory = makeExtension('writes', english);
  const result = runGenerator(directory);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    `✅ Generated ${path.join(directory, 'README.md')}\n   Source: ${path.join(directory, 'docs', 'i18n', 'en', 'README.md')}\n`
  );
  assert.equal(readFileSync(path.join(directory, 'README.md'), 'utf8'), AUTO_GENERATED_HEADER + applyTransformations(english));
});

test('the command replaces a README that was edited by hand', () => {
  const directory = makeExtension('replaces', 'English\n');
  writeFileSync(path.join(directory, 'README.md'), 'edited by hand\n');
  assert.equal(runGenerator(directory).status, 0);
  assert.equal(readFileSync(path.join(directory, 'README.md'), 'utf8'), `${AUTO_GENERATED_HEADER}English\n`);
});

test('the command fails without an English README, says so, and writes no README', () => {
  const directory = makeExtension('no-source');
  const result = runGenerator(directory);

  assert.equal(result.status, 1);
  assert.equal(result.stderr, `Error: Source file not found: ${path.join(directory, 'docs', 'i18n', 'en', 'README.md')}\n`);
  assert.equal(existsSync(path.join(directory, 'README.md')), false);
});

test('the README of the extension is the header and the transformed English README', () => {
  const source = readFileSync(path.join(extensionDirectory, 'docs', 'i18n', 'en', 'README.md'), 'utf8');
  const generated = readFileSync(path.join(extensionDirectory, 'README.md'), 'utf8');
  assert.equal(generated, AUTO_GENERATED_HEADER + applyTransformations(source));
});
