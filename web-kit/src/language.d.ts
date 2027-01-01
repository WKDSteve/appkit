// Made from ui-kit/src/language.ts by tools/from-ui-kit.mjs: change it there.

/** The last part of a path (`/` or `\` between the parts), in small letters. */
export function baseName(path: string): string;
/** The extension of a path in small letters, without the dot; empty for none and for a name like `.gitignore`. */
export function extension(path: string): string;
/**
 * The language of a file for `highlight`, from its name: by extension, or a known name without one (`Makefile`).
 * `plaintext` when there is none; `highlight` colours only some of these names (`canHighlight`).
 */
export function languageForPath(path: string): string;
