// Builds index.html: type-checks src/editor.ts, compiles it into src/page.html, and fills every
// <pre data-src="name …"> with the TypeScript source of those top-level declarations.
// Usage: npm install && node build.mjs
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

process.chdir(path.dirname(fileURLToPath(import.meta.url))); // paths below are relative to this file

execFileSync('npx', ['tsc', '-p', '.'], { stdio: 'inherit' }); // throws on any type error

const src = fs.readFileSync('src/editor.ts', 'utf8');
const file = ts.createSourceFile('editor.ts', src, ts.ScriptTarget.Latest, true);
const decls = new Map();
for (const st of file.statements) {
  const names = ts.isVariableStatement(st) ? st.declarationList.declarations.map((d) => d.name.getText(file))
    : st.name ? [st.name.getText(file)] : [];
  for (const n of names) {
    if (decls.has(n)) throw new Error(`editor.ts declares "${n}" twice; code blocks would be ambiguous`);
    const end = ts.getTrailingCommentRanges(src, st.end)?.at(-1)?.end ?? st.end; // keep a comment at the end of its last line
    decls.set(n, src.slice(st.getStart(file, true), end)); // and its /** doc comment */
  }
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Syntax highlighting, done here so the page needs no library: TypeScript's own scanner splits the code into
// tokens, and each token gets a class. c = comment, k = keyword, s = string, n = number, t = type, f = function.
const KEYWORDS = new Set(('const let var function return if else for of while break continue switch case default new typeof ' +
  'instanceof in type as satisfies true false null undefined this void never number string boolean unknown').split(' '));
const S = ts.SyntaxKind;
function highlight(code) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, code);
  const tokens = [], templates = []; // templates: open `${` braces inside each template literal we're in
  for (let kind = scanner.scan(); kind !== S.EndOfFileToken; kind = scanner.scan()) {
    if (kind === S.TemplateHead) templates.push(0);
    else if (kind === S.OpenBraceToken && templates.length) templates[templates.length - 1]++;
    else if (kind === S.CloseBraceToken && templates.length) {
      if (templates.at(-1) === 0) { kind = scanner.reScanTemplateToken(false); if (kind === S.TemplateTail) templates.pop(); }
      else templates[templates.length - 1]--;
    }
    tokens.push({ kind, text: scanner.getTokenText() });
  }
  if (tokens.map((t) => t.text).join('') !== code) throw new Error('highlighter lost text');
  const trivia = new Set([S.WhitespaceTrivia, S.NewLineTrivia, S.SingleLineCommentTrivia, S.MultiLineCommentTrivia]);
  const near = (i, step) => { for (let j = i + step; tokens[j]; j += step) if (!trivia.has(tokens[j].kind)) return tokens[j].text; return ''; };
  return tokens.map(({ kind, text }, i) => {
    let cls = '';
    if (kind === S.SingleLineCommentTrivia || kind === S.MultiLineCommentTrivia) cls = 'c';
    else if (kind === S.StringLiteral || (kind >= S.NoSubstitutionTemplateLiteral && kind <= S.TemplateTail)) cls = 's';
    else if (kind === S.NumericLiteral) cls = 'n';
    else if (/^[A-Za-z_$]/.test(text)) {
      const property = near(i, -1) === '.' || near(i, 1) === ':' && KEYWORDS.has(text); // node.in, { in: … }
      if (KEYWORDS.has(text) && !property) cls = 'k';
      else if (near(i, 1) === '(') cls = 'f';
      else if (/^[A-Z][a-z]/.test(text)) cls = 't';
    }
    return cls ? `<span class="${cls}">${esc(text)}</span>` : esc(text);
  }).join('');
}

const snippet = (names) => names.trim().split(/\s+/).map((n) => {
  if (!decls.has(n)) throw new Error(`page.html asks for "${n}", which editor.ts doesn't declare`);
  return decls.get(n);
}).join('\n\n');

const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
new vm.Script(js); // throws if the output isn't a plain script (e.g. it has import/export)
if (/<\/script|<!--/i.test(js)) throw new Error('compiled script contains </script or <!--, which break an inline <script>');
const page = fs.readFileSync('src/page.html', 'utf8');
if (page.split('<script src="editor.js"></script>').length !== 2) throw new Error('page.html needs exactly one <script src="editor.js"></script> placeholder');
const filled = page.replace(/<pre data-src="([^"]+)"><\/pre>/g, (_, names) => `<pre class="src">${highlight(snippet(names))}</pre>`);
if (/<pre\b[^>]*\bdata-src\b/i.test(filled)) throw new Error('unfilled code block: write it exactly as <pre data-src="names"></pre>');
const html = filled.replace('<script src="editor.js"></script>', () => `<script>\n${js}</script>`);
fs.writeFileSync('index.html', html);
console.log(`index.html: ${(html.length / 1024).toFixed(0)} KB`);
