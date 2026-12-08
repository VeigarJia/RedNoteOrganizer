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

function panelFixture(options = {}) {
  const board = {id: 'b'.repeat(24), name: '原专辑', url: 'https://www.xiaohongshu.com/board/' + 'b'.repeat(24), complete: true, noteIds: ['note']};
  const storage = {
    [`catalog:${account}`]: {records: [{id: 'note'}], complete: true, updatedAt: 1},
    [`boards:${account}`]: {boards: [board], complete: true}, ...options.storage
  };
  const scans = [], visits = [], fields = {};
  const context = vm.createContext({document: {getElementById: id => fields[id] ||= {}}, setTimeout,
    chrome: {storage: {local: {
      get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, storage[key]])),
      set: async values => Object.assign(storage, values)
    }}}});
  vm.runInContext(source('panel.js').split('function action(')[0], context);
  context.fixture = {account, storage};
  context.scanRPC = async (type, extra) => {
    scans.push({...extra});
    if (extra.kind === 'boards') return {records: options.boards || [board], complete: options.directoryComplete !== false, paused: !!options.pauseDirectory};
    if (extra.boardId) return {records: [{id: 'note'}], expected: 1, complete: options.boardComplete !== false && extra.boardId !== options.pauseBoard, paused: extra.boardId === options.pauseBoard};
    return {records: options.notes || [{id: 'note'}], expected: 1437, complete: options.notesComplete !== false && !options.pauseNotes, paused: !!options.pauseNotes};
  };
  context.visit = async url => visits.push(url);
  vm.runInContext(`account = fixture.account; profileUrl = 'https://www.xiaohongshu.com/user/profile/' + account;
    renderJobs = () => {}; goto = visit; rpc = scanRPC;
    refresh = async () => {
      catalog = fixture.storage['catalog:' + account] || {records: [], complete: false}; inventory = fixture.storage['boards:' + account];
      journal = fixture.storage.journal || null;
    };`, context);
  return {storage, scans, visits, fields, board, options, context,
    call: code => vm.runInContext(code, context),
    async run(kind) {
      try { await vm.runInContext(kind === 'notes' ? 'scanCollection()' : 'scanAlbums()', context); }
      catch (error) { return error; }
    }};
}
test('collection scanning only reads notes and preserves unchanged album verification', async () => {
  const f = panelFixture();
  const before = JSON.stringify(f.storage[`boards:${account}`]);
  assert.equal(await f.run('notes'), undefined);
  assert.deepEqual(f.scans, [{kind: 'notes'}]);
  assert.equal(JSON.stringify(f.storage[`boards:${account}`]), before);
  assert.equal(f.storage[`scanPlan:${account}:notes`].status, 'complete');
  assert.equal(f.storage[`scanPlan:${account}:boards`], undefined);
});
test('album scanning discovers the directory and memberships without touching the catalog or note plan', async () => {
  const f = panelFixture({storage: {[`scanPlan:${account}:notes`]: {kind: 'notes', status: 'paused'}}});
  const before = JSON.stringify(f.storage[`catalog:${account}`]);
  assert.equal(await f.run('boards'), undefined);
  assert.equal(f.scans.length, 2);
  assert.equal(f.scans[0].kind, 'boards');
  assert.equal(f.scans[1].boardId, f.board.id);
  assert.equal(JSON.stringify(f.storage[`catalog:${account}`]), before);
  assert.equal(f.storage[`scanPlan:${account}:notes`].status, 'paused');
  assert.equal(f.storage[`scanPlan:${account}:boards`].status, 'complete');
  assert.equal(f.storage[`boards:${account}`].complete, true);
});
test('albums can be scanned before any collection catalog exists', async () => {
  const f = panelFixture();
  delete f.storage[`catalog:${account}`];
  assert.equal(await f.run('boards'), undefined);
  assert.equal(f.storage[`catalog:${account}`], undefined);
  assert.equal(f.storage[`boards:${account}`].complete, true);
  assert.equal(f.storage[`scanPlan:${account}:notes`], undefined);
});
test('partial catalog scans stay partial and do not launch album scans', async () => {
  const f = panelFixture({notesComplete: false});
  assert.equal(await f.run('notes'), undefined);
  assert.equal(f.scans.length, 1);
  assert.equal(f.storage[`catalog:${account}`].complete, false);
  assert.equal(f.storage[`scanPlan:${account}:notes`].status, 'partial');
  assert.equal(f.storage[`boards:${account}`].complete, true);
});
test('new notes invalidate old membership checkpoints without scanning albums automatically', async () => {
  const f = panelFixture({notes: [{id: 'note'}, {id: 'new-note'}], storage: {
    [`scanPlan:${account}:boards`]: {kind: 'boards', status: 'paused', boardListDone: true, completedBoardIds: ['b'.repeat(24)]}
  }});
  assert.equal(await f.run('notes'), undefined);
  assert.equal(f.scans.length, 1);
  assert.equal(f.storage[`boards:${account}`].complete, false);
  assert.equal(f.storage[`scanPlan:${account}:boards`].status, 'stale');
  assert.equal(await f.run('boards'), undefined);
  assert.equal(f.scans[1].kind, 'boards');
  assert.equal(f.scans[2].boardId, f.board.id);
  assert.equal(f.storage[`boards:${account}`].complete, true);
});
test('confirmed deletion invalidates memberships but an incomplete shorter list does not', async () => {
  for (const complete of [false, true]) {
    const f = panelFixture({notesComplete: complete, storage: {
      [`catalog:${account}`]: {records: [{id: 'note'}, {id: 'old-note'}], complete: true}
    }});
    await f.run('notes');
    assert.equal(f.storage[`boards:${account}`].complete, !complete);
  }
});
test('new notes also require a fresh album check after a previously empty album directory', async () => {
  const f = panelFixture({notes: [{id: 'note'}, {id: 'new-note'}], storage: {
    [`boards:${account}`]: {boards: [], complete: true}
  }});
  await f.run('notes');
  assert.equal(f.storage[`boards:${account}`].complete, false);
  assert.equal(f.storage[`scanPlan:${account}:boards`].status, 'stale');
});
test('paused collection scans keep a separate checkpoint and can be continued independently', async () => {
  const f = panelFixture({pauseNotes: true});
  await f.run('notes');
  assert.equal(f.storage[`scanPlan:${account}:notes`].status, 'paused');
  assert.equal(f.storage[`boards:${account}`].complete, true);
  assert.equal(f.storage[`scanPlan:${account}:boards`], undefined);
  f.options.pauseNotes = false;
  await f.run('notes');
  assert.equal(f.storage[`scanPlan:${account}:notes`].status, 'complete');
  assert.deepEqual(f.scans, [{kind: 'notes'}, {kind: 'notes'}]);
});
test('album resume skips completed albums and resumes only the unfinished page', async () => {
  const f = panelFixture();
  const second = {...f.board, id: 'c'.repeat(24), name: '第二专辑', complete: false};
  f.options.boards = [f.board, second]; f.options.pauseBoard = second.id;
  await f.run('boards');
  assert.equal(f.storage[`scanPlan:${account}:boards`].status, 'paused');
  assert.deepEqual(Array.from(f.storage[`scanPlan:${account}:boards`].completedBoardIds), [f.board.id]);
  f.scans.length = 0; f.options.pauseBoard = null;
  await f.run('boards');
  assert.equal(f.scans.length, 1);
  assert.equal(f.scans[0].boardId, second.id);
  assert.equal(f.storage[`boards:${account}`].complete, true);
});
test('unfinished legacy combined plans migrate their verified album checkpoints', async () => {
  const f = panelFixture();
  const second = {...f.board, id: 'c'.repeat(24), complete: false};
  f.storage[`boards:${account}`] = {boards: [f.board, second], complete: false};
  f.storage[`plan:${account}`] = {status: 'paused', notesDone: false, boardListDone: true, boards: [f.board, second], completedBoardIds: [f.board.id]};
  await f.run('boards');
  assert.equal(f.scans.length, 1);
  assert.equal(f.scans[0].boardId, second.id);
  assert.equal(f.storage[`scanPlan:${account}:boards`].status, 'complete');
  assert.equal(f.storage[`plan:${account}`].notesDone, false);
});
test('a completed album scan starts fresh next time and discovers newly created albums', async () => {
  const f = panelFixture(); await f.run('boards');
  f.scans.length = 0;
  f.options.boards = [f.board, {...f.board, id: 'c'.repeat(24), name: '新专辑'}];
  await f.run('boards');
  assert.equal(f.scans[0].kind, 'boards');
  assert.equal(f.scans.length, 3);
  assert.equal(f.storage[`boards:${account}`].boards.length, 2);
});
test('incomplete albums block enqueue and execution with the new scan-albums label', async () => {
  const f = panelFixture({boardComplete: false});
  assert.match((await f.run('boards')).message, /原专辑.*尚未确认完整/);
  assert.equal(f.storage[`boards:${account}`].complete, false);
  assert.equal(f.storage[`scanPlan:${account}:boards`].completedBoardIds.length, 0);
  for (const action of ['enqueue()', 'run()']) await assert.rejects(f.call(action), /原专辑.*扫描专辑/);
});
test('a paused or incomplete album directory never starts membership pages', async () => {
  for (const paused of [false, true]) {
    const f = panelFixture({pauseDirectory: paused, directoryComplete: false});
    const error = await f.run('boards');
    if (!paused) assert.match(error.message, /专辑列表尚未确认完整/);
    assert.equal(f.scans.length, 1);
    assert.equal(f.storage[`boards:${account}`].complete, false);
    assert.equal(f.storage[`scanPlan:${account}:boards`].status, 'paused');
  }
});
test('both scan entry points respect pending recovery and active operations', async () => {
  for (const kind of ['notes', 'boards']) {
    const f = panelFixture({storage: {journal: {account}}});
    assert.match((await f.run(kind)).message, /恢复/);
    delete f.storage.journal;
    f.call('active = true');
    assert.match((await f.run(kind)).message, /当前操作/);
    assert.equal(f.scans.length, 0);
  }
});
