/**
 * The build clean-up that packaging starts with: it removes the build output (`out/`
 * and the incremental build record) so the next compile starts from nothing. An
 * incremental compile leaves the compiled file of a deleted source in `out/`, and the
 * package would carry it.
 *
 * The command line entry is `scripts/clean-build.mjs`.
 */
import { rmSync } from 'node:fs';
import path from 'node:path';
import { extensionDirectory } from './paths.mjs';

const BUILD_OUTPUTS = ['out', 'tsconfig.tsbuildinfo'];

/**
 * Removes the build output of the extension in `directory`; nothing else.
 * @param {string} [directory]
 * @returns {void}
 */
export function cleanBuild(directory = extensionDirectory) {
  for (const name of BUILD_OUTPUTS) {
    rmSync(path.join(directory, name), { recursive: true, force: true });
  }
}
