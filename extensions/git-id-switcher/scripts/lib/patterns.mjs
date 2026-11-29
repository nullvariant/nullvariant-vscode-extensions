/**
 * The regular expressions of the scripts, in one place, as the extension keeps its
 * own in core/constants.ts and validators/common.ts. Code outside this file does
 * not write a regular expression inline.
 */

/** A character that makes an entry of the `files` list of package.json a glob. */
export const GLOB_CHARACTER = /[*?![(]/;

/** A glob character other than `*`: what a pattern with one `*` in its name must not hold. */
export const GLOB_CHARACTER_OTHER_THAN_STAR = /[?![(]/;

/** The five groups of hex digits of a UUID, 8-4-4-4-12, cut out of 32 hex digits. */
export const UUID_HEX_GROUPS = /^(.{8})(.{4})(.{4})(.{4})(.{12})$/;

/** The block of DOCUMENT_HASHES in documentationInternal.ts. */
export const DOCUMENT_HASHES_BLOCK = /export const DOCUMENT_HASHES: Record<string, string> = \{[\s\S]*?\};/;

/** The links of the English README that generate-root-readme.mjs turns into absolute URLs. */
export const README_LANGUAGE_LINK = /href="\.\.\/([a-zA-Z-]+)\/README\.md"/g;
export const README_LANGUAGES_LINK = /href="\.\.\/\.\.\/LANGUAGES\.md"/g;
export const README_ENGLISH_IMAGE_SUFFIX = /-en\.png/g;
export const README_CONTRIBUTING_LINK = /\[CONTRIBUTING\.md\]\([^)]+\)/g;
export const README_LICENSE_LINK = /\[LICENSE\]\([^)]+\)/g;
export const README_DESIGN_PHILOSOPHY_MARKDOWN_LINK = /\(\.\.\/\.\.\/DESIGN_PHILOSOPHY\.md\)/g;
export const README_DESIGN_PHILOSOPHY_HTML_LINK = /href="\.\.\/\.\.\/DESIGN_PHILOSOPHY\.md"/g;
