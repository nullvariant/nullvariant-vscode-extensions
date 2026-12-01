#!/usr/bin/env node
// Verifies that a VSIX holds exactly the compiled runtime files and the files users need,
// with no compiled tests and no development files (the check is in lib/vsix-contents.mjs).
// `pnpm run package` runs it on the VSIX it writes.
//
// Usage: node scripts/verify-vsix-contents.mjs <path-to.vsix>
import { printErrorLine, printLine } from './lib/output.mjs';
import { verifyVsixContents } from './lib/vsix-contents.mjs';

try {
  const [vsixPath, ...unexpectedArguments] = process.argv.slice(2);
  if (!vsixPath || unexpectedArguments.length > 0) {
    throw new Error('usage: node scripts/verify-vsix-contents.mjs <path-to.vsix>');
  }
  printLine(await verifyVsixContents(vsixPath));
} catch (error) {
  printErrorLine(`::error::${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
