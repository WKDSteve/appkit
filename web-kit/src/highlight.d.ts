// Made from ui-kit/src/highlight.ts by tools/from-ui-kit.mjs: change it there.

/** The classes a run can have; the colour of each is `--tok-<cls>` in `tokens.css`. */
export type TokenClass = 'string' | 'number' | 'literal' | 'key' | 'keyword' | 'comment' | 'punct' | 'time' | 'error' | 'warn' | 'info';
export const TOKEN_CLASSES: readonly TokenClass[];
/** A piece of a line; `cls` absent: plain text. */
export type Run = {
    text: string;
    cls?: TokenClass;
};
/** The languages that are coloured. Other names (and `plaintext`) give runs without a class. */
export const HIGHLIGHT_LANGUAGES: readonly ["json", "csv", "tsv", "yaml", "toml", "ini", "lua", "log"];
export type HighlightLanguage = (typeof HIGHLIGHT_LANGUAGES)[number];
/** Above this many characters a text is not coloured (it is shown as it is). */
export const MAX_HIGHLIGHT_CHARS: number;
/** Above this many lines a text is not coloured. */
export const MAX_HIGHLIGHT_LINES = 20000;
/** The lines of a text: split at `\n`, a `\r` before it is not part of the line. */
export function splitLines(text: string): string[];
/** True when `highlight` colours this language (its name as `languageForPath` gives it, or an alias such as `yml`). */
export function canHighlight(lang: string): boolean;
/**
 * The runs of every line of `text` in the language `lang`. Unknown language, more than `MAX_HIGHLIGHT_CHARS`
 * characters or more than `MAX_HIGHLIGHT_LINES` lines: one run without a class per line (none for an empty line).
 */
export function highlight(text: string, lang: string): Run[][];
