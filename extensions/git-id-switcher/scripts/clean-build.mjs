#!/usr/bin/env node
// Removes the build output (`out/` and the incremental build record) of the extension this
// script belongs to (lib/clean-build.mjs). `vscode:prepublish` runs it before it compiles.
//
// Usage: node scripts/clean-build.mjs
import { cleanBuild } from './lib/clean-build.mjs';

cleanBuild();
