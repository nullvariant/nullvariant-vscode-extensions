#!/usr/bin/env node
// Packages the extension and checks what was packaged.
//
// The output path is decided once, here, and used both to write the VSIX and to check
// it, so the check always reads the file this run wrote. vsce runs `vscode:prepublish`
// (a clean compile) before it packages.
//
// Takes no arguments: `pnpm run package <arguments>` passes them to this script, and they
// are refused before anything is built. To package elsewhere, use
// `pnpm exec vsce package --no-dependencies --out <path>` and then
// `node scripts/verify-vsix-contents.mjs <path>`.
//
// Usage: node scripts/package.mjs
import { rmSync } from 'node:fs';
import { createVSIX } from '@vscode/vsce';
import { printErrorLine, printLine } from './lib/output.mjs';
import { extensionDirectory } from './lib/paths.mjs';
import { verifyVsixContents, vsixPathOf } from './lib/vsix-contents.mjs';

try {
  const unsupportedArguments = process.argv.slice(2);
  if (unsupportedArguments.length > 0) {
    throw new Error(
      `pnpm run package takes no arguments (got: ${unsupportedArguments.join(' ')}). It writes ${vsixPathOf()}`
    );
  }

  const vsixPath = vsixPathOf();
  process.chdir(extensionDirectory);
  rmSync(vsixPath, { force: true });
  await createVSIX({ cwd: extensionDirectory, dependencies: false, packagePath: vsixPath });
  printLine(await verifyVsixContents(vsixPath));
} catch (error) {
  printErrorLine(`::error::${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
