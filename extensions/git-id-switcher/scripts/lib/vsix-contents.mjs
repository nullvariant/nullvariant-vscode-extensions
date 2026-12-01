/**
 * Verify that a VSIX holds exactly the compiled runtime files and the files
 * users need, with no compiled tests and no development files.
 *
 * The expected entries come from two places: the sources in `src/` (each one
 * compiles to a runtime file, except the tests) and the `files` allowlist of
 * `package.json` (everything else vsce packs). A stale compiled file left in
 * `out/` shows up as an unexpected entry, and a missing `out/` shows up as
 * missing entries. Any entry beyond or short of the expected set fails the
 * check, and so does a path listed twice: with two entries of one path, it is
 * not defined which one a reader takes.
 *
 * The entries are read with yauzl, the zip reader VS Code installs a VSIX
 * with, so the names checked are the names VS Code sees (the Info-ZIP Unicode
 * Path field, backslashes read as slashes, and the end of central directory
 * search included). A zip yauzl cannot read fails the check.
 *
 * The command line entry is `scripts/verify-vsix-contents.mjs`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';
import { printErrorLine } from './output.mjs';
import { extensionDirectory } from './paths.mjs';
import { GLOB_CHARACTER, GLOB_CHARACTER_OTHER_THAN_STAR } from './patterns.mjs';

// Entry names as vsce writes them: the extension goes under `extension/`, and
// the license, the changelog and the readme are renamed.
const EXTENSION_PREFIX = 'extension/';
const README_ENTRY = 'readme.md';
const VSCE_ROOT_ENTRIES = ['extension.vsixmanifest', '[Content_Types].xml'];
const LICENSE_FILE_NAMES = new Set(['license', 'license.md', 'license.txt']);

// The `files` pattern that packs the compiled runtime files. They are not
// expanded here: their expected names come from `src/`.
const COMPILED_FILES_PATTERN = 'out/!(test)/**/*.js';

/**
 * Orders by UTF-16 code unit, the same on every machine: no locale, no case folding.
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
export function compareCodeUnits(left, right) {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * @param {string} filePath
 * @returns {string} the path with `/` as the separator
 */
function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

/**
 * @param {string} directory
 * @returns {string[]} every file under the directory, as a path relative to it
 */
function listFiles(directory) {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((dirent) => dirent.isFile())
    .map((dirent) => toPosixPath(path.relative(directory, path.join(dirent.parentPath, dirent.name))));
}

/**
 * @param {string} [directory]
 * @returns {Record<string, any>} the parsed package.json of the extension
 */
export function readManifest(directory = extensionDirectory) {
  return JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
}

/**
 * @param {string} [directory]
 * @returns {string} where `pnpm run package` writes the VSIX of the extension in `directory`
 */
export function vsixPathOf(directory = extensionDirectory) {
  const manifest = readManifest(directory);
  return path.join(directory, `${manifest.name}-${manifest.version}.vsix`);
}

/**
 * @param {string} file a root file of the extension
 * @returns {string} the name vsce gives it inside the VSIX
 */
function packedName(file) {
  const lower = file.toLowerCase();
  if (lower === 'changelog.md') return 'changelog.md';
  if (LICENSE_FILE_NAMES.has(lower)) return 'LICENSE.txt';
  if (lower === README_ENTRY) return README_ENTRY;
  return file;
}

/**
 * @param {string} pattern an entry of the `files` list of package.json
 * @returns {boolean} whether it names one file, with no glob character
 */
function isLiteral(pattern) {
  return !GLOB_CHARACTER.test(pattern);
}

/**
 * The files a `files` pattern with one `*` in its last segment (`package.nls*.json`,
 * `l10n/*.json`) matches in `directory`. Throws for any other pattern.
 * @param {string} directory
 * @param {string} pattern
 * @returns {string[]}
 */
function expandSimplePattern(directory, pattern) {
  const folder = path.posix.dirname(pattern);
  const base = path.posix.basename(pattern);
  const isWildcardInFolder = GLOB_CHARACTER.test(folder);
  const wildcardsInBase = base.split('*').length - 1;
  if (isWildcardInFolder || wildcardsInBase !== 1 || GLOB_CHARACTER_OTHER_THAN_STAR.test(base)) {
    throw new Error(`unsupported pattern in package.json files: ${pattern}`);
  }
  const [prefix, suffix] = base.split('*', 2);
  const searched = path.join(directory, folder);
  if (!existsSync(searched)) {
    throw new Error(`${folder}/ not found in ${directory}, but package.json files lists ${pattern}`);
  }
  return readdirSync(searched, { withFileTypes: true })
    .filter((dirent) => dirent.isFile() && dirent.name.startsWith(prefix) && dirent.name.endsWith(suffix))
    .map((dirent) => (folder === '.' ? dirent.name : `${folder}/${dirent.name}`));
}

/**
 * Entries the VSIX of the extension in `directory` is expected to hold.
 * Throws when `src/` is missing or yields no compiled file, when `package.json`
 * has no icon, or when its `files` holds a pattern this cannot expand.
 * @param {string} [directory]
 * @returns {string[]}
 */
export function buildExpectedEntries(directory = extensionDirectory) {
  const sourceDirectory = path.join(directory, 'src');
  if (!existsSync(sourceDirectory)) {
    throw new Error(`src/ not found in ${directory}`);
  }

  const compiledEntries = listFiles(sourceDirectory)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts') && !file.startsWith('test/'))
    .map((file) => `out/${file.slice(0, -'.ts'.length)}.js`);
  if (compiledEntries.length === 0) {
    throw new Error('src/ yields no compiled runtime file');
  }

  const manifest = readManifest(directory);
  if (!manifest.icon) {
    throw new Error('package.json has no icon');
  }
  const packedFiles = (manifest.files ?? [])
    .filter((pattern) => pattern !== COMPILED_FILES_PATTERN)
    .flatMap((pattern) => (isLiteral(pattern) ? [pattern] : expandSimplePattern(directory, pattern)));

  const files = new Set([
    ...compiledEntries,
    ...packedFiles.map((file) => packedName(file)),
    manifest.icon,
    'package.json',
    README_ENTRY,
  ]);
  return [...[...files].map((file) => `${EXTENSION_PREFIX}${file}`), ...VSCE_ROOT_ENTRIES];
}

/**
 * Entries beyond and short of the expected set, and paths listed more than
 * once, each sorted.
 * @param {{ vsixEntries: string[], expectedEntries: string[] }} entries
 * @returns {{ unexpectedEntries: string[], missingEntries: string[], duplicateEntries: string[] }}
 */
export function findContentMismatches({ vsixEntries, expectedEntries }) {
  const vsixSet = new Set(vsixEntries);
  const expectedSet = new Set(expectedEntries);
  return {
    unexpectedEntries: vsixEntries.filter((entry) => !expectedSet.has(entry)).toSorted(compareCodeUnits),
    missingEntries: expectedEntries.filter((entry) => !vsixSet.has(entry)).toSorted(compareCodeUnits),
    duplicateEntries: [...new Set(vsixEntries.filter((entry, index) => vsixEntries.indexOf(entry) !== index))].toSorted(
      compareCodeUnits
    ),
  };
}

/**
 * @param {import('yauzl').ZipFile} zipFile
 * @param {import('yauzl').Entry} entry
 * @returns {Promise<{ sha256: string, content: Buffer }>} the SHA-256 and the content of the entry
 */
function readEntryContent(zipFile, entry) {
  return new Promise((resolve, reject) => {
    zipFile.openReadStream(entry, (streamError, stream) => {
      if (streamError) {
        reject(streamError);
        return;
      }
      const hash = createHash('sha256');
      const chunks = [];
      stream.on('data', (chunk) => {
        hash.update(chunk);
        chunks.push(chunk);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve({ sha256: hash.digest('hex'), content: Buffer.concat(chunks) }));
    });
  });
}

/**
 * Every entry of the zip, in order, as yauzl reads it: the name (a path listed
 * twice appears twice) and the SHA-256 of its content (`undefined` for a
 * directory entry). The content is kept only for the names in `keepContentOf`,
 * so a caller reads from the zip itself what it must take from it. Rejects when
 * yauzl cannot read the zip.
 * @param {Buffer} zip
 * @param {string[]} [keepContentOf]
 * @returns {Promise<{ name: string, sha256: string | undefined, content?: Buffer }[]>}
 */
export function readZipEntries(zip, keepContentOf = []) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zip, { lazyEntries: true }, (openError, zipFile) => {
      if (openError) {
        reject(openError);
        return;
      }
      const entries = [];
      zipFile.on('entry', async (entry) => {
        try {
          const isDirectory = entry.fileName.endsWith('/');
          if (isDirectory) {
            entries.push({ name: entry.fileName, sha256: undefined });
          } else {
            const { sha256, content } = await readEntryContent(zipFile, entry);
            entries.push(keepContentOf.includes(entry.fileName) ? { name: entry.fileName, sha256, content } : { name: entry.fileName, sha256 });
          }
          zipFile.readEntry();
        } catch (error) {
          reject(error);
        }
      });
      zipFile.on('end', () => resolve(entries));
      zipFile.on('error', reject);
      zipFile.readEntry();
    });
  });
}

/**
 * Checks the entry names of a VSIX against the expected set of the extension in
 * `directory`. Prints each difference to stderr and throws when there is any.
 * @param {string[]} vsixEntries
 * @param {string} [directory]
 * @returns {string} a one-line summary
 */
export function assertExpectedEntries(vsixEntries, directory = extensionDirectory) {
  const expectedEntries = buildExpectedEntries(directory);
  const { unexpectedEntries, missingEntries, duplicateEntries } = findContentMismatches({
    vsixEntries,
    expectedEntries,
  });

  if (unexpectedEntries.length > 0 || missingEntries.length > 0 || duplicateEntries.length > 0) {
    for (const entry of unexpectedEntries) printErrorLine(`unexpected: ${entry}`);
    for (const entry of missingEntries) printErrorLine(`missing: ${entry}`);
    for (const entry of duplicateEntries) printErrorLine(`duplicate: ${entry}`);
    throw new Error(
      `VSIX contents differ from the expected set (${unexpectedEntries.length} unexpected, ${missingEntries.length} missing, ${duplicateEntries.length} duplicate)`
    );
  }

  const compiledCount = vsixEntries.filter((entry) => entry.startsWith(`${EXTENSION_PREFIX}out/`)).length;
  return `VSIX contents verified: ${compiledCount} compiled runtime files, no compiled tests or development files`;
}

/**
 * Reads the VSIX at `vsixPath` once and checks it. Rejects when the check fails.
 * @param {string} vsixPath
 * @param {string} [directory]
 * @returns {Promise<string>} a one-line summary
 */
export async function verifyVsixContents(vsixPath, directory = extensionDirectory) {
  const entries = await readZipEntries(readFileSync(vsixPath));
  return assertExpectedEntries(
    entries.map((entry) => entry.name),
    directory
  );
}
