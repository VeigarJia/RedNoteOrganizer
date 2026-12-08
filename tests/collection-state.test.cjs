const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const C = require('../core.js');
const T = require('../transaction.js');

async function openJobFixture(iconAt, count = 1) {
  const account = 'a'.repeat(24), noteId = 'b'.repeat(24);
  let ticks = 0, listener, executions = 0, clicks = 0;
  const epoch = Date.now();
  class Clock extends Date { static now() { return epoch + ticks * 160; } }
  const data = {
    'job:test': {id: 'test', account, status: 'pending', note: {id: noteId}, board: {id: 'c'.repeat(24)}},
    [`boards:${account}`]: {complete: true, boards: [], updatedAt: epoch}
  };
  const me = {innerText: '我', href: `https://www.xiaohongshu.com/user/profile/${account}`, getAttribute() { return this.href; }};
  const control = {isConnected: true, getClientRects: () => [{}], className: 'reds-icon collect-icon',
    getAttribute: () => null, click: () => { clicks++; },
    querySelector: () => ({getAttribute: () => `/universal/web-static/svg-sprite.svg#${iconAt(ticks)}`})};
  const context = vm.createContext({Date: Clock, URL, RNO: C,
    RNOTransaction: {execute: async (job, api) => {
      executions++;
      assert.equal(await api.saved(), true);
      return {status: 'ready'};
    }},
    location: {href: `https://www.xiaohongshu.com/explore/${noteId}`, origin: 'https://www.xiaohongshu.com'},
    document: {body: {innerText: ''}, querySelectorAll: selector => selector === 'a[href]' ? [me] : selector === '.collect-icon' ? Array(count).fill(control) : []},
    getComputedStyle: () => ({visibility: 'visible'}),
    crypto: {randomUUID: () => 'lease'},
    setTimeout: callback => { ticks++; callback(); }, setInterval: () => 1, clearInterval() {},
    chrome: {storage: {local: {
      get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[key]])),
      set: async values => Object.assign(data, values)
    }}, runtime: {onMessage: {addListener: callback => { listener = callback; }}, sendMessage: async () => ({ok: true})}}
  });
  vm.runInContext(fs.readFileSync(require.resolve('../content.js'), 'utf8'), context);
  const response = await new Promise(resolve => listener({channel: 'RNO', type: 'runJob', account, jobId: 'test'}, {}, resolve));
  return {response, ticks, executions, clicks, data};
}

test('default uncollected icon during loading does not fail the task immediately', async () => {
  const result = await openJobFixture(tick => tick < 7 ? 'collect' : 'collected');
  assert.equal(result.response.ok, true, result.response.error);
  assert.equal(result.executions, 1);
  assert.ok(result.ticks >= 9);
  assert.equal(result.clicks, 0);
});
test('a brief collected flash must settle before the transaction begins', async () => {
  const result = await openJobFixture(tick => tick === 1 || tick === 2 ? 'collect' : 'collected');
  assert.equal(result.response.ok, true);
  assert.ok(result.ticks >= 5);
});
test('persistent uncollected state times out without changing the save', async () => {
  const result = await openJobFixture(() => 'collect');
  assert.equal(result.response.ok, false);
  assert.match(result.response.error, /页面持续显示未收藏/);
  assert.equal(result.executions, 0);
  assert.equal(result.clicks, 0);
  assert.equal(result.data['job:test'].status, 'pending');
});
test('unknown and ambiguous controls remain blocked with specific diagnostics', async () => {
  for (const count of [1, 2]) {
    const result = await openJobFixture(() => 'unknown', count);
    assert.equal(result.response.ok, false);
    assert.match(result.response.error, count === 1 ? /无法识别收藏图标/ : /可见收藏按钮 2 个/);
    assert.equal(result.executions, 0);
    assert.equal(result.clicks, 0);
  }
});
test('the transaction rechecks state and never toggles an unsaved or unknown note', async () => {
  for (const state of [false, null]) {
    let clicks = 0;
    const result = await T.execute({originalBoards: [], board: {id: 'target'}}, {
      saved: async () => state, setSaved: async () => { clicks++; }
    }, {job: async () => {}});
    assert.equal(result.status, 'failed');
    assert.match(result.message, state === false ? /页面显示未收藏/ : /无法识别收藏状态/);
    assert.equal(clicks, 0);
  }
});
