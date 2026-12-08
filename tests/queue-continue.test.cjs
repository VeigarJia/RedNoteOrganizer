const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

async function runFixture({code = 'NOTE_NOT_FOUND', message = '收藏列表中未找到此笔记，可能已失效或已取消收藏；没有修改它', phase = 'openNote', resultFailure = false, recoveryJournal = false, pauseAfterMissing = false} = {}) {
  const data = Object.fromEntries(['first', 'second'].map((id, index) => [`job:${id}`, {
    id, account: 'account', status: 'pending', createdAt: index,
    note: {id, title: id}, board: {id: 'target', name: '目标'}
  }]));
  const opened = [], executed = [], status = {};
  const context = vm.createContext({Date, setTimeout: callback => callback(), document: {getElementById: () => status},
    chrome: {storage: {local: {
      get: async keys => keys === null ? {...data} : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[key]])),
      set: async values => {
        Object.assign(data, values);
        if (pauseAfterMissing && values['job:first']?.status === 'failed') data.control = {pause: true};
      }
    }}, tabs: {sendMessage: async (tab, request) => {
      if (request.type === 'openNote') opened.push(request.note.id);
      else executed.push(request.jobId);
      const id = request.note?.id || request.jobId;
      if (id === 'first' && request.type === phase) {
        if (recoveryJournal) data.journal = {id: 'first'};
        if (resultFailure) {
          data['job:first'].status = 'failed';
          return {ok: true, result: {status: 'failed', message}};
        }
        return {ok: false, ...(code == null ? {} : {code}), error: message};
      }
      if (request.type === 'runJob') data[`job:${id}`].status = 'success';
      return {ok: true, result: {status: 'success'}};
    }}}
  });
  vm.runInContext(fs.readFileSync(require.resolve('../panel.js'), 'utf8').split('function action(')[0], context);
  vm.runInContext("account = 'account'; tabId = 1; profileUrl = 'https://www.xiaohongshu.com/user/profile/account'; inventory = {complete: true, boards: []}; refresh = async () => {}; renderJobs = () => {}; goto = async () => {};", context);
  let error;
  try { await vm.runInContext('run()', context); } catch (e) { error = e; }
  return {data, opened, executed, error};
}

test('missing note is recorded failed and the following task executes', async () => {
  const f = await runFixture();
  assert.equal(f.error, undefined);
  assert.equal(f.data['job:first'].status, 'failed');
  assert.equal(f.data['job:first'].errorCode, 'NOTE_NOT_FOUND');
  assert.match(f.data['job:first'].message, /未找到此笔记/);
  assert.equal(f.data['job:second'].status, 'success');
  assert.deepEqual(f.executed, ['second']);
});
test('an older content script message without an error code also continues', async () => {
  const f = await runFixture({code: null});
  assert.equal(f.error, undefined);
  assert.equal(f.data['job:second'].status, 'success');
});
test('functional lookup errors stop the remaining queue', async () => {
  const f = await runFixture({code: 'TIMEOUT', message: '等待超时：打开所选笔记'});
  assert.match(f.error.message, /等待超时/);
  assert.equal(f.data['job:first'].status, 'failed');
  assert.equal(f.data['job:second'].status, 'pending');
  assert.deepEqual(f.opened, ['first']);
});
test('even a not-found error after opening the note must stop', async () => {
  const f = await runFixture({phase: 'runJob'});
  assert.ok(f.error);
  assert.equal(f.data['job:second'].status, 'pending');
});
test('a failed transaction result stops remaining tasks', async () => {
  const f = await runFixture({phase: 'runJob', resultFailure: true, message: '恢复已收藏状态超时'});
  assert.equal(f.error, undefined);
  assert.equal(f.data['job:second'].status, 'pending');
  assert.deepEqual(f.executed, ['first']);
});
test('a recovery journal prevents continuation even when lookup reports not found', async () => {
  const f = await runFixture({recoveryJournal: true});
  assert.ok(f.error);
  assert.equal(f.data['job:second'].status, 'pending');
  assert.ok(f.data.journal);
});
test('a pause request is honored after recording a missing note', async () => {
  const f = await runFixture({pauseAfterMissing: true});
  assert.equal(f.error, undefined);
  assert.equal(f.data['job:first'].status, 'failed');
  assert.equal(f.data['job:second'].status, 'pending');
});
