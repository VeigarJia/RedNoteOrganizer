const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const C = require('../core.js');
const T = require('../transaction.js');

// Exercise the real content adapter and transaction together. Unlike the old
// fixtures, the collection icon is SVG-like and deliberately has no click().
async function runSVGJob({rejectBoard = false, ignoreSaveClick = false, throttleMs = 0, responseMs = 0, flickerRestore = false, wrapper = false, originalBoard = false, action = 'organize', confirmedJournal = false} = {}) {
  const account = 'a'.repeat(24), noteId = 'b'.repeat(24), boardId = 'c'.repeat(24);
  const epoch = Date.now();
  let listener, elapsed = 0, saved = true, modal = false, toast = '', toggles = 0, boardClicks = 0, lastAcceptedAt = -Infinity, boardClickAt = null;
  const events = [], journalStates = [], clickTimes = [], pendingUpdates = [];
  class Clock extends Date { static now() { return epoch + elapsed; } }
  class ClickEvent { constructor(type, options) { this.type = type; Object.assign(this, options); } }
  const element = value => ({innerText: value, isConnected: true, children: [], className: '',
    getClientRects: () => [{}], closest: () => null, querySelectorAll: () => [], querySelector: () => null, getAttribute: () => null});
  const me = {...element('我'), href: `https://www.xiaohongshu.com/user/profile/${account}`};
  me.getAttribute = () => me.href;
  const icon = {...element(''), className: {baseVal: 'reds-icon collect-icon'},
    querySelector: () => ({getAttribute: () => `/sprite.svg#${saved ? 'collected' : 'collect'}`}),
    dispatchEvent: event => {
      events.push(event);
      assert.equal(event.type, 'click');
      assert.equal(event.bubbles, true);
      assert.equal(event.cancelable, true);
      assert.equal(event.composed, true);
      // Model the site's delegated click handler on the SVG's parent.
      clickTimes.push(elapsed);
      if (!ignoreSaveClick && elapsed - lastAcceptedAt >= throttleMs) {
        const desired = !saved;
        toggles++;
        lastAcceptedAt = elapsed;
        if (responseMs) pendingUpdates.push({at: elapsed + responseMs, value: desired});
        else saved = desired;
        if (desired && flickerRestore) pendingUpdates.push({at: elapsed + 100, value: false}, {at: elapsed + 1500, value: true});
      }
      if (saved) modal = false;
      return true;
    }};
  if (wrapper) {
    const parent = {...element(''), click: () => icon.dispatchEvent(new ClickEvent('click', {bubbles: true, cancelable: true, composed: true}))};
    icon.closest = selector => selector === '.collect-wrapper' ? parent : null;
    // When an HTML wrapper exists, the SVG must not be clicked directly.
    icon.click = () => { throw Error('SVG clicked instead of collection wrapper'); };
  }
  const prompt = {...element('加入专辑'), parentElement: element('收藏成功'), click: () => { modal = true; }};
  const row = {...element('英语与雅思'), className: 'board-item', click: () => {
    boardClicks++;
    boardClickAt = elapsed;
    toast = rejectBoard ? '已移出英语与雅思' : '已加入英语与雅思';
  }};
  const label = {...element('英语与雅思'), parentElement: row,
    closest: selector => selector.startsWith('[class*=') ? row : null};
  const data = {
    'job:test': {id: 'test', account, action, status: 'pending', note: {id: noteId}, ...(action === 'uncollect' ? {} : {board: {id: boardId, name: '英语与雅思'}})},
    [`boards:${account}`]: {complete: true, updatedAt: epoch, boards: [
      {id: boardId, name: '英语与雅思', complete: true, noteIds: [], expected: 0},
      ...(originalBoard ? [{id: 'old', name: '原专辑', complete: true, noteIds: [noteId], expected: 1}] : [])
    ]}
  };
  if (action === 'uncollect') {
    data[`catalog:${account}`] = {records: [{id: noteId}, {id: 'keep'}], expected: 2, complete: true};
    data[`scan:${account}:notes`] = {records: [{id: noteId}, {id: 'keep'}], expected: 2, complete: true};
    data[`scan:${account}:old`] = {records: [{id: noteId}], expected: 1, complete: true};
    data[`selection:${account}`] = [noteId, 'keep'];
  }
  if (confirmedJournal) {
    saved = false;
    data.journal = {...data['job:test'], stage: 'uncollect-confirmed', originalBoards: ['old'], originalBoardDetails: [{id: 'old', name: '原专辑'}]};
  }
  const context = vm.createContext({Date: Clock, URL, MouseEvent: ClickEvent, RNO: C, RNOTransaction: T,
    location: {href: `https://www.xiaohongshu.com/explore/${noteId}`, origin: 'https://www.xiaohongshu.com'},
    document: {body: {innerText: ''}, querySelector: selector => selector === '.collect-icon' ? icon : null, querySelectorAll: selector => {
      if (selector === 'a[href]') return [me];
      if (selector === '.collect-icon') return [icon];
      if (selector === 'button,a,span,div,p' || selector === 'span,div,button,a' || selector === 'span,div,p' || selector === 'div,span,p') {
        return [...(modal ? [label] : saved && toggles > 0 ? [prompt] : []), ...(toast ? [element(toast)] : [])];
      }
      return [];
    }},
    getComputedStyle: () => ({visibility: 'visible'}), crypto: {randomUUID: () => 'lease'},
    setTimeout: (callback, ms) => {
      elapsed += ms;
      pendingUpdates.sort((a, b) => a.at - b.at);
      while (pendingUpdates.length && pendingUpdates[0].at <= elapsed) saved = pendingUpdates.shift().value;
      callback();
    }, setInterval: () => 1, clearInterval() {},
    chrome: {storage: {local: {
      get: async keys => keys === null ? {...data} : Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, data[key]])),
      set: async values => {
        if (values.journal) journalStates.push(values.journal.stage);
        Object.assign(data, values);
      },
      remove: async key => { delete data[key]; }
    }}, runtime: {onMessage: {addListener: callback => { listener = callback; }}, sendMessage: async () => ({ok: true})}}
  });
  vm.runInContext(fs.readFileSync(require.resolve('../content.js'), 'utf8'), context);
  const response = await new Promise(resolve => listener({channel: 'RNO', type: confirmedJournal ? 'recover' : 'runJob', account, jobId: 'test'}, {}, resolve));
  return {response, saved, toggles, boardClicks, events, data, journalStates, account, boardId, noteId, clickTimes, boardClickAt};
}

test('SVG collection icon completes unsave, resave and board assignment without click()', async () => {
  const result = await runSVGJob();
  assert.equal(result.response.ok, true, result.response.error);
  assert.equal(result.response.result.status, 'success', result.response.result.message);
  assert.equal(result.saved, true);
  assert.equal(result.toggles, 2);
  assert.equal(result.events.length, 2);
  assert.equal(result.boardClicks, 1);
  assert.equal(result.data.journal, undefined);
  assert.deepEqual(result.journalStates, ['before-unsave', 'restore-save', 'add-board']);
  assert.ok(result.data[`boards:${result.account}`].boards[0].noteIds.includes(result.noteId));
});
test('board failure after SVG clicks retains the saved note and invalidates membership', async () => {
  const result = await runSVGJob({rejectBoard: true});
  assert.equal(result.response.ok, true);
  assert.equal(result.response.result.status, 'failed');
  assert.match(result.response.result.message, /页面返回移出专辑.*已确认收藏保留/);
  assert.equal(result.saved, true);
  assert.equal(result.toggles, 2);
  assert.equal(result.data[`boards:${result.account}`].complete, false);
  assert.equal(result.data.journal, undefined);
});
test('dispatching an event alone cannot count as a successful save change', async () => {
  const result = await runSVGJob({ignoreSaveClick: true});
  assert.equal(result.response.ok, true);
  assert.equal(result.response.result.status, 'failed');
  assert.match(result.response.result.message, /等待超时：取消收藏状态/);
  assert.equal(result.saved, true);
  assert.equal(result.boardClicks, 0);
});
test('the next collection click waits out the page throttle', async () => {
  const result = await runSVGJob({throttleMs: 2000});
  assert.equal(result.response.result.status, 'success', result.response.result.message);
  assert.equal(result.clickTimes.length, 2);
  assert.ok(result.clickTimes[1] - result.clickTimes[0] >= 2500);
  assert.equal(result.saved, true);
});
test('a response taking longer than eight seconds is awaited without extra toggles', async () => {
  const result = await runSVGJob({responseMs: 11000});
  assert.equal(result.response.result.status, 'success', result.response.result.message);
  assert.equal(result.clickTimes.length, 2);
  assert.equal(result.saved, true);
});
test('a temporary collected icon cannot trigger premature board assignment', async () => {
  const result = await runSVGJob({flickerRestore: true});
  assert.equal(result.response.result.status, 'success', result.response.result.message);
  assert.ok(result.boardClickAt - result.clickTimes[1] >= 2300);
  assert.equal(result.clickTimes.length, 2);
});
test('the known HTML collection wrapper is preferred over clicking its SVG', async () => {
  const result = await runSVGJob({wrapper: true});
  assert.equal(result.response.ok, true, result.response.error);
  assert.equal(result.response.result.status, 'success', result.response.result.message);
  assert.equal(result.clickTimes.length, 2);
});
test('moving from another board updates both source and target membership caches', async () => {
  const result = await runSVGJob({originalBoard: true});
  assert.equal(result.response.ok, true, result.response.error);
  assert.equal(result.response.result.status, 'success', result.response.result.message);
  const boards = result.data[`boards:${result.account}`].boards;
  assert.ok(boards.find(b => b.id === result.boardId).noteIds.includes(result.noteId));
  assert.equal(boards.find(b => b.id === result.boardId).expected, 1);
  assert.equal(boards.find(b => b.id === 'old').noteIds.length, 0);
  assert.equal(boards.find(b => b.id === 'old').expected, 0);
});
test('SVG cancellation removes the note from catalog, scan caches, membership and selection', async () => {
  const f = await runSVGJob({action: 'uncollect', originalBoard: true});
  assert.equal(f.response.ok, true, f.response.error);
  assert.equal(f.response.result.status, 'success', f.response.result.message);
  assert.equal(f.saved, false);
  assert.equal(f.toggles, 1);
  assert.equal(f.boardClicks, 0);
  for (const key of [`catalog:${f.account}`, `scan:${f.account}:notes`]) {
    assert.deepEqual(f.data[key].records.map(note => note.id), ['keep']);
    assert.equal(f.data[key].expected, 1);
  }
  assert.equal(f.data[`scan:${f.account}:old`].records.length, 0);
  assert.equal(f.data[`boards:${f.account}`].boards.find(board => board.id === 'old').noteIds.length, 0);
  assert.deepEqual(f.data[`selection:${f.account}`], ['keep']);
  assert.equal(f.data.journal, undefined);
});
test('recovery finalizes a confirmed cancellation without re-saving the note', async () => {
  const f = await runSVGJob({action: 'uncollect', originalBoard: true, confirmedJournal: true});
  assert.equal(f.response.ok, true, f.response.error);
  assert.equal(f.saved, false);
  assert.equal(f.toggles, 0);
  assert.equal(f.boardClicks, 0);
  assert.equal(f.data['job:test'].status, 'success');
  assert.equal(f.data[`catalog:${f.account}`].records.length, 1);
  assert.equal(f.data.journal, undefined);
});
