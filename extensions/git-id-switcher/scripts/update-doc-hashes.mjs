#!/usr/bin/env node
/**
 * Update DOCUMENT_HASHES in documentationInternal.ts
 *
 * Target files:
 * - Extension: ALL .md files + LICENSE (anywhere in the extension directory)
 * - Monorepo root: ALL *.md files + LICENSE (auto-detected via glob)
 *
 * Hash keys (CDN path based):
 * - Extension files: extensions/git-id-switcher/{relative_path}
 * - Monorepo root files: {filename} (e.g., README.md, CONTRIBUTING.md)
 *
 * This ensures DOCUMENT_HASHES keys match CDN paths exactly.
 *
 * Usage: node scripts/update-doc-hashes.mjs
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile, access } from 'node:fs/promises';
import { glob } from 'glob';
import { printLine } from './lib/output.mjs';
import { DOCUMENT_HASHES_BLOCK } from './lib/patterns.mjs';

const HASH_FILE = 'src/ui/documentationInternal.ts';

// Extension identifier for CDN path construction
const EXTENSION_CDN_PREFIX = 'extensions/git-id-switcher';

// Monorepo root relative path (from extension directory)
const MONOREPO_ROOT = '../..';

// Order by UTF-16 code unit, the order of a plain sort: the keys of the hash table keep it
function byCodeUnit(left, right) {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * Compute SHA-256 hash of file content
 * @param {string} filePath - Path to file
 * @returns {Promise<string>} Hex-encoded SHA-256 hash
 */
async function computeSha256(filePath) {
  const content = await readFile(filePath, 'utf8');
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Check if a file exists
 * @param {string} filePath - Path to check
 * @returns {Promise<boolean>} true if file exists
 */
async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  // ========================================
  // 1. Discover extension files
  // ========================================
  const extensionFiles = await glob([
    '**/*.md',   // All .md files anywhere
    'LICENSE',   // Only non-.md exception
  ], {
    ignore: [
      'node_modules/**',
      'out/**',
      '.vscode-test/**',
    ],
  });

  if (extensionFiles.length === 0) {
    console.error('Error: No extension files found. Are you running from the correct directory?');
    process.exit(1);
  }

  // ========================================
  // 2. Compute hashes for extension files
  // ========================================
  const hashes = {};

  for (const file of extensionFiles.toSorted(byCodeUnit)) {
    // CDN key for extension files: extensions/git-id-switcher/{file}
    const cdnKey = `${EXTENSION_CDN_PREFIX}/${file}`;
    hashes[cdnKey] = await computeSha256(file);
  }

  printLine(`Found ${extensionFiles.length} extension files`);

  // ========================================
  // 3. Discover monorepo root files
  // ========================================
  const monorepoFiles = await glob([
    '*.md',      // All .md files at monorepo root (not recursive)
    'LICENSE',   // LICENSE file
  ], {
    cwd: MONOREPO_ROOT,
  });

  printLine(`Found ${monorepoFiles.length} monorepo root files`);

  // ========================================
  // 4. Compute hashes for monorepo root files
  // ========================================
  for (const file of monorepoFiles.toSorted(byCodeUnit)) {
    const localPath = `${MONOREPO_ROOT}/${file}`;

    // Verify file exists (defensive check)
    if (!(await fileExists(localPath))) {
      console.warn(`Warning: Monorepo file not found: ${file}`);
      continue;
    }

    // CDN key for monorepo root: just the filename
    hashes[file] = await computeSha256(localPath);
  }

  // ========================================
  // 5. Generate DOCUMENT_HASHES block
  // ========================================
  const totalFiles = Object.keys(hashes).length;

  // Sort entries by key for consistent diffs
  const entries = Object.entries(hashes)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([path, hash]) => `  '${path}': '${hash}',`)
    .join('\n');

  const hashBlock = `export const DOCUMENT_HASHES: Record<string, string> = {\n${entries}\n};`;

  // ========================================
  // 6. Read and update the file
  // ========================================
  let content;
  try {
    content = await readFile(HASH_FILE, 'utf8');
  } catch (error) {
    console.error(`Error: Cannot read ${HASH_FILE}:`, error.message);
    process.exit(1);
  }

  // Check if DOCUMENT_HASHES block exists
  if (!DOCUMENT_HASHES_BLOCK.test(content)) {
    console.error('Error: Could not find DOCUMENT_HASHES block in file');
    process.exit(1);
  }

  // Replace DOCUMENT_HASHES block
  const originalContent = content;
  content = content.replace(DOCUMENT_HASHES_BLOCK, () => hashBlock);

  // Check if there are actual changes
  if (content === originalContent) {
    printLine(`\nDOCUMENT_HASHES is already up to date (${totalFiles} files)`);
    process.exit(0);  // Success - no changes needed
  }

  await writeFile(HASH_FILE, content);
  printLine(`\nRegenerated DOCUMENT_HASHES with ${totalFiles} files`);

  // ========================================
  // 7. List all files for verification
  // ========================================
  printLine('\nFiles included:');

  // Separate extension and monorepo files for clarity
  const extensionKeys = Object.keys(hashes)
    .filter(k => k.startsWith(EXTENSION_CDN_PREFIX))
    .toSorted(byCodeUnit);
  const monorepoKeys = Object.keys(hashes)
    .filter(k => !k.startsWith(EXTENSION_CDN_PREFIX))
    .toSorted(byCodeUnit);

  printKeys('Extension files', extensionKeys);
  printKeys('Monorepo root files', monorepoKeys);
}

function printKeys(title, keys) {
  if (keys.length === 0) return;
  printLine(`\n  [${title}]`);
  for (const key of keys) {
    printLine(`    - ${key}`);
  }
}

try {
  await main();
} catch (error) {
  console.error('Error updating hashes:', error);
  process.exit(1);
}
