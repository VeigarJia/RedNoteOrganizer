const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const C = require('../core.js');

function fixture() {
  const fields = {query: {value: ''}, matchMode: {value: 'any'}, board: {value: 'a'}};
  const storage = {};
  const context = vm.createContext({RNO: C, document: {getElementById: id => fields[id]},
    chrome: {storage: {local: {set: async values => Object.assign(storage, values)}}}});
  vm.runInContext(fs.readFileSync(require.resolve('../panel.js'), 'utf8').split('function action(')[0], context);
  vm.runInContext(`account = 'account';
    catalog = {records: [{id: 'a', title: '英语 已归类'}, {id: 'b', title: '旅行 已归类'}, {id: 'c', title: '英语 未归类'}, {id: 'd', title: '旅行 未归类'}]};
    inventory = {complete: true, boards: [{id: 'a', name: '英语', complete: true, noteIds: ['a']}, {id: 'b', name: '旅行', complete: true, noteIds: ['a', 'b']}]};
    renderNotes = () => {};`, context);
  return {fields, storage, call: code => vm.runInContext(code, context), ids: () => JSON.parse(vm.runInContext('JSON.stringify(filtered().map(note => note.id))', context))};
}

test('unassigned filter excludes membership in any board, including overlapping memberships', async () => {
  const f = fixture();
  assert.deepEqual(f.ids(), ['a', 'b', 'c', 'd']);
  await f.call('toggleUnassignedFilter()');
  assert.deepEqual(f.ids(), ['c', 'd']);
});
test('unassigned and keyword filters combine', async () => {
  const f = fixture();
  f.fields.query.value = '英语';
  await f.call('toggleUnassignedFilter()');
  assert.deepEqual(f.ids(), ['c']);
});
test('changing the membership filter clears and persists selection', async () => {
  const f = fixture();
  f.call("selected.add('a');");
  await f.call('toggleUnassignedFilter()');
  assert.equal(f.call('selected.size'), 0);
  assert.equal(f.storage['selection:account'].length, 0);
  assert.equal(f.storage['settings:account'].unassignedOnly, true);
  await f.call('toggleUnassignedFilter()');
  assert.deepEqual(f.ids(), ['a', 'b', 'c', 'd']);
  assert.equal(f.storage['settings:account'].unassignedOnly, false);
});
test('incomplete inventory cannot classify notes as unassigned', async () => {
  const f = fixture();
  f.call('inventory.complete = false');
  await assert.rejects(f.call('toggleUnassignedFilter()'), /仅核对专辑归属/);
  f.call('unassignedOnly = true');
  assert.deepEqual(f.ids(), []);
});
test('a single incomplete board also blocks classification', async () => {
  const f = fixture();
  f.call('inventory.boards[1].complete = false');
  await assert.rejects(f.call('toggleUnassignedFilter()'), /旅行/);
});
test('queued destinations are plans and do not count as actual membership', async () => {
  const f = fixture();
  f.call(`allJobs = [
    {note: {id: 'c'}, status: 'pending', board: {id: 'a', name: '英语'}},
    {note: {id: 'c'}, status: 'failed', board: {id: 'b', name: '旅行'}}
  ];`);
  assert.equal(f.call("plannedBoards({id: 'c'}).map(board => board.name).join('、')"), '英语');
  assert.equal(f.call("originalBoards({id: 'c'}).length"), 0);
  await f.call('toggleUnassignedFilter()');
  assert.deepEqual(f.ids(), ['c', 'd']);
});
test('successful assignment replaces the plan with actual membership', async () => {
  const f = fixture();
  f.call("allJobs = [{note: {id: 'c'}, status: 'running', board: {id: 'a', name: '英语'}}];");
  assert.equal(f.call("plannedBoards({id: 'c'}).length"), 1);
  f.call("inventory.boards[0].noteIds.push('c'); allJobs[0].status = 'success';");
  assert.equal(f.call("plannedBoards({id: 'c'}).length"), 0);
  assert.equal(f.call("originalBoards({id: 'c'}).map(board => board.name).join('、')"), '英语');
  await f.call('toggleUnassignedFilter()');
  assert.deepEqual(f.ids(), ['d']);
});
test('cancellation tasks are not shown as planned membership in a board', () => {
  const f = fixture();
  f.call("allJobs = [{note: {id: 'c'}, action: 'uncollect', status: 'pending'}];");
  assert.equal(f.call("plannedBoards({id: 'c'}).length"), 0);
});
test('queued filter excludes all unfinished job states while keeping finished history visible', async () => {
  const f = fixture();
  f.call(`catalog.records = ['pending','running','failed','recovery','success','skipped','new'].map(id=>({id,title:id}));
    allJobs = ['pending','running','failed','recovery','success','skipped'].map(status=>({status,action:'uncollect',note:{id:status}}));`);
  await f.call('toggleQueuedFilter()');
  assert.deepEqual(f.ids(), ['success', 'skipped', 'new']);
});
test('queued filter combines with unassigned and keyword filters and saves the choice', async () => {
  const f = fixture();
  f.call("allJobs = [{status:'pending',action:'uncollect',note:{id:'c'}}]; selected.add('a');");
  await f.call('toggleUnassignedFilter()');
  await f.call('toggleQueuedFilter()');
  f.fields.query.value = '英语';
  assert.deepEqual(f.ids(), []);
  f.fields.query.value = '旅行';
  assert.deepEqual(f.ids(), ['d']);
  assert.equal(f.call('selected.size'), 0);
  assert.equal(f.storage['selection:account'].length, 0);
  assert.equal(f.storage['settings:account'].excludeQueued, true);
  await f.call('toggleQueuedFilter()');
  assert.equal(f.storage['settings:account'].excludeQueued, false);
});
test('new queue entries disappear from filtered results and deleted entries reappear', async () => {
  const f = fixture();
  await f.call('toggleQueuedFilter()');
  f.call("allJobs = [{status:'pending',note:{id:'c'}}];");
  assert.deepEqual(f.ids(), ['a', 'b', 'd']);
  f.call('allJobs = []');
  assert.deepEqual(f.ids(), ['a', 'b', 'c', 'd']);
});
