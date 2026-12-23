# Security Policy

## Scope

This security policy applies to the **nullvariant-vscode-extensions** monorepo, which contains:

- **Git ID Switcher** (`extensions/git-id-switcher/`) - VS Code extension for switching Git identities

## Supported Versions

| Version | Supported          |
| ------- | ------------------ |
| 0.19.x  | :white_check_mark: |
| < 0.19  | :x:                |

## Reporting a Vulnerability

If you discover a security vulnerability, please report it by:

1. **GitHub Security Advisory (preferred)**
   - Go to Security tab → "Report a vulnerability"
   - We will respond within 48 hours

2. **Email**
   - `security@variant.fit`
   - Use PGP encryption if possible (key available on request)

**Please do NOT open a public issue for security vulnerabilities.**

## Reporting Typosquatting

If you find a VS Code extension with a similar name to **Git ID Switcher** from a different publisher, it may be a typosquat attempt. Please report it:

1. **Report to us** via [GitHub Security Advisory](https://github.com/nullvariant/nullvariant-vscode-extensions/security/advisories/new) or email `security@variant.fit`
2. **Report to the marketplace**:
   - VS Code Marketplace: Use the "Report" button on the extension page, or email `vscext@microsoft.com`
   - Open VSX: File an issue at [open-vsx/publish-extensions](https://github.com/open-vsx/publish-extensions/issues)

### How to Verify Authenticity

| Check            | Expected Value                                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| Publisher        | `nullvariant`                                                                                               |
| Extension ID     | `nullvariant.git-id-switcher`                                                                               |
| Repository URL   | `https://github.com/nullvariant/nullvariant-vscode-extensions`                                              |
| VSIX signature   | Verifiable via `cosign verify-blob` (see [README](README.md#supply-chain-security))                         |
| Build provenance | Verifiable via `gh attestation verify` (SLSA v1.0 Build Level 3, see [Build Provenance](#build-provenance)) |

## Security Measures

This repository contains VS Code extensions with the following security measures:

### Git ID Switcher

- **Content Security Policy (CSP)**: Webview content is restricted to prevent XSS attacks
- **Content Integrity**: CDN content is verified using SHA-256 hash allowlist before rendering
- **No eval()**: Script execution is disabled in webviews (`enableScripts: false` where possible)
- **Minimal Permissions**: Only requests necessary VS Code API permissions
- **Command Injection Prevention**: Git commands use `execFile` with explicit argument arrays, never string interpolation
- **Git Config Rules**: Each `git config` call is checked against per-key rules for the operation, the scope and the value. Writes go to `--local` only; `--global` is never written by name (a repository's own `.git` can still redirect git, see the [threat model](extensions/git-id-switcher/docs/THREAT_MODEL.md#limits)); only the three signing keys can be unset
- **Commit Signing Keys**: The signing keys (`gpgKeyId`, `sshSigningKeyPath`) are read from user settings only, from the identity with the same `id`, name and email, so workspace settings cannot choose a signing key other than the one the user set for that identity, or pair it with another name or email. The identity screens write only what is in user settings, so they never move a workspace's identities into them. Before git is told to use an SSH signing key, its file (and the `.pub` file next to it) must have the permissions of a key and be owned by the user or root (on Unix; Windows ACLs are not checked), and the key signs a short test text the way git signs a commit, without an askpass program and with a time limit, and the switch stops unless the signature is made with the key the setting names. See the [threat model](extensions/git-id-switcher/docs/THREAT_MODEL.md) for what this does not cover

### CI/CD Security

- **Dependency Pinning**: GitHub Actions are pinned to commit SHAs
- **Automated Security Scanning**: CodeQL analysis runs on every push
- **Static Code Analysis**: [SonarCloud](https://sonarcloud.io/project/overview?id=nullvariant_nullvariant-vscode-extensions) runs on every push and PR (CI-based analysis)
- **Vulnerability Scans**: [onsa](https://github.com/nullvariant/onsa) audits every locked dependency on every push to main and every pull request, and weekly (`dependency-audit.yml`)
- **Fork Protection**: Sensitive workflows skip on fork repositories
- **SAST (Snyk Code)**: [Snyk](https://snyk.io/) runs static analysis; test fixtures are excluded via `.snyk` policy
- **License & Vulnerability Scanning**: [FOSSA](https://app.fossa.com/) runs license compliance, dependency quality, and security analysis on every commit (GitHub App integration)
- **Secret Detection**: [Gitleaks](https://github.com/gitleaks/gitleaks) scans for hardcoded secrets in both CI (`security.yml`) and pre-commit hooks (`.pre-commit-config.yaml`)
- **Runtime Security Monitoring**: [StepSecurity Harden-Runner](https://github.com/step-security/harden-runner) monitors all workflow runs for suspicious network egress, file access, and process execution
- **Branch Protection**: Main branch requires PR approval (1 reviewer minimum), the `build` checks on Ubuntu, Windows, and macOS, and signed commits. nullvariant-justice[bot] approves pull requests from branches of this repository after CI passes (solo-developer workflow for [OpenSSF Scorecard](https://securityscorecards.dev/) compliance); pull requests from forks are not auto-approved. Dependency bot pull requests (Dependabot and Renovate, by account id) are approved only on the verdict of a safety review of the update: the review reads the manifests of the commit and says approve, security, warn, block or manual (something it cannot interpret, such as a change of `pnpm-workspace.yaml` or an override that is not a plain package name, is left to a person), and it checks the lockfile (`pnpm-lock.yaml`, lockfileVersion 9.0) for the blocked packages: a version of one that the resolution newly holds, or moves to, is a block, however the manifests are written, and a lockfile it cannot read or understand is left to a person. It may approve before CI finishes, and after CI the approval is given only when the review judged the very commit CI passed on, against the base the pull request still has, and said approve or security: the verdict is read from the comment of `nullvariant-justice[bot]`, which opens with a mark naming the commit, the base the rules were read at and the verdict, and a comment of any other account, a mark for another commit, or a mark made against another base does not count. Just before either approval the pull request is read again, and if its head or its base moved nothing is approved. A dependency bot pull request that the review did not reach (it changes no `package.json`, `pnpm-lock.yaml` or `pnpm-workspace.yaml`, where each is a file of exactly that name) is not approved. Approval alone does not merge anything: the required checks still have to pass. Enforced by [Allstar](https://github.com/ossf/allstar/)

## Security Testing

Security-focused tests are included in the test suite:

```bash
pnpm run test:security
```

This includes tests for:

- Command injection vectors
- XSS prevention in webviews
- CSP policy enforcement

## Secrets Management

This section documents all secrets used in CI/CD workflows. Publishing and deployment credentials live in environment secrets, so only the branches or tags each environment allows can read them.

### Release Flow

1. A pull request that bumps the version in `extensions/git-id-switcher/package.json` is merged to `main`.
2. `auto-tag.yml` gets a one-hour installation token from the `git-id-switcher-release-tagger` GitHub App and pushes the tag `git-id-switcher-v<version>`.
3. `publish.yml` calls the reusable workflow `build-vsix.yml`, which holds no publishing credential. Its `build` job checks the version and that the tag commit is on `main`, builds the VSIX, scans the extension directory with Trivy, generates the analyzed SBOM from the VSIX and the build SBOM with Syft, and records the SHA-256 of the VSIX and of both SBOMs, without an OIDC token. Its `sign` job runs no code from the repository: it checks the VSIX and the SBOMs against the recorded SHA-256, then signs the VSIX with Cosign and attests the two SBOMs and the build provenance.
4. The publish jobs (`github-release`, `marketplace`, `open-vsx`, `docs`) wait for the repository owner's approval of the `production` environment. The `marketplace` and `open-vsx` jobs run only when the repository variables `PUBLISH_TO_MARKETPLACE` and `PUBLISH_TO_OPENVSX` are `true`. All four jobs use the same environment, but each publishing step passes only its own destination's credential, and the jobs that ship the VSIX check the VSIX and both SBOMs against the recorded SHA-256 and verify the build provenance, the two SBOM attestations and the Cosign signature before publishing.

### Build Provenance

Starting with version 0.19.9, each release VSIX carries build provenance that meets SLSA v1.0 Build Level 3 with [GitHub artifact attestations](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/increase-security-rating):

- The provenance is signed by the reusable workflow `.github/workflows/build-vsix.yml`, not by `publish.yml`, which calls it. The signature names `build-vsix.yml` as the signer, and the caller cannot add steps to it.
- `build-vsix.yml` builds and attests the VSIX in separate jobs. The build job has no OIDC permission. The signing job does not check out the repository or run its build or dependency scripts, and signs only the VSIX whose SHA-256 the build job recorded.
- The provenance is generated on GitHub-hosted runners and signed through Sigstore with the GitHub Actions OIDC token; no signing key is stored in the repository or its secrets.
- Before publishing, the `github-release`, `marketplace` and `open-vsx` jobs verify the provenance, the two SBOM attestations and the Cosign signature: each must be signed by `build-vsix.yml`, for the release tag and its commit (the Cosign certificate names the workflow and the ref), and the attestations on a GitHub-hosted runner. A release for which any of them does not match is not published.

To verify a release yourself (the example checks the tag; the publish jobs also check the commit):

```bash
gh attestation verify git-id-switcher-<version>.vsix \
  --repo nullvariant/nullvariant-vscode-extensions \
  --signer-workflow nullvariant/nullvariant-vscode-extensions/.github/workflows/build-vsix.yml \
  --source-ref refs/tags/git-id-switcher-v<version> \
  --deny-self-hosted-runners
```

Releases 0.10.35 through 0.19.8 were attested by `publish.yml`. To verify one of them, use `--signer-workflow nullvariant/nullvariant-vscode-extensions/.github/workflows/publish.yml` instead.

The Cosign signature of the VSIX follows the same rule. Its Fulcio certificate names the reusable workflow and the ref it ran at (`https://github.com/nullvariant/nullvariant-vscode-extensions/.github/workflows/build-vsix.yml@refs/tags/git-id-switcher-v<version>`), and the command in the [README](README.md#verify-vsix-signature-cosign) checks that identity exactly, so the signature of a release rehearsal or of any other ref is refused.

### SBOMs

Each release VSIX carries two CycloneDX SBOMs, both attested on the VSIX, and the predicate type of the attestation tells them apart. A failed attestation fails the release build.

| Asset                                              | Kind     | What it lists                                                                                                                                       | `metadata.lifecycles` | Predicate type                                       |
| -------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------- |
| `git-id-switcher-<version>.analyzed-sbom.cdx.json` | Analyzed | What is in the VSIX: one file component with its SHA-256 for every entry, and no library component, because the extension ships no third-party code | `post-build`          | `https://cyclonedx.org/bom`                          |
| `git-id-switcher-<version>.build-sbom.cdx.json`    | Build    | The tools that built the VSIX: every dependency of the pnpm lockfile and the GitHub Actions the workflows use                                       | `build`               | `https://variant.fit/attestation/cyclonedx-build/v1` |

The kinds are those of CISA's "Types of Software Bill of Materials (SBOM)". Analyzed: "SBOM generated through analysis of artifacts (e.g., executables, packages, containers, and virtual machine images) after its build". Build: "SBOM generated as part of the process of building the software to create a releasable artifact". CycloneDX defines `post-build` as "information obtained after a build process has completed and the resulting components(s) are available for further analysis", and `build` as "information obtained during a build process where component inventory is available for use. The precise versions of resolved components are usually available at this time". The asset names end in `.cdx.json`, which the CycloneDX specification recognizes: "files that match the glob pattern below are also recognized: `*.cdx.json` for JSON encoded CycloneDX BOM files".

- The analyzed SBOM is made from the VSIX, and only for a VSIX that holds exactly the entries the contents check expects. The name, version, publisher, license and repository it states are read from the `package.json` inside that VSIX, the file whose digest the BOM carries, and the release workflow requires the version to be the release's. The same VSIX always yields the same file: it has no timestamp, and its serial number is the UUIDv5 (RFC 9562) of the VSIX's SHA-256 in a namespace of this project. Its predicate type is the in-toto CycloneDX type, which names the BOM of what the subject holds.
- The build SBOM is made with Syft (a pinned version and SHA-256) from the repository at the release commit, with the phase added. Its predicate type is this project's own, so that a tool that reads the standard type never takes the build tools for the contents of the package.
- The type `https://variant.fit/attestation/cyclonedx-build/v1` means: the predicate is a CycloneDX BOM, of any version of the CycloneDX specification, that lists the tools that built the subject, with `metadata.lifecycles` set to `build`. The URI names that meaning and is not a page to open. It is never changed: a change of the meaning gets a new type with a new version segment (`/v2`), and `/v1` keeps the meaning it has.

To verify them, run the command in the [README](README.md#verify-the-sbom-attestations-github-cli) once for each predicate type. The publish jobs run the same verification, and also check the commit.

### Release Rehearsal

`release-rehearsal.yml` runs the release build, `build-vsix.yml` with its input `rehearsal` set, on the commit at hand, without publishing anything. It runs when a pull request changes the release path, every week, and by hand. For a pull request from a fork it does not run the signing job, which needs an OIDC token.

A rehearsal cannot pass as a release. It never runs on a tag, what it signs carries the ref of the rehearsal run, and the publish jobs accept only the release tag's ref. The rehearsal's last job checks this: with the arguments of a release, the provenance, the two SBOM attestations and the Cosign signature of the rehearsal are refused; with their own ref, they are accepted. It also checks that each of the two SBOM attestations is selected by its own predicate type and holds the BOM of its own lifecycle phase.

### Repository Secrets

| Name        | Purpose                  | Used In        | Rotation  | Sensitivity |
| ----------- | ------------------------ | -------------- | --------- | ----------- |
| SONAR_TOKEN | SonarCloud code analysis | sonarcloud.yml | As needed | Medium      |

### Environment Secrets

| Environment       | Name                       | Purpose                                               | Used In                                 | Rotation | Sensitivity     |
| ----------------- | -------------------------- | ----------------------------------------------------- | --------------------------------------- | -------- | --------------- |
| `release-tagging` | RELEASE_TAGGER_CLIENT_ID   | Client ID of the `git-id-switcher-release-tagger` App | auto-tag.yml                            | Never    | Low (public ID) |
| `release-tagging` | RELEASE_TAGGER_PRIVATE_KEY | Private key of the release tagging App                | auto-tag.yml                            | Annual   | High            |
| `production`      | VSCE_PAT                   | VS Code Marketplace publishing                        | publish.yml (`marketplace`)             | Annual   | High            |
| `production`      | OVSX_PAT                   | Open VSX publishing and version removal (unpublish)   | publish.yml (`open-vsx`), unpublish.yml | Annual   | High            |
| `production`      | CLOUDFLARE_API_TOKEN       | R2 documentation deployment                           | publish.yml (`docs`)                    | Annual   | High            |
| `production`      | CLOUDFLARE_ACCOUNT_ID      | Cloudflare account identifier (public)                | publish.yml (`docs`)                    | Never    | Low (public ID) |
| `docs-deploy`     | CLOUDFLARE_API_TOKEN       | R2 documentation deployment                           | deploy-docs.yml                         | Annual   | High            |
| `docs-deploy`     | CLOUDFLARE_ACCOUNT_ID      | Cloudflare account identifier (public)                | deploy-docs.yml                         | Never    | Low (public ID) |
| `site-deploy`     | CLOUDFLARE_API_TOKEN       | variant.fit site deployment (Cloudflare Workers)      | deploy-site.yml                         | Annual   | High            |
| `site-deploy`     | CLOUDFLARE_ACCOUNT_ID      | Cloudflare account identifier (public)                | deploy-site.yml                         | Never    | Low (public ID) |

The two Cloudflare secrets hold the same values in `production` and `docs-deploy`. The `site-deploy` token is a separate token with Workers permissions only.

`unpublish.yml` is started by hand, defaults to a dry run, and waits for the `production` approval, so it can only run on a release tag. It removes the requested versions from Open VSX when `PUBLISH_TO_OPENVSX` is `true`; versions on VS Code Marketplace are removed by hand, because `vsce unpublish` can only remove the whole extension.

### GitHub App Secrets (6 bots × 2 secrets each)

| Bot     | Secrets                                        | Used In         |
| ------- | ---------------------------------------------- | --------------- |
| Justice | JUSTICE_BOT_CLIENT_ID, JUSTICE_BOT_PRIVATE_KEY | justice-bot.yml |
| Luna    | LUNA_BOT_CLIENT_ID, LUNA_BOT_PRIVATE_KEY       | luna-bot.yml    |
| Slow    | SLOW_BOT_CLIENT_ID, SLOW_BOT_PRIVATE_KEY       | slow-bot.yml    |
| Blaze   | BLAZE_BOT_CLIENT_ID, BLAZE_BOT_PRIVATE_KEY     | blaze-bot.yml   |
| Ciel    | CIEL_BOT_CLIENT_ID, CIEL_BOT_PRIVATE_KEY       | ciel-bot.yml    |
| Mimi    | MIMI_BOT_CLIENT_ID, MIMI_BOT_PRIVATE_KEY       | mimi-bot.yml    |

**Security Notes for GitHub Apps**:

- Private Keys do not expire, but annual rotation is recommended
- Client IDs are public identifiers (low sensitivity)
- Private Keys are high sensitivity - treat as passwords
- The six bots have Contents and Pull requests (read and write) and Metadata (read), and no Workflows, Actions, or Administration permission. Each of the six Apps is installed on all of the account's repositories, a wider scope than the release tagging App, which is installed on this repository only. Each job asks its installation token for only what it needs: the review and approval jobs ask for Contents (read) and Pull requests (write), and the one job that opens a pull request from its own branch, started by hand, asks for Contents (write) and Pull requests (write). They comment on, or in Justice's case approve, pull requests. None of them can bypass the `main` branch rules. Mimi's App also has Checks (read), which its review job asks for to read the check runs
- The release tagging App has Contents (read and write) only, is installed on this repository only, and has no webhook

### Environment Protection

| Environment       | Who can deploy                     | Approval                          |
| ----------------- | ---------------------------------- | --------------------------------- |
| `production`      | Tags matching `git-id-switcher-v*` | Repository owner (required)       |
| `release-tagging` | The `main` branch                  | None (runs on every version bump) |
| `docs-deploy`     | The `main` branch                  | None                              |
| `site-deploy`     | The `main` branch                  | None                              |

Administrators cannot bypass the `production` environment's protection rules.

### Release Tag Protection

- **Creation**: Only the `git-id-switcher-release-tagger` App can create `git-id-switcher-v*` tags (ruleset `release-tags-create`). Tags pushed by anyone else, including administrators, are rejected.
- **Update and deletion**: Nobody can move or delete an existing `git-id-switcher-v*` tag (ruleset `release-tags-protect`).
- **Immutable releases**: Published GitHub Releases cannot have their assets changed.

### Rotation Procedure

1. **Generate a new credential** from the provider (Azure DevOps, Open VSX, Cloudflare, or the GitHub App's Key pairs)
2. **Update the GitHub secret** in the environment (or repository) the secret belongs to
3. **Verify workflow execution** by triggering a test run
4. **Revoke the old credential** from the provider

### Provider Links

| Secret                      | Provider     | Management URL                                                                 | Expiration    |
| --------------------------- | ------------ | ------------------------------------------------------------------------------ | ------------- |
| RELEASE_TAGGER_PRIVATE_KEY  | GitHub       | [GitHub Apps](https://github.com/settings/apps)                                | No expiration |
| VSCE_PAT                    | Azure DevOps | [Azure DevOps Tokens](https://dev.azure.com/nullvariant/_usersSettings/tokens) | 2027-01-08    |
| OVSX_PAT                    | Open VSX     | [Open VSX Tokens](https://open-vsx.org/user-settings/tokens)                   | No expiration |
| CLOUDFLARE_API_TOKEN        | Cloudflare   | [Cloudflare API Tokens](https://dash.cloudflare.com/profile/api-tokens)        | No expiration |
| CLOUDFLARE_API_TOKEN (site) | Cloudflare   | [Cloudflare API Tokens](https://dash.cloudflare.com/profile/api-tokens)        | 2027-11-26    |
| SONAR_TOKEN                 | SonarCloud   | [SonarCloud Security](https://sonarcloud.io/account/security)                  | No expiration |
| GitHub App Keys             | GitHub       | [GitHub Apps](https://github.com/settings/apps)                                | No expiration |

**Token Details**:

- **CLOUDFLARE_API_TOKEN**: Named `nullvariant-vscode-extensions-github-actions-deploy`, permissions: Workers R2 Storage:Edit, limited to a single account
- **CLOUDFLARE_API_TOKEN (site)**: Named `variant-fit deploy (GitHub Actions)`, created from the "Edit Cloudflare Workers" template: Workers Routes Write on the `variant.fit` zone only, and the template's account-level Workers permissions (Workers Scripts Write and others) on a single account. Expires after one year
- **RELEASE_TAGGER_PRIVATE_KEY**: Private key of the `git-id-switcher-release-tagger` GitHub App. `auto-tag.yml` exchanges it for a one-hour installation token to push release tags that trigger the publish workflow (built-in GITHUB_TOKEN pushes do not re-trigger workflows)

## See Also

- [GOVERNANCE.md](GOVERNANCE.md) — Project governance model
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — Garden etiquette
- [CONTRIBUTING.md](CONTRIBUTING.md) — How to contribute
- [AGENTS.md](AGENTS.md) — Constraints for AI-assisted contributions
- [Git ID Switcher Threat Model](extensions/git-id-switcher/docs/THREAT_MODEL.md) — STRIDE-based threat analysis
