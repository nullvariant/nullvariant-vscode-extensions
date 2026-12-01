/**
 * Tests of the entry point of `pnpm run package`: it refuses arguments before it
 * builds anything. Packaging itself, a clean build and the check of what it
 * wrote, is what `pnpm run package` does in CI; a test here would remove the
 * `out/` of whoever runs it, so it only runs the refusal, which touches nothing.
 *
 * Run: pnpm run test:scripts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extensionDirectory } from '../lib/paths.mjs';
import { vsixPathOf } from '../lib/vsix-contents.mjs';

const packageScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.mjs');
const workDirectory = mkdtempSync(path.join(tmpdir(), 'package-args-'));

after(() => {
  rmSync(workDirectory, { recursive: true });
});

test('refuses arguments, names them and the file it would write, and builds nothing', () => {
  const outBefore = existsSync(path.join(extensionDirectory, 'out'));
  const result = spawnSync(process.execPath, [packageScript, '--out', 'x.vsix'], { encoding: 'utf8', cwd: workDirectory });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /::error::pnpm run package takes no arguments \(got: --out x\.vsix\)/);
  assert.ok(result.stderr.includes(vsixPathOf()));
  assert.doesNotMatch(result.stdout, /prepublish|Packaged/);
  assert.equal(existsSync(path.join(extensionDirectory, 'out')), outBefore);
});

test('refuses any single argument as well', () => {
  const result = spawnSync(process.execPath, [packageScript, 'foo'], { encoding: 'utf8', cwd: workDirectory });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /takes no arguments \(got: foo\)/);
});
