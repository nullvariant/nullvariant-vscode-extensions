/**
 * The analyzed bill of materials of a VSIX: a CycloneDX BOM made from the VSIX
 * itself, with one file component and its SHA-256 for every entry. It says what is
 * in the package a user installs, and nothing else. The extension ships no
 * third-party code, so the BOM has no library component.
 *
 * "Analyzed" is the CISA name for a BOM made by analyzing a built artifact, and
 * the CycloneDX lifecycle phase `post-build` is defined as information
 * "obtained after a build process has completed and the resulting
 * components(s) are available for further analysis".
 *
 * The VSIX is checked first (vsix-contents.mjs) and the BOM is refused for a VSIX
 * that does not hold exactly the expected entries, so the BOM and the contents the
 * check allows are one and the same. What the BOM says the package is (name, version,
 * publisher, license, repository) is read from the package.json inside that same
 * VSIX, the one whose digest the BOM carries, never from the working tree. The BOM
 * carries no timestamp and its serial number is a UUIDv5 of the VSIX digest, so the
 * same VSIX always yields the same BOM.
 *
 * The bill of materials of the tools that built the VSIX is another BOM, with the
 * phase `build` (see the release workflow).
 *
 * The command line entry is `scripts/generate-analyzed-sbom.mjs`.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extensionDirectory } from './paths.mjs';
import { UUID_HEX_GROUPS } from './patterns.mjs';
import { assertExpectedEntries, compareCodeUnits, readZipEntries } from './vsix-contents.mjs';

// Where vsce writes the package.json of the extension inside the VSIX
const VSIX_MANIFEST_ENTRY = 'extension/package.json';

const SHA256 = 'SHA-256';

// RFC 9562 UUIDv5, section 5.5: SHA-1 over the namespace and the name, the leftmost
// 128 bits kept, the version and the variant written over their bits
const UUID_LENGTH_BYTES = 16;
const VERSION_BYTE_INDEX = 6;
const VARIANT_BYTE_INDEX = 8;
// The version byte keeps its low 4 bits (16 values) under the high nibble 5; the
// variant byte keeps its low 6 bits (64 values) under the variant bits 10
const VERSION_BYTE_KEPT_VALUES = 16;
const VERSION_5_HIGH_NIBBLE = 0x50;
const VARIANT_BYTE_KEPT_VALUES = 64;
const VARIANT_RFC_HIGH_BITS = 0x80;
const DNS_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
// The namespace of this project's analyzed BOM serial numbers: the UUIDv5 of this
// name in the DNS namespace, fixed for good
const ANALYZED_SBOM_NAMESPACE_NAME = 'variant.fit/git-id-switcher/analyzed-sbom';

/**
 * @param {Buffer | string} content
 * @returns {string} the SHA-256 of the content, in hex
 */
function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * @param {Uint8Array} bytes the 16 bytes of a UUID
 * @returns {string} the UUID in its text form, 8-4-4-4-12
 */
function formatUuid(bytes) {
  const [, ...groups] = UUID_HEX_GROUPS.exec(Buffer.from(bytes).toString('hex'));
  return groups.join('-');
}

/**
 * @param {string} namespace a UUID in its text form
 * @param {string} name
 * @returns {string} the UUIDv5 (RFC 9562) of the name in the namespace
 */
export function uuidV5(namespace, name) {
  // eslint-disable-next-line sonarjs/hashing -- RFC 9562 defines UUIDv5 by SHA-1; it names, it does not protect
  const digest = createHash('sha1')
    .update(Buffer.from(namespace.replaceAll('-', ''), 'hex'))
    .update(Buffer.from(name, 'utf8'))
    .digest()
    .subarray(0, UUID_LENGTH_BYTES);
  digest[VERSION_BYTE_INDEX] = (digest[VERSION_BYTE_INDEX] % VERSION_BYTE_KEPT_VALUES) + VERSION_5_HIGH_NIBBLE;
  digest[VARIANT_BYTE_INDEX] = (digest[VARIANT_BYTE_INDEX] % VARIANT_BYTE_KEPT_VALUES) + VARIANT_RFC_HIGH_BITS;
  return formatUuid(digest);
}

const ANALYZED_SBOM_NAMESPACE = uuidV5(DNS_NAMESPACE, ANALYZED_SBOM_NAMESPACE_NAME);

/**
 * @param {string} vsixSha256
 * @returns {string} the serial number of the analyzed BOM of the VSIX with this SHA-256
 */
export function serialNumberOf(vsixSha256) {
  return `urn:uuid:${uuidV5(ANALYZED_SBOM_NAMESPACE, vsixSha256)}`;
}

/**
 * Reads the identity of the package from the package.json held in the VSIX.
 * @param {Buffer | undefined} content the content of `extension/package.json` of the VSIX
 * @returns {{ name: string, version: string, publisher: string, license: string, repository: { url: string } }}
 */
export function parseVsixManifest(content) {
  if (content === undefined) {
    throw new Error(`${VSIX_MANIFEST_ENTRY} is not in the VSIX`);
  }
  let manifest;
  try {
    manifest = JSON.parse(content.toString('utf8'));
  } catch (error) {
    throw new Error(`${VSIX_MANIFEST_ENTRY} in the VSIX is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  const fields = {
    name: manifest?.name,
    version: manifest?.version,
    publisher: manifest?.publisher,
    license: manifest?.license,
    'repository.url': manifest?.repository?.url,
  };
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || value === '') {
      throw new Error(`${VSIX_MANIFEST_ENTRY} in the VSIX has no ${field}`);
    }
  }
  return { name: manifest.name, version: manifest.version, publisher: manifest.publisher, license: manifest.license, repository: { url: manifest.repository.url } };
}

/**
 * @param {{ manifest: Record<string, any>, vsixSha256: string, entries: { name: string, sha256: string }[] }} vsix
 * @returns {Record<string, any>} the BOM of a VSIX whose entries and manifest are given
 */
export function buildAnalyzedSbom({ manifest, vsixSha256, entries }) {
  const componentRef = `${manifest.name}@${manifest.version}`;
  const files = entries.toSorted((left, right) => compareCodeUnits(left.name, right.name));
  const fileRefs = files.map((file) => `file:${file.name}`);
  return {
    // The identifier of the schema as the CycloneDX specification writes it, not a link that is fetched
    // eslint-disable-next-line unicorn/prefer-https
    $schema: 'http://cyclonedx.org/schema/bom-1.6.schema.json',
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    serialNumber: serialNumberOf(vsixSha256),
    version: 1,
    metadata: {
      lifecycles: [{ phase: 'post-build' }],
      tools: {
        components: [
          { type: 'application', name: 'generate-analyzed-sbom.mjs', description: 'Analyzed BOM of a VSIX, from its entries' },
        ],
      },
      component: {
        'bom-ref': componentRef,
        type: 'application',
        name: manifest.name,
        version: manifest.version,
        description: 'The VSIX of the extension',
        supplier: { name: manifest.publisher },
        licenses: [{ license: { id: manifest.license } }],
        hashes: [{ alg: SHA256, content: vsixSha256 }],
        externalReferences: [{ type: 'vcs', url: manifest.repository.url }],
      },
    },
    components: files.map((file, index) => ({
      'bom-ref': fileRefs[index],
      type: 'file',
      name: file.name,
      hashes: [{ alg: SHA256, content: file.sha256 }],
    })),
    dependencies: [{ ref: componentRef, dependsOn: [] }],
    compositions: [{ aggregate: 'complete', assemblies: fileRefs }],
  };
}

/**
 * Reads the VSIX at `vsixPath` once, checks its entries against the extension in
 * `directory`, then builds its BOM from what the VSIX holds. Rejects when the check
 * fails, when the package.json inside the VSIX is missing, broken or incomplete, or
 * when `expectedVersion` is given and the VSIX holds another version.
 * @param {string} vsixPath
 * @param {{ directory?: string, expectedVersion?: string }} [options]
 * @returns {Promise<Record<string, any>>}
 */
export async function generateAnalyzedSbom(vsixPath, { directory = extensionDirectory, expectedVersion } = {}) {
  const vsix = readFileSync(vsixPath);
  const entries = await readZipEntries(vsix, [VSIX_MANIFEST_ENTRY]);
  assertExpectedEntries(
    entries.map((entry) => entry.name),
    directory
  );
  const manifest = parseVsixManifest(entries.find((entry) => entry.name === VSIX_MANIFEST_ENTRY)?.content);
  if (expectedVersion !== undefined && manifest.version !== expectedVersion) {
    throw new Error(`The VSIX holds version ${manifest.version}, not the expected ${expectedVersion}`);
  }
  return buildAnalyzedSbom({
    manifest,
    vsixSha256: sha256Hex(vsix),
    entries: entries.map(({ name, sha256 }) => ({ name, sha256 })),
  });
}
