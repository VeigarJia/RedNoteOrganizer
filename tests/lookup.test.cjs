const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const C = require('../core.js');

async function lookupFixture({initialTop = 0, targetPage = 2, missing = false, loadingUntil = 0, empty = false, networkError = false, pauseAt = Infinity, height = 6000, continuousLoading = false, outsideLoading = false, cachedTop, cacheOverrides = {}} = {}) {
  const account = 'a'.repeat(24), targetId = 'f'.repeat(24);
  const epoch = Date.now(), scrolls = [], progress = [];
  let elapsed = 0, listener, clicks = 0, lastNewPageAt = 0, furthestPage = -1;
  const location = {origin: 'https://www.xiaohongshu.com', href: `https://www.xiaohongshu.com/user/profile/${account}?tab=fav&subTab=note`};
  const root = {scrollTop: initialTop, clientHeight: 800, scrollHeight: height,
    scrollTo({top}) { this.scrollTop = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight)); scrolls.push(this.scrollTop); }};
  const element = value => ({innerText: value, isConnected: true, parentElement: null,
    getClientRects: () => [{}], closest: () => null});
  const me = {...element('我'), href: `https://www.xiaohongshu.com/user/profile/${account}`};
  me.getAttribute = () => me.href;
  const card = element('card'), icon = element('icon');
  const contentRoot = {className: 'tab-content-item', querySelectorAll: () => continuousLoading || elapsed < loadingUntil ? [element('加载中…')] : []};
  card.closest = selector => selector === '.tab-content-item' ? contentRoot : null;
  function links() {
    if (empty) return [];
    const page = Math.floor(root.scrollTop / 800);
    if (page > furthestPage) { furthestPage = page; lastNewPageAt = elapsed; }
    // Exactly 30 cards at every position, with changing identities. The target
    // exists only in a middle viewport, so jumping to the bottom skips it.
    return Array.from({length: 30}, (_, index) => {
      const noteId = !missing && page === targetPage && index === 10 && elapsed >= loadingUntil ? targetId : (page * 30 + index + 1).toString(16).padStart(24, '0');
      return {...element('note'), href: `https://www.xiaohongshu.com/explore/${noteId}`, classList: {contains: name => name === 'cover'},
        scrollIntoView() {}, click() { clicks++; location.href = this.href; }};
    });
  }
  class Clock extends Date { static now() { return epoch + elapsed; } }
  const cacheKey = `positions:${account}`;
  const data = cachedTop === undefined ? {} : {[cacheKey]: {page: location.href.split('?')[0], width: 0, viewportHeight: 800, updatedAt: epoch, notes: {[targetId]: cachedTop}, ...cacheOverrides}};
  const context = vm.createContext({Date: Clock, URL, RNO: C, RNOTransaction: {}, location,
    document: {body: {innerText: ''}, scrollingElement: root,
      querySelector: selector => selector === '.note-item' && !empty ? card : null,
      querySelectorAll: selector => {
      if (selector === 'a[href]') return [me];
      if (selector === '.note-item' || selector === 'section.note-item, .note-item') return links().map(link => ({...card, querySelectorAll: () => [link], querySelector: () => element('note')}));
      if (selector === '.note-item a[href],section a[href],article a[href]' || selector === '.note-item a[href],section a[href]') return links();
      if (selector === '.collect-icon') return clicks ? [icon] : [];
      if (selector === 'div,span,p') return [...(continuousLoading || outsideLoading || elapsed < loadingUntil ? [element('加载中…')] : []), ...(networkError ? [element('加载失败，请重试')] : [])];
      return [];
    }},
    getComputedStyle: () => ({visibility: 'visible', overflowY: 'visible'}), crypto: {randomUUID: () => 'lease'},
    setTimeout: (callback, ms) => { elapsed += ms; callback(); }, setInterval: () => 1, clearInterval() {},
    chrome: {storage: {local: {
      get: async key => key === 'control' ? {control: {pause: elapsed >= pauseAt}} : {[key]: data[key]},
      set: async values => { Object.assign(data, values); if (values.lookupProgress) progress.push(values.lookupProgress); }
    }}, runtime: {onMessage: {addListener: callback => { listener = callback; }}, sendMessage: async () => ({ok: true})}}
  });
  vm.runInContext(fs.readFileSync(require.resolve('../content.js'), 'utf8'), context);
  const response = await new Promise(resolve => listener({channel: 'RNO', type: 'openNote', account, note: {id: targetId, title: 'target'}}, {}, resolve));
  return {response, elapsed, clicks, scrolls, progress, lastNewPageAt, cache: data[cacheKey]};
}

test('a cached neighborhood finds a deep target with fewer scrolls', async () => {
  const options = {height: 60000, targetPage: 50};
  const baseline = await lookupFixture(options);
  const cached = await lookupFixture({...options, cachedTop: 40000});
  assert.equal(cached.response.ok, true, cached.response.error);
  assert.equal(cached.scrolls[0], 38400);
  assert.ok(cached.scrolls.length < baseline.scrolls.length / 5);
  assert.ok(Number.isFinite(cached.cache.notes['f'.repeat(24)]));
});
test('a stale position falls back to a full pass and still finds an earlier target', async () => {
  const f = await lookupFixture({height: 60000, targetPage: 1, cachedTop: 40000});
  assert.equal(f.response.ok, true, f.response.error);
  assert.equal(f.scrolls[0], 38400);
  assert.ok(f.scrolls.includes(0));
  assert.equal(f.clicks, 1);
});
test('a cache miss at the bottom never bypasses full traversal before not-found', async () => {
  const f = await lookupFixture({missing: true, cachedTop: 5000});
  assert.equal(f.response.code, 'NOTE_NOT_FOUND');
  assert.equal(f.scrolls[0], 3400);
  assert.ok(f.scrolls.includes(0));
  assert.equal(f.clicks, 0);
});
test('expired, resized, foreign-page and unreachable hints are ignored', async () => {
  for (const options of [
    {cacheOverrides: {updatedAt: 0}}, {cacheOverrides: {width: 500}},
    {cacheOverrides: {viewportHeight: 600}}, {cacheOverrides: {page: 'other'}},
    {cachedTop: 100000}
  ]) {
    const f = await lookupFixture({cachedTop: 4000, ...options});
    assert.equal(f.response.ok, true, f.response.error);
    assert.equal(f.scrolls[0], 0);
  }
});

test('constant-size virtual cards are searched by overlapping viewports', async () => {
  const f = await lookupFixture();
  assert.equal(f.response.ok, true, f.response.error);
  assert.equal(f.response.result.noteId, 'f'.repeat(24));
  assert.equal(f.clicks, 1);
  assert.ok(f.scrolls.includes(1920));
  assert.ok(f.progress.some(p => p.seenCount > 30));
});
test('a previous job at the bottom cannot hide an earlier target', async () => {
  const f = await lookupFixture({initialTop: 5200, targetPage: 1});
  assert.equal(f.response.ok, true, f.response.error);
  assert.equal(f.scrolls[0], 0);
  assert.equal(f.clicks, 1);
});
test('an already rendered target is used without restarting the list', async () => {
  const f = await lookupFixture({initialTop: 1600, targetPage: 2});
  assert.equal(f.response.ok, true);
  assert.equal(f.scrolls.length, 0);
});
test('a slow load beyond the old eight-second cutoff can still find the note', async () => {
  const f = await lookupFixture({targetPage: 6, loadingUntil: 10000});
  assert.equal(f.response.ok, true, f.response.error);
  assert.ok(f.elapsed >= 10000);
  assert.equal(f.clicks, 1);
});
test('not-found is emitted only after traversal and a quiet five-second bottom', async () => {
  const f = await lookupFixture({missing: true});
  assert.equal(f.response.ok, false);
  assert.equal(f.response.code, 'NOTE_NOT_FOUND');
  assert.match(f.response.error, /已逐屏查找/);
  assert.ok(f.scrolls.includes(5200));
  assert.ok(f.elapsed >= 5000);
  assert.equal(f.clicks, 0);
});
test('a blank or broken list is a functional error, not a missing note', async () => {
  for (const options of [{empty: true}, {networkError: true}, {loadingUntil: 30000, missing: true}]) {
    const f = await lookupFixture(options);
    assert.equal(f.response.ok, false);
    assert.notEqual(f.response.code, 'NOTE_NOT_FOUND');
    assert.equal(f.clicks, 0);
  }
});
test('pause interrupts lookup without opening or modifying a note', async () => {
  const f = await lookupFixture({pauseAt: 800, targetPage: 6});
  assert.equal(f.response.ok, true);
  assert.equal(f.response.result.paused, true);
  assert.equal(f.clicks, 0);
  assert.equal(f.progress.at(-1).status, 'paused');
});
test('continuous loading indicators do not time out when new note identities keep arriving', async () => {
  const f = await lookupFixture({height: 60000, targetPage: 50, continuousLoading: true});
  assert.equal(f.response.ok, true, f.response.error);
  assert.ok(f.elapsed > 20000);
  assert.equal(f.clicks, 1);
});
test('loading times out only after progress has actually stalled for twenty seconds', async () => {
  const f = await lookupFixture({missing: true, continuousLoading: true});
  assert.equal(f.response.ok, false);
  assert.equal(f.response.code, 'LOOKUP_STALLED');
  assert.match(f.response.error, /连续 20 秒没有新增笔记/);
  assert.ok(f.elapsed - f.lastNewPageAt >= 20000);
  assert.equal(f.clicks, 0);
});
test('loading messages outside the collection list cannot trigger loading timeout', async () => {
  const f = await lookupFixture({missing: true, outsideLoading: true});
  assert.equal(f.response.ok, false);
  assert.equal(f.response.code, 'NOTE_NOT_FOUND');
  assert.ok(f.elapsed < 20000);
  assert.equal(f.progress.at(-1).loading, false);
  assert.equal(f.progress.at(-1).loadingScope, 'tab-content-item');
});
test('failed lookup diagnostics include the list geometry and visible identity count', async () => {
  const f = await lookupFixture({missing: true, continuousLoading: true});
  const last = f.progress.at(-1);
  assert.equal(last.status, 'failed');
  assert.equal(last.loadedCount, 30);
  assert.equal(last.scrollTop, 5200);
  assert.equal(last.viewportHeight, 800);
  assert.equal(last.scrollHeight, 6000);
  assert.equal(last.loading, true);
});
