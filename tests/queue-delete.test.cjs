const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function fixture(extra = {}) {
  const account = 'account';
  const data = Object.fromEntries(['pending', 'failed', 'success', 'skipped', 'running', 'recovery'].map(status =>
    [`job:${status}`, {id: status, account, status, note: {title: status}}]));
  Object.assign(data, {
    'job:other': {id: 'other', account: 'other-account', status: 'pending'},
    'catalog:account': {records: [{id: 'note'}]}, 'selection:account': ['note'],
    'boards:account': {complete: true, boards: []}, ...extra
  });
  const status = {};
  const context = vm.createContext({Date, document: {getElementById: () => status},
    chrome: {storage: {local: {
      get: async () => data,
      remove: async keys => { for (const key of keys) delete data[key]; }
    }}}
  });
  vm.runInContext(fs.readFileSync(require.resolve('../panel.js'), 'utf8').split('function action(')[0], context);
  vm.runInContext("account = 'account'; refresh = async () => {};", context);
  return {data, status, call: code => vm.runInContext(code, context)};
}

test('clear queue removes only current-account pending and failed jobs', async () => {
  const f = fixture();
  await f.call('clearJobs()');
  assert.equal(f.data['job:pending'], undefined);
  assert.equal(f.data['job:failed'], undefined);
  for (const status of ['success', 'skipped', 'running', 'recovery', 'other']) assert.ok(f.data[`job:${status}`]);
  assert.ok(f.data['catalog:account']);
  assert.ok(f.data['boards:account'].complete);
  assert.deepEqual(f.data['selection:account'], ['note']);
  assert.match(f.status.textContent, /已清除 2 条/);
});
test('individual deletion supports pending, failed and finished records', async () => {
  const f = fixture();
  for (const status of ['pending', 'failed', 'success', 'skipped']) {
    await f.call(`deleteJob('${status}')`);
    assert.equal(f.data[`job:${status}`], undefined);
  }
  assert.ok(f.data['job:other']);
});
test('running, recovery and journal-linked jobs cannot be deleted', async () => {
  const f = fixture({journal: {id: 'failed', account: 'account'}});
  for (const status of ['running', 'recovery', 'failed']) {
    await assert.rejects(f.call(`deleteJob('${status}')`), /不能删除/);
    assert.ok(f.data[`job:${status}`]);
  }
  await f.call('clearJobs()');
  assert.ok(f.data['job:failed']);
  assert.ok(f.data.journal);
  assert.equal(f.data['job:pending'], undefined);
});
test('active work or a lease held by another panel prevents deletion', async () => {
  for (const lease of [false, true]) {
    const f = fixture(lease ? {lease: {expires: Date.now() + 60000}} : {});
    if (!lease) f.call('active = true');
    await assert.rejects(f.call('clearJobs()'), /仍在处理任务/);
    await assert.rejects(f.call("deleteJob('pending')"), /仍在处理任务/);
    assert.ok(f.data['job:pending']);
  }
});
test('deleting an absent job or a different account job is harmless', async () => {
  const f = fixture();
  await f.call("deleteJob('missing')");
  await f.call("deleteJob('other')");
  assert.ok(f.data['job:other']);
  assert.match(f.status.textContent, /已不存在/);
});
test('clear history removes only completed records for the connected account', async () => {
  const f = fixture({
    'job:cancelled': {id: 'cancelled', account: 'account', status: 'success', action: 'uncollect'},
    'job:other-completed': {id: 'other-completed', account: 'other-account', status: 'success'}
  });
  await f.call('clearHistory()');
  for (const id of ['success', 'skipped', 'cancelled']) assert.equal(f.data[`job:${id}`], undefined);
  for (const id of ['pending', 'failed', 'running', 'recovery', 'other-completed']) assert.ok(f.data[`job:${id}`]);
  assert.ok(f.data['catalog:account']);
  assert.ok(f.data['boards:account'].complete);
  assert.match(f.status.textContent, /已清除 3 条历史记录/);
});
test('clear history preserves journal-linked records and is blocked during execution', async () => {
  const f = fixture({journal: {id: 'success', account: 'account'}});
  await f.call('clearHistory()');
  assert.ok(f.data['job:success']);
  assert.ok(f.data.journal);
  assert.equal(f.data['job:skipped'], undefined);
  f.call('active = true');
  await assert.rejects(f.call('clearHistory()'), /仍在处理任务/);
  assert.ok(f.data['job:success']);
});
