const {test} = require('node:test');
const assert = require('node:assert/strict');
const T = require('../transaction.js');

function fixture({originals = ['old'], failTarget = false, failOriginal = false} = {}) {
  const job = {id: 'job', note: {id: 'note'}, board: {id: 'target', name: '目标'},
    originalBoards: originals, originalBoardDetails: originals.map(id => ({id, name: id}))};
  let saved = true, journal = null, result, invalidated = false, committed = false;
  const memberships = new Set(originals), changes = [], snapshots = [];
  const adapter = {
    saved: async () => saved,
    setSaved: async desired => {
      assert.ok(journal, 'persist a recovery snapshot before toggling');
      changes.push(desired); saved = desired;
      if (!desired) memberships.clear();
    },
    addToBoard: async board => {
      if (board.id === 'target' && failTarget || board.id !== 'target' && failOriginal) throw Error('加入失败：' + board.id);
      memberships.add(board.id);
    }
  };
  const store = {
    job: async value => { result = value; },
    journal: async value => { journal = value; if (value) snapshots.push(structuredClone(value)); },
    invalidate: async () => { invalidated = true; },
    membership: async () => { committed = true; }
  };
  return {job, adapter, store, memberships, changes, snapshots,
    state: () => ({saved, journal, result, invalidated, committed})};
}

test('only membership in the target causes a skip, even if other memberships exist', async () => {
  const f = fixture({originals: ['old', 'target']});
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'skipped');
  assert.deepEqual([...f.memberships], ['old', 'target']);
  assert.deepEqual(f.changes, []);
});
test('other memberships are moved into the target and journaled before changing', async () => {
  const f = fixture({originals: ['old', 'another']});
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'success');
  assert.deepEqual([...f.memberships], ['target']);
  assert.deepEqual(f.changes, [false, true]);
  assert.deepEqual(f.snapshots[0].originalBoardDetails, f.job.originalBoardDetails);
  assert.equal(f.state().committed, true);
  assert.equal(f.state().journal, null);
});
test('failed moves restore all original memberships and invalidate the scan', async () => {
  const f = fixture({originals: ['old', 'another'], failTarget: true});
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'failed');
  assert.match(result.message, /已恢复收藏及原专辑归属/);
  assert.deepEqual([...f.memberships], ['old', 'another']);
  assert.equal(f.state().saved, true);
  assert.equal(f.state().invalidated, true);
  assert.equal(f.state().journal, null);
});
test('membership restoration failure retains recovery journal even if the note is saved', async () => {
  const f = fixture({failTarget: true, failOriginal: true});
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'recovery');
  assert.match(result.message, /原专辑归属尚未确认/);
  assert.equal(f.state().saved, true);
  assert.equal(f.state().journal.stage, 'recovery-required');
  assert.deepEqual(f.state().journal.originalBoards, ['old']);
});
test('moving is blocked without the original names needed for rollback', async () => {
  const f = fixture();
  delete f.job.originalBoardDetails;
  const result = await T.execute(f.job, f.adapter, f.store);
  assert.equal(result.status, 'failed');
  assert.match(result.message, /原专辑详情缺失/);
  assert.deepEqual(f.changes, []);
});
test('manual recovery reconstructs the original snapshot after an interruption', async () => {
  const f = fixture({originals: ['old', 'another']});
  await f.store.journal({...f.job, stage: 'add-board'});
  f.memberships.clear(); f.memberships.add('target');
  await T.restore(f.job, f.adapter);
  assert.deepEqual([...f.memberships], ['old', 'another']);
  assert.equal(f.state().saved, true);
});
