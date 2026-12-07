import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { createPassiveQuotaSandbox } from './helpers/passive-quota-sandbox.mjs';

const read = name => fs.readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const turn = () => new Promise(resolve => setImmediate(resolve));
const id = 'swarm/swarm_board';
const CLICK = { isTrusted: true, button: 0 };

function fixture() {
  const { sandbox, body } = createPassiveQuotaSandbox({});
  const ctx = vm.createContext(sandbox);
  const doc = sandbox.document;
  const cfg = { sidebarPolish: true, sidebarEmptyCollapse: true, sidebarExtensionsSection: true,
    pinRightPane: 'off', toolbarPluginPin: false, language: 'en' };
  const schedule = [], opens = [];
  const r = { cfg, getLang: () => cfg.language, normalizeCascadeId: s => s || '',
    foregroundConversationId: () => '',
    scheduleSync: () => schedule.push(1), findVisibleConversationView: () => null };
  vm.runInContext(read('sidecar-core.js'), ctx);
  for (const name of ['runtime/dock.js', 'runtime/left-sidebar.js', 'runtime/chat-actions.js']) {
    sandbox.module = { exports: {} };
    vm.runInContext(read(name), ctx);
    Object.assign(r, sandbox.module.exports(r));
  }
  sandbox.module = { exports: {} };
  vm.runInContext(read('ui-runtime.js'), ctx);
  const sweep = sandbox.module.exports.clearRuntimeDom;
  function el(tag, parent, attrs = {}, text = '') {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    n.textContent = text;
    parent?.appendChild(n);
    return n;
  }
  const tid = t => ({ 'data-testid': t });
  const root = el('div', body, { id: 'root' });
  const split = el('div', root, tid('sidebar-split'));
  const left = el('div', split), main = el('main', split);
  const nav = el('div', left), newChat = el('button', nav, tid('new-conversation-button'));
  el('button', nav, tid('automations-button'));
  el('button', nav, tid('plugins-button'));
  const projects = el('div', left), heading = el('div', projects, tid('section-header'));
  el('h2', heading, {}, 'Projects');
  function folder(name, parent = projects) {
    const group = el('div', parent);
    const header = el('button', group, { ...tid('project-header'), 'aria-expanded': 'true' }, name);
    const list = el('div', group);
    return { group, header, list };
  }
  const a = folder('Alpha'), b = folder('Beta'), c = folder('Gamma'), d = folder('Outside', main);
  const row = el('div', a.list, { ...tid('conversation-row-sidebar'), 'data-selected': 'true' }, 'No conversations yet');
  b.list.textContent = '还没有对话';
  c.list.textContent = 'No conversations yet';
  d.list.textContent = 'No conversations yet';
  const plugins = [
    { name: 'example', sidecars: [{ sidecarId: 'example/panel', config: { displayName: '<Panel>' } }] },
    { name: 'off', disabled: true, sidecars: [{ sidecarId: 'off/panel' }] },
    { name: 'noui', sidecars: [{ sidecarId: 'noui/panel', config: { hasWebUi: false } }] },
    { name: 'off2', sidecars: [{ sidecarId: 'off2/panel', userConfig: { enabled: false } }] },
  ];
  const bundled = [{ sidecarId: id, config: { displayName: 'Swarm' }, isBundled: true }];
  const bridge = { resolveSidecarLink: target => target === id + '/' ? { ok: true } : null,
    onSidecarLinkClick: target => opens.push(target) };
  root.__reactContainer$test = { current: { memoizedProps: { value: { plugins } },
    child: { memoizedProps: { value: { get: () => ({ provider: { getState: () => bundled } }), featureNames: ['extensibility'] } },
      child: { memoizedProps: { value: bridge } } } } };
  const section = () => left.querySelector('.ag-cs-sidebar-extensions');
  const button = title => section()?.querySelectorAll('.ag-cs-ext-item').find(n => n.textContent === title);
  const sync = () => r.syncLeftSidebar();
  const click = (target, extra = {}) => target.dispatch('click', { ...CLICK, ...extra });
  const folderClick = (target, extra = {}) => r.onEmptyProjectClick({
    ...CLICK, target, preventDefault() {}, stopPropagation() {}, ...extra });
  return { sandbox, cfg, r, el, tid, root, left, main, nav, newChat, projects, heading, plugins, bundled,
    a, b, c, d, row, bridge, section, button, click, folderClick, opens, schedule, sweep, sync };
}

test('tree and collapse operate independently on isolated native folders; sweep restores original nodes', () => {
  const f = fixture();
  const { a, b, c, d, row, cfg, sync, folderClick } = f;
  const hostKids = [...f.left.children];
  sync(); sync();
  assert.equal(a.header.getAttribute('data-ag-cs-project-active'), '1');
  assert.equal(row.getAttribute('data-ag-cs-tree-row'), '1');
  assert.equal(a.list.hasAttribute('data-ag-cs-empty-placeholder'), false, 'a conversation can be named like the placeholder');
  for (const folder of [b, c]) assert.equal(folder.list.getAttribute('data-ag-cs-empty-placeholder'), 'hidden');
  assert.equal(d.list.hasAttribute('data-ag-cs-empty-placeholder'), false);
  assert.equal(folderClick(b.header), true);
  sync();
  assert.equal(b.list.getAttribute('data-ag-cs-empty-placeholder'), 'shown');
  assert.equal(c.list.getAttribute('data-ag-cs-empty-placeholder'), 'hidden');
  assert.equal(folderClick(b.header), true);
  assert.equal(b.header.getAttribute('data-ag-cs-empty-project'), 'collapsed');
  assert.equal(folderClick(a.header), false);
  row.removeAttribute('data-selected');
  sync();
  assert.equal(a.header.hasAttribute('data-ag-cs-project-active'), false);
  row.setAttribute('aria-current', 'page');
  cfg.sidebarEmptyCollapse = false;
  sync();
  assert.equal(b.list.hasAttribute('data-ag-cs-empty-placeholder'), false);
  assert.equal(folderClick(b.header), false);
  assert.equal(a.header.getAttribute('data-ag-cs-project-active'), '1');
  cfg.sidebarEmptyCollapse = true;
  cfg.sidebarPolish = false;
  sync();
  assert.equal(row.hasAttribute('data-ag-cs-tree-row'), false);
  assert.equal(a.header.hasAttribute('data-ag-cs-project-active'), false);
  assert.equal(b.list.getAttribute('data-ag-cs-empty-placeholder'), 'hidden');
  cfg.sidebarPolish = true; sync();
  f.sweep();
  assert.deepEqual(f.left.children, hostKids);
  assert.equal(row.parentElement, a.list);
  assert.equal(b.list.parentElement, b.group);
  for (const [node, attr] of [[row, 'tree-row'], [a.header, 'project-active'], [b.header, 'empty-project'], [b.list, 'empty-placeholder']]) {
    assert.equal(node.hasAttribute('data-ag-cs-' + attr), false);
  }
});

test('ambiguous tree/slot, non-disclosures, stale, untrusted and modified header clicks leave host behavior alone', () => {
  const f = fixture();
  f.b.header.removeAttribute('aria-expanded');
  f.el('button', f.c.list, {}, 'More');
  f.sync();
  assert.equal(f.b.list.hasAttribute('data-ag-cs-empty-placeholder'), false);
  assert.equal(f.c.list.hasAttribute('data-ag-cs-empty-placeholder'), false);
  f.b.header.setAttribute('aria-expanded', 'true'); f.sync();
  for (const extra of [{ isTrusted: false }, { altKey: true }, { button: 2 }, { defaultPrevented: true }]) {
    assert.equal(f.folderClick(f.b.header, extra), false);
  }
  f.b.header.setAttribute('aria-haspopup', 'menu');
  assert.equal(f.folderClick(f.b.header), false);
  f.b.header.removeAttribute('aria-haspopup');
  f.b.list.textContent = 'Loading…';
  assert.equal(f.folderClick(f.b.header), false);
  f.el('button', f.a.list, f.tid('project-header'), 'Nested project');
  f.heading.querySelector('h2').textContent = 'History';
  f.sync();
  assert.equal(f.a.header.hasAttribute('data-ag-cs-project-active'), false);
  assert.equal(f.row.hasAttribute('data-ag-cs-tree-row'), false);
  assert.equal(f.section(), null);
  f.heading.querySelector('h2').textContent = 'Projects';
  f.left.appendChild(f.nav); f.sync();
  assert.equal(f.section(), null, 'navigation after Projects is not a valid mount point');
});

test('count, order, native active state, collapse, language changes, provider disable, toggle and remount', () => {
  const f = fixture();
  f.sync(); f.sync();
  const sec = f.section(), toggle = sec.querySelector('.ag-cs-ext-toggle');
  assert.deepEqual(f.left.children, [f.nav, sec, f.projects]);
  assert.equal(sec.querySelector('.ag-cs-ext-count').textContent, '2');
  assert.equal(f.button('<Panel>').children.length, 0, 'host labels are text, not markup');
  assert.equal(f.r.isOwnPluginNode(f.button('Swarm')), true);
  assert.equal(f.r.isOwnPluginNode(f.a.header), false);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  f.click(toggle);
  f.sync();
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(sec.querySelector('.ag-cs-ext-list').hidden, true);
  assert.deepEqual(f.opens, []);
  f.click(toggle);
  const side = f.el('div', f.main, { 'data-aux-pane-open': 'true' });
  f.el('div', side, { 'data-side-panel-strip': '', 'data-active-tab-id': 'sidecar__' + id + '__/' });
  f.sync();
  assert.equal(f.button('Swarm').getAttribute('aria-current'), 'page');
  f.click(f.button('Swarm'));
  assert.deepEqual(f.opens, [], 'clicking an active native pane never closes or reopens it');
  f.sandbox.location.pathname = '/view/sidecar/example/panel';
  f.sync();
  assert.equal(f.button('<Panel>').getAttribute('aria-current'), 'page');
  assert.equal(f.button('Swarm').hasAttribute('aria-current'), false);
  f.cfg.language = 'zh-CN';
  f.plugins[0].disabled = true;
  f.r.invalidateHostSidecarPluginsCache();
  f.sync();
  assert.equal(toggle.querySelector('.ag-cs-ext-label').textContent, '扩展');
  assert.equal(f.button('<Panel>'), undefined);
  assert.equal(toggle.querySelector('.ag-cs-ext-count').textContent, '1');
  f.cfg.sidebarExtensionsSection = false; f.sync();
  assert.equal(f.section(), null);
  assert.equal(f.b.list.getAttribute('data-ag-cs-empty-placeholder'), 'hidden');
  f.cfg.sidebarExtensionsSection = true; f.sync();
  assert.notEqual(f.section(), sec);
  f.r.teardownLeftSidebar();
  assert.deepEqual(f.left.children, [f.nav, f.projects]);
});

test('canvas capability selection accepts only an advertised scoped route and legal ID', () => {
  const { canvasRoute } = fixture().r;
  const prefix = '/view/sidecar/';
  for (const key of [id, '$pluginId/$panelId', '$sidecarId']) {
    const path = prefix + key;
    const plan = canvasRoute({ [path]: {} }, id);
    assert.equal(plan.to, path);
    if (key === '$sidecarId') assert.equal(plan.params.sidecarId, id);
    if (key.includes('pluginId')) assert.equal(plan.params.panelId, 'swarm_board');
  }
  for (const registry of [null, {}, { '/$': {} }, { '/view/sidecar/$': {} }, { [prefix + id]: false }, { [prefix + id]: { fullPath: '/other' } }, Object.create({ [prefix + id]: {} })]) {
    assert.equal(canvasRoute(registry, id), null);
  }
  for (const bad of ['p/..', 'p/%2f', 'p//s', 'p?x/s', '__proto__', 'https://host', 'p/a#b']) {
    assert.equal(canvasRoute({ [prefix + '$sidecarId']: {} }, bad), null);
  }
});

test('trusted explicit click uses discovered Fiber router once, reflects memory history, does not open the side panel', async () => {
  const f = fixture();
  const routesByPath = { '/view/sidecar/$sidecarId': {} };
  const calls = [], state = { location: { pathname: '/home' } };
  f.newChat.__reactFiber$test = { return: { memoizedProps: { value: { router: {
    routesByPath, state, navigate: async plan => { calls.push(plan); state.location.pathname = '/view/sidecar/' + encodeURIComponent(id); },
  } } } } };
  f.sync();
  const button = f.button('Swarm');
  f.click(button, { isTrusted: false }); f.click(button, { metaKey: true });
  assert.equal(calls.length, 0);
  f.click(button); await turn();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.sidecarId, id);
  f.sync();
  assert.equal(button.getAttribute('aria-current'), 'page');
  f.click(button); await turn();
  assert.equal(calls.length, 1);
  assert.deepEqual(f.opens, []);
});

test('unknown or rejected full-canvas route uses single resolved panel fallback, never an arbitrary navigation', async () => {
  const f = fixture(), calls = [];
  const router = f.sandbox.__TSR_ROUTER__ = { routesByPath: { '/$': {} }, navigate: async req => {
    calls.push(req); throw Error('not available');
  } };
  f.sync(); f.click(f.button('Swarm')); await turn();
  assert.equal(calls.length, 0);
  assert.deepEqual(f.opens, [id + '/']);
  router.routesByPath = { ['/view/sidecar/' + id]: {} };
  f.click(f.button('Swarm')); await turn();
  assert.equal(calls.length, 1);
  assert.deepEqual(f.opens, [id + '/', id + '/']);
  f.click(f.button('<Panel>')); await turn();
  assert.deepEqual(f.opens, [id + '/', id + '/'], 'an unresolved Sidecar link is not opened');
});

test('registry is revalidated at click; stale, disabled, torn-down or superseded requests do not open panels', async () => {
  const f = fixture(), pending = [];
  f.sandbox.__TSR_ROUTER__ = { routesByPath: { '/view/sidecar/$sidecarId': {} },
    navigate: () => new Promise((_res, rej) => pending.push(rej)) };
  f.sync();
  const old = f.button('Swarm');
  f.bundled[0].config.disabled = true;
  f.click(old);
  assert.equal(pending.length, 0);
  f.sync();
  f.bundled[0].config.disabled = false;
  f.r.invalidateHostSidecarPluginsCache(); f.sync();
  f.click(old);
  assert.equal(pending.length, 0);
  f.click(f.button('Swarm')); f.click(f.button('Swarm'));
  assert.equal(pending.length, 2);
  pending[0](Error('old generation')); await turn();
  assert.deepEqual(f.opens, []);
  f.r.teardownLeftSidebar(); pending[1](Error('destroyed')); await turn();
  assert.deepEqual(f.opens, []);
});

test('TanStack Virtual flat list tags project rows and active header, excludes standalone section, and clears on sweep', () => {
  const f = fixture();
  const listWrap = f.el('div', f.left, f.tid('conversation-list-sidebar'));
  const vList = f.el('div', listWrap);
  // Deliberately out of visual Y order to verify translateY sorting + sticky header first
  const standaloneRow = f.el('div', vList, {
    ...f.tid('conversation-row-sidebar'),
    style: 'position: absolute; transform: translateY(200px)',
  }, 'Standalone Chat');
  const convSec = f.el('div', vList, {
    ...f.tid('section-header'),
    style: 'position: absolute; transform: translateY(160px)',
  });
  f.el('h2', convSec, {}, 'Conversations');
  const p2Wrap = f.el('div', vList, { style: 'position: absolute; transform: translateY(120px)' });
  const p2Hdr = f.el('button', p2Wrap, { ...f.tid('project-header'), 'aria-expanded': 'false' }, 'Collapsed Proj');
  const p1Row2 = f.el('div', vList, {
    ...f.tid('conversation-row-sidebar'),
    'data-selected': 'true',
    style: 'position: absolute; transform: translateY(80px)',
  }, 'Chat 2');
  const p1Row1 = f.el('div', vList, {
    ...f.tid('conversation-row-sidebar'),
    style: 'position: absolute; transform: translateY(40px)',
  }, 'Chat 1');
  const p1Wrap = f.el('div', vList, { style: 'position: absolute; transform: translateY(20px)' });
  const p1Hdr = f.el('button', p1Wrap, { ...f.tid('project-header'), 'aria-expanded': 'true' }, 'agy-claude-style');
  const projSec = f.el('div', vList, {
    ...f.tid('section-header'),
    style: 'position: sticky; top: 0px',
  });
  f.el('h2', projSec, {}, 'Projects');
  // Put sticky section header at index 0 to match real TanStack Virtual sticky header placement
  vList.insertBefore(projSec, vList.firstChild);

  f.sync();
  assert.equal(p1Row1.getAttribute('data-ag-cs-tree-row'), '1');
  assert.equal(p1Row2.getAttribute('data-ag-cs-tree-row'), '1');
  assert.equal(p1Hdr.getAttribute('data-ag-cs-project-active'), '1');
  assert.equal(p2Hdr.getAttribute('data-ag-cs-project-active'), null);
  assert.equal(standaloneRow.getAttribute('data-ag-cs-tree-row'), null);

  f.sweep();
  assert.equal(p1Row1.getAttribute('data-ag-cs-tree-row'), null);
  assert.equal(p1Row2.getAttribute('data-ag-cs-tree-row'), null);
  assert.equal(p1Hdr.getAttribute('data-ag-cs-project-active'), null);
});
