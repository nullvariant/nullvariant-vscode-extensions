#!/usr/bin/env node
// Writes the analyzed SBOM of a VSIX (lib/analyzed-sbom.mjs): a CycloneDX BOM made from
// the VSIX itself, refused for a VSIX that fails the contents check. Nothing is written
// when the BOM is refused. The version the VSIX holds must be the expected version when one
// is given.
//
// Usage: node scripts/generate-analyzed-sbom.mjs <path-to.vsix> <output.json> [expected-version]
import { writeFileSync } from 'node:fs';
import { generateAnalyzedSbom } from './lib/analyzed-sbom.mjs';
import { printErrorLine, printLine } from './lib/output.mjs';

const JSON_INDENT = 2;

try {
  const [vsixPath, outputPath, expectedVersion, ...unexpectedArguments] = process.argv.slice(2);
  if (!vsixPath || !outputPath || unexpectedArguments.length > 0) {
    throw new Error('usage: node scripts/generate-analyzed-sbom.mjs <path-to.vsix> <output.json> [expected-version]');
  }
  const sbom = await generateAnalyzedSbom(vsixPath, { expectedVersion });
  writeFileSync(outputPath, `${JSON.stringify(sbom, null, JSON_INDENT)}\n`);
  printLine(`Analyzed SBOM written: ${sbom.components.length} file components, no library component`);
} catch (error) {
  printErrorLine(`::error::${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
