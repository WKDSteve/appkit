// The modules of ui-kit that a page without a build can use as well, as plain JavaScript with their types: ui-kit keeps
// the one source (TypeScript), this writes `src/<name>.js` and `src/<name>.d.ts`. Only a module without imports can be
// one of them. test/from-ui-kit.test.mjs compares what is committed with what this makes.
//
//   node tools/from-ui-kit.mjs        (from web-kit/; after a change of one of them, with ui-kit installed)

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const MODULES = Object.freeze(['highlight', 'language']);

const UI = new URL('../../ui-kit/', import.meta.url);
const SRC = new URL('../src/', import.meta.url);

/** `{ '<name>.js': text, '<name>.d.ts': text }` of every module, made from its source in ui-kit. */
export function made() {
  // The compiler ui-kit is checked with; web-kit installs nothing of its own.
  const ts = createRequire(new URL('package.json', UI))('typescript');
  const compilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    verbatimModuleSyntax: true,
    newLine: ts.NewLineKind.LineFeed,
  };
  const out = {};
  for (const name of MODULES) {
    const source = readFileSync(new URL(`src/${name}.ts`, UI), 'utf8').replaceAll('\r\n', '\n');
    if (/^\s*(?:import\b|export\b[^;]*\bfrom\s*['"])/m.test(source)) throw new Error(`${name}.ts has an import: it cannot stand alone`);
    const options = { compilerOptions, fileName: `${name}.ts`, reportDiagnostics: true };
    const js = ts.transpileModule(source, options);
    const types = ts.transpileDeclaration(source, {
      ...options,
      compilerOptions: { ...compilerOptions, declaration: true, isolatedDeclarations: true },
    });
    const wrong = [...(js.diagnostics ?? []), ...(types.diagnostics ?? [])];
    if (wrong.length > 0) throw new Error(`${name}.ts: ${ts.flattenDiagnosticMessageText(wrong[0].messageText, '\n')}`);
    const head = `// Made from ui-kit/src/${name}.ts by tools/from-ui-kit.mjs: change it there.\n\n`;
    out[`${name}.js`] = head + js.outputText;
    out[`${name}.d.ts`] = head + types.outputText.replace(/^export declare /gm, 'export ');
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [file, text] of Object.entries(made())) writeFileSync(new URL(file, SRC), text);
}
