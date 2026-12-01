/**
 * Tests of the build clean-up that packaging starts with: it removes the build
 * output of the directory it is given, and nothing else. They run in a
 * temporary directory, never in the extension's own `out/`.
 *
 * Run: pnpm run test:scripts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanBuild } from '../lib/clean-build.mjs';
import { compareCodeUnits } from '../lib/vsix-contents.mjs';

const scriptsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The temporary directory as the system names it: on macOS that is a path through a link (/var is a link to /private/var)
const workDirectory = mkdtempSync(path.join(tmpdir(), 'clean-build-'));

after(() => {
  rmSync(workDirectory, { recursive: true });
});

function makeExtensionDirectory(name) {
  const directory = path.join(workDirectory, name);
  mkdirSync(path.join(directory, 'out', 'core'), { recursive: true });
  mkdirSync(path.join(directory, 'src'), { recursive: true });
  writeFileSync(path.join(directory, 'out', 'core', 'stale.js'), 'x');
  writeFileSync(path.join(directory, 'tsconfig.tsbuildinfo'), '{}');
  writeFileSync(path.join(directory, 'package.json'), '{}');
  writeFileSync(path.join(directory, 'src', 'keep.ts'), '');
  return directory;
}

test('removes out/ and the incremental build record, and leaves the rest', () => {
  const directory = makeExtensionDirectory('removes');
  cleanBuild(directory);
  assert.equal(existsSync(path.join(directory, 'out')), false);
  assert.equal(existsSync(path.join(directory, 'tsconfig.tsbuildinfo')), false);
  assert.deepEqual(readdirSync(directory).toSorted(compareCodeUnits), ['package.json', 'src']);
  assert.ok(existsSync(path.join(directory, 'src', 'keep.ts')));
});

test('succeeds on a directory that has no build output', () => {
  const directory = path.join(workDirectory, 'clean-already');
  mkdirSync(directory);
  cleanBuild(directory);
  assert.deepEqual(readdirSync(directory), []);
});

test('the command cleans the extension it belongs to, here a copy of the scripts started through a link', () => {
  const directory = makeExtensionDirectory('command');
  cpSync(scriptsDirectory, path.join(directory, 'scripts'), { recursive: true, filter: (source) => !source.includes(`${path.sep}test`) });
  // The scripts import yauzl, which the copy finds through the extension's node_modules
  symlinkSync(path.join(scriptsDirectory, '..', 'node_modules'), path.join(directory, 'node_modules'), 'junction');
  // The command is started by a path through a link to the copied scripts
  const scriptsLink = path.join(workDirectory, 'command-scripts-link');
  symlinkSync(path.join(directory, 'scripts'), scriptsLink, 'junction');
  const result = spawnSync(process.execPath, [path.join(scriptsLink, 'clean-build.mjs')], {
    encoding: 'utf8',
    cwd: workDirectory,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(path.join(directory, 'out')), false);
  assert.equal(existsSync(path.join(directory, 'tsconfig.tsbuildinfo')), false);
  assert.ok(existsSync(path.join(directory, 'src', 'keep.ts')));
});
