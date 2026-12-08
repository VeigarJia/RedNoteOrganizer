(() => {
  if (globalThis.__RNO_CONTENT__) return;
  globalThis.__RNO_CONTENT__ = true;
  const C = globalThis.RNO, T = globalThis.RNOTransaction;
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  let busy = false;
  const visible = el => !!el && el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const text = el => (el?.innerText || el?.textContent || '').trim();
  function clickElement(el) {
    if (!visible(el)) throw Error('目标按钮不可见，未执行点击');
    if (typeof el.click === 'function') el.click();
    // SVGElement has no HTMLElement.click(). The click must bubble from the
    // icon to the site's listener on its surrounding control.
    else el.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true, composed: true}));
  }
  const outsideNoteText = el => !el.closest('#detail-desc,.note-content,.note-text,.comment-item,.comments-container,.note-item');
  const id = () => C.noteId(location.href);
  const exact = (label, scope = document) => [...scope.querySelectorAll('button,a,span,div,p')].filter(visible).filter(outsideNoteText).filter(el => text(el) === label && ![...el.children].some(child => text(child) === label)).sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0];
  async function until(read, description, timeout = 12000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const value = read();
      if (value) return value;
      if (/验证码|安全验证|请完成验证|访问过于频繁/.test(document.body.innerText)) throw Error('页面出现验证或频率限制，请手动处理后再续接');
      await delay(160);
    }
    throw Error('等待超时：' + description);
  }
  function profile() {
    const own = [...document.querySelectorAll('a[href]')].find(a => ['我', 'Me'].includes(text(a)) && /\/user\/profile\/[a-f\d]{24}/i.test(a.getAttribute('href')));
    const match = own?.href.match(/\/user\/profile\/([a-f\d]{24})/i);
    return match ? {account: match[1], profileUrl: new URL('/user/profile/' + match[1], location.origin).href} : null;
  }
  function context() {
    const me = profile();
    return {url: location.href, title: document.title, ...me, noteId: id(), busy};
  }
  function assertAccount(account) {
    if (!account || profile()?.account !== account) throw Error('当前登录账号无法核对。请回到自己的收藏页面重新连接。');
  }
  function cards() {
    let roots = [...document.querySelectorAll('section.note-item, .note-item')];
    if (!roots.length) roots = [...document.querySelectorAll('a[href]')].filter(a => C.noteId(a.href)).map(a => a.closest('section,article') || a.parentElement);
    const found = [];
    for (const card of roots) {
      const link = [...card.querySelectorAll('a[href]')].find(a => C.noteId(a.href));
      if (!link) continue;
      const titleEl = card.querySelector('.title span,.title,a.title,[class*="note-title"]');
      found.push({id: C.noteId(link.href), url: link.href, title: text(titleEl) || '无标题笔记', scannedAt: Date.now()});
    }
    return C.mergeNotes([], found);
  }
  function boards() {
    const map = new Map();
    for (const a of document.querySelectorAll('a[href]')) {
      const board = C.boardId(a.href);
      if (!board || !visible(a)) continue;
      const value = text(a), m = value.match(/笔记\s*[・·]?\s*(\d+)/);
      const name = value.replace(/笔记[\s\S]*$/, '').trim();
      if (name) map.set(board, {id: board, name, url: a.href, expected: m ? +m[1] : null});
    }
    return [...map.values()];
  }
  function expectedNotes() {
    const match = document.body.innerText.match(/笔记\s*[・·]\s*(\d+)/);
    return match ? +match[1] : null;
  }
  function scroller() {
    const first = [...document.querySelectorAll('.note-item')].find(visible) || [...document.querySelectorAll('a[href*="/board/"]')].find(visible);
    for (let el = first?.parentElement; el && el !== document.body; el = el.parentElement) {
      if (el.scrollHeight > el.clientHeight + 60 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
    }
    return document.scrollingElement;
  }
  function listScope() {
    const card = [...document.querySelectorAll('.note-item')].find(visible);
    return card?.closest('.tab-content-item') || card?.closest('.feeds-container')?.parentElement || document;
  }
  function listMessage(pattern, scope = document) {
    // Ignore note titles, hidden placeholders and ancestor containers whose text
    // happens to contain a footer from another part of the page.
    return [...scope.querySelectorAll('div,span,p')].some(el => visible(el) && outsideNoteText(el) && pattern.test(text(el)));
  }
  // Positions are hints only; a cache miss must fall back to full traversal.
  async function positionCache(account, reset = false) {
    const key = `positions:${account}`, el = scroller();
    const page = location.origin + new URL(location.href).pathname;
    const width = el?.clientWidth || globalThis.innerWidth || 0;
    const previous = reset ? null : (await chrome.storage.local.get(key))[key];
    const valid = previous?.page === page && previous.width === width && previous.viewportHeight === el?.clientHeight && Date.now() - previous.updatedAt < 86400000;
    const cache = valid ? previous : {page, width, viewportHeight: el?.clientHeight, notes: {}};
    return {
      notes: cache.notes,
      remember() {
        const root = scroller();
        if (!root) return;
        for (const link of document.querySelectorAll('.note-item a[href],section a[href],article a[href]')) {
          const noteId = C.noteId(link.href);
          if (!noteId || !visible(link)) continue;
          const rect = link.getBoundingClientRect?.();
          const origin = root === document.scrollingElement ? 0 : root.getBoundingClientRect?.().top || 0;
          cache.notes[noteId] = Math.max(0, root.scrollTop + (rect ? rect.top - origin : 0) - root.clientHeight * 0.25);
        }
      },
      save: () => chrome.storage.local.set({[key]: {...cache, updatedAt: Date.now()}})
    };
  }
  async function scan(message) {
    assertAccount(message.account);
    if (id()) throw Error('请先关闭笔记详情，扫描必须在收藏列表或专辑列表进行。');
    const isBoardList = message.kind === 'boards';
    const pageBoard = C.boardId(location.href);
    if (isBoardList && !location.search.includes('subTab=board')) throw Error('当前不是收藏专辑列表');
    if (!isBoardList && !pageBoard && !location.search.includes('subTab=note')) throw Error('当前不是收藏笔记列表');
    if (pageBoard && message.boardId !== pageBoard) throw Error('专辑页面不匹配');
    const key = `scan:${message.account}:${pageBoard || message.kind}`;
    const positions = !isBoardList && !pageBoard ? await positionCache(message.account, true) : null;
    // Count only this pass. Old records could include deleted saves and falsely
    // reach today's displayed total before the end of the list.
    let records = [];
    scroller().scrollTo({top: 0, behavior: 'instant'});
    let expected = null, sameExpected = 0, stable = 0, lastCount = -1, complete = false, paused = false, bottomStable = 0, finishReason = null;
    for (let turn = 0; turn < 1800; turn++) {
      assertAccount(message.account);
      if (listMessage(/^(?:验证码|安全验证|请完成验证|访问过于频繁)[\s\S]{0,40}$/)) throw Error('页面出现验证或频率限制，请手动处理后再续接');
      if (listMessage(/^(?:加载失败|网络异常|网络错误|网络连接失败|请求失败|页面加载失败|出错了)[\s\S]{0,50}$/)) throw Error('页面提示加载或网络错误，扫描已停止。请处理后续接。');
      const control = (await chrome.storage.local.get('control')).control;
      if (control?.pause) { paused = true; break; }
      const incoming = isBoardList ? boards() : cards();
      positions?.remember();
      records = isBoardList ? [...new Map([...records, ...incoming].map(b => [b.id, b])).values()] : C.mergeNotes(records, incoming);
      const m = isBoardList ? document.body.innerText.match(/专辑\s*[・·]\s*(\d+)/) : null;
      const liveExpected = isBoardList ? (m ? +m[1] : null) : expectedNotes();
      sameExpected = liveExpected != null && expected === liveExpected ? sameExpected + 1 : 0;
      expected = liveExpected;
      const endMarker = listMessage(/^(?:[-—\s]*THE\s+END[-—\s]*|没有更多了[～~。!！]?|没有更多(?:笔记|内容)了?[。!！]?|暂时没有收藏|还没有收藏过|还没有收藏的笔记|暂无笔记)$/i);
      // An empty header can be a transient loading state. A board-list count
      // supplied by the caller is only a hint, never proof of membership coverage.
      const loading = listMessage(/^(?:加载中|正在加载)[.…\s]*$/);
      if (records.length === lastCount) stable++; else stable = 0;
      lastCount = records.length;
      const el = scroller();
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
      bottomStable = atBottom && stable > 0 ? bottomStable + 1 : 0;
      const countVerified = expected != null && records.length >= expected && sameExpected >= (expected > 0 ? 1 : 2);
      // Note totals can include unavailable notes, and some lists have no end
      // marker. Accept a nonempty visible note list after 5 stable bottom reads.
      // Keep discovery of the board directory strict so whole boards aren't missed.
      const ended = endMarker && atBottom && stable >= 2;
      const available = !isBoardList && records.length > 0 && bottomStable >= 5;
      complete = !loading && (countVerified || ended || available);
      finishReason = complete ? (countVerified ? 'count' : ended ? 'end' : 'available') : bottomStable >= 5 ? 'stalled' : null;
      await chrome.storage.local.set({[key]: {account: message.account, records, expected, complete, finishReason, updatedAt: Date.now()}, scanProgress: {account: message.account, kind: pageBoard || message.kind, count: records.length, expected, complete, finishReason}});
      if (complete || finishReason === 'stalled') break;
      // Overlap viewports so virtualized/lazy-rendered cards are not skipped.
      el.scrollTo({top: Math.min(el.scrollHeight, el.scrollTop + Math.max(200, el.clientHeight * 0.8)), behavior: 'instant'});
      await delay(1000);
    }
    finishReason = paused ? 'paused' : finishReason || 'limit';
    const result = {account: message.account, records, expected, complete, paused, finishReason, updatedAt: Date.now()};
    await chrome.storage.local.set({[key]: result});
    await positions?.save().catch(() => {});
    return result;
  }
  async function openNote(message) {
    assertAccount(message.account);
    if (id()) {
      // Keep the already loaded collection list instead of reopening an unsigned
      // deep link. The site's own click handler supplies its access token.
      if (!cards().length) throw Error('请返回收藏列表再续接');
      const close = [...document.querySelectorAll('.close-circle,[aria-label="关闭笔记"]')].find(visible);
      if (close) clickElement(close);
      else history.back();
      await until(() => !id(), '关闭当前笔记');
    }
    const links = () => [...document.querySelectorAll('.note-item a[href],section a[href],article a[href]')].filter(visible).filter(a => C.noteId(a.href));
    const target = incoming => {
      const matches = incoming.filter(a => C.noteId(a.href) === message.note.id);
      return matches.find(a => a.classList.contains('cover')) || matches[0];
    };
    const seen = new Set();
    const positions = await positionCache(message.account);
    const hint = positions.notes[message.note.id];
    let probeRemaining = 0;
    let lastReport = -Infinity, bottomSince = null, previousHeight = null, loadingSince = null;
    async function report(status) {
      const el = scroller(), scope = listScope();
      await chrome.storage.local.set({lookupProgress: {account: message.account, noteId: message.note.id, title: message.note.title, seenCount: seen.size, loadedCount: new Set(links().map(link => C.noteId(link.href))).size, scrollTop: el?.scrollTop, scrollHeight: el?.scrollHeight, viewportHeight: el?.clientHeight, loading: listMessage(/^(?:加载中|正在加载)[.…\s]*$/, scope), loadingScope: scope === document ? 'document' : scope.className || scope.tagName || 'list', status, updatedAt: Date.now()}});
      lastReport = Date.now();
    }
    try {
      if ((await chrome.storage.local.get('control')).control?.pause) { await report('paused'); return {paused: true}; }
      // Use loaded cards first, then a bounded cached neighborhood. If the hint
      // is stale, restart from the top before concluding that a note is absent.
      if (!target(links())) {
        const el = scroller();
        const useHint = Number.isFinite(hint) && hint >= 0 && hint <= el.scrollHeight - el.clientHeight;
        probeRemaining = useHint ? 12 : 0;
        el.scrollTo({top: useHint ? Math.max(0, hint - el.clientHeight * 2) : 0, behavior: 'instant'});
        await delay(400);
      }
      for (let turn = 0; turn < 1800; turn++) {
        assertAccount(message.account);
        if ((await chrome.storage.local.get('control')).control?.pause) { await report('paused'); return {paused: true}; }
        if (listMessage(/^(?:验证码|安全验证|请完成验证|访问过于频繁)[\s\S]{0,40}$/)) throw Error('页面出现验证或频率限制，请手动处理后再续接');
        if (listMessage(/^(?:加载失败|网络异常|网络错误|网络连接失败|请求失败|页面加载失败|出错了)[\s\S]{0,50}$/)) throw Error('收藏列表加载异常，尚未完成查找；没有修改收藏');
        const incoming = links(), previousCount = seen.size;
        positions.remember();
        for (const link of incoming) seen.add(C.noteId(link.href));
        const link = target(incoming);
        if (link) {
          link.scrollIntoView({block: 'center'}); clickElement(link);
          await until(() => id() === message.note.id && [...document.querySelectorAll('.collect-icon')].some(visible), '打开所选笔记');
          await report('opened');
          return {url: location.href, noteId: id()};
        }
        const el = scroller();
        if (!el || el.clientHeight <= 0) throw Error('无法确定收藏列表的滚动区域，没有修改收藏');
        if (probeRemaining && (--probeRemaining === 0 || el.scrollTop + el.clientHeight >= el.scrollHeight - 4)) {
          seen.clear();
          bottomSince = previousHeight = loadingSince = null;
          el.scrollTo({top: 0, behavior: 'instant'});
          await delay(400);
          continue;
        }
        const loading = listMessage(/^(?:加载中|正在加载)[.…\s]*$/, listScope());
        const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
        const unchanged = seen.size === previousCount && previousHeight === el.scrollHeight;
        if (loading) {
          // Infinite lists may keep a loading label visible while successfully
          // delivering each batch. Measure stalled loading, not label lifetime.
          const progressed = seen.size > previousCount || (previousHeight !== null && el.scrollHeight > previousHeight);
          if (loadingSince === null || progressed) loadingSince = Date.now();
          if (Date.now() - loadingSince >= 20000) {
            const error = Error('收藏列表加载停滞：连续 20 秒没有新增笔记或列表增长，尚未完成查找；没有修改收藏');
            error.code = 'LOOKUP_STALLED';
            throw error;
          }
        } else loadingSince = null;
        // Card count may remain exactly 30 as identities change. Only conclude
        // lookup after traversing the list and seeing a quiet bottom for 5s.
        if (atBottom && unchanged && !loading) {
          if (bottomSince === null) bottomSince = Date.now();
          if (Date.now() - bottomSince >= 5000) {
            const error = Error(seen.size ? `收藏列表中未找到此笔记（本轮已逐屏查找 ${seen.size} 篇）；没有修改收藏` : '收藏列表尚未加载出笔记，无法完成查找；没有修改收藏');
            error.code = seen.size ? 'NOTE_NOT_FOUND' : 'LOOKUP_STALLED';
            throw error;
          }
        } else bottomSince = null;
        previousHeight = el.scrollHeight;
        if (Date.now() - lastReport >= 1500) await report('searching');
        el.scrollTo({top: Math.min(el.scrollHeight, el.scrollTop + Math.max(200, el.clientHeight * 0.8)), behavior: 'instant'});
        await delay(400);
      }
      throw Error('查找笔记达到上限，尚未完成查找；没有修改收藏');
    } catch (error) {
      await report('failed');
      throw error;
    } finally {
      await positions.save().catch(() => {});
    }
  }
  function collectControl() {
    const controls = [...document.querySelectorAll('.collect-icon')].filter(visible);
    if (controls.length !== 1) throw Error(`收藏按钮不唯一（${controls.length}），没有执行点击`);
    return controls[0];
  }
  function saved() {
    const el = collectControl(), use = el.querySelector('use');
    return C.collectState(use?.getAttribute('href') || use?.getAttribute('xlink:href'), el.className, el.getAttribute('aria-pressed'));
  }
  async function waitForSavedNote(noteId, account) {
    let stableSaved = 0, lastState = null, lastIcon = '', controlCount = 0;
    try {
      await until(() => {
        assertAccount(account);
        if (id() !== noteId) { stableSaved = 0; return false; }
        const controls = [...document.querySelectorAll('.collect-icon')].filter(visible);
        controlCount = controls.length;
        if (controlCount !== 1) { stableSaved = 0; lastState = null; return false; }
        const el = controls[0], use = el.querySelector('use');
        lastIcon = use?.getAttribute('href') || use?.getAttribute('xlink:href') || '';
        lastState = C.collectState(lastIcon, el.className, el.getAttribute('aria-pressed'));
        stableSaved = lastState === true ? stableSaved + 1 : 0;
        return stableSaved >= 3;
      }, '笔记的已收藏状态稳定', 12000);
    } catch (error) {
      if (!error.message.startsWith('等待超时：')) throw error;
      const detail = controlCount !== 1 ? `可见收藏按钮 ${controlCount} 个` : lastState === false ? '页面持续显示未收藏' : `无法识别收藏图标 ${lastIcon || '（空）'}`;
      throw Error(`打开笔记后未能确认已收藏：${detail}。未修改收藏，请检查网页收藏按钮后重试。`);
    }
  }
  function checked(row) {
    if (row.getAttribute('aria-checked') === 'true' || row.querySelector('input:checked,[aria-checked="true"]')) return true;
    return [...row.querySelectorAll('use')].some(use => /#(check|checked|checkmark|selected|done)(?:$|-)/i.test(use.getAttribute('href') || use.getAttribute('xlink:href') || '')) || /\b(selected|checked)\b/.test(row.className);
  }
  async function addToBoard(board) {
    let entry = exact(board.name);
    if (!entry?.closest('[class*="board-item"],[class*="boardItem"],[role="checkbox"],[role="option"]')) {
      const prompt = await until(() => {
        const candidates = [...document.querySelectorAll('span,div,button,a')].filter(visible).filter(outsideNoteText).filter(el => text(el) === '加入专辑');
        return candidates.find(el => /收藏成功/.test(text(el.parentElement))) || candidates.find(el => /收藏成功/.test(text(el.parentElement?.parentElement)));
      }, '收藏成功后的加入专辑入口', 6500);
      clickElement(prompt);
    }
    entry = await until(() => exact(board.name), '目标专辑：' + board.name, 12000);
    const duplicateEntries = [...document.querySelectorAll('span,div,p')].filter(visible).filter(outsideNoteText).filter(el => text(el) === board.name && ![...el.children].some(c => text(c) === board.name));
    if (duplicateEntries.length !== 1) throw Error('存在同名专辑或无法唯一定位目标专辑，已停止');
    const row = entry.closest('[class*="board-item"],[class*="boardItem"],[role="checkbox"],[role="option"]') || entry.parentElement;
    if (checked(row)) return;
    const outcomeText = () => [...document.querySelectorAll('div,span,p')].filter(visible).filter(outsideNoteText).map(text).filter(t => t.length < 120).map(t => C.normalize(t).replace(/\s+/g, ''));
    const added = '已加入' + C.normalize(board.name).replace(/\s+/g, '');
    const removed = '已移出' + C.normalize(board.name).replace(/\s+/g, '');
    // A previous item's toast cannot serve as proof for the current item.
    await until(() => !outcomeText().some(t => t.includes(added) || t.includes(removed)), '上一条入夹提示消失', 6000);
    clickElement(row);
    const outcome = await until(() => {
      const messages = outcomeText();
      if (messages.some(t => t.includes(added))) return 'added';
      if (messages.some(t => t.includes(removed))) return 'removed';
      return false;
    }, '加入专辑的成功提示', 10000);
    if (outcome === 'removed') throw Error('页面返回移出专辑，需重新扫描核对归属');
  }
  function adapter(note, account) {
    const same = () => { assertAccount(account); if (id() !== note.id) throw Error('笔记页面发生变化，停止操作'); };
    let lastCollectClickAt = null;
    async function stableSaved(desired) {
      let stableSince = null;
      await until(() => {
        same();
        if (saved() !== desired) { stableSince = null; return false; }
        if (stableSince === null) stableSince = Date.now();
        return Date.now() - stableSince >= 800;
      }, desired ? '恢复已收藏状态' : '取消收藏状态', 20000);
    }
    return {
      saved: async () => { same(); return saved(); },
      setSaved: async desired => {
        same();
        // The site can optimistically repaint the icon before its previous
        // request/click throttle settles. Never reverse a click after just 300ms.
        if (lastCollectClickAt !== null) {
          const remaining = 2500 - (Date.now() - lastCollectClickAt);
          if (remaining > 0) await delay(remaining);
        }
        same();
        const state = saved();
        if (state == null) throw Error('无法识别收藏状态，未执行盲目切换');
        // Re-read after the interval: a delayed prior click may already have
        // reached the desired state. A second toggle would undo that result.
        if (state !== desired) {
          const icon = collectControl();
          lastCollectClickAt = Date.now();
          clickElement(icon.closest('.collect-wrapper') || icon);
        }
        await stableSaved(desired);
      },
      addToBoard: async board => { same(); await addToBoard(board); same(); }
    };
  }
  async function forgetNote(account, noteId) {
    const data = await chrome.storage.local.get(null), update = {};
    const inventoryKey = `boards:${account}`, current = data[inventoryKey];
    const keys = [`catalog:${account}`, `scan:${account}:notes`, ...(current?.boards || []).map(board => `scan:${account}:${board.id}`)];
    for (const key of keys) {
      const snapshot = data[key];
      if (!snapshot?.records?.some(note => note.id === noteId)) continue;
      update[key] = {...snapshot, records: snapshot.records.filter(note => note.id !== noteId), expected: snapshot.expected == null ? snapshot.expected : Math.max(0, snapshot.expected - 1), updatedAt: Date.now()};
    }
    if (current) update[inventoryKey] = {...current, boards: current.boards.map(board => board.noteIds.includes(noteId) ? {...board, noteIds: board.noteIds.filter(id => id !== noteId), expected: Math.max(0, (board.expected ?? board.noteIds.length) - 1)} : board)};
    update[`selection:${account}`] = (data[`selection:${account}`] || []).filter(id => id !== noteId);
    await chrome.storage.local.set(update);
  }
  async function runJob(message) {
    assertAccount(message.account);
    const key = `job:${message.jobId}`, result = await chrome.storage.local.get([key, `boards:${message.account}`, 'journal']);
    const job = result[key], inventory = result[`boards:${message.account}`];
    if (!job || job.account !== message.account || !['pending', 'failed'].includes(job.status)) throw Error('待办状态不允许执行');
    if (result.journal) throw Error('存在未完成的收藏恢复记录，请先恢复');
    if (!inventory?.complete || !inventory.boards.every(b => b.complete)) throw Error('原专辑归属尚未完整扫描，不能取消收藏。请完成扫描。');
    if (Date.now() - inventory.updatedAt > 86400000) throw Error('专辑归属记录已超过一天，请重新扫描后再执行');
    const originalBoardDetails = inventory.boards.filter(b => b.noteIds.includes(job.note.id)).map(b => ({id: b.id, name: b.name, url: b.url}));
    const originalBoards = originalBoardDetails.map(b => b.id);
    // The icon can initially be the default uncollected symbol while the site's
    // note/account state hydrates. False is not proof that loading has finished.
    await waitForSavedNote(job.note.id, message.account);
    const actual = {...job, note: {...job.note, url: location.href}, originalBoards, originalBoardDetails, status: 'running', updatedAt: Date.now()};
    await chrome.storage.local.set({[key]: actual});
    return T.execute(actual, adapter(actual.note, message.account), {
      job: async value => chrome.storage.local.set({[key]: value}),
      journal: async value => value ? chrome.storage.local.set({journal: value}) : chrome.storage.local.remove('journal'),
      uncollect: async noteId => forgetNote(message.account, noteId),
      invalidate: async () => {
        const current = (await chrome.storage.local.get(`boards:${message.account}`))[`boards:${message.account}`];
        if (current) await chrome.storage.local.set({[`boards:${message.account}`]: {...current, complete: false}});
      },
      membership: async (noteId, boardId) => {
        const current = (await chrome.storage.local.get(`boards:${message.account}`))[`boards:${message.account}`];
        if (!current) throw Error('专辑记录缺失');
        current.boards = current.boards.map(b => {
          const hadNote = b.noteIds.includes(noteId);
          if (b.id === boardId) return {...b, noteIds: [...new Set([...b.noteIds, noteId])], expected: hadNote ? b.expected : (b.expected ?? b.noteIds.length) + 1};
          return hadNote ? {...b, noteIds: b.noteIds.filter(id => id !== noteId), expected: Math.max(0, (b.expected ?? b.noteIds.length) - 1)} : b;
        });
        await chrome.storage.local.set({[`boards:${message.account}`]: current});
      }
    });
  }
  async function recover(message) {
    const {journal} = await chrome.storage.local.get('journal');
    if (!journal) return {message: '没有需要恢复的收藏'};
    assertAccount(journal.account);
    await until(() => id() === journal.note.id && document.querySelector('.collect-icon'), '待恢复的笔记详情');
    const api = adapter(journal.note, journal.account);
    await T.restore(journal, api);
    if (journal.action === 'uncollect' && journal.stage === 'uncollect-confirmed') {
      await forgetNote(journal.account, journal.note.id);
      await chrome.storage.local.set({[`job:${journal.id}`]: {...journal, status: 'success', message: '已确认取消收藏，并完成本地记录同步。', updatedAt: Date.now()}});
      await chrome.storage.local.remove('journal');
      return {message: '已确认取消收藏，并完成本地记录同步。'};
    }
    const inventoryKey = `boards:${journal.account}`;
    const inventory = (await chrome.storage.local.get(inventoryKey))[inventoryKey];
    if (inventory) await chrome.storage.local.set({[inventoryKey]: {...inventory, complete: false}});
    const messageText = journal.originalBoards?.length ? '已恢复收藏及原专辑归属；请重新扫描专辑后重试归类。' : '中断后已恢复收藏；请重新扫描专辑后重试归类。';
    await chrome.storage.local.set({[`job:${journal.id}`]: {...journal, status: 'failed', message: messageText, updatedAt: Date.now()}});
    await chrome.storage.local.remove('journal');
    return {message: messageText};
  }
  function diagnose() {
    return {...context(), cards: cards().slice(0, 3), boards: boards(), collect: [...document.querySelectorAll('.collect-icon')].filter(visible).map(el => el.outerHTML.slice(0, 1800)), prompts: [...document.querySelectorAll('div,span')].filter(visible).filter(el => text(el) === '加入专辑').slice(0, 4).map(el => el.parentElement.outerHTML.slice(0, 1600)), totals: expectedNotes()};
  }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.channel !== 'RNO') return;
    if (message.type === 'context' || message.type === 'diagnose') {
      respond({ok: true, result: message.type === 'context' ? context() : diagnose()}); return;
    }
    if (!['scan', 'openNote', 'runJob', 'recover'].includes(message.type)) return;
    (async () => {
      if (busy) throw Error('当前笔记或扫描仍在处理中，请稍候');
      const token = crypto.randomUUID();
      const lease = await chrome.runtime.sendMessage({type: 'lease.claim', token});
      if (!lease.ok) throw Error(lease.error);
      busy = true;
      const heartbeat = setInterval(() => chrome.runtime.sendMessage({type: 'lease.renew', token}).catch(() => {}), 10000);
      try {
        return await (message.type === 'scan' ? scan(message) : message.type === 'openNote' ? openNote(message) : message.type === 'runJob' ? runJob(message) : recover(message));
      } finally {
        busy = false; clearInterval(heartbeat);
        await chrome.runtime.sendMessage({type: 'lease.release', token}).catch(() => {});
      }
    })().then(result => respond({ok: true, result}), error => respond({ok: false, error: error.message, code: error.code}));
    return true;
  });
})();
