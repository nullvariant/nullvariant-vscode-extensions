/**
 * The link transformations that turn the English README (docs/i18n/en/README.md,
 * the single source) into the README of the extension, with absolute GitHub URLs for
 * the platforms that show it (VS Code Marketplace, Open VSX, GitHub).
 *
 * The command line entry is `scripts/generate-root-readme.mjs`.
 */
import {
  README_CONTRIBUTING_LINK,
  README_DESIGN_PHILOSOPHY_HTML_LINK,
  README_DESIGN_PHILOSOPHY_MARKDOWN_LINK,
  README_ENGLISH_IMAGE_SUFFIX,
  README_LANGUAGES_LINK,
  README_LANGUAGE_LINK,
  README_LICENSE_LINK,
} from './patterns.mjs';

const GITHUB_BASE = 'https://github.com/nullvariant/nullvariant-vscode-extensions/blob/main';
const EXTENSION_PATH = 'extensions/git-id-switcher';

export const AUTO_GENERATED_HEADER = `<!-- 🚨 AUTO-GENERATED FILE - DO NOT EDIT DIRECTLY 🚨
     Source: docs/i18n/en/README.md
     Run: pnpm run generate:readme -->

`;

/**
 * All link transformations to apply: a pattern and its replacement (a string or a function).
 */
const TRANSFORMATIONS = [
  // Transform relative language links: ../ja/README.md -> absolute GitHub URL
  {
    pattern: README_LANGUAGE_LINK,
    replacement: (_match, language) => `href="${GITHUB_BASE}/${EXTENSION_PATH}/docs/i18n/${language}/README.md"`,
  },
  // Transform LANGUAGES.md link: ../../LANGUAGES.md -> absolute GitHub URL
  {
    pattern: README_LANGUAGES_LINK,
    replacement: `href="${GITHUB_BASE}/${EXTENSION_PATH}/docs/LANGUAGES.md"`,
  },
  // Remove -en suffix from image filenames: demo-en.png -> demo.png
  {
    pattern: README_ENGLISH_IMAGE_SUFFIX,
    replacement: '.png',
  },
  // Transform CONTRIBUTING.md markdown link to absolute GitHub URL
  {
    pattern: README_CONTRIBUTING_LINK,
    replacement: `[CONTRIBUTING.md](${GITHUB_BASE}/CONTRIBUTING.md)`,
  },
  // Transform LICENSE markdown link to absolute GitHub URL
  {
    pattern: README_LICENSE_LINK,
    replacement: `[LICENSE](${GITHUB_BASE}/LICENSE)`,
  },
  // Transform DESIGN_PHILOSOPHY.md markdown-style link to absolute GitHub URL
  {
    pattern: README_DESIGN_PHILOSOPHY_MARKDOWN_LINK,
    replacement: `(${GITHUB_BASE}/${EXTENSION_PATH}/docs/DESIGN_PHILOSOPHY.md)`,
  },
  // Transform DESIGN_PHILOSOPHY.md HTML href to absolute GitHub URL
  {
    pattern: README_DESIGN_PHILOSOPHY_HTML_LINK,
    replacement: `href="${GITHUB_BASE}/${EXTENSION_PATH}/docs/DESIGN_PHILOSOPHY.md"`,
  },
];

/**
 * Applies all transformations to the content.
 * @param {string} content the content to transform
 * @returns {string} the transformed content
 */
export function applyTransformations(content) {
  let text = content;
  for (const { pattern, replacement } of TRANSFORMATIONS) {
    text = text.replaceAll(pattern, (...matched) =>
      typeof replacement === 'function' ? replacement(...matched) : replacement
    );
  }
  return text;
}
