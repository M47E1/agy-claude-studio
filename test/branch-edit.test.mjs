import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import forkCore from '../src/fork-core.js';
import mount from '../src/ui-runtime.js';
import { createPassiveQuotaSandbox } from './helpers/passive-quota-sandbox.mjs';

const source = readFileSync(new URL('../src/runtime/chat-actions.js', import.meta.url), 'utf8');
const cid = 'test-conversation-42';
const text = '  line one\nline two <b>&  ';
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture(t) {
  const { sandbox, body, card, cleanup } = createPassiveQuotaSandbox({ cascadeId: cid });
  t.after(cleanup);
  const doc = sandbox.document;
  const view = card.closest('[data-testid="conversation-view"]');
  const ed = card.querySelector('[contenteditable="true"]');
  const make = (tag, testId, parent) => {
    const el = doc.createElement(tag);
    if (testId) el.setAttribute('data-testid', testId);
    parent?.appendChild(el);
    return el;
  };
  const row = make('div', 'user-input-step', view);
  const content = make('div', 'user-message-content', row);
  content.textContent = text;
  const calls = [], events = [], confirmations = [];
  const root = { tag: 3, stateNode: {} };
  root.stateNode.current = root;
  const viewFiber = { stateNode: view, return: root };
  const owner = { cascadeId: cid, revertToIndex(index) { calls.push(index); } };
  const ownerFiber = { memoizedProps: owner, return: viewFiber };
  const props = {
    step: { metadata: { sourceTrajectoryStepInfo: { stepIndex: 0 } }, step: { case: 'userInput', value: { query: text } } },
  };
  row.__reactFiber$test = { stateNode: row, memoizedProps: props, return: ownerFiber };
  const summary = { status: 1 };
  const state = { trajectorySummaries: { summaries: { [cid]: summary } } };
  const runtime = {
    cfg: { branchEditResend: true, conversationFork: false }, forkCore,
    setTimeout: sandbox.setTimeout, clearTimeout: sandbox.clearTimeout,
    getLang: () => 'en', uiText: () => ({
      branchEditLabel: 'Edit from here', branchEditConfirm: 'Remove this message and later replies?',
      branchEditUnavailable: 'Check the conversation and your draft.',
      branchEditSaveOriginal: 'Save original message (.txt)', branchEditDiscard: 'Discard backup',
    }),
    findHostReduxStore: () => ({ getState: () => state }),
  };
  class DataTransfer { setData(k, v) { assert.equal(k, 'text/plain'); this.text = v; } }
  class ClipboardEvent { constructor(type, init) { Object.assign(this, init, { type }); } }
  Object.assign(sandbox, { DataTransfer, ClipboardEvent, confirm: msg => { confirmations.push(msg); return true; } });
  doc.documentElement.setAttribute('data-ag-cs-style', '1');
  const children = [{ type: 'paragraph', children: [] }];
  ed.__lexicalEditor = { getEditorState: () => ({ toJSON: () => ({ root: { children } }) }) };
  ed.focus = () => { doc.activeElement = ed; };
  ed.dispatchEvent = e => { events.push(e.type); ed.textContent = e.clipboardData.text;
    children[0].children = [{ type: 'text', text: ed.textContent }]; e.defaultPrevented = true; };
  vm.runInNewContext(source, sandbox);
  const api = sandbox.__agCsRuntimeParts[0](runtime);
  const sync = () => { api.syncBranchEditButtons(); return row.querySelector('.ag-cs-branch-edit'); };
  const click = (btn = sync()) => { assert.ok(btn, 'available edit action'); btn.dispatch('click', { isTrusted: true }); };
  return { api, sync, click, owner, ownerFiber, props, root, viewFiber, row, view, ed, text, cid, doc, body, card,
    content, calls, events, make, summary, state, confirmations, runtime, sandbox, children };
}

test('committed row callback alone receives the exact source index; only the confirmed draft is filled', async t => {
  const f = fixture(t);
  const btn = f.sync();
  assert.equal(btn.getAttribute('aria-label'), 'Edit from here');
  assert.equal(f.sync(), btn);
  btn.dispatch('click', { isTrusted: false });
  assert.equal(f.confirmations.length, 0);
  f.sandbox.confirm = () => false;
  f.click(btn);
  assert.deepEqual(f.calls, []);
  const messages = [];
  f.sandbox.confirm = msg => { messages.push(msg); return true; };
  f.click(btn);
  await tick();
  assert.deepEqual(f.calls, [0]);
  assert.deepEqual(messages, ['Remove this message and later replies?']);
  assert.deepEqual(f.events, ['paste']); // No Enter, submit event, or send-button click.
  assert.equal(f.ed.textContent, text);
  assert.equal(f.sync(), null);
});

test('no broad or stale callback, malformed index, foreign step or lossy message fallback', t => {
  for (const change of [
    f => { f.ownerFiber.child = { memoizedProps: { revertToIndex: f.owner.revertToIndex } }; delete f.owner.revertToIndex; },
    f => { f.viewFiber.return.memoizedProps = f.owner; f.ownerFiber.memoizedProps = {}; },
    f => { f.owner.revertToIndex = f.owner.revertToIndex.bind(null, 7); },
    f => { f.owner.cascadeId = 'other'; },
    f => { delete f.owner.cascadeId; },
    f => { f.props.step.step.case = 'plannerResponse'; },
    f => { f.owner.stepIndex = 100; delete f.props.step.metadata; },
    f => { f.props.stepIndex = 4; },
    f => { f.props.stepIndex = -1; },
    f => { f.row.setAttribute('data-step-index', '9'); },
    f => { f.props.step.step.value.attachments = [{}]; },
    f => { f.props.step.step.value.query = '<SYSTEM_MESSAGE>hidden</SYSTEM_MESSAGE>' + text; },
    f => { f.root.stateNode.current = {}; },
    f => { f.row.setAttribute('data-testid', 'agent-response'); },
    f => { f.view.setAttribute('data-cascade-id', 'other'); },
    f => { f.view.removeAttribute('data-cascade-id'); },
  ]) {
    const f = fixture(t);
    change(f);
    assert.equal(f.sync(), null, change.toString());
    assert.deepEqual(f.calls, []);
  }
});

test('committed alternate wins over stale initial Fiber', t => {
  const f = fixture(t);
  const current = f.row.__reactFiber$test;
  f.row.__reactFiber$test = {
    stateNode: f.row, memoizedProps: { ...f.props, stepIndex: 222 },
    return: { stateNode: f.view, return: { tag: 3, stateNode: f.root.stateNode } },
    alternate: current,
  };
  assert.equal(forkCore.inspectBranchEditTarget(f.row, f.view, cid)?.handler, f.owner.revertToIndex);
});

test('missing or ambiguous composer, active generation, pending input and rich/text drafts block edits', t => {
  for (const change of [
    f => { f.ed.remove(); f.make('textarea', null, f.body); },
    f => { f.make('div', 'agent-input-box', f.view); },
    f => { f.ed.closest('[data-testid="agent-input-box"]').setAttribute('data-cascade-id', 'other'); },
    f => { f.view.setAttribute('data-visible', 'false'); },
    f => { const sub = f.make('div', 'subagent-tab-conversation', f.view); sub.appendChild(f.row); },
    f => { f.owner.isRunning = true; },
    f => { f.summary.status = 2; },
    f => { f.summary.status = 'unknown'; },
    f => { f.summary.notFullyIdle = true; },
    f => { f.summary.fullyIdle = false; },
    f => { f.summary.hasRunningSubagents = true; },
    f => { f.make('button', 'input-cancel-button', f.card); },
    f => { f.make('div', 'running-items-panel', f.view).classList.add('grid-rows-[1fr]'); },
    f => { const fs = f.make('fieldset', null, f.view); fs.setAttribute('disabled', ''); fs.appendChild(f.row); },
    f => { f.ed.textContent = ' '; },
    f => { f.children[0].children.push({ type: 'mention', text: '' }); },
    f => { f.ed._agCsComposing = true; },
    f => { f.make('span', 'attachment-preview', f.card); },
    f => { f.ed.__lexicalEditor = null; },
    f => { f.ed.__lexicalEditor.isEditable = () => false; },
  ]) {
    const f = fixture(t);
    const staleBtn = f.sync();
    change(f);
    f.click(staleBtn);
    assert.equal(f.sync(), null, change.toString());
    assert.deepEqual(f.calls, []);
  }
});

test('revalidate after confirmation, without chasing a replacement handler or view', async t => {
  for (const change of [
    f => { f.props.step.metadata.sourceTrajectoryStepInfo.stepIndex = 3; },
    f => { f.owner.revertToIndex = x => { throw Error('wrong callback ' + x); }; },
    f => { f.summary.status = 2; },
    f => { f.ed.textContent = 'draft restored'; },
    f => { f.view.setAttribute('data-cascade-id', 'other'); },
    f => { f.runtime.cfg.branchEditResend = false; },
  ]) {
    const f = fixture(t);
    f.sandbox.confirm = () => { change(f); return true; };
    f.click();
    await tick();
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.events, []);
  }
});

test('no post-revert writing after navigation, a new draft, teardown, or host rejection', async t => {
  for (const change of [
    f => { f.view.setAttribute('data-cascade-id', 'other'); },
    f => { f.ed.textContent = 'my new draft'; },
    f => { f.summary.status = 2; },
    f => { f.runtime.cfg.branchEditResend = false; f.sync(); f.runtime.cfg.branchEditResend = true; },
    f => { f.api.teardownBranchEdit(); },
    f => { f.view.remove(); },
    f => { f.doc.documentElement.removeAttribute('data-ag-cs-style'); },
    f => { f.doc.hasFocus = () => false; },
    f => { f.doc.activeElement = f.make('input', null, f.body); },
  ]) {
    const f = fixture(t);
    let resolve;
    f.owner.revertToIndex = i => { f.calls.push(i); return new Promise(done => { resolve = done; }); };
    const btn = f.sync();
    f.click(btn); f.click(btn);
    change(f); resolve();
    await tick();
    assert.deepEqual(f.calls, [0]);
    assert.deepEqual(f.events, []);
  }
  const f = fixture(t);
  f.owner.revertToIndex = async i => { throw Error('host rejected ' + i); };
  f.click();
  await tick();
  assert.deepEqual(f.events, []);
  assert.ok(f.doc.querySelector('.ag-cs-branch-edit-notice'));
  f.runtime.cfg.branchEditResend = false;
  assert.equal(f.sync(), null);
  assert.equal(f.doc.querySelector('.ag-cs-branch-edit-notice'), null);
});

test('refreshing an off-by-default feature never scans the store or mounts buttons', t => {
  const f = fixture(t);
  let reads = 0;
  f.runtime.findHostReduxStore = () => { reads++; return null; };
  f.runtime.cfg.branchEditResend = false;
  // Factory captures the reader, so exercise the disabled fast path with a fresh factory.
  f.sandbox.__agCsRuntimeParts[0](f.runtime).syncBranchEditButtons();
  assert.equal(reads, 0);
  assert.equal(f.row.querySelector('.ag-cs-branch-edit'), null);
});

test('a paste that was swallowed is reported, and host-restored text is not pasted twice', async t => {
  const rejected = fixture(t);
  rejected.ed.dispatchEvent = e => { e.defaultPrevented = true; };
  rejected.click();
  await tick();
  assert.deepEqual(rejected.calls, [0]);
  assert.ok(rejected.doc.querySelector('.ag-cs-branch-edit-notice'));
  assert.equal(rejected.ed.textContent, '');
  const restored = fixture(t);
  restored.owner.revertToIndex = i => {
    restored.calls.push(i);
    restored.ed.textContent = text;
    restored.children[0].children.push({ type: 'text', text });
  };
  restored.click();
  await tick();
  assert.deepEqual(restored.calls, [0]);
  assert.deepEqual(restored.events, []);
  assert.equal(restored.doc.querySelector('.ag-cs-branch-edit-notice'), null);
});

test('failed restoration leaves an exact user-downloadable backup only in the original conversation', async t => {
  const f = fixture(t);
  f.ed.dispatchEvent = () => {};
  f.click(); await tick();
  let backup = f.view.querySelector('.ag-cs-branch-recovery');
  assert.ok(backup);
  const saved = [];
  f.sandbox.URL = { createObjectURL(blob) { saved.push(blob); return 'blob:fixture'; }, revokeObjectURL() {} };
  f.sandbox.Blob = Blob;
  const create = f.doc.createElement.bind(f.doc);
  f.doc.createElement = tag => {
    const el = create(tag);
    if (tag === 'a') el.click = () => {};
    return el;
  };
  const save = backup.querySelector('button');
  save.dispatch('click', { isTrusted: false });
  f.view.setAttribute('data-cascade-id', 'other');
  save.dispatch('click', { isTrusted: true });
  f.sync();
  assert.equal(saved.length, 0);
  assert.equal(f.view.querySelector('.ag-cs-branch-recovery'), null);
  f.view.setAttribute('data-cascade-id', cid);
  assert.equal(f.sync(), null, 'do not overwrite an outstanding backup');
  backup = f.view.querySelector('.ag-cs-branch-recovery');
  backup.querySelector('button').dispatch('click', { isTrusted: true });
  assert.equal(await saved[0].text(), text);
  backup.querySelectorAll('button')[1].dispatch('click', { isTrusted: true });
  assert.equal(f.view.querySelector('.ag-cs-branch-recovery'), null);
  assert.ok(f.sync());
});

test('a synchronous focus listener cannot retarget a recycled editor to a second idle conversation', async t => {
  const f = fixture(t);
  f.state.trajectorySummaries.summaries.other = { status: 1 };
  f.ed.focus = () => {
    f.doc.activeElement = f.ed;
    f.view.setAttribute('data-cascade-id', 'other');
  };
  f.click();
  await tick();
  assert.deepEqual(f.calls, [0]);
  assert.deepEqual(f.events, []);
  assert.equal(f.ed.textContent, '');
});

test('the self-contained removal sweep cancels a pending callback even if styling is re-enabled', async t => {
  const f = fixture(t);
  let resolve;
  f.owner.revertToIndex = i => { f.calls.push(i); return new Promise(done => { resolve = done; }); };
  f.click();
  vm.runInNewContext('(' + mount.clearRuntimeDom.toString() + ')()', f.sandbox);
  assert.equal(f.row.querySelector('.ag-cs-branch-edit'), null);
  f.doc.documentElement.setAttribute('data-ag-cs-style', '1');
  resolve(); await tick();
  assert.deepEqual(f.events, []);
});

test('a supported native textarea receives its original multiline value and one input event', async t => {
  const f = fixture(t);
  f.ed.remove();
  const area = f.make('textarea', null, f.card);
  area.value = '';
  area.focus = () => { f.doc.activeElement = area; };
  area.dispatchEvent = e => { f.events.push(e.type); };
  f.sandbox.HTMLTextAreaElement = class { set value(v) { Object.defineProperty(this, 'value', { value: v }); } };
  f.sandbox.Event = class { constructor(type) { this.type = type; } };
  f.click();
  await tick();
  assert.deepEqual(f.calls, [0]);
  assert.equal(area.value, text);
  assert.deepEqual(f.events, ['input']);
});
