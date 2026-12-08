const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const AI = require('../ai.js');

function fixture({count = 2, failBatch = 0, fetchHook, legacyHealth = false, missingHost = false} = {}) {
  const fields = new Map(), requests = [], writes = [], ports = [];
  const element = () => ({value: '', checked: false, children: [], listeners: {},
    append(...children) { this.children.push(...children); }, replaceChildren(...children) { this.children = children; },
    setAttribute() {}, addEventListener(type, callback) { this.listeners[type] = callback; },
    showModal() { this.open = true; }, close() { this.open = false; }});
  const field = id => { if (!fields.has(id)) fields.set(id, element()); return fields.get(id); };
  const notes = Array.from({length: count}, (_, index) => ({id: String(index), title: '笔记 ' + index}));
  const inventory = {complete: true, boards: [
    {id: 'english', name: '英语', complete: true, noteIds: []}, {id: 'other', name: '其他', complete: true, noteIds: []}
  ]};
  const data = {'catalog:account': {records: notes}, 'boards:account': inventory}, session = {};
  const store = (values, record) => ({
    get: async key => key === null ? {...values} : {[key]: values[key]},
    set: async update => { Object.assign(values, update); if (record) writes.push(update); }
  });
  const context = vm.createContext({RNOAI: AI, RNO: {matches: () => true}, AbortController, setTimeout, clearTimeout,
    document: {getElementById: field, createElement: element},
    chrome: {storage: {local: store(data, true), session: store(session)}, runtime: {id: 'a'.repeat(32), connectNative: name => {
      assert.equal(name, 'com.rednote.organizer');
      const messages = [], disconnects = [], controller = new AbortController();
      const port = {closed: false, onMessage: {addListener: callback => messages.push(callback)}, onDisconnect: {addListener: callback => disconnects.push(callback)},
        disconnect() { this.closed = true; controller.abort(); },
        postMessage(message) {
          queueMicrotask(async () => {
            if (missingHost) {
              context.chrome.runtime.lastError = {message: 'Specified native messaging host not found.'};
              disconnects.forEach(callback => callback());
              delete context.chrome.runtime.lastError;
              return;
            }
            try {
              let result;
              if (message.type === 'health') result = legacyHealth ? {model: 'old-model'} : {provider: 'codex', auth: 'chatgpt', model: 'test-model'};
              else {
                const request = message.data; requests.push(request);
                if (fetchHook) await fetchHook(controller.signal, requests.length);
                if (requests.length === failBatch) throw Error('模拟 Codex 失败');
                result = {items: request.notes.map(note => ({noteId: note.id, boardId: 'english', uncertain: true, reason: '无法判断'}))};
              }
              if (!port.closed) messages.forEach(callback => callback({ok: true, result}));
            } catch (error) {
              if (!port.closed) messages.forEach(callback => callback({ok: false, error: error.message}));
            }
          });
        }};
      ports.push(port); return port;
    }}}});
  vm.runInContext(fs.readFileSync(require.resolve('../panel.js'), 'utf8').split('function action(')[0], context);
  context.fixture = {notes, inventory};
  vm.runInContext(`account = 'account'; catalog = {records: fixture.notes}; inventory = fixture.inventory;
    refresh = async () => {}; renderJobs = () => {};
    function action(id, fn) { $(id).addEventListener('click', fn); }`, context);
  vm.runInContext(fs.readFileSync(require.resolve('../ai-panel.js'), 'utf8'), context);
  field('aiLimit').value = '50'; field('aiUnassigned').checked = false;
  field('aiScope').value = 'filtered';
  vm.runInContext("aiAccount = 'account';", context);
  return {field, data, session, requests, writes, ports, call: code => vm.runInContext(code, context)};
}

test('generation previews other-album suggestions and writes no jobs until confirmation', async () => {
  const f = fixture();
  await f.call('generateAI()');
  assert.equal(f.requests.length, 1);
  assert.deepEqual(Object.keys(f.requests[0].notes[0]).sort(), ['id', 'title']);
  assert.equal(f.call('aiRows.length'), 2);
  assert.equal(f.call('aiRows[0].boardId'), 'other');
  assert.equal(f.field('aiResults').children.length, 2);
  assert.equal(Object.keys(f.data).some(key => key.startsWith('job:')), false);
  assert.equal(f.data.aiPairingToken, undefined);
  assert.ok(f.ports.every(port => port.closed));
  // Simulate editing one target, and deselecting the other in the review.
  const first = f.field('aiResults').children[0], second = f.field('aiResults').children[1];
  first.children[1].value = 'english'; first.children[1].listeners.change();
  const check = second.children[0].children[0]; check.checked = false; check.listeners.change();
  await f.call('confirmAI()');
  const jobs = Object.entries(f.data).filter(([key]) => key.startsWith('job:')).map(([, value]) => value);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].board.id, 'english');
  assert.equal(jobs[0].note.id, '0');
  assert.equal(f.data['selection:account'].length, 0);
  assert.equal(f.call('aiRows.length'), 0);
});
test('later batch errors keep earlier suggestions available for user review', async () => {
  const f = fixture({count: 50, failBatch: 2});
  await f.call('generateAI()');
  assert.equal(f.requests.length, 2);
  assert.equal(f.call('aiRows.length'), 40);
  assert.match(f.field('aiStatus').textContent, /已保留前 40/);
  assert.equal(f.field('aiConfirm').disabled, false);
  assert.equal(Object.keys(f.data).some(key => key.startsWith('job:')), false);
});
test('changed accounts and unresolved recovery block confirmation without writing jobs', async () => {
  for (const mode of ['account', 'recovery']) {
    const f = fixture(); await f.call('generateAI()');
    if (mode === 'account') f.call("account = 'different';");
    else f.data.journal = {account: 'account', stage: 'recovery-required'};
    await assert.rejects(f.call('confirmAI()'), /变化|恢复/);
    assert.equal(Object.keys(f.data).some(key => key.startsWith('job:')), false);
  }
});
test('newly queued notes are skipped and AI jobs can append during a live run', async () => {
  const f = fixture(); await f.call('generateAI()');
  f.data['job:existing'] = {id: 'existing', account: 'account', note: {id: '0'}, status: 'running', createdAt: Date.now() + 5000};
  f.data.journal = {account: 'account', stage: 'restore-save'};
  f.call("active = true; activity = 'run';");
  await f.call('confirmAI()');
  const added = f.data['job:account:1:other'];
  assert.equal(added.status, 'pending');
  assert.ok(added.createdAt > f.data['job:existing'].createdAt);
  assert.equal(f.data['job:existing'].status, 'running');
});
test('stopping a later batch preserves completed suggestions without creating tasks', async () => {
  const f = fixture({count: 50, fetchHook: (signal, batch) => batch !== 2 ? undefined : new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(Error('aborted'), {name: 'AbortError'})), {once: true});
  })});
  const generation = f.call('generateAI()');
  await new Promise(setImmediate);
  assert.equal(f.requests.length, 2);
  f.call('aiController.abort()');
  await generation;
  assert.equal(f.call('aiRows.length'), 40);
  assert.match(f.field('aiStatus').textContent, /已停止.*已保留前 40/s);
  assert.equal(Object.keys(f.data).some(key => key.startsWith('job:')), false);
});
test('repeated generation clicks cannot send duplicate batches', async () => {
  let release;
  const f = fixture({fetchHook: () => new Promise(resolve => { release = resolve; })});
  const first = f.call('generateAI()');
  await new Promise(setImmediate);
  await f.call('generateAI()');
  assert.equal(f.requests.length, 1);
  release(); await first;
  assert.equal(f.call('aiRows.length'), 2);
});
test('a missing other album blocks generation before sending any titles', async () => {
  const f = fixture();
  f.call('inventory.boards.pop()');
  await assert.rejects(f.call('generateAI()'), /其他/);
  assert.equal(f.requests.length, 0);
});
test('failed confirmation writes keep the review and release the enqueue flag', async () => {
  const f = fixture(); await f.call('generateAI()');
  f.call("chrome.storage.local.set = async () => { throw Error('write failed'); }");
  await assert.rejects(f.call('confirmAI()'), /write failed/);
  assert.equal(f.call('aiRows.length'), 2);
  assert.equal(f.call('enqueuing'), false);
  assert.equal(Object.keys(f.data).some(key => key.startsWith('job:')), false);
});
test('an incompatible native host cannot receive classification requests', async () => {
  const f = fixture({legacyHealth: true});
  await f.call('generateAI()');
  assert.equal(f.requests.length, 0);
  assert.equal(f.call('aiRows.length'), 0);
  assert.match(f.field('aiStatus').textContent, /版本不匹配/);
});
test('reopening provides an installation command with this extension ID without requiring pairing', async () => {
  const f = fixture();
  await f.call('openAI()');
  assert.equal(f.field('aiInstallCommand').textContent, 'python3 -B install_native_host.py --extension-id ' + 'a'.repeat(32));
  assert.equal(f.ports.length, 0);
});
test('a missing host explains the one-time installation without sending titles', async () => {
  const f = fixture({missingHost: true});
  await f.call('generateAI()');
  assert.equal(f.requests.length, 0);
  assert.match(f.field('aiStatus').textContent, /安装/);
  assert.ok(f.ports.every(port => port.closed));
});
