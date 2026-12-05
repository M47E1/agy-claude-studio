import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire, isBuiltin } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { checkCSharp, checkCss, diagnostic, jsTokens } from './lint-source.mjs';

export { checkCSharp, checkCss };
const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));
const SOURCE_DIRS = ['src', 'plugin', 'sidecars', 'scripts'];
const jsFile = (name) => /\.(?:c|m)?js$/i.test(name);

function walk(root, dir) {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
    .flatMap((e) => {
      const file = dir + '/' + e.name;
      return e.isDirectory() ? walk(root, file) : e.isFile() ? [file] : [];
    });
}

function parseJson(source, file, check) {
  let value;
  try { value = JSON.parse(source); } catch (e) {
    const at = Number(e.message.match(/position (\d+)/)?.[1] || 0);
    return [diagnostic(file, source, at, 'Fix invalid JSON.')];
  }
  return check(value);
}

// Within an OR branch, comparators are intersected. An upper bound does
// not establish a minimum (including the right-hand endpoint of A - B).
function requiresNode22(branch) {
  const terms = branch.trim().replace(/([<>]=?|[=~^])\s+(?=[v\d*x])/gi, '$1').split(/\s+/);
  if (terms.length === 3 && terms[1] === '-') terms.splice(1, 2, '<=' + terms[2]);
  let floor = false;
  for (const term of terms) {
    const m = /^(>=|<=|[><=^~])?v?(\d+|x|\*)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:-([\w.-]+))?(?:\+[\w.-]+)?$/i.exec(term);
    if (!m) return false;
    const [, op, major, minor, patch, prerelease] = m;
    if (op?.startsWith('<')) continue;
    if (+major > 22 || (+major === 22 && (!prerelease || +minor > 0 || +patch > 0))) floor = true;
    // npm's >21 and >21.x start at 22; >21.0.0 still includes Node 21.
    if (op === '>' && +major === 21 && (!minor || /^[x*]$/i.test(minor))) floor = true;
  }
  return floor;
}

export function checkPackage(source, file = 'package.json') {
  return parseJson(source, file, (pkg) => {
    const errors = [];
    if (typeof pkg?.engines?.node !== 'string' || !pkg.engines.node.split('||').every(requiresNode22)) {
      errors.push(diagnostic(file, source, source.indexOf('"engines"'), 'Require Node >=22 in every engines.node range branch.'));
    }
    for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies']) {
      if (Object.hasOwn(pkg || {}, key)) errors.push(diagnostic(file, source, source.indexOf('"' + key + '"'), 'Remove ' + key + '; use Node built-ins only.'));
    }
    return errors;
  });
}

function isLiteral(token) { return /^["'`]/.test(token?.text || ''); }

export function checkImports(source, file = 'source.js') {
  const errors = [];
  function scan(body, offset) {
    const ts = jsTokens(body);
    for (let i = 0; i < ts.length; i++) {
      const kind = ts[i].text;
      let j = i + 1;
      if (['.', '?.'].includes(ts[i - 1]?.text)) continue;
      const dynamic = kind === 'import' && ts[j]?.text === '(';
      if (kind === 'require' || dynamic) {
        if (ts[j++]?.text !== '(' || ![')', ','].includes(ts[j + 1]?.text)) continue;
      } else if (kind === 'import' || kind === 'export') {
        if (!isLiteral(ts[j])) {
          if (kind === 'import' && /^[\w$]+$/.test(ts[j]?.text || '')) {
            j++; // default binding, possibly followed by named or namespace imports
            if (ts[j]?.text === ',') j++;
          }
          if (ts[j]?.text === '{') {
            while (j < ts.length && ts[j++].text !== '}') { /* named bindings */ }
          } else if (ts[j]?.text === '*') {
            j++;
            if (ts[j]?.text === 'as') j += 2;
          }
          if (ts[j++]?.text !== 'from') continue;
        }
      } else continue;
      if (!isLiteral(ts[j])) continue;
      const id = ts[j].text.slice(1, -1);
      if (dynamic && file === 'sidecars/studio/main.mjs' && id === 'sidecar_sdk') continue;
      if (!/^\.\.?(?:\/|$)/.test(id) && !isBuiltin(id)) {
        errors.push(diagnostic(file, source, offset + ts[j].at, 'Replace external module ' + id + ' with a relative module or a Node built-in.'));
      }
    }
  }
  if (/\.html$/i.test(file)) {
    for (const m of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) scan(m[1], m.index + m[0].indexOf('>') + 1);
  } else scan(source, 0);
  return errors;
}

export function checkSyntax(rootDir, files = SOURCE_DIRS.flatMap((dir) => walk(rootDir, dir)).filter(jsFile)) {
  const errors = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-lint-'));
  const stderr = path.join(dir, 'syntax.txt');
  try {
    for (const file of files) {
      const fd = fs.openSync(stderr, 'w');
      let run;
      try {
        run = spawnSync(process.execPath, ['--check', path.resolve(rootDir, file)], { windowsHide: true, stdio: ['ignore', 'ignore', fd] });
      } finally { fs.closeSync(fd); }
      if (run.status !== 0) {
        const output = fs.readFileSync(stderr, 'utf8');
        const line = output.match(/^.*?:(\d+)\r?$/m)?.[1] || 1;
        const reason = output.match(/^SyntaxError: (.*)$/m)?.[1] || run.error?.code || 'invalid source';
        errors.push(`${file}:${line}: Fix node --check failure (${reason}).`);
      }
    }
  } finally {
    fs.rmSync(stderr, { force: true });
    fs.rmdirSync(dir);
  }
  return errors;
}

export function checkForbiddenApi(source, file = 'source.js') {
  const name = 'revealIn' + 'FilePicker';
  const errors = [];
  let i = -1;
  while ((i = source.indexOf(name, i + 1)) !== -1) {
    errors.push(diagnostic(file, source, i, 'Use prepareLocalFileAction / openLocalFileActionAsync instead.'));
  }
  return errors;
}

export function checkSlotStyles(source, file = 'src/ui-runtime.js') {
  const ts = jsTokens(source);
  const scopes = [new Map()];
  const direct = new Set();
  const errors = [];
  const val = (i) => ts[i]?.text;
  const lookup = (id) => scopes.findLast((scope) => scope.has(id));
  const binding = (id) => lookup(id)?.get(id);
  const slotSelector = (t) => isLiteral(t) &&
    /\[data-testid\s*=\s*\\?["']?sidecar-iframe-slot\\?["']?\][^\s,>+~]*(?:\s*,|$)/.test(t.text.slice(1, -1).trim());
  for (let i = 0; i < ts.length; i++) {
    const s = val(i);
    if (s === '{' || s === '${') scopes.push(new Map());
    if (s === '}' && scopes.length > 1) scopes.pop();
    if (['let', 'const', 'var'].includes(s)) scopes.at(-1).set(val(i + 1), false);
    if (s === '=' && /^[\w$]+$/.test(val(i - 1))) {
      const id = val(i - 1);
      const scope = lookup(id) || scopes.at(-1);
      // Only a plain alias denotes the slot itself; its children and parent do not.
      const plain = !['.', '?.', '[', '('].includes(val(i + 2));
      scope.set(id, slotSelector(ts[i + 1]) ? 'selector' : plain && binding(val(i + 1)));
    }
    if ((slotSelector(ts[i]) || binding(s) === 'selector') &&
        val(i - 1) === '(' && ['closest', 'querySelector', 'querySelectorAll'].includes(val(i - 2) === '?.' ? val(i - 3) : val(i - 2))) {
      direct.add(i + 1); // Also catch document.querySelector(...).style.prop = ...
      if (['.', '?.'].includes(val(i + 2))) continue; // assignment receives a chained result
      for (let j = i - 2; j >= 0 && ![';', '{', '}', '=>'].includes(val(j)); j--) {
        if (!['=', 'of'].includes(val(j))) continue;
        const id = val(j - 1);
        (lookup(id) || scopes.at(-1)).set(id, 'slot');
        break;
      }
    }
    if (!['style', 'setAttribute'].includes(s) || !['.', '?.'].includes(val(i - 1)) ||
        !(binding(val(i - 2)) === 'slot' || direct.has(i - 2))) continue;
    const next = i + 1, prop = val(next + 1);
    let writesStyle;
    if (s === 'setAttribute') {
      const call = val(next) === '?.' ? next + 1 : next;
      writesStyle = val(call) === '(' && isLiteral(ts[call + 1]) && val(call + 1).slice(1, -1).toLowerCase() === 'style' &&
        val(call + 2) === ',';
    } else if (val(next) === '[') {
      let j = next + 1, depth = 1;
      while (j < ts.length && depth) {
        if (val(j) === '[') depth++;
        if (val(j++) === ']') depth--;
      }
      writesStyle = val(j) === '=';
    } else {
      writesStyle = (val(next) === '.' && val(next + 2) === '=') ||
        (['setProperty', 'removeProperty'].includes(prop) && !/^['"`]--ag-cs-/.test(val(next + 3) || ''));
    }
    if (writesStyle) {
      errors.push(diagnostic(file, source, ts[i].at, 'Style the React-owned slot via data-* or --ag-cs-* CSS variables.'));
    }
  }
  return errors;
}

const secretKeys = /^(?:apiKey|sendKey|webhookUrl|botToken|authHeader|deviceKey|token|secret|password)$/i;
function credentialKeys(value) {
  return !value || typeof value !== 'object' ? [] : Object.entries(value).flatMap(([key, v]) =>
    [...(secretKeys.test(key) ? [key] : []), ...credentialKeys(v)]);
}

// Inspect the actual serialized object, not JS/CSS strings elsewhere in the injected bundle.
export function checkRendererPayload(expression, kind, cdpSource = '') {
  const inject = kind === 'inject';
  const assignment = inject ? /\bconst baseCfg\s*=\s*(\{[^\n]*\});\s*const ov\b/ : /\bconst c\s*=\s*(\{[^\n]*\})\s*,h=c\.codeHash/;
  const payload = expression.match(assignment)?.[1];
  const at = cdpSource.indexOf('function ' + (inject ? 'buildInjectExpression' : 'buildConfigScriptExpression'));
  const hint = (msg) => diagnostic('src/cdp.js', cdpSource, at, kind + ': ' + msg);
  let parsed;
  try { parsed = JSON.parse(payload); } catch { return [hint('Cannot inspect serialized config; update the payload reader.')]; }
  return credentialKeys(parsed).map((key) => hint('Remove credential key ' + key + ' from the renderer payload.'));
}

export function checkConfig(cdp, example, cdpSource = '') {
  const file = 'config.example.json';
  const defaults = cdp.DEFAULT_CONFIG;
  const errors = [];
  for (const [key, value] of Object.entries(defaults)) {
    if (key !== 'configSchemaVersion' && !cdp.validateConfigSetting(key, value)) {
      errors.push(diagnostic('src/cdp.js', cdpSource, cdpSource.indexOf(key + ':'), 'Make the default for ' + key + ' pass validateConfigSetting.'));
    }
  }
  return errors.concat(parseJson(example, file, (obj) => {
    const issues = [];
    for (const key of new Set([...Object.keys(defaults), ...Object.keys(obj || {})])) {
      if (!Object.hasOwn(obj || {}, key) || !Object.hasOwn(defaults, key) || !isDeepStrictEqual(obj[key], defaults[key])) {
        issues.push(diagnostic(file, example, example.indexOf('"' + key + '"'), 'Match DEFAULT_CONFIG for ' + key + '.'));
      }
    }
    return issues.concat(credentialKeys(obj).map((key) =>
      diagnostic(file, example, example.indexOf('"' + key + '"'), 'Remove credential key ' + key + ' from the example.')));
  }));
}

const hostOnly = new Set(['autoRelaunchWithCdp', 'exitOnHostClose', 'receivePrerelease']);
export function checkAllOff(source, cdp, file = 'test/native-parity-and-switches.test.mjs') {
  const ts = jsTokens(source);
  const start = ts.findIndex((t, i) => t.text === 'ALL_OFF_CONFIG' && ts[i + 1]?.text === '=' && ts[i + 2]?.text === '{');
  if (start < 0) return [file + ':1: Declare ALL_OFF_CONFIG explicitly.'];
  const keys = new Set();
  let depth = 1;
  for (let i = start + 3; depth && i < ts.length; i++) {
    const s = ts[i].text;
    if (depth === 1 && ts[i + 1]?.text === ':') keys.add(isLiteral(ts[i]) ? s.slice(1, -1) : s);
    if (s === '{') depth++;
    if (s === '}') depth--;
  }
  return Object.entries(cdp.DEFAULT_CONFIG)
    .filter(([k, v]) => !hostOnly.has(k) && (typeof v === 'boolean' || Array.isArray(cdp.CONFIG_VALIDATORS[k])) && !keys.has(k))
    .map(([k]) => diagnostic(file, source, ts[start].at, 'Declare the all-off setting for ' + k + '; do not inherit its default.'));
}

const protocol = ['[translate="no"]', '.notranslate', '[data-ag-no-i18n]', '[data-no-i18n]', '[data-agy-no-translate]'];
const usageMonitor = ['#ag-usage-monitor-capsule', '#ag-usage-monitor-portal', '[id^="ag-usage-monitor-"]'];
export function checkI18nCompat(source, file = 'i18n-compat.json') {
  return parseJson(source, file, (data) => {
    const plugin = Array.isArray(data?.plugins) && data.plugins.find((p) => p?.id === 'usage-monitor');
    const missing = (key, items, required) => required.filter((s) => !Array.isArray(items) || !items.includes(s))
      .map((s) => diagnostic(file, source, source.indexOf('"' + key + '"'), 'Restore ' + key + ' translation protection for ' + s + '.'));
    return [...missing('protocol', data?.protocol, protocol), ...missing('usage-monitor', plugin?.selectors, usageMonitor)];
  });
}

export function checkUpstream(source, file = 'CHANGELOG.md') {
  const normalized = source.replace(/\r\n?/g, '\n');
  const at = normalized.search(/^## \[v2\.1\.0 \(Upstream\)\]/m);
  const expected = 'ac50c1676a71c89ea2cad16400dd8a2130ddb6e0019a73281bbc67a0700f6d4c';
  return at >= 0 && createHash('sha256').update(normalized.slice(at)).digest('hex') === expected ? [] :
    [diagnostic(file, normalized, at, 'Restore the original v2.1.0 (Upstream) section through EOF; add new entries above it.')];
}

export function checkTempDirs(source, file = 'test/source.test.mjs') {
  const errors = [];
  const ts = jsTokens(source);
  for (let i = 0; i < ts.length; i++) {
    if (ts[i].text !== 'mkdtempSync' || ts[i + 1]?.text !== '(') continue;
    const start = ts[i - 1]?.text === '.' ? i - 2 : i;
    if (ts.slice(Math.max(0, start - 4), start).map((t) => t.text).join('') !== 'realpathSync.native(') {
      errors.push(diagnostic(file, source, ts[i].at, 'Use createRealTempDir(prefix) or wrap mkdtempSync in realpathSync.native().'));
    }
  }
  return errors;
}

const skillNonConfigKeys = {
  'skills/studio-notify/SKILL.md': ['noip'],
  'skills/studio-setup/SKILL.md': ['is_multi_select'],
};
export function checkSkill(source, file, cdp) {
  const errors = [];
  for (const m of source.matchAll(/`([a-zA-Z_][\w.-]*):\s*([^`\n]+)`/g)) {
    let value;
    try { value = JSON.parse(m[2]); } catch { continue; } // Only JSON literals describe exact values.
    const key = m[1];
    if (skillNonConfigKeys[file]?.includes(key)) continue;
    if (!Object.hasOwn(cdp.DEFAULT_CONFIG, key) || !cdp.validateConfigSetting(key, value)) {
      errors.push(diagnostic(file, source, m.index, 'Use a valid DEFAULT_CONFIG key and supported value for ' + key + '.'));
    }
  }
  return errors;
}

export function checkCopy(source, file) {
  return [...source.matchAll(/(?<![0-9A-Za-z])0-Token\b|零\s*Token/gi)].map((m) =>
    diagnostic(file, source, m.index, 'Replace the token marketing claim with a factual description.'));
}
export function checkLicense(source, file) {
  return [...source.matchAll(/^[\t ]*(?:(?:\/\/|\/\*+|\*|#|<!--|SPDX-License-Identifier:)[^\n]*?)?(?:GNU General Public License|(?<![\w.-])(?:A?GPLv|AGPL\b|[AL]?GPL-\d)).*$/gim)].map((m) =>
    diagnostic(file, source, m.index, 'Use only MIT-compatible source and preserve its license notice.'));
}

const allowedRootDots = new Set(['.git', '.github', '.editorconfig', '.gitattributes', '.gitignore']);
const scratchRootDirs = new Set(['tmp', 'temp', 'dist']);

export function checkRootClutter(rootDir) {
  return fs.readdirSync(rootDir, { withFileTypes: true })
    .filter(({ name }) => !allowedRootDots.has(name))
    .filter((entry) => entry.name.startsWith('.') || (entry.isDirectory() && scratchRootDirs.has(entry.name.toLowerCase())))
    .map(({ name }) => name + ':1: Remove temporary/scratch files from the repository root; use os.tmpdir() instead.')
    .sort();
}

export function runAllLintChecks(rootDir = ROOT_DIR) {
  const read = (file) => fs.readFileSync(path.join(rootDir, file), 'utf8');
  const src = SOURCE_DIRS.flatMap((dir) => walk(rootDir, dir));
  const tests = walk(rootDir, 'test');
  const skills = walk(rootDir, 'skills').filter((file) => /^skills\/[^/]+\/SKILL\.md$/.test(file));
  const scan = (files, check) => files.flatMap((f) => check(read(f), f));
  const runtimeFiles = src.filter(jsFile);
  const allSource = [...src, ...walk(rootDir, 'installer')];
  const cdp = () => createRequire(path.resolve(rootDir, 'package.json'))('./src/cdp.js');
  const groups = [
    ['package.json', () => [...checkPackage(read('package.json')), ...scan([...src, ...tests].filter((f) => jsFile(f) || f.endsWith('.html')), checkImports)]],
    ['src', () => checkSyntax(rootDir, runtimeFiles)],
    ['src/style.css', () => checkCss(read('src/style.css'))],
    ['installer', () => scan(allSource.filter((f) => f.endsWith('.cs')), checkCSharp)],
    ['src/ui-runtime.js', () => [...scan(src, checkForbiddenApi), ...checkSlotStyles(read('src/ui-runtime.js'))]],
    ['src/cdp.js', () => {
      const api = cdp(), source = read('src/cdp.js'), defaults = api.DEFAULT_CONFIG;
      return [...checkConfig(api, read('config.example.json'), source), ...checkAllOff(read('test/native-parity-and-switches.test.mjs'), api),
        ...checkRendererPayload(api.buildInjectExpression(defaults), 'inject', source),
        ...checkRendererPayload(api.buildConfigScriptExpression(defaults, 'lint-hash'), 'refresh', source)];
    }],
    ['i18n-compat.json', () => checkI18nCompat(read('i18n-compat.json'))],
    ['CHANGELOG.md', () => checkUpstream(read('CHANGELOG.md'))],
    ['test', () => scan(tests.filter((f) => /^test\/[^/]+\.test\.mjs$/.test(f)), checkTempDirs)],
    ['skills', () => scan(skills, (source, file) => checkSkill(source, file, cdp()))],
    ['README.md', () => [...scan(['README.md', 'README.zh-CN.md', 'sidecars/studio/main.mjs', 'sidecars/studio/index.html', ...skills], checkCopy), ...scan(allSource, checkLicense)]],
    ['.', () => checkRootClutter(rootDir)],
  ];
  return groups.flatMap(([file, check]) => {
    try { return check(); } catch (e) {
      return [file + ':1: Unable to run check (' + (e.code || e.name) + '); check that required sources exist and parse.'];
    }
  });
}

const isDirectMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectMain) {
  const violations = runAllLintChecks();
  if (violations.length) {
    for (const message of violations) console.error(message);
    process.exitCode = 1;
  } else {
    console.log('Repository lint: all 12 checks passed.');
  }
}
