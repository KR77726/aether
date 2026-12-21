/**
 * Zero-dependency ESM-to-IIFE Client Bundler for Antigravity Wallpaper Engine.
 *
 * Bundles `src/shared/*`, `src/client/*`, and `src/ui/**` into ONE self-contained
 * browser-safe IIFE at `dist/client-bundle.js` exposing:
 *   - `globalThis.__agWallpaperEngineBoot = initWallpaperEngine`
 *   - `globalThis.__agWallpaperEngineBundleHash = "<sha256-16>"`
 *
 * Validates generated syntax with Node's `vm.Script` before writing.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const REGEX_PREV_KEYWORDS = new Set([
  'return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete',
  'new', 'yield', 'await', 'else', 'do', 'export', 'default',
]);

const REGEX_PREV_PUNCTS = new Set([
  '(', '[', '{', ',', ';', ':', '=', '!', '&', '|', '?', '+', '-', '*', '%', '^', '~', '<', '>', '=>',
]);

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

/**
 * Lightweight JS tokenizer that accurately skips comments, strings, nested template literals,
 * and regex literals, tracking brace/paren/bracket depth at every token.
 */
const STATEMENT_START_KEYWORDS = new Set([
  'export', 'import', 'const', 'let', 'var', 'function', 'async', 'class',
  'if', 'for', 'while', 'do', 'switch', 'try', 'return', 'throw',
]);

function tokenizeJs(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;
  let line = 1;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  const templateBraceStack = [];
  let prevSig = null;

  function canStartRegex() {
    if (!prevSig) return true;
    if (prevSig.type === 'ident') return REGEX_PREV_KEYWORDS.has(prevSig.value);
    if (prevSig.type === 'punct') return REGEX_PREV_PUNCTS.has(prevSig.value);
    return false;
  }

  function scanTemplateChunk(startPos) {
    let j = startPos;
    const startLine = line;
    while (j < len) {
      const ch = src[j];
      if (ch === '\n') line += 1;
      if (ch === '\\') {
        if (src[j + 1] === '\n') line += 1;
        j += 2;
        continue;
      }
      if (ch === '`') {
        j += 1;
        tokens.push({ type: 'template', start: startPos, end: j, line: startLine, value: src.slice(startPos, j), braceDepth, parenDepth, bracketDepth });
        prevSig = tokens[tokens.length - 1];
        return j;
      }
      if (ch === '$' && src[j + 1] === '{') {
        j += 2;
        tokens.push({ type: 'template_head', start: startPos, end: j, line: startLine, value: src.slice(startPos, j), braceDepth, parenDepth, bracketDepth });
        templateBraceStack.push(braceDepth);
        braceDepth += 1;
        prevSig = { type: 'punct', value: '{' };
        return j;
      }
      j += 1;
    }
    return j;
  }

  while (i < len) {
    const ch = src[i];

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\v') {
      if (ch === '\n') line += 1;
      i += 1;
      continue;
    }

    // Line comment
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line += 1;
        i += 1;
      }
      i += 2;
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      const startLine = line;
      i += 1;
      while (i < len) {
        if (src[i] === '\\') {
          if (src[i + 1] === '\n') line += 1;
          i += 2;
          continue;
        }
        if (src[i] === '\n') line += 1;
        if (src[i] === quote) { i += 1; break; }
        i += 1;
      }
      const raw = src.slice(start, i);
      const tok = { type: 'string', start, end: i, line: startLine, value: raw, braceDepth, parenDepth, bracketDepth };
      tokens.push(tok);
      prevSig = tok;
      continue;
    }

    // Template literal
    if (ch === '`') {
      i = scanTemplateChunk(i + 1);
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex()) {
      const start = i;
      const startLine = line;
      i += 1;
      let inClass = false;
      while (i < len) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') { inClass = true; i += 1; continue; }
        if (src[i] === ']') { inClass = false; i += 1; continue; }
        if (src[i] === '/' && !inClass) { i += 1; break; }
        if (src[i] === '\n') break;
        i += 1;
      }
      while (i < len && isIdentStart(src[i])) i += 1;
      const tok = { type: 'regex', start, end: i, line: startLine, value: src.slice(start, i), braceDepth, parenDepth, bracketDepth };
      tokens.push(tok);
      prevSig = tok;
      continue;
    }

    // Number
    if ((ch >= '0' && ch <= '9') || (ch === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      const start = i;
      while (i < len && (isIdentPart(src[i]) || src[i] === '.')) i += 1;
      const tok = { type: 'number', start, end: i, line, value: src.slice(start, i), braceDepth, parenDepth, bracketDepth };
      tokens.push(tok);
      prevSig = tok;
      continue;
    }

    // Identifier / keyword
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(src[i])) i += 1;
      const tok = { type: 'ident', start, end: i, line, value: src.slice(start, i), braceDepth, parenDepth, bracketDepth };
      tokens.push(tok);
      prevSig = tok;
      continue;
    }

    // Closing brace that may resume a template literal
    if (ch === '}') {
      const start = i;
      braceDepth = Math.max(0, braceDepth - 1);
      i += 1;
      if (templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === braceDepth) {
        templateBraceStack.pop();
        i = scanTemplateChunk(i);
        continue;
      }
      const tok = { type: 'punct', start, end: i, line, value: '}', braceDepth, parenDepth, bracketDepth };
      tokens.push(tok);
      prevSig = tok;
      continue;
    }

    // Multi-char punctuators relevant for regex detection & arrows
    if (ch === '=' && src[i + 1] === '>') {
      const tok = { type: 'punct', start: i, end: i + 2, line, value: '=>', braceDepth, parenDepth, bracketDepth };
      tokens.push(tok);
      prevSig = tok;
      i += 2;
      continue;
    }
    if ((ch === '+' && src[i + 1] === '+') || (ch === '-' && src[i + 1] === '-')) {
      const tok = { type: 'punct', start: i, end: i + 2, line, value: ch + ch, braceDepth, parenDepth, bracketDepth };
      tokens.push(tok);
      prevSig = tok;
      i += 2;
      continue;
    }

    const start = i;
    const tok = { type: 'punct', start, end: i + 1, line, value: ch, braceDepth, parenDepth, bracketDepth };
    if (ch === '{') braceDepth += 1;
    else if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    tokens.push(tok);
    prevSig = tok;
    i += 1;
  }

  return tokens;
}

function unquoteString(raw) {
  try {
    if (raw.startsWith('"') && raw.endsWith('"')) return JSON.parse(raw);
    if (raw.startsWith("'") && raw.endsWith("'")) {
      return raw.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, '\\');
    }
  } catch { /* fallthrough */ }
  return raw.slice(1, -1);
}

/**
 * Extracts all declared binding identifiers from a `const`/`let`/`var` declaration
 * starting at token index `startIdx` (the first token after `const`/`let`/`var`).
 */
function extractDeclaredBindings(tokens, startIdx) {
  const names = [];
  let idx = startIdx;
  const baseBrace = tokens[startIdx] ? tokens[startIdx].braceDepth : 0;
  const baseParen = tokens[startIdx] ? tokens[startIdx].parenDepth : 0;
  const baseBracket = tokens[startIdx] ? tokens[startIdx].bracketDepth : 0;

  function parseBindingPattern() {
    const t = tokens[idx];
    if (!t) return;
    if (t.type === 'ident') {
      names.push(t.value);
      idx += 1;
      return;
    }
    if (t.value === '{') {
      idx += 1;
      while (idx < tokens.length && tokens[idx].value !== '}') {
        if (tokens[idx].value === '.' && tokens[idx + 1]?.value === '.' && tokens[idx + 2]?.value === '.') {
          idx += 3;
          parseBindingPattern();
        } else if (tokens[idx].type === 'ident' || tokens[idx].type === 'string' || tokens[idx].type === 'number') {
          const propTok = tokens[idx];
          idx += 1;
          if (tokens[idx] && tokens[idx].value === ':') {
            idx += 1;
            parseBindingPattern();
          } else if (propTok.type === 'ident') {
            names.push(propTok.value);
          }
          // Skip default value `= expr` until `,` or `}` at current pattern depth
          if (tokens[idx] && tokens[idx].value === '=') {
            const targetBrace = tokens[idx].braceDepth;
            const targetParen = tokens[idx].parenDepth;
            const targetBracket = tokens[idx].bracketDepth;
            idx += 1;
            while (idx < tokens.length) {
              const cur = tokens[idx];
              if (cur.braceDepth < targetBrace) break;
              if (cur.braceDepth === targetBrace && cur.parenDepth === targetParen && cur.bracketDepth === targetBracket && (cur.value === ',' || cur.value === '}')) break;
              idx += 1;
            }
          }
        }
        if (tokens[idx] && tokens[idx].value === ',') idx += 1;
        else if (tokens[idx] && tokens[idx].value !== '}') idx += 1;
      }
      if (tokens[idx] && tokens[idx].value === '}') idx += 1;
      return;
    }
    if (t.value === '[') {
      idx += 1;
      while (idx < tokens.length && tokens[idx].value !== ']') {
        if (tokens[idx].value === ',') {
          idx += 1;
          continue;
        }
        if (tokens[idx].value === '.' && tokens[idx + 1]?.value === '.' && tokens[idx + 2]?.value === '.') {
          idx += 3;
        }
        parseBindingPattern();
        if (tokens[idx] && tokens[idx].value === '=') {
          const targetBrace = tokens[idx].braceDepth;
          const targetParen = tokens[idx].parenDepth;
          const targetBracket = tokens[idx].bracketDepth;
          idx += 1;
          while (idx < tokens.length) {
            const cur = tokens[idx];
            if (cur.bracketDepth < targetBracket) break;
            if (cur.braceDepth === targetBrace && cur.parenDepth === targetParen && cur.bracketDepth === targetBracket && (cur.value === ',' || cur.value === ']')) break;
            idx += 1;
          }
        }
        if (tokens[idx] && tokens[idx].value === ',') idx += 1;
      }
      if (tokens[idx] && tokens[idx].value === ']') idx += 1;
    }
  }

  // Loop over comma-separated declarators: `a = 1, b = 2;`
  while (idx < tokens.length) {
    parseBindingPattern();
    // Skip initializer until top-level `,` or `;` or ASI statement boundary
    if (tokens[idx] && tokens[idx].value === '=') {
      idx += 1;
      while (idx < tokens.length) {
        const cur = tokens[idx];
        const prev = tokens[idx - 1];
        if (cur.braceDepth === baseBrace && cur.parenDepth === baseParen && cur.bracketDepth === baseBracket) {
          if (cur.value === ';' || cur.value === ',') break;
          if (prev && cur.line > prev.line && cur.type === 'ident' && STATEMENT_START_KEYWORDS.has(cur.value)) {
            break;
          }
        }
        idx += 1;
      }
    }
    if (tokens[idx] && tokens[idx].value === ',') {
      idx += 1;
      continue;
    }
    break;
  }

  return names;
}

/**
 * Parses `{ a, b as c, default as d }` starting at the `{` token index.
 * Returns `{ pairs: [{ imported, local }], endIdx }`.
 */
function parseNamedClause(tokens, openBraceIdx) {
  const pairs = [];
  let i = openBraceIdx + 1;
  while (i < tokens.length && tokens[i].value !== '}') {
    if (tokens[i].value === ',') { i += 1; continue; }
    const first = tokens[i];
    if (!first) break;
    i += 1;
    let second = first;
    if (tokens[i] && tokens[i].type === 'ident' && tokens[i].value === 'as' && tokens[i + 1]) {
      second = tokens[i + 1];
      i += 2;
    }
    pairs.push({
      first: first.type === 'string' ? unquoteString(first.value) : first.value,
      second: second.type === 'string' ? unquoteString(second.value) : second.value,
    });
    if (tokens[i] && tokens[i].value === ',') i += 1;
  }
  return { pairs, endIdx: i }; // endIdx points at '}'
}

/**
 * Transforms an ES module source string into a scoped CommonJS-style factory body.
 * Returns `{ code, dependencies, exports }`.
 *
 * @param {string} source
 * @param {string} moduleId
 * @param {(specifier: string, fromModuleId: string) => string} resolveSpecifier
 */
export function transformEsmModule(source, moduleId, resolveSpecifier) {
  const tokens = tokenizeJs(source);
  const replacements = []; // { start, end, text }
  const dependencies = [];
  const exportBindings = []; // { exported, local }
  let tempCounter = 0;

  function addDep(specifier) {
    const resolved = resolveSpecifier(specifier, moduleId);
    if (!dependencies.includes(resolved)) dependencies.push(resolved);
    return resolved;
  }

  function consumeOptionalSemi(tokenIdx) {
    if (tokens[tokenIdx] && tokens[tokenIdx].value === ';') {
      return { endPos: tokens[tokenIdx].end, nextIdx: tokenIdx + 1 };
    }
    return { endPos: tokens[tokenIdx - 1].end, nextIdx: tokenIdx };
  }

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    const isTopLevel = tok.braceDepth === 0 && tok.parenDepth === 0 && tok.bracketDepth === 0;

    // ── Top-level `import ...` ─────────────────────────────────────────────
    if (isTopLevel && tok.type === 'ident' && tok.value === 'import') {
      // Skip dynamic import `import(...)` or `import.meta`
      const next = tokens[i + 1];
      if (!next || next.value === '(' || next.value === '.') {
        i += 1;
        continue;
      }

      const stmtStart = tok.start;

      // Side-effect import: `import './foo.js';`
      if (next.type === 'string') {
        const resolved = addDep(unquoteString(next.value));
        const { endPos, nextIdx } = consumeOptionalSemi(i + 2);
        replacements.push({ start: stmtStart, end: endPos, text: `__require(${JSON.stringify(resolved)});` });
        i = nextIdx;
        continue;
      }

      let defaultLocal = '';
      let namespaceLocal = '';
      let namedPairs = [];
      let cursor = i + 1;

      if (tokens[cursor] && tokens[cursor].value === '*') {
        // `import * as ns from '...'`
        namespaceLocal = tokens[cursor + 2]?.value || '';
        cursor += 3;
      } else if (tokens[cursor] && tokens[cursor].value === '{') {
        // `import { ... } from '...'`
        const parsed = parseNamedClause(tokens, cursor);
        namedPairs = parsed.pairs;
        cursor = parsed.endIdx + 1;
      } else if (tokens[cursor] && tokens[cursor].type === 'ident') {
        // `import def ...`
        defaultLocal = tokens[cursor].value;
        cursor += 1;
        if (tokens[cursor] && tokens[cursor].value === ',') {
          cursor += 1;
          if (tokens[cursor] && tokens[cursor].value === '*') {
            namespaceLocal = tokens[cursor + 2]?.value || '';
            cursor += 3;
          } else if (tokens[cursor] && tokens[cursor].value === '{') {
            const parsed = parseNamedClause(tokens, cursor);
            namedPairs = parsed.pairs;
            cursor = parsed.endIdx + 1;
          }
        }
      }

      if (tokens[cursor] && tokens[cursor].value === 'from' && tokens[cursor + 1]?.type === 'string') {
        const spec = unquoteString(tokens[cursor + 1].value);
        const resolved = addDep(spec);
        const { endPos, nextIdx } = consumeOptionalSemi(cursor + 2);

        const parts = [];
        if (namespaceLocal && !defaultLocal && !namedPairs.length) {
          parts.push(`const ${namespaceLocal} = __require(${JSON.stringify(resolved)});`);
        } else if (!defaultLocal && !namespaceLocal && namedPairs.length) {
          const props = namedPairs.map((p) => (p.first === p.second ? p.first : `${p.first}: ${p.second}`)).join(', ');
          parts.push(`const { ${props} } = __require(${JSON.stringify(resolved)});`);
        } else {
          const tmp = `__imp_${tempCounter++}`;
          parts.push(`const ${tmp} = __require(${JSON.stringify(resolved)});`);
          if (defaultLocal) parts.push(`const ${defaultLocal} = (${tmp} && ${tmp}.__esModule ? ${tmp}.default : ${tmp});`);
          if (namespaceLocal) parts.push(`const ${namespaceLocal} = ${tmp};`);
          if (namedPairs.length) {
            const props = namedPairs.map((p) => (p.first === p.second ? p.first : `${p.first}: ${p.second}`)).join(', ');
            parts.push(`const { ${props} } = ${tmp};`);
          }
        }

        replacements.push({ start: stmtStart, end: endPos, text: parts.join(' ') });
        i = nextIdx;
        continue;
      }
    }

    // ── Top-level `export ...` ─────────────────────────────────────────────
    if (isTopLevel && tok.type === 'ident' && tok.value === 'export') {
      const next = tokens[i + 1];
      if (!next) { i += 1; continue; }

      // `export * from './foo.js'` or `export * as ns from './foo.js'`
      if (next.value === '*') {
        let cursor = i + 2;
        let alias = '';
        if (tokens[cursor]?.value === 'as' && tokens[cursor + 1]) {
          alias = tokens[cursor + 1].value;
          cursor += 2;
        }
        if (tokens[cursor]?.value === 'from' && tokens[cursor + 1]?.type === 'string') {
          const resolved = addDep(unquoteString(tokens[cursor + 1].value));
          const { endPos, nextIdx } = consumeOptionalSemi(cursor + 2);
          const text = alias
            ? `__exports[${JSON.stringify(alias)}] = __require(${JSON.stringify(resolved)});`
            : `for (const [__k, __v] of Object.entries(__require(${JSON.stringify(resolved)}))) { if (__k !== 'default' && __k !== '__esModule') __exports[__k] = __v; }`;
          replacements.push({ start: tok.start, end: endPos, text });
          i = nextIdx;
          continue;
        }
      }

      // `export { a, b as c }` or `export { a, b as c } from './foo.js'`
      if (next.value === '{') {
        const parsed = parseNamedClause(tokens, i + 1);
        let cursor = parsed.endIdx + 1;
        if (tokens[cursor]?.value === 'from' && tokens[cursor + 1]?.type === 'string') {
          const resolved = addDep(unquoteString(tokens[cursor + 1].value));
          const { endPos, nextIdx } = consumeOptionalSemi(cursor + 2);
          const tmp = `__re_${tempCounter++}`;
          const lines = [`const ${tmp} = __require(${JSON.stringify(resolved)});`];
          for (const p of parsed.pairs) {
            lines.push(`Object.defineProperty(__exports, ${JSON.stringify(p.second)}, { enumerable: true, get() { return ${tmp}[${JSON.stringify(p.first)}]; } });`);
          }
          replacements.push({ start: tok.start, end: endPos, text: lines.join(' ') });
          i = nextIdx;
          continue;
        }
        const { endPos, nextIdx } = consumeOptionalSemi(cursor);
        for (const p of parsed.pairs) {
          exportBindings.push({ local: p.first, exported: p.second });
        }
        replacements.push({ start: tok.start, end: endPos, text: '' });
        i = nextIdx;
        continue;
      }

      // `export default ...`
      if (next.type === 'ident' && next.value === 'default') {
        const afterDef = tokens[i + 2];
        // Named function / async function / class: keep declaration & bind default
        if (afterDef?.value === 'function' && tokens[i + 3]?.type === 'ident') {
          exportBindings.push({ local: tokens[i + 3].value, exported: 'default' });
          replacements.push({ start: tok.start, end: afterDef.start, text: '' });
          i += 2;
          continue;
        }
        if (afterDef?.value === 'async' && tokens[i + 3]?.value === 'function' && tokens[i + 4]?.type === 'ident') {
          exportBindings.push({ local: tokens[i + 4].value, exported: 'default' });
          replacements.push({ start: tok.start, end: afterDef.start, text: '' });
          i += 2;
          continue;
        }
        if (afterDef?.value === 'class' && tokens[i + 3]?.type === 'ident') {
          exportBindings.push({ local: tokens[i + 3].value, exported: 'default' });
          replacements.push({ start: tok.start, end: afterDef.start, text: '' });
          i += 2;
          continue;
        }
        replacements.push({ start: tok.start, end: next.end, text: '__exports.default =' });
        i += 2;
        continue;
      }

      // `export async function foo(...)`
      if (next.value === 'async' && tokens[i + 2]?.value === 'function') {
        const nameTok = tokens[i + 3]?.value === '*' ? tokens[i + 4] : tokens[i + 3];
        if (nameTok && nameTok.type === 'ident') {
          exportBindings.push({ local: nameTok.value, exported: nameTok.value });
        }
        replacements.push({ start: tok.start, end: next.start, text: '' });
        i += 1;
        continue;
      }

      // `export function foo(...)` / `export class Foo ...`
      if (next.value === 'function' || next.value === 'class') {
        const nameTok = tokens[i + 2]?.value === '*' ? tokens[i + 3] : tokens[i + 2];
        if (nameTok && nameTok.type === 'ident') {
          exportBindings.push({ local: nameTok.value, exported: nameTok.value });
        }
        replacements.push({ start: tok.start, end: next.start, text: '' });
        i += 1;
        continue;
      }

      // `export const|let|var ...`
      if (next.value === 'const' || next.value === 'let' || next.value === 'var') {
        const names = extractDeclaredBindings(tokens, i + 2);
        for (const name of names) {
          exportBindings.push({ local: name, exported: name });
        }
        replacements.push({ start: tok.start, end: next.start, text: '' });
        i += 1;
        continue;
      }
    }

    i += 1;
  }

  // Apply replacements from end to start
  let out = source;
  for (let r = replacements.length - 1; r >= 0; r--) {
    const rep = replacements[r];
    out = out.slice(0, rep.start) + rep.text + out.slice(rep.end);
  }

  // Emit live getter bindings at top so hoisted functions and circular deps resolve cleanly
  const headerLines = ["Object.defineProperty(__exports, '__esModule', { value: true });"];
  const seenExported = new Set();
  for (const b of exportBindings) {
    if (seenExported.has(b.exported)) continue;
    seenExported.add(b.exported);
    headerLines.push(
      `Object.defineProperty(__exports, ${JSON.stringify(b.exported)}, { enumerable: true, get() { return ${b.local}; } });`,
    );
  }

  return {
    code: `${headerLines.join('\n')}\n${out}`,
    dependencies,
    exports: [...seenExported],
  };
}

function toPosixId(rootDir, absPath) {
  return relative(rootDir, absPath).split('\\').join('/');
}

/**
 * Resolves a relative ESM specifier against a POSIX module ID.
 */
export function resolveRelativeModuleId(specifier, fromModuleId) {
  if (!specifier.startsWith('.')) {
    throw new Error(`Unsupported non-relative browser import "${specifier}" in "${fromModuleId}"`);
  }
  const baseDir = posix.dirname(fromModuleId);
  let resolved = posix.normalize(posix.join(baseDir, specifier));
  if (!resolved.endsWith('.js') && !resolved.endsWith('.mjs')) {
    resolved += '.js';
  }
  return resolved;
}

/**
 * Bundles the browser client runtime starting at `entryFile` into a self-contained IIFE.
 *
 * @param {object} [opts]
 * @param {string} [opts.rootDir]
 * @param {string} [opts.entryFile]
 * @param {string} [opts.outFile]
 * @param {boolean} [opts.writeOutput]
 * @param {string[]} [opts.extraModules]
 */
/**
 * Safely strips JS comments and excess leading/trailing whitespace per line
 * while preserving strings, template literals, and regex literals verbatim.
 */
function stripCommentsAndCompact(src) {
  const len = src.length;
  let i = 0;
  let out = '';
  let prevSigChar = '';
  let prevWord = '';
  const templateBraces = [];
  let braceDepth = 0;

  function canStartRegex() {
    if (!prevSigChar) return true;
    if (prevWord && REGEX_PREV_KEYWORDS.has(prevWord)) return true;
    return REGEX_PREV_PUNCTS.has(prevSigChar);
  }

  function scanTemplate(pos) {
    let j = pos;
    let buf = '';
    while (j < len) {
      const c = src[j];
      if (c === '\\') {
        buf += src.slice(j, j + 2);
        j += 2;
        continue;
      }
      if (c === '`') {
        buf += '`';
        j += 1;
        prevSigChar = '`';
        prevWord = '';
        return { text: buf, next: j };
      }
      if (c === '$' && src[j + 1] === '{') {
        buf += '${';
        j += 2;
        templateBraces.push(braceDepth);
        braceDepth += 1;
        prevSigChar = '{';
        prevWord = '';
        return { text: buf, next: j };
      }
      buf += c;
      j += 1;
    }
    return { text: buf, next: j };
  }

  while (i < len) {
    const ch = src[i];

    // Line comment
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < len && src[i] !== '\n') i += 1;
      continue;
    }
    // Block comment
    if (ch === '/' && src[i + 1] === '*') {
      let hasNewline = false;
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') hasNewline = true;
        i += 1;
      }
      i += 2;
      out += hasNewline ? '\n' : ' ';
      continue;
    }
    // String literal
    if (ch === '"' || ch === "'") {
      const start = i;
      const quote = ch;
      i += 1;
      while (i < len) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === quote) { i += 1; break; }
        i += 1;
      }
      out += src.slice(start, i);
      prevSigChar = quote;
      prevWord = '';
      continue;
    }
    // Template literal
    if (ch === '`') {
      out += '`';
      const t = scanTemplate(i + 1);
      out += t.text;
      i = t.next;
      continue;
    }
    // Regex literal
    if (ch === '/' && canStartRegex()) {
      const start = i;
      i += 1;
      let inClass = false;
      while (i < len) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '[') { inClass = true; i += 1; continue; }
        if (src[i] === ']') { inClass = false; i += 1; continue; }
        if (src[i] === '/' && !inClass) { i += 1; break; }
        if (src[i] === '\n') break;
        i += 1;
      }
      while (i < len && isIdentStart(src[i])) i += 1;
      out += src.slice(start, i);
      prevSigChar = '/';
      prevWord = '';
      continue;
    }
    // Collapse horizontal whitespace at start of lines and blank lines safely
    if (ch === '\r') { i += 1; continue; }
    if (ch === '\n') {
      if (out.length > 0 && out[out.length - 1] !== '\n') out += '\n';
      i += 1;
      while (i < len && (src[i] === ' ' || src[i] === '\t' || src[i] === '\r' || src[i] === '\n')) i += 1;
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < len && isIdentPart(src[i])) i += 1;
      const word = src.slice(start, i);
      out += word;
      prevWord = word;
      prevSigChar = word[word.length - 1];
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      out += ch;
      prevSigChar = ch;
      prevWord = '';
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      out += ch;
      i += 1;
      if (templateBraces.length > 0 && templateBraces[templateBraces.length - 1] === braceDepth) {
        templateBraces.pop();
        const t = scanTemplate(i);
        out += t.text;
        i = t.next;
        continue;
      }
      prevSigChar = '}';
      prevWord = '';
      continue;
    }
    if (ch === '=' && src[i + 1] === '>') {
      out += '=>';
      prevSigChar = '=>';
      prevWord = '';
      i += 2;
      continue;
    }
    out += ch;
    if (ch !== ' ' && ch !== '\t') {
      prevSigChar = ch;
      prevWord = '';
    }
    i += 1;
  }
  return out.trim();
}

export function bundleClient(opts = {}) {
  const rootDir = resolve(opts.rootDir || resolve(dirname(fileURLToPath(import.meta.url)), '..'));
  const entryId = opts.entryFile || 'src/client/bootstrap.js';
  const outFile = resolve(rootDir, opts.outFile || 'dist/client-bundle.js');
  const writeOutput = opts.writeOutput !== false;
  const extraModules = opts.extraModules || ['src/shared/contracts.js', 'src/shared/settings-schema.js'];

  const queue = [entryId, ...extraModules];
  const visited = new Set();
  const compiledModules = [];

  while (queue.length > 0) {
    const modId = queue.shift();
    if (visited.has(modId)) continue;
    visited.add(modId);

    const absPath = resolve(rootDir, modId);
    if (!existsSync(absPath)) {
      throw new Error(`Module not found while bundling client: ${modId} (${absPath})`);
    }
    const source = readFileSync(absPath, 'utf8');
    const transformed = transformEsmModule(source, modId, resolveRelativeModuleId);
    const compactCode = opts.minify === false ? transformed.code : stripCommentsAndCompact(transformed.code);
    compiledModules.push({ id: modId, code: compactCode });
    for (const dep of transformed.dependencies) {
      if (!visited.has(dep)) queue.push(dep);
    }
  }

  const moduleEntries = compiledModules.map(({ id, code }) => {
    return `  ${JSON.stringify(id)}: function (__require, __exports, __module) {\n${code}\n  }`;
  });

  const bodyWithoutHash = `(function (globalScope) {
  'use strict';
  const __modules = {
${moduleEntries.join(',\n')}
  };
  const __cache = Object.create(null);
  function __require(id) {
    if (__cache[id]) return __cache[id].exports;
    const factory = __modules[id];
    if (!factory) throw new Error('[ag-we] Unknown client module: ' + id);
    const mod = { exports: {} };
    __cache[id] = mod;
    factory(__require, mod.exports, mod);
    return mod.exports;
  }
  const __entry = __require(${JSON.stringify(entryId)});
  globalScope.__agWallpaperEngineBoot = __entry.initWallpaperEngine || __entry.default;
  globalScope.__agWallpaperEngineModules = __modules;
})(typeof globalThis !== 'undefined' ? globalThis : window);
`;

  const sha256 = createHash('sha256').update(bodyWithoutHash, 'utf8').digest('hex');
  const shortHash = sha256.slice(0, 16);
  const finalCode = `/* Antigravity Wallpaper Engine Client Bundle | sha256:${sha256} */\n${bodyWithoutHash.replace(
    'globalScope.__agWallpaperEngineModules = __modules;',
    `globalScope.__agWallpaperEngineModules = __modules;\n  globalScope.__agWallpaperEngineBundleHash = ${JSON.stringify(shortHash)};`,
  )}`;

  // Validate syntax cleanly with vm.Script before writing
  new vm.Script(finalCode, { filename: toPosixId(rootDir, outFile) });

  if (writeOutput) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, finalCode, 'utf8');
  }

  return {
    code: finalCode,
    outFile,
    bytes: Buffer.byteLength(finalCode, 'utf8'),
    sha256,
    shortHash,
    moduleIds: compiledModules.map((m) => m.id),
  };
}

// CLI execution
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = bundleClient();
  const kb = (result.bytes / 1024).toFixed(1);
  console.log(`[build-client] Bundled ${result.moduleIds.length} modules -> ${result.outFile}`);
  console.log(`[build-client] Size: ${result.bytes} bytes (${kb} KB) | SHA-256: ${result.sha256}`);
}
