// Made from ui-kit/src/language.ts by tools/from-ui-kit.mjs: change it there.

// The language of a file by its name, for `highlight`. Apart from `files.ts`, so that a page that only colours a text
// takes no reader of tables along. `web-kit/src/language.js` is made from this file (`web-kit/tools/from-ui-kit.mjs`).
const EXT_LANG = {
    json: 'json',
    jsonc: 'json',
    jsonl: 'json',
    ndjson: 'json',
    csv: 'csv',
    tsv: 'tsv',
    yaml: 'yaml',
    yml: 'yaml',
    toml: 'toml',
    ini: 'ini',
    lua: 'lua',
    log: 'log',
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    svelte: 'svelte',
    py: 'python',
    go: 'go',
    rs: 'rust',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    c: 'c',
    h: 'c',
    cpp: 'cpp',
    hpp: 'cpp',
    cc: 'cpp',
    cxx: 'cpp',
    java: 'java',
    rb: 'ruby',
    php: 'php',
    css: 'css',
    scss: 'scss',
    html: 'html',
    htm: 'html',
    xml: 'xml',
    sql: 'sql',
    ps1: 'powershell',
    bat: 'bat',
    cmd: 'bat',
    vim: 'vim',
    diff: 'diff',
    patch: 'diff',
    md: 'markdown',
    markdown: 'markdown',
};
const NAME_LANG = {
    dockerfile: 'dockerfile',
    makefile: 'makefile',
};
/** The last part of a path (`/` or `\` between the parts), in small letters. */
export function baseName(path) {
    return (path.split(/[/\\]/).pop() ?? path).toLowerCase();
}
/** The extension of a path in small letters, without the dot; empty for none and for a name like `.gitignore`. */
export function extension(path) {
    const base = baseName(path);
    const dot = base.lastIndexOf('.');
    return dot <= 0 ? (base.startsWith('.') ? base.slice(1) : '') : base.slice(dot + 1);
}
/**
 * The language of a file for `highlight`, from its name: by extension, or a known name without one (`Makefile`).
 * `plaintext` when there is none; `highlight` colours only some of these names (`canHighlight`).
 */
export function languageForPath(path) {
    const base = baseName(path);
    if (Object.hasOwn(NAME_LANG, base))
        return NAME_LANG[base];
    const ext = extension(path);
    return Object.hasOwn(EXT_LANG, ext) ? EXT_LANG[ext] : 'plaintext';
}
