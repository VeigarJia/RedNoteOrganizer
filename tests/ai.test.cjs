const {test} = require('node:test');
const assert = require('node:assert/strict');
const AI = require('../ai.js');
const boards = [
  {id: 'english', name: '英语与雅思', complete: true, noteIds: ['first'], url: 'https://www.xiaohongshu.com/board/english'},
  {id: 'other', name: '其他', complete: true, noteIds: [], url: 'https://www.xiaohongshu.com/board/other'}
];
const notes = [{id: 'first', title: '雅思听力'}, {id: 'second', title: '先收藏一下'}];
const result = {items: [
  {noteId: 'second', boardId: 'english', uncertain: true, reason: '标题不足以判断'},
  {noteId: 'first', boardId: 'english', uncertain: false, reason: '雅思相关'}
]};
test('uncertain titles go to the actual other album, preserving input order', () => {
  const rows = AI.validateResults(result, notes, boards);
  assert.deepEqual(rows.map(row => [row.note.id, row.boardId, row.checked]), [['first', 'english', true], ['second', 'other', true]]);
});
test('a missing or ambiguous other album requires user setup', () => {
  assert.throws(() => AI.otherBoard(boards.slice(0, 1)), /其他/);
  assert.throws(() => AI.otherBoard([...boards, {id: 'duplicate', name: '其他'}]), /其他/);
});
test('bad or incomplete model responses cannot become other-album jobs', () => {
  const variants = [null, {items: []}, {items: [result.items[0], result.items[0]]},
    {items: [{...result.items[0], boardId: 'invented'}, result.items[1]]},
    {items: [{...result.items[0], noteId: 'foreign'}, result.items[1]]},
    {items: [{...result.items[0], uncertain: 'false'}, result.items[1]]}];
  for (const variant of variants) assert.throws(() => AI.validateResults(variant, notes, boards), /结果/);
});
test('candidates exclude all queued operations and optionally assigned notes', () => {
  for (const status of ['pending', 'running', 'failed', 'recovery']) {
    const jobs = [{status, action: 'uncollect', note: notes[1]}];
    assert.deepEqual(AI.candidates(notes, jobs, boards, false).map(n => n.id), ['first']);
  }
  assert.deepEqual(AI.candidates(notes, [], boards, true).map(n => n.id), ['second']);
  assert.equal(AI.candidates(notes, [{status: 'success', note: notes[1]}], boards, false).length, 2);
});
function plan(extra = {}) {
  return AI.planJobs({account: 'account', assignments: [{noteId: 'first', boardId: 'other'}, {noteId: 'second', boardId: 'english'}],
    catalog: {records: notes}, inventory: {boards, complete: true}, jobs: [], now: 100, ...extra});
}
test('confirmation builds multiple targets in order without mutating existing jobs', () => {
  const jobs = [{id: 'existing', account: 'account', note: {id: 'third'}, status: 'running', createdAt: 200}];
  const before = JSON.stringify(jobs);
  const {update, skipped} = plan({jobs});
  const created = Object.values(update);
  assert.deepEqual(created.map(job => [job.note.id, job.board.id, job.status, job.createdAt]), [['first', 'other', 'pending', 201], ['second', 'english', 'pending', 202]]);
  assert.equal(skipped, 0);
  assert.equal(JSON.stringify(jobs), before);
});
test('fresh queued state and existing membership are rechecked at confirmation', () => {
  const {update, skipped} = plan({assignments: [{noteId: 'first', boardId: 'english'}, {noteId: 'second', boardId: 'other'}],
    jobs: [{id: 'new-task', account: 'account', note: notes[1], status: 'running', action: 'uncollect'}]});
  assert.equal(Object.keys(update).length, 0);
  assert.equal(skipped, 2);
});
test('stale album coverage, removed notes, unknown targets and duplicates reject the whole plan', () => {
  for (const extra of [{inventory: {boards, complete: false}}, {inventory: {boards: [{...boards[0], complete: false}], complete: true}},
    {catalog: {records: [notes[0]]}}, {assignments: [{noteId: 'first', boardId: 'gone'}]},
    {assignments: [{noteId: 'first', boardId: 'other'}, {noteId: 'first', boardId: 'english'}]}]) {
    assert.throws(() => plan(extra), /变化/);
  }
});
test('other-account jobs cannot suppress the current account task', () => {
  const {update} = plan({jobs: [{id: 'foreign', account: 'other-account', note: notes[0], status: 'running'}]});
  assert.equal(Object.keys(update).length, 2);
});
