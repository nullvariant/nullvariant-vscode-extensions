#!/usr/bin/env node
// Generates the README of the extension from docs/i18n/en/README.md (the single source),
// with absolute GitHub URLs for the platforms that show it (lib/readme.mjs).
//
// Usage: node scripts/generate-root-readme.mjs [extension-directory]
//   The directory defaults to this extension; a test points it at a fixture so that it
//   writes no file of the repository.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { printErrorLine, printLine } from './lib/output.mjs';
import { extensionDirectory } from './lib/paths.mjs';
import { applyTransformations, AUTO_GENERATED_HEADER } from './lib/readme.mjs';

const [targetDirectory = extensionDirectory] = process.argv.slice(2);
const SOURCE_PATH = path.join(targetDirectory, 'docs', 'i18n', 'en', 'README.md');

if (!existsSync(SOURCE_PATH)) {
  printErrorLine(`Error: Source file not found: ${SOURCE_PATH}`);
  process.exit(1);
}

const OUTPUT_PATH = path.join(targetDirectory, 'README.md');

writeFileSync(OUTPUT_PATH, AUTO_GENERATED_HEADER + applyTransformations(readFileSync(SOURCE_PATH, 'utf8')), 'utf8');

printLine(`✅ Generated ${OUTPUT_PATH}`);
printLine(`   Source: ${SOURCE_PATH}`);
