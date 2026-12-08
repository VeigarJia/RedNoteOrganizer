const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}
function fixture() {
  const started = deferred(), releaseFirst = deferred(), releaseRead = deferred(), draining = deferred();
  let holdNextRead = false, failWrites = false, resumeDrain;
  const firstId = 'account:first:a', secondId = 'account:second:b';
  const first = {id: firstId, account: 'account', status: 'pending', createdAt: Date.now() + 1000,
    note: {id: 'first', title: 'first'}, board: {id: 'a', name: '原目标'}};
  const inventory = {complete: true, boards: [
    {id: 'a', name: '原目标', complete: true, noteIds: []}, {id: 'b', name: '新目标', complete: true, noteIds: []}
  ]};
  const data = {[`job:${firstId}`]: first, 'boards:account': inventory};
  const fields = {board: {value: 'b'}, status: {}}, executed = [];
  const context = vm.createContext({Date,
    setTimeout: (callback, ms) => {
      if (ms === 100) { resumeDrain = callback; draining.resolve(); }
      else queueMicrotask(callback);
    },
    document: {getElementById: id => fields[id] || {}},
    chrome: {storage: {local: {
      get: async keys => {
        if (keys === null && holdNextRead) { holdNextRead = false; await releaseRead.promise; }
        return keys === null ? {...data} : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[key]]));
      },
      set: async values => {
        if (failWrites) throw Error('storage write failed');
        Object.assign(data, values);
      }
    }}, tabs: {sendMessage: async (tab, request) => {
      if (request.type === 'openNote') return {ok: true, result: {}};
      const job = data[`job:${request.jobId}`];
      executed.push({id: job.id, board: job.board.id});
      if (job.id === firstId) {
        data[`job:${firstId}`] = {...job, status: 'running'};
        data.journal = {...job, stage: 'restore-save'};
        started.resolve();
        await releaseFirst.promise;
      }
      data[`job:${job.id}`] = {...job, status: 'success'};
      delete data.journal;
      return {ok: true, result: {status: 'success'}};
    }}}
  });
  vm.runInContext(fs.readFileSync(require.resolve('../panel.js'), 'utf8').split('function action(')[0], context);
  context.fixture = {inventory};
  vm.runInContext(`account = 'account'; tabId = 1; profileUrl = 'https://www.xiaohongshu.com/user/profile/account';
    inventory = fixture.inventory; catalog = {records: [{id: 'first', title: 'first'}, {id: 'second', title: 'second'}]};
    selected.add('second'); refresh = async () => {}; renderJobs = () => {}; goto = async () => {};`, context);
  return {data, fields, executed, firstId, secondId, started: started.promise, draining: draining.promise,
    releaseFirst: releaseFirst.resolve, releaseRead: releaseRead.resolve, resumeDrain: () => resumeDrain(),
    holdRead: () => { holdNextRead = true; }, failWrites: () => { failWrites = true; },
    call: code => vm.runInContext(code, context)};
}

test('adding during a live transaction appends and runs the new job without changing the current target', async () => {
  const f = fixture();
  const running = f.call('run()');
  await f.started;
  await f.call('enqueue()');
  assert.equal(f.data[`job:${f.firstId}`].status, 'running');
  assert.equal(f.data[`job:${f.firstId}`].board.id, 'a');
  assert.equal(f.data[`job:${f.secondId}`].status, 'pending');
  assert.ok(f.data[`job:${f.secondId}`].createdAt > f.data[`job:${f.firstId}`].createdAt);
  assert.equal(f.data['selection:account'].length, 0);
  f.releaseFirst();
  await running;
  assert.deepEqual(f.executed, [{id: f.firstId, board: 'a'}, {id: f.secondId, board: 'b'}]);
  assert.equal(f.data[`job:${f.secondId}`].status, 'success');
});
test('queue drain waits for an enqueue already in progress', async () => {
  const f = fixture();
  let ended = false;
  const running = f.call('run()').then(() => { ended = true; });
  await f.started;
  f.holdRead();
  const adding = f.call('enqueue()');
  f.releaseFirst();
  await f.draining;
  assert.equal(ended, false);
  f.releaseRead();
  await adding;
  f.resumeDrain();
  await running;
  assert.equal(f.data[`job:${f.secondId}`].status, 'success');
});
test('fresh storage prevents a stale UI from overwriting a running job', async () => {
  const f = fixture();
  f.fields.board.value = 'a';
  f.data[`job:${f.firstId}`].status = 'running';
  f.call("active = true; activity = 'run'; allJobs = []; selected = new Set(['first']);");
  await f.call('enqueue()');
  assert.equal(f.data[`job:${f.firstId}`].status, 'running');
  assert.equal(Object.keys(f.data).filter(key => key.startsWith('job:')).length, 1);
});
test('the chosen target is captured when enqueue starts', async () => {
  const f = fixture();
  f.holdRead();
  const adding = f.call('enqueue()');
  f.fields.board.value = 'a';
  f.releaseRead();
  await adding;
  assert.equal(f.data[`job:${f.secondId}`].board.id, 'b');
});
test('scan, recovery and unresolved recovery journals still block enqueue', async () => {
  for (const mode of ['scan', 'recover', 'run']) {
    const f = fixture();
    f.call(`active = true; activity = '${mode}';`);
    if (mode === 'run') f.data.journal = {account: 'account', id: f.firstId, stage: 'recovery-required'};
    await assert.rejects(f.call('enqueue()'), /扫描或恢复|待恢复/);
    assert.equal(f.data[`job:${f.secondId}`], undefined);
  }
});
test('failed enqueue preserves selection and releases the enqueue flag', async () => {
  const f = fixture();
  f.failWrites();
  await assert.rejects(f.call('enqueue()'), /storage write failed/);
  assert.equal(f.call("selected.has('second')"), true);
  assert.equal(f.call('enqueuing'), false);
  assert.equal(f.data[`job:${f.secondId}`], undefined);
});
test('cancellation can be queued without choosing a destination board', async () => {
  const f = fixture();
  f.fields.board.value = '';
  await f.call("enqueue('uncollect')");
  const job = f.data['job:account:second:uncollect'];
  assert.equal(job.action, 'uncollect');
  assert.equal(job.status, 'pending');
  assert.equal(job.board, undefined);
  assert.equal(f.data['selection:account'].length, 0);
});
test('opposing cancellation and organization tasks for the same note are rejected', async () => {
  const f = fixture();
  f.call("selected = new Set(['first']);");
  await assert.rejects(f.call("enqueue('uncollect')"), /已有归类待办/);
  assert.equal(f.call("selected.has('first')"), true);
  f.data[`job:${f.firstId}`].action = 'uncollect';
  delete f.data[`job:${f.firstId}`].board;
  await assert.rejects(f.call('enqueue()'), /已有取消收藏待办/);
});
