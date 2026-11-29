/**
 * The command line entries must do their work however they are started, a path
 * through a symbolic link included: a script that ran nothing and exited with 0
 * would pass a VSIX unchecked. Each entry is started here by a path through a link
 * to the scripts directory (and the temporary directory itself is a path through a
 * link on macOS).
 *
 * Run: pnpm run test:scripts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildExpectedEntries } from '../lib/vsix-contents.mjs';
import { buildZip } from './helpers/zip-fixtures.mjs';

const scriptsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workDirectory = mkdtempSync(path.join(tmpdir(), 'cli-symlink-'));
const scriptsLink = path.join(workDirectory, 'linked', 'scripts');

mkdirSync(path.dirname(scriptsLink));
symlinkSync(scriptsDirectory, scriptsLink, 'junction');

after(() => {
  rmSync(workDirectory, { recursive: true });
});

function run(script, args) {
  return spawnSync(process.execPath, [path.join(scriptsLink, script), ...args], { encoding: 'utf8' });
}

function writeVsix(fileName, extraEntries = []) {
  const vsixPath = path.join(workDirectory, fileName);
  const manifest = JSON.stringify({ name: 'linked', version: '1.0.0', publisher: 'p', license: 'MIT', repository: { url: 'https://example.invalid/r.git' } });
  const entries = [...buildExpectedEntries(), ...extraEntries];
  writeFileSync(vsixPath, buildZip(entries.map((name) => ({ name, data: name === 'extension/package.json' ? manifest : `content of ${name}` }))));
  return vsixPath;
}

test('the contents check verifies a VSIX when started through a link, and refuses a bad one', () => {
  const verified = run('verify-vsix-contents.mjs', [writeVsix('good.vsix')]);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(verified.stdout, /VSIX contents verified/);

  const refused = run('verify-vsix-contents.mjs', [writeVsix('bad.vsix', ['extension/out/test/a.test.js'])]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /unexpected: extension\/out\/test\/a\.test\.js/);
});

test('the SBOM generator writes the BOM when started through a link, and nothing for a bad VSIX', () => {
  const outputPath = path.join(workDirectory, 'linked-sbom.json');
  const written = run('generate-analyzed-sbom.mjs', [writeVsix('sbom.vsix'), outputPath]);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(JSON.parse(readFileSync(outputPath, 'utf8')).bomFormat, 'CycloneDX');

  const refusedPath = path.join(workDirectory, 'linked-refused.json');
  const refused = run('generate-analyzed-sbom.mjs', [writeVsix('sbom-bad.vsix', ['extension/out/test/a.test.js']), refusedPath]);
  assert.equal(refused.status, 1);
  assert.equal(existsSync(refusedPath), false);
});

test('the package entry refuses arguments when started through a link', () => {
  const result = run('package.mjs', ['--out', 'x.vsix']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /pnpm run package takes no arguments/);
});
