const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../core.js');
const source = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const account = 'a'.repeat(24);

async function scanFixture({count = 1077, expected = 1437, footer = '没有更多了', loading = false, hidden = false, inNote = false, delayed = false, tall = false, errorMessage = '', boardPage = false} = {}) {
  let listener, tick = 0;
  const storage = {};
  const root = {scrollTop: 0, clientHeight: 800, scrollHeight: tall ? 3200 : 800,
    scrollTo({top}) { this.scrollTop = Math.min(top, this.scrollHeight - this.clientHeight); }};
  const el = value => ({innerText: value, isConnected: true, getClientRects: () => [{}], closest: () => null});
  const marker = {...el(footer), getClientRects: () => hidden ? [] : [{}], closest: () => inNote ? {} : null};
  const me = {...el('我'), href: `https://www.xiaohongshu.com/user/profile/${account}`, getAttribute: () => `/user/profile/${account}`};
  const cards = Array.from({length: count}, (_, i) => ({parentElement: null,
    querySelectorAll: () => [{href: `https://www.xiaohongshu.com/explore/${i.toString(16).padStart(24, '0')}`}],
    querySelector: () => el(`note ${i}`)}));
  const visibleCards = () => delayed && tick < 4 ? cards.slice(0, 1) : tall && root.scrollTop < 2400 ? cards.slice(0, 1) : cards;
  const context = vm.createContext({URL, RNO: C, RNOTransaction: {}, crypto: {randomUUID: () => 'token'},
    location: {origin: 'https://www.xiaohongshu.com', href: boardPage ? 'https://www.xiaohongshu.com/board/' + 'b'.repeat(24) : `https://www.xiaohongshu.com/user/profile/${account}?tab=fav&subTab=note`, search: boardPage ? '' : '?tab=fav&subTab=note'},
    document: {body: {innerText: `笔记 · ${expected}`}, scrollingElement: root,
      querySelector: () => visibleCards()[0],
      querySelectorAll: selector => selector === 'a[href]' ? [me] : selector === 'section.note-item, .note-item' ? visibleCards() : selector === '.note-item a[href],section a[href],article a[href]' ? visibleCards().flatMap(card => card.querySelectorAll().map(link => ({...el('note'), ...link, getBoundingClientRect: () => ({top: 300})}))) : selector === 'div,span,p' ? [marker, el(errorMessage), ...(loading ? [el('加载中…')] : [])] : []},
    getComputedStyle: () => ({visibility: 'visible'}),
    setTimeout: callback => { tick++; callback(); }, setInterval: () => 1, clearInterval() {},
    chrome: {storage: {local: {get: async key => ({[key]: storage[key]}), set: async values => Object.assign(storage, values)}},
      runtime: {onMessage: {addListener: fn => { listener = fn; }}, sendMessage: async () => ({ok: true})}}});
  vm.runInContext(source('content.js'), context);
  const response = await new Promise(resolve => listener({channel: 'RNO', type: 'scan', account, kind: 'notes', ...(boardPage ? {boardId: 'b'.repeat(24)} : {})}, {}, resolve));
  assert.equal(response.ok, true, response.error);
  return {...response.result, ticks: tick, positions: storage[`positions:${account}`]};
}

test('collection scans persist card positions, while album scans do not replace them', async () => {
  const collection = await scanFixture({count: 3, expected: 3});
  assert.equal(Object.keys(collection.positions.notes).length, 3);
  assert.equal(collection.positions.notes['0'.repeat(24)], 100);
  assert.equal((await scanFixture({count: 3, expected: 3, boardPage: true})).positions, undefined);
});

test('visible end accepts 1077 available notes against a header total of 1437', async () => {
  const result = await scanFixture();
  assert.equal(result.complete, true);
  assert.equal(result.finishReason, 'end');
  assert.equal(result.records.length, 1077);
  assert.equal(result.expected, 1437);
});
test('THE END footer is recognized after traversing the list', async () => {
  const result = await scanFixture({footer: '- THE END -', tall: true});
  assert.equal(result.complete, true);
  assert.equal(result.records.length, 1077);
});
test('without a real footer completion uses stable visible content, not an end marker', async () => {
  for (const options of [{footer: ''}, {hidden: true}, {inNote: true}]) {
    const result = await scanFixture(options);
    assert.equal(result.complete, true);
    assert.equal(result.finishReason, 'available');
    assert.equal(result.ticks, 5);
  }
});
test('12 visible notes against 16 advertised finish without a footer', async () => {
  const result = await scanFixture({count: 12, expected: 16, footer: '', tall: true, boardPage: true});
  assert.equal(result.complete, true);
  assert.equal(result.finishReason, 'available');
  assert.equal(result.records.length, 12);
  assert.equal(result.expected, 16);
});
test('a blank list is not accepted just because loading stopped', async () => {
  const result = await scanFixture({count: 0, expected: 16, footer: ''});
  assert.equal(result.complete, false);
  assert.equal(result.finishReason, 'stalled');
});
test('network errors cannot be mistaken for missing notes', async () => {
  await assert.rejects(scanFixture({count: 12, expected: 16, footer: '', errorMessage: '加载失败，请重试'}), /页面提示加载或网络错误/);
});
test('a loading indicator blocks end-of-list completion', async () => {
  assert.equal((await scanFixture({loading: true})).complete, false);
});
test('new notes arriving within five seconds are included', async () => {
  const result = await scanFixture({delayed: true, footer: '', expected: 1077});
  assert.equal(result.complete, true);
  assert.equal(result.finishReason, 'count');
});
test('an empty available list can finish despite a nonzero stale total', async () => {
  const result = await scanFixture({count: 0, expected: 50});
  assert.equal(result.complete, true);
  assert.equal(result.finishReason, 'end');
});

async function panelFixture({notesComplete = false, boardComplete = true, boardsOnly = false, pauseNotes = false} = {}) {
  const board = {id: 'b'.repeat(24), name: '原专辑', url: 'https://www.xiaohongshu.com/board/' + 'b'.repeat(24), complete: false, noteIds: []};
  const storage = {
    [`plan:${account}`]: {notesDone: true, boardListDone: true, boards: [board], completedBoardIds: [], status: 'paused'},
    [`boards:${account}`]: {boards: [board], complete: false}
  };
  const scans = [];
  const context = vm.createContext({document: {getElementById: () => ({})}, setTimeout,
    chrome: {storage: {local: {get: async key => ({[key]: storage[key]}), set: async values => Object.assign(storage, values)}}}});
  vm.runInContext(source('panel.js').split('function action(')[0], context);
  context.fixture = {account, boardsOnly, inventory: storage[`boards:${account}`]};
  context.scanRPC = async (type, extra) => {
    scans.push(extra);
    return extra.boardId ? {records: [{id: 'note'}], expected: 1, complete: boardComplete, paused: false}
      : {records: [{id: 'note'}], expected: 1437, complete: notesComplete, paused: pauseNotes};
  };
  vm.runInContext(`account = fixture.account; profileUrl = 'https://www.xiaohongshu.com/user/profile/' + account;
    catalog = {records: [], complete: false}; inventory = fixture.inventory;
    renderJobs = () => {}; refresh = async () => {}; goto = async () => {}; rpc = scanRPC;`, context);
  let error;
  try { await vm.runInContext('scanAll({boardsOnly: fixture.boardsOnly})', context); } catch (e) { error = e; }
  return {storage, scans, error, context};
}
test('partial catalog stays partial while board membership can complete', async () => {
  const result = await panelFixture();
  assert.equal(result.error, undefined);
  assert.equal(result.scans.length, 2);
  assert.equal(result.storage[`catalog:${account}`].complete, false);
  assert.equal(result.storage[`plan:${account}`].notesDone, false);
  assert.equal(result.storage[`plan:${account}`].status, 'partial');
  assert.equal(result.storage[`boards:${account}`].complete, true);
  assert.deepEqual(result.storage[`boards:${account}`].boards[0].noteIds, ['note']);
});
test('end-confirmed results allow the scan plan to finish', async () => {
  const result = await panelFixture({notesComplete: true});
  assert.equal(result.error, undefined);
  assert.equal(result.scans.length, 2);
  assert.equal(result.storage[`plan:${account}`].status, 'complete');
});
test('board-only scan skips the incomplete collection and checks membership', async () => {
  const result = await panelFixture({boardsOnly: true});
  assert.equal(result.error, undefined);
  assert.equal(result.scans.length, 1);
  assert.ok(result.scans[0].boardId);
  assert.equal(result.storage[`catalog:${account}`], undefined);
  assert.equal(result.storage[`boards:${account}`].complete, true);
  assert.equal(result.storage[`plan:${account}`].notesDone, false);
});
test('incomplete boards still block enqueue and execution with an actionable message', async () => {
  const result = await panelFixture({boardComplete: false});
  assert.match(result.error.message, /原专辑.*尚未确认完整/);
  assert.equal(result.storage[`boards:${account}`].complete, false);
  assert.equal(result.storage[`plan:${account}`].completedBoardIds.length, 0);
  for (const action of ['enqueue()', 'run()']) {
    await assert.rejects(vm.runInContext(action, result.context), /原专辑.*仅核对专辑归属/);
  }
});
test('pausing the collection does not start board scanning', async () => {
  const result = await panelFixture({pauseNotes: true});
  assert.equal(result.error, undefined);
  assert.equal(result.scans.length, 1);
  assert.equal(result.storage[`boards:${account}`].complete, false);
  assert.equal(result.storage[`plan:${account}`].status, 'paused');
});
