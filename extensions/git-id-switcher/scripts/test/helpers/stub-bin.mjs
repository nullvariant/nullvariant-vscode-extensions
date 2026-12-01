/**
 * Stand-ins for the commands the workflow scripts call (gh, cosign), written to a directory
 * that a test puts first on PATH, so that a bash script of the release path runs against
 * answers the test chooses.
 */
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const EXECUTABLE = 0o755;

/**
 * Writes one executable bash script per command into `directory/bin`.
 * @param {string} directory
 * @param {Record<string, string>} commands command name to the body of its bash script
 * @returns {string} the bin directory, to put first on PATH
 */
export function makeStubBin(directory, commands) {
  const binDirectory = path.join(directory, 'bin');
  mkdirSync(binDirectory, { recursive: true });
  for (const [name, body] of Object.entries(commands)) {
    const file = path.join(binDirectory, name);
    writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(file, EXECUTABLE);
  }
  return binDirectory;
}
