# nullvariant-vscode-extensions

## Overview

VS Code extensions monorepo. Primary extension: **Git ID Switcher** — manages multiple Git identities with SSH key association, GPG signing, and submodule support. TypeScript, pnpm workspaces, multilingual (26 languages).

## Key Constraints

1. Do not add tests for code marked with `/* c8 ignore */` — intentionally excluded from coverage.
2. Do not remove code marked with `// defense-in-depth` — intentional security safeguards.
3. Keep security validator files in `security/` as separate files (Single Responsibility Principle).
4. Do not make security constants user-configurable — hardcoded security values are by design.
5. Do not add features outside the current scope (e.g., GitHub API integration).
6. Minimize dependencies — add only when genuinely needed and not replaceable by existing tools.
7. Include `--signoff` flag on all commits (DCO requirement).

## Branch Protection

- **main branch**: Direct push is disabled. All changes must go through a Pull Request.
- **CI checks**: The `build` check must pass before merging.
- **Signed commits**: Required on main (handled by maintainers during merge).

## Release Process

Extensions are published to VS Code Marketplace and Open VSX (each enabled by a repository variable) when a pull request that bumps the version is merged to `main`. A dedicated GitHub App then pushes the release tag, and the publish workflow waits for the maintainer's approval before publishing.

AI agents should NOT:

- Push release tags (only the release tagging App can create them)
- Modify version numbers in package.json without explicit instruction
- Run `vsce publish`, `ovsx publish`, or similar commands
- Re-run release workflows or approve deployments

Release tags follow the format: `git-id-switcher-v1.0.0`

## Packaging and Checks

Building a VSIX on a machine is not publishing. The commands below only write a file and check it; the prohibitions in Release Process (tags, version numbers, `vsce publish`, release workflows) stand.

Run in `extensions/git-id-switcher`:

```bash
# Package: clean build, write git-id-switcher-<version>.vsix, check what it holds
pnpm run package

# Package somewhere else, then check that file
pnpm exec vsce package --no-dependencies --out <path>
node scripts/verify-vsix-contents.mjs <path>

# Analyzed SBOM of a VSIX (refused for a VSIX that fails the check; the version is optional and,
# when given, must be the one the VSIX holds)
node scripts/generate-analyzed-sbom.mjs <path> <output.json> [expected-version]

# Tests of these scripts, with coverage as CI runs them
pnpm run test:scripts:coverage
```

- `pnpm run package` takes no arguments and refuses any before it builds anything (pnpm passes them to the script, not to vsce). It removes `out/` and `tsconfig.tsbuildinfo`, so a compiled file left from a deleted source cannot be packaged, then writes the VSIX to one path and checks that same file.
- The check compares every entry of the VSIX with the set derived from `src/` (compiled runtime files, tests left out) and from `files` of `package.json` (translations, the icon, and the rest vsce packs). An entry beyond the set, a missing one, or a path listed twice fails. Compiled tests (`out/test/`) and development files are never in the set. The names are read with `yauzl`, the zip reader VS Code installs a VSIX with.
- `package.json` `files` is the allowlist that decides what vsce packs. Do not add a `.vscodeignore`: vsce refuses to package with both.
- The scripts are tested by `pnpm run test:scripts` (`scripts/test/`), which CI runs on every OS before it packages, and linted with the sources (`pnpm run lint`). Run both after changing them.
- The release build (`build-vsix.yml`) runs `pnpm run package` and uploads, attests and attaches the VSIX of the released version by its exact file name. Do not replace those names with `*.vsix` patterns. `.github/actions/verified-vsix/verify.sh` holds the fixed arguments of the four verifications of a release (provenance, two SBOM attestations, Cosign signature); change them there only.
- `release-rehearsal.yml` runs the release build (`build-vsix.yml` with its `rehearsal` input: build, check, scan, SBOMs, signature, provenance) without publishing, and verifies what it made the way the publish jobs do. It runs by itself on a pull request that changes `build-vsix.yml`, `publish.yml`, `auto-tag.yml`, `release-rehearsal.yml`, anything under `.github/actions/verified-vsix/`, `extensions/git-id-switcher/package.json`, anything under `extensions/git-id-switcher/scripts/`, `pnpm-lock.yaml` or `pnpm-workspace.yaml`, every week, and on request. After changing the release path, open the pull request and read the rehearsal's result before saying the change works; for a pull request from a fork the signing job does not run, so say that it was not exercised. The rehearsal is not a release: it never runs on a tag, and it does not replace the prohibitions in Release Process. Do not start `publish.yml` or `unpublish.yml`.
- Workflows are checked on every pull request by `workflow-lint.yml` (actionlint and zizmor, pinned). A finding is fixed; where it cannot be, an inline `# zizmor: ignore[<rule>]` comment states why. `$/...` in `uses:` is GitHub's self-repository syntax, which actionlint does not yet know (`.github/actionlint.yaml`).
- Four tools are pinned by version and SHA-256, in the workflow that runs them: actionlint (`workflow-lint.yml`), Syft and Trivy (`build-vsix.yml`), and zizmor (`workflow-lint.yml`, by the commit of its action and the exact version it installs). To update one, take a release at least 7 days old (as `minimumReleaseAge` in `pnpm-workspace.yaml`), take the SHA-256 of the archive for the pinned platform from the release's checksums file or asset digest, change the version and the SHA-256 together, and run the rehearsal and the workflow lint on the pull request. Never change the version alone.

## Testing

### Requirements

- Node.js 22.13+ (required by pnpm 11)

### Running Tests

```bash
cd extensions/git-id-switcher

# Unit tests (fast, no VS Code required)
pnpm run test

# E2E tests (requires VS Code download on first run)
pnpm run test:e2e

# All tests
pnpm run test && pnpm run test:e2e
```

### Test Strategy

| Test Type  | Target                                       | When to Use                |
| ---------- | -------------------------------------------- | -------------------------- |
| Unit Tests | Pure functions, utilities, validation        | Fast feedback, edge cases  |
| E2E Tests  | VS Code API integration, extension lifecycle | Real behavior verification |

### Adding E2E Tests

E2E test files are in `extensions/git-id-switcher/src/test/e2e/`. Guidelines:

1. **No mocks**: Use real VS Code APIs and Git commands
2. **Cleanup**: Remove temporary files/repos after tests
3. **Isolation**: Each test should be independent
4. **Naming**: Use descriptive test names that explain the scenario

#### UI Module Testing Notes

- **StatusBar**: Test state transitions (`setIdentity`, `setNoIdentity`, `setLoading`, `setError`)
- **QuickPick**: Modify config → generate items → verify output
- **Webview (Documentation)**: Cannot access DOM directly; verify via command execution + `extension.isActive` check

### CI/CD

- Unit tests: Must pass to merge PR
- E2E tests: Run in parallel with build, currently non-blocking (`continue-on-error: true`)
- E2E uses `xvfb-run` for headless execution on Linux

## See Also

- [GOVERNANCE.md](GOVERNANCE.md) — Project governance model
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — Garden etiquette
- [CONTRIBUTING.md](CONTRIBUTING.md) — How to contribute
- [SECURITY.md](SECURITY.md) — Security policy and vulnerability reporting
