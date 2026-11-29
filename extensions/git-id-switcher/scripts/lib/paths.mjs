/**
 * Where the extension is, for the scripts that work on it. `scripts/lib/` lies two
 * levels below the extension directory.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const extensionDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
