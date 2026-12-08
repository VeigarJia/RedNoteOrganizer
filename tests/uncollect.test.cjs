const {test} = require('node:test');
const assert = require('node:assert/strict');
const T = require('../transaction.js');

function fixture({failClick = false, ambiguous = false, failCache = false} = {}) {
  const job = {id: 'cancel', action: 'uncollect', note: {id: 'note'}, originalBoards: ['old'], originalBoardDetails: [{id: 'old', name: '原专辑'}]};
  let saved = true, unknown = false, journal = null, synced = false, invalidated = false;
  const memberships = new Set(['old']), clicks = [], states = [];
  const adapter = {
    saved: async () => unknown ? null : saved,
    setSaved: async desired => {
      if (unknown) throw Error('无法确认收藏状态');
      if (saved === desired) return;
      assert.ok(journal, 'save recovery intent before mutation');
      clicks.push(desired);
      if (failClick) { failClick = false; throw Error('点击失败'); }
      saved = desired;
      if (!desired) { memberships.clear(); if (ambiguous) unknown = true; }
    },
    addToBoard: async board => memberships.add(board.id)
  };
  const store = {
    journal: async value => { journal = value ? structuredClone(value) : null; },
    job: async value => states.push(value),
    invalidate: async () => { invalidated = true; },
    uncollect: async () => {
      assert.equal(saved, false);
      assert.equal(journal.stage, 'uncollect-confirmed');
      if (failCache) throw Error('缓存写入失败');
      synced = true;
    }
  };
  return {job, adapter, store, clicks, memberships, states, state: () => ({saved, journal, synced, invalidated})};
}

test('explicit cancellation uncollects once and never resaves or adds a target board', async () => {
  const f = fixture();
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'success');
  assert.match(result.message, /已确认取消收藏/);
  assert.deepEqual(f.clicks, [false]);
  assert.equal(f.state().saved, false);
  assert.equal(f.memberships.size, 0);
  assert.equal(f.state().synced, true);
  assert.equal(f.state().journal, null);
});
test('failure before cancellation is confirmed restores the original collection state', async () => {
  const f = fixture({failClick: true});
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'failed');
  assert.equal(f.state().saved, true);
  assert.deepEqual([...f.memberships], ['old']);
  assert.equal(f.state().synced, false);
  assert.equal(f.state().journal, null);
});
test('unconfirmed cancellation retains a recovery record and does not remove local notes', async () => {
  const f = fixture({ambiguous: true});
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'recovery');
  assert.equal(f.state().synced, false);
  assert.equal(f.state().journal.stage, 'recovery-required');
});
test('local sync failure preserves the confirmed cancellation instead of resaving', async () => {
  const f = fixture({failCache: true});
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'recovery');
  assert.equal(f.state().saved, false);
  assert.deepEqual(f.clicks, [false]);
  assert.equal(f.state().journal.stage, 'uncollect-confirmed');
  await T.restore(f.state().journal, f.adapter);
  assert.equal(f.state().saved, false);
  assert.deepEqual(f.clicks, [false]);
});
test('cancellation also requires an original membership snapshot before acting', async () => {
  const f = fixture();
  delete f.job.originalBoardDetails;
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'failed');
  assert.deepEqual(f.clicks, []);
  assert.equal(f.state().saved, true);
});
