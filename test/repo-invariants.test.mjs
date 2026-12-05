import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cdp from '../src/cdp.js';
import { createRealTempDir } from './helpers/tmp-dir.mjs';
import {
  runAllLintChecks, checkRootClutter, checkPackage, checkImports, checkSyntax, checkCss, checkCSharp,
  checkForbiddenApi, checkSlotStyles, checkConfig, checkRendererPayload, checkAllOff,
  checkI18nCompat, checkUpstream, checkTempDirs, checkSkill, checkCopy, checkLicense,
} from '../scripts/lint-repo.mjs';

const ROOT_DIR = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => fs.readFileSync(path.join(ROOT_DIR, file), 'utf8');

test('the checkout passes every repository lint check', () => {
  assert.deepEqual(runAllLintChecks(ROOT_DIR), []);
});

test('root clutter check allows repository metadata and only checks top-level entries', (t) => {
  const root = createRealTempDir('studio-lint-root-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['.git', '.github', 'src', 'src/.v', 'src/tmp']) fs.mkdirSync(path.join(root, name));
  for (const name of ['.editorconfig', '.gitattributes', '.gitignore', 'README.md', 'tmp']) fs.writeFileSync(path.join(root, name), '');
  assert.deepEqual(checkRootClutter(root), []);
});

test('root clutter check reports each scratch directory and unexpected dot entry', (t) => {
  const root = createRealTempDir('studio-lint-root-');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = ['.v', '.verify-status', '.tmp', '.cache', 'tmp', 'temp', 'dist'];
  for (const dir of dirs) fs.mkdirSync(path.join(root, dir));
  fs.writeFileSync(path.join(root, '.status'), '');
  assert.deepEqual(checkRootClutter(root), [...dirs, '.status'].sort().map((name) =>
    name + ':1: Remove temporary/scratch files from the repository root; use os.tmpdir() instead.'));
});

test('an enabled html feature requires the style gate directly on that same html', () => {
  const hint = 'Gate html[data-ag-cs-*="on"] rules with html[data-ag-cs-style] so disable/teardown disengages cleanly.';
  for (const selector of [
    'html[data-ag-cs-foo="on"] .x', 'html[data-ag-cs-foo="on"] [data-ag-cs-style] .x',
    '[data-ag-cs-style] html[data-ag-cs-foo="on"]', 'html:not([data-ag-cs-style])[data-ag-cs-foo="on"]',
    'html[data-ag-cs-style] .ok, html[data-ag-cs-foo="on"] .x', ':is(html[data-ag-cs-foo="on"]) .x',
    'html[data-note=";{} [data-ag-cs-style]"][data-ag-cs-foo="on"]',
  ]) {
    assert.deepEqual(checkCss('@media screen {\n' + selector + ' {}\n}'), ['src/style.css:2: ' + hint], selector);
  }
  for (const selector of [
    'html[data-ag-cs-style][data-ag-cs-foo="on"] .x', "html[data-ag-cs-foo='on']:hover[data-ag-cs-style]",
    'html[data-ag-cs-foo=on]/* adjacent */[data-ag-cs-style]', 'html[data-ag-cs-composer="off"] .x',
    '.html[data-ag-cs-foo="on"]', 'html .child[data-ag-cs-foo="on"]', '[title=\'html[data-ag-cs-foo="on"]\']',
  ]) assert.deepEqual(checkCss(selector + ' {}'), [], selector);
});

test('package runtime floor and both dependency sections are enforced', () => {
  assert.equal(checkPackage('{}').length, 1);
  assert.equal(checkPackage('{"engines":{"node":">=20"}}').length, 1);
  assert.equal(checkPackage('{"engines":{"node":">=22"},"dependencies":{},"devDependencies":{"dep":"1"}}').length, 2);
  assert.equal(checkPackage('{bad}').length, 1);
});

test('check all static module specifiers, ignoring comments and literal text', () => {
  const code = [
    '// require("decoy")', 'const note = "import x from \'decoy\'";',
    'const text = `export * from "decoy";`;', '/* import "decoy" */',
    'const pattern = /require("decoy")/;', "require('node:fs'); import '../local.mjs';",
    "export { readFile as r } from 'fs';", "import x from './local.js';",
    "const x = require /*comment*/ ( 'not-node' );", "import { a,",
    "b } from '@scope/pkg';", "export * as x from 'external';", "import 'side-effect';",
    'const interpolation = `x ${require("external-substitution")}`;',
  ].join('\n');
  const errors = checkImports(code, 'demo.mjs');
  assert.deepEqual(errors.map((s) => s.match(/^demo\.mjs:(\d+):/)[1]), ['9', '11', '12', '13', '14']);
  assert.equal(checkImports('<p>require("decoy")</p><script type="module">import "external";</script>', 'ui.html').length, 1);
  assert.match(checkImports('import { "wire-name" as wire } from "pkg"')[0], /external module pkg /);
  assert.deepEqual(checkImports('import * as fs from "node:fs"; export { join as "wire-name" } from "node:path";'), []);
});

test('syntax check reports the bad file and line without executing source', (t) => {
  const dir = createRealTempDir('studio-lint-syntax-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(dir, fs.realpathSync.native(dir));
  fs.writeFileSync(path.join(dir, 'good.mjs'), 'throw new Error("must not execute")');
  fs.writeFileSync(path.join(dir, 'bad.mjs'), 'const ok = 1;\nconst = 2;');
  const errors = checkSyntax(dir, ['good.mjs', 'bad.mjs']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^bad\.mjs:2: Fix node --check/);
});

test('CSS guard rejects expensive subjects, arguments, nesting and universal scrollbars', () => {
  for (const selector of [
    ':has(.x)', '*:has(.x)', 'html[data-theme]:has(.x)', 'body.dark:hover:has(.x)',
    'div:has(.x)', 'span:has(.x)', 'button:has(.x)', 'p:has(.x)', '.ok :has(.x)',
    '.ok:has(:is(.x, .y) *)', '.ok:has([role="tab"])', '.ok:has( ~ .sibling)',
    '.ok:has(> .child:has(.x))', '[data-testid="aux-pane-split"]:has(.x)', '.agy-sheet:hover:has(.x)',
  ]) {
    assert.ok(checkCss('/* allowed comment */\n' + selector + ' { color: red }').some((e) => e.startsWith('src/style.css:2:')), selector);
  }
  for (const rule of ['* { scrollbar-width: thin }', '.ok, * { color: red; scrollbar-width: none }',
    'html[data-ag-cs-style] * { color: red }']) assert.ok(checkCss(rule).length, rule);
  assert.deepEqual(checkCss('/* body:has(*) {} */\nhtml[data-ag-cs-style] div.flex:has([data-testid="send-button"]) {color: red}\n' +
    '.ok:hover:not(:has([data-ag-cs-effort]:hover)) {scrollbar-width:none}'), []);
});

test('C# 5 guard distinguishes declarations and interpolations from lambdas and literal text', () => {
  for (const snippet of ['var a = $"text";', 'var a = $@"{x}";', 'var a = @$"{x}";',
    'a?.Run();', 'a?[0];', 'a ??= x;', 'Foo(nameof(bar));', 'using static System.Math;',
    'Widget a = new();', 'public int Count => 1;', 'string Name() => "x";',
    'public List<T> Values<T>(int n) => Build<T>(n);', '[Obsolete] int Value(int a=1, int b=2) => a+b;']) {
    assert.ok(checkCSharp('// comment\n' + snippet).some((e) => e.startsWith('installer/source.cs:2:')), snippet);
  }
  assert.deepEqual(checkCSharp([
    '// nameof(x) and $"text"', '/* p?.Run(); */', 'var text = @"C:\\x ""nameof(thing)"" ?. ??=";',
    'var embedded = "function JS() => new()";', "var c = '\\u003f';",
    'Func<int,int> f = x => x + 1;', 'Task.Run(async () => { });',
    'return x => f(x);', 'return async x => await f(x);', 'class Holder<T> where T : class, new() {}',
  ].join('\n')), []);
});

test('file actions and React slot styles retain host ownership', () => {
  assert.match(checkForbiddenApi('ok();\nwindow.electronNative.revealInFilePicker(file);')[0], /:2:.*prepareLocalFileAction.*openLocalFileActionAsync/);
  const pick = 'el.closest(\'[data-testid="sidecar-iframe-slot"]\')';
  const decl = `const pane = typeof el.closest === "function" ? ${pick} : null;\n`;
  for (const bad of ['pane.style.width = "100px";', 'pane.style.cssText = "";', 'const alias = pane; alias.style.display = "";',
    'pane.style.setProperty("width", "100px");', pick + '.style.height = "1px";',
    'const sel = \'[data-testid="sidecar-iframe-slot"]\'; const x = el.querySelector(sel); x.style.color = "red";']) {
    assert.ok(checkSlotStyles(decl + bad).some((e) => e.startsWith('src/ui-runtime.js:2:')), bad);
  }
  assert.deepEqual(checkSlotStyles(decl + [
    'pane.style.setProperty("--ag-cs-width", "2px");', 'pane.style.removeProperty("--ag-cs-width");',
    'pane.setAttribute("data-active", "1");', 'other.style.width = "";',
    'const child = pane.querySelector("button"); child.style.height = "";',
    'const inner = el.querySelector(\'[data-testid="sidecar-iframe-slot"] button\'); inner.style.height = "";',
    '{ const pane = document.createElement("div"); pane.style.width = ""; }',
    '// pane.style.cssText = "";',
  ].join('\n')), []);
});

test('schema, example and explicit all-off values cannot drift', () => {
  const cfg = { ...cdp.DEFAULT_CONFIG, pollIntervalMs: -1, nested: { authHeader: 'dummy' } };
  delete cfg.thoughtAutoExpand;
  const errors = checkConfig(cdp, JSON.stringify(cfg));
  for (const key of ['pollIntervalMs', 'thoughtAutoExpand', 'nested', 'authHeader']) assert.ok(errors.some((e) => e.includes(key)), key);
  const bad = { ...cdp, DEFAULT_CONFIG: { ...cdp.DEFAULT_CONFIG, language: 'unsupported' } };
  assert.ok(checkConfig(bad, JSON.stringify(bad.DEFAULT_CONFIG)).some((e) => e.includes('validateConfigSetting')));
  const allOff = read('test/native-parity-and-switches.test.mjs');
  assert.match(checkAllOff(allOff.replace('turnBadges: false,', '// turnBadges: false,'), cdp)[0], /turnBadges/);
  assert.match(checkAllOff(allOff.replace('ringMode: \'off\',', ''), cdp)[0], /ringMode/);
});

test('credential scan inspects serialized initial and refresh payloads recursively, not their surrounding JS', () => {
  const payload = { nested: [{ botToken: 'dummy' }], apiKey: 'dummy' };
  for (const [kind, expression, assign] of [
    ['inject', cdp.buildInjectExpression(cdp.DEFAULT_CONFIG), 'const baseCfg = {'],
    ['refresh', cdp.buildConfigScriptExpression(cdp.DEFAULT_CONFIG, 'lint-hash'), 'const c={'],
  ]) {
    assert.deepEqual(checkRendererPayload('// password: not a config property\n' + expression, kind), []);
    const contaminated = expression.replace(assign, assign + JSON.stringify(payload).slice(1, -1) + ',');
    const errors = checkRendererPayload(contaminated, kind);
    assert.equal(errors.length, 2);
    for (const key of ['botToken', 'apiKey']) assert.ok(errors.some((e) => e.includes(key)));
    assert.ok(errors.every((e) => !e.includes('dummy')));
    assert.equal(checkRendererPayload('/* no visible config object */', kind).length, 1);
  }
});

test('i18n compatibility floor requires every protocol and usage-monitor selector', () => {
  const original = read('i18n-compat.json');
  for (const group of ['protocol', 'plugin']) {
    const get = (x) => group === 'protocol' ? x.protocol : x.plugins.find((p) => p.id === 'usage-monitor').selectors;
    for (const selector of get(JSON.parse(original))) {
      const data = JSON.parse(original), list = get(data);
      list.splice(list.indexOf(selector), 1);
      assert.ok(checkI18nCompat(JSON.stringify(data)).some((e) => e.includes(selector)));
    }
  }
  assert.ok(checkI18nCompat(original.replace('"usage-monitor"', '"different-plugin"')).length);
  assert.ok(checkI18nCompat('invalid JSON').length);
});

test('upstream freeze ignores line endings and permits new history only above the frozen heading', () => {
  const changelog = read('CHANGELOG.md').replace(/\r\n/g, '\n');
  assert.deepEqual(checkUpstream('## New release\n\n' + changelog.replace(/\n/g, '\r\n')), []);
  assert.equal(checkUpstream(changelog + 'edited').length, 1);
  assert.equal(checkUpstream(changelog.replace('## [v2.1.0 (Upstream)]', '## removed')).length, 1);
});

test('temp directory guard checks each call rather than trusting another normalized call nearby', () => {
  const safe = '// fs.mkdtempSync(x)\ncreateRealTempDir("ok");\nfs.realpathSync.native( fs.mkdtempSync(prefix) );';
  assert.deepEqual(checkTempDirs(safe), []);
  for (const raw of ['fs.mkdtempSync(x)', 'mkdtempSync (x)', 'fs.realpathSync(mkdtempSync(x))']) {
    assert.match(checkTempDirs(safe + '\n' + raw)[0], /:4: Use createRealTempDir/);
  }
});

test('skill configuration mappings validate JSON values, including the two file-specific exceptions', () => {
  const setup = 'skills/studio-setup/SKILL.md', notify = 'skills/studio-notify/SKILL.md';
  const check = (text, file = setup) => checkSkill(text, file, cdp);
  for (const text of ['', '# Stub', '`is_multi_select: true` `palette: "host"` `pollIntervalMs: 3000`']) assert.deepEqual(check(text), []);
  assert.deepEqual(check('`noip: 1`', notify), []);
  for (const [text, file] of [['`noip: 1`', setup], ['`is_multi_select: true`', notify],
    ['`typo: null`', setup], ['`palette: "wrong"`', setup], ['`mascot: false`', notify],
    ['`i18nIgnoreSelectors: ["body"]`', setup]]) assert.equal(check(text, file).length, 1, text);
});

test('copy claims and incompatible license headers fail hygiene checks', () => {
  for (const claim of ['0-Token', '零 Token']) assert.match(checkCopy('header\n' + claim, 'README.md')[0], /^README.md:2:/);
  for (const license of ['// GNU General Public License', '/* GPLv3 */', '// SPDX-License-Identifier: AGPL-3.0-only']) {
    assert.equal(checkLicense(license, 'src/example.js').length, 1, license);
  }
  assert.deepEqual(checkLicense('// SPDX-License-Identifier: MIT', 'src/example.js'), []);
});

test('broad translation exclusions are rejected by classification, reads and setting writes', () => {
  const tags = 'html body head main div span p a button input textarea select label ul ol li section article header footer nav aside form table tr td th svg path img h1 h2 h3 h4 h5 h6 pre code'.split(' ');
  for (const selector of [...tags, '*', ':root', 'BODY', 'body *', 'div > span', 'html body', '* *', 'div, #ok', '#ok, div', '.ok, :ROOT', 'div/**/']) {
    assert.equal(cdp.isBroadI18nSelector(selector), true, selector);
    assert.deepEqual(cdp.sanitizeSelectorList([selector, '#plugin']), ['#plugin'], selector);
    assert.equal(cdp.validateConfigSetting('i18nIgnoreSelectors', [selector]), false, selector);
  }
  assert.deepEqual(cdp.sanitizeSelectorList('div, #ok'), []);
  const allowed = ['#my-plugin', '.my-plugin-root', '[data-testid="foo"]', '[id^="ag-usage-monitor-"]',
    'div[data-plugin="x"]', 'button.my-btn', '[data-name="x, div, y"]', ':is(.a, .b)', '#a, .b'];
  for (const selector of allowed) {
    assert.equal(cdp.isBroadI18nSelector(selector), false, selector);
    assert.deepEqual(cdp.sanitizeSelectorList([selector]), [selector]);
  }
  assert.equal(cdp.validateConfigSetting('i18nIgnoreSelectors', allowed), true);
  assert.deepEqual(cdp.sanitizeSelectorList('#ok, [data-name="x, div, y"]'), ['#ok', '[data-name="x, div, y"]']);
});

function assertExclusion(selector, broad) {
  assert.equal(cdp.isBroadI18nSelector(selector), broad, selector);
  assert.equal(cdp.validateConfigSetting('i18nIgnoreSelectors', [selector]), !broad, selector);
  assert.deepEqual(cdp.sanitizeSelectorList([selector]), broad ? [] : [selector], selector);
}

test('closest exclusions distinguish a decorated page root from a scoped descendant', () => {
  for (const s of ['body.theme-light', 'html[data-theme]', ':root.dark', 'main.app', 'BODY:not(.dark)',
    ':is(body)', ':where(html, #ok)', ':is(*)', ':is(:where(.safe, main.app))', '.theme:root',
    ':where(html, #ok).theme', 'body.theme-light *']) assertExclusion(s, true);
  for (const s of ['body.theme-light .plugin', 'html[data-theme] button.plugin', ':root.dark my-plugin',
    ':is(body) #toolbar', '.plugin:not(body)', ':is(.plugin, [data-widget])', '.plugin:is(*)']) assertExclusion(s, false);
});

test('comments, quotes and CSS escapes cannot hide or manufacture selector branches', () => {
  const raw = String.raw;
  for (const s of ['[data-a="/*"], body, [data-b="*/"]', '/* [, */ body.theme /* , */',
    raw`\62 ody`, raw`\000062ody.dark`, raw`:wh\65 re(#ok, \68 tml)`, raw`#ok\,x, b\ody`]) {
    assertExclusion(s, true);
    assert.deepEqual(cdp.sanitizeSelectorList(s), [], s);
  }
  for (const s of [raw`[data-name="x\\\", body, /*"]`, '[data-x="/* body, */"]',
    raw`.plugin\,body`, raw`.prefix\:root`, raw`\2a`, '#plugin/* , body, */']) assertExclusion(s, false);
  assert.deepEqual(cdp.sanitizeSelectorList('#a/* , div, */, [data-b="/*,*/"]'), ['#a/* , div, */', '[data-b="/*,*/"]']);
});

test('custom-element hosts scope translation; all-standard tag chains do not', () => {
  for (const s of ['my-plugin-root button', 'body my-widget span', 'my-widget main.app', 'my-widget *',
    ':where(my-widget) button']) assertExclusion(s, false);
  for (const s of ['form fieldset button', 'body main nav a', ':where(section, article) button']) assertExclusion(s, true);
});

test('all bare tag subjects, universal elements and role attributes are guarded inside :has policies', () => {
  for (const s of ['section', 'main', 'article', 'ul', 'li', 'a', 'h2', 'section:hover']) {
    assert.ok(checkCss(s + ':has(.x) {}').length, s);
  }
  for (const s of ['.plugin:has(*)', '.plugin:has([data-name*="opt"] *)', '.plugin:has([role])',
    '.plugin:has([role~="tab"])', '.plugin:has([ role ^= "dialog"])']) assert.ok(checkCss(s + ' {}').length, s);
  for (const s of ['section.plugin:has(.x)', 'section:hover.plugin:has(.x)', 'a#plugin:has(.x)', 'ul[data-widget]:has(.x)',
    'my-widget:has(.x)', '.plugin:has([data-name*="opt"])', '.plugin:has([data-star="*"][data-role="tab"])']) {
    assert.deepEqual(checkCss(s + ' {}'), [], s);
  }
});

test('slot style indexing and HTML style attributes cannot overwrite host layout', () => {
  const decl = 'const slot = doc.querySelector(\'[data-testid="sidecar-iframe-slot"]\');\n';
  for (const s of ["slot.style['width'] = '10px'", "slot.setAttribute('style', 'color:red')",
    'slot?.setAttribute?.("STYLE", "")', 'const alias = slot; alias.style[key] = ""']) {
    assert.match(checkSlotStyles(decl + s)[0], /:2: Style the React-owned slot/, s);
  }
  for (const s of ["other.style['width'] = '10px'", "other.setAttribute('style', '')",
    "const width = slot.style['width']", "slot.setAttribute('data-style', 'wide')",
    "slot.style.setProperty('--ag-cs-width', '1px')"]) assert.deepEqual(checkSlotStyles(decl + s), [], s);
});

test('no npm dependency field or alternative Node range may lower the runtime floor', () => {
  const check = (node, fields = {}) => checkPackage(JSON.stringify({ engines: { node }, ...fields }));
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies',
    'bundledDependencies', 'bundleDependencies']) assert.ok(check('>=22', { [key]: {} })[0].includes(key), key);
  for (const range of ['>=22 || ^20', '^20 || >=22', '>=22 || *', '<24', '20 - 23', '>21.0.0',
    '>=22.0.0-beta.1', '>=22 || ']) assert.equal(check(range).length, 1, range);
  for (const range of ['>=22', '>=22 || ^24', '^22.2.0', '>= 22 <24', '22 - 24', '>21', '22.x', '~23.1']) {
    assert.deepEqual(check(range, { scripts: {} }), [], range);
  }
});

test('dynamic module literals use the same dependency policy except for the host sidecar SDK', () => {
  const host = 'sidecars/studio/main.mjs';
  for (const [s, file] of [["import('pkg')", host], ["import('sidecar_sdk')", 'src/tool.js'],
    ["import x from 'sidecar_sdk'", host], ["require('sidecar_sdk')", host],
    ["import('pkg', { with: { type: 'json' } })", host], ['import(`pkg`)', host]]) {
    assert.equal(checkImports(s, file).length, 1, s);
  }
  for (const s of ["import('sidecar_sdk')", "import('node:path')", "import('./widget.js')", "obj.require('name')",
    "obj?.require('name')", "obj.import('name')", "import('./' + name)", '"import(\'decoy\')"']) {
    assert.deepEqual(checkImports(s, host), [], s);
  }
});

test('license headers recognize GPL-family identifiers anywhere in SPDX expressions', () => {
  for (const s of ['// SPDX-License-Identifier: GPL-3.0-only', 'SPDX-License-Identifier: GPL-2.0-or-later',
    '/* SPDX-License-Identifier: (MIT OR LGPL-2.1-only) */', '# SPDX-License-Identifier: MIT AND AGPL-3.0-or-later']) {
    assert.match(checkLicense('header\n' + s, 'src/x.js')[0], /^src\/x.js:2:/, s);
  }
  for (const s of ['// SPDX-License-Identifier: MIT OR Apache-2.0', 'const example = "SPDX-License-Identifier: GPL-3.0-only";']) {
    assert.deepEqual(checkLicense(s, 'src/x.js'), [], s);
  }
});

test('out var is C# 7 syntax, not a ban on out arguments, strings or comments', () => {
  assert.match(checkCSharp('int x;\nParse(s, out var value);')[0], /:2:.*out var/);
  assert.deepEqual(checkCSharp('int value; Parse(s, out value); // out var value\nvar text = "out var";'), []);
});

test('token marketing checks use whole words, not the end of legitimate counts', () => {
  for (const s of ['(0-Token)', '使用零 Token']) assert.equal(checkCopy(s, 'README.md').length, 1, s);
  for (const s of ['10-token limit', '100-Token', 'v0-Token', '0-Tokenized']) assert.deepEqual(checkCopy(s, 'README.md'), [], s);
});
