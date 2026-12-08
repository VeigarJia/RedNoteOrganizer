'use strict';
const $ = id => document.getElementById(id);
let tabId = null, account = null, profileUrl = null, active = false, selected = new Set();
let catalog = {records: [], complete: false}, inventory = {boards: [], complete: false}, allJobs = [], journal = null;
let jobsView = 'filter';
let currentJobId = null, lookupState = null;
let boardOptionsAccount = null, boardOptionsSignature = null;
let unassignedOnly = false;
let excludeQueued = false;
let activity = null, enqueuing = false, scanningKind = null;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const say = value => { $('status').textContent = value; };
async function rpc(type, extra = {}) {
  if (!tabId) throw Error('请先连接小红书收藏页面');
  const response = await chrome.tabs.sendMessage(tabId, {channel: 'RNO', type, account, ...extra});
  if (!response?.ok) {
    const error = Error(response?.error || '页面没有响应，请刷新小红书后重新连接');
    error.code = response?.code;
    throw error;
  }
  return response.result;
}
function safeURL(value) {
  const url = new URL(value);
  if (url.origin !== 'https://www.xiaohongshu.com') throw Error('只允许打开小红书页面');
  return url.href;
}
async function openNotePreview(note) {
  const url = safeURL(note.url);
  if (RNO.noteId(url) !== note.id) throw Error('笔记链接与记录不匹配，无法打开原帖');
  await chrome.tabs.create({url, active: true});
}
async function goto(url) {
  const current = await rpc('context');
  if (current.busy) throw Error('当前笔记仍在处理中，暂不能切换页面');
  await chrome.tabs.update(tabId, {url: safeURL(url)});
  for (let attempt = 0; attempt < 100; attempt++) {
    await sleep(250);
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status !== 'complete') continue;
      const context = await rpc('context');
      if (context.account !== account) continue;
      // Do not mistake the old document's response for the newly loaded page.
      const wanted = new URL(url), actual = new URL(context.url);
      if ((RNO.noteId(url) && RNO.noteId(url) === RNO.noteId(context.url)) || (wanted.pathname === actual.pathname && wanted.search === actual.search)) return;
    } catch { /* New document may not have its content script yet. */ }
  }
  throw Error('页面加载超时，请检查登录和网络后续接');
}
async function connect() {
  $('connect').classList.remove('connected');
  $('connect').textContent = '连接页面';
  $('connection').textContent = '尚未连接，请连接当前页面。';
  const tabs = await chrome.tabs.query({url: 'https://www.xiaohongshu.com/*', currentWindow: true});
  const tab = tabs.find(t => t.active) || tabs[0];
  if (!tab) throw Error('没有找到小红书页面，请先在此窗口打开自己的收藏');
  tabId = tab.id;
  const ctx = await rpc('context');
  if (!ctx.account) throw Error('无法识别自己的账号，请先登录并进入个人收藏页面');
  account = ctx.account; profileUrl = ctx.profileUrl;
  $('connection').textContent = `已连接当前小红书账号 · ${account.slice(-6)}`;
  const state = await chrome.storage.local.get([`selection:${account}`, `settings:${account}`]);
  selected = new Set(state[`selection:${account}`] || []);
  const settings = state[`settings:${account}`] || {};
  $('query').value = settings.query || ''; $('matchMode').value = settings.matchMode || 'any';
  unassignedOnly = settings.unassignedOnly === true;
  excludeQueued = settings.excludeQueued === true;
  await refresh();
  if (!ctx.busy) {
    const stale = allJobs.filter(j => j.status === 'running');
    if (stale.length && !journal) {
      for (const job of stale) await chrome.storage.local.set({[`job:${job.id}`]: {...job, status: 'failed', message: '上次任务中断，结果待核对。请重新扫描专辑后重试。'}});
      inventory.complete = false;
      await chrome.storage.local.set({[`boards:${account}`]: inventory});
      await refresh();
    }
  }
  say(journal ? '存在未完成的收藏记录，请先点击恢复。' : ctx.busy ? '当前页面仍在完成上一项操作，请稍候。' : '已连接，可以扫描或续接。');
  $('connect').classList.add('connected');
  $('connect').textContent = '✓ 已连接';
}
function membershipReady() { return inventory.complete && inventory.boards.every(board => board.complete); }
function filtered() {
  if (unassignedOnly && !membershipReady()) return [];
  const assigned = unassignedOnly ? new Set(inventory.boards.flatMap(board => board.noteIds || [])) : null;
  const queued = excludeQueued ? new Set(allJobs.filter(job => ['pending', 'running', 'failed', 'recovery'].includes(job.status)).map(job => job.note.id)) : null;
  return catalog.records.filter(note => (!assigned || !assigned.has(note.id)) && (!queued || !queued.has(note.id)) && RNO.matches(note.title, $('query').value, $('matchMode').value));
}
async function toggleUnassignedFilter() {
  if (!membershipReady()) throw Error(membershipScanMessage());
  unassignedOnly = !unassignedOnly;
  selected.clear();
  await Promise.all([saveSelection(), saveSettings()]);
  renderNotes();
}
async function toggleQueuedFilter() {
  excludeQueued = !excludeQueued;
  selected.clear();
  await Promise.all([saveSelection(), saveSettings()]);
  renderNotes();
}
function originalBoards(note) { return inventory.boards.filter(b => b.noteIds?.includes(note.id)); }
function plannedBoards(note) {
  const jobs = allJobs.filter(job => job.action !== 'uncollect' && job.note.id === note.id && ['pending', 'running'].includes(job.status)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  return [...new Map(jobs.map(job => [job.board.id, job.board])).values()];
}
function renderNotes() {
  const ready = membershipReady();
  $('unassigned').disabled = !ready;
  $('unassigned').setAttribute('aria-pressed', String(unassignedOnly));
  $('excludeQueued').setAttribute('aria-pressed', String(excludeQueued));
  $('filterHint').hidden = ready && !unassignedOnly && !excludeQueued;
  $('filterHint').textContent = !ready ? '核对专辑归属后，可筛选未归入任何专辑的笔记。' : unassignedOnly && excludeQueued ? '仅显示未归类且没有待办的笔记，可叠加关键词。' : excludeQueued ? '已隐藏有待办的笔记，可叠加关键词。' : '仅显示未归入任何专辑的笔记，可叠加关键词。';
  const notes = filtered();
  $('matchCount').textContent = `${notes.length} 篇匹配`;
  $('selectionCount').textContent = `已选 ${selected.size} 篇`;
  renderSelectionActions();
  $('notes').replaceChildren();
  if (!notes.length) {
    const empty = document.createElement('div'); empty.className = 'empty-state';
    empty.textContent = catalog.records.length ? '没有符合条件的笔记' : '先连接页面并扫描收藏';
    if (catalog.records.length) {
      const hint = document.createElement('p'); hint.className = 'hint'; hint.textContent = '试试其他关键词，或调整筛选条件。'; empty.append(hint);
    }
    $('notes').append(empty);
  }
  for (const note of notes) {
    const label = document.createElement('label'); label.className = 'note';
    const check = document.createElement('input'); check.type = 'checkbox'; check.checked = selected.has(note.id);
    check.addEventListener('change', () => { check.checked ? selected.add(note.id) : selected.delete(note.id); saveSelection(); renderNotes(); });
    const title = document.createElement('span');
    const titleButton = document.createElement('button'); titleButton.type = 'button'; titleButton.className = 'note-title'; titleButton.textContent = note.title;
    titleButton.title = '双击查看原帖，也可按 Enter 打开';
    // A label click would toggle the checkbox and rerender the list after the
    // first click, destroying the target before dblclick could be delivered.
    titleButton.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
    const preview = event => {
      event.preventDefault(); event.stopPropagation();
      openNotePreview(note).catch(error => say(error.message));
    };
    titleButton.addEventListener('dblclick', preview);
    titleButton.addEventListener('keydown', event => { if (event.key === 'Enter') preview(event); });
    title.append(titleButton);
    const memberships = originalBoards(note);
    if (memberships.length) {
      const small = document.createElement('small'); small.className = 'membership-current';
      small.textContent = '已在：' + memberships.map(b => b.name).join('、'); title.append(small);
    }
    const plans = plannedBoards(note);
    if (plans.length) {
      const small = document.createElement('small'); small.className = 'membership-planned';
      small.textContent = '预计加入：' + plans.map(b => b.name).join(' → '); title.append(small);
    }
    if (allJobs.some(job => job.action === 'uncollect' && job.note.id === note.id && ['pending', 'running'].includes(job.status))) {
      const small = document.createElement('small'); small.className = 'membership-planned'; small.textContent = '预计取消收藏'; title.append(small);
    }
    label.append(check, title); $('notes').append(label);
  }
}
const compareQueueJobs = (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.id.localeCompare(b.id);
function renderJobs() {
  const counts = {pending: 0, running: 0, success: 0, failed: 0, recovery: 0, skipped: 0};
  for (const job of allJobs) counts[job.status] = (counts[job.status] || 0) + 1;
  const completed = jobsView === 'completed';
  $('pendingTab').textContent = `待办 ${counts.pending + counts.running + counts.failed + counts.recovery}`;
  $('completedTab').textContent = `已完成 ${counts.success + counts.skipped}`;
  for (const view of ['filter', 'pending', 'completed']) {
    $(view + 'Tab').setAttribute('aria-selected', String(jobsView === view));
    $(view + 'Tab').tabIndex = jobsView === view ? 0 : -1;
    $(view + 'Page').hidden = jobsView !== view;
  }
  $('progress').textContent = `待处理 ${counts.pending} · 处理中 ${counts.running} · 失败 ${counts.failed} · 待恢复 ${counts.recovery}`;
  $('completedProgress').textContent = `成功 ${counts.success} · 保留跳过 ${counts.skipped}`;
  $('jobs').replaceChildren();
  $('completedJobs').replaceChildren();
  const list = $(completed ? 'completedJobs' : 'jobs');
  const pageJobs = allJobs.filter(job => ['success', 'skipped'].includes(job.status) === completed);
  if (!pageJobs.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state';
    empty.textContent = completed ? '暂无已完成记录' : '暂无待办，到「筛选」页选笔记加入待办。'; list.append(empty);
  }
  const orderedJobs = [...pageJobs].sort(completed ? (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) : compareQueueJobs);
  for (const job of orderedJobs.slice(0, 60)) {
    const div = document.createElement('div'); div.className = 'job';
    const state = document.createElement('span'); state.className = job.status === 'success' ? 'pill ok' : ['failed', 'recovery'].includes(job.status) ? 'pill err' : 'pill';
    state.textContent = job.status === 'success' && job.action === 'uncollect' ? '已取消收藏' : ({pending: '待处理', running: '处理中', success: '已入夹', failed: '失败', recovery: '待恢复', skipped: '保留跳过'})[job.status];
    const title = document.createElement('div'); title.textContent = job.note.title;
    const detail = document.createElement('small'); detail.textContent = `→ ${job.action === 'uncollect' ? '取消收藏' : job.board.name}${job.message ? ' · ' + job.message : ''}`;
    const remove = document.createElement('button'); remove.className = 'quiet'; remove.textContent = '删除';
    remove.setAttribute('aria-label', '删除任务：' + job.note.title);
    remove.disabled = active || !canDeleteJob(job, journal);
    remove.title = remove.disabled ? '请等待处理结束；待恢复任务需先恢复收藏' : '删除此任务记录，不更改网页收藏';
    remove.addEventListener('click', () => deleteJob(job.id).catch(error => say(error.message)));
    const top = document.createElement('div'); top.className = 'job-top'; top.append(state, remove);
    div.append(top, title, detail); list.append(div);
  }
  $('recover').hidden = !journal;
  $('recoveryNotice').hidden = !journal;
  $('recover').textContent = journal?.action === 'uncollect' && journal.stage === 'uncollect-confirmed' ? '完成取消收藏及记录同步' : '先恢复未完成的收藏';
  $('run').disabled = active || !!journal; $('scan').disabled = active || !!journal;
  $('scanBoards').disabled = active || !!journal;
  $('connect').disabled = active;
  renderSelectionActions(); $('retry').disabled = active;
  $('clearJobs').disabled = active || !allJobs.some(job => ['pending', 'failed'].includes(job.status) && canDeleteJob(job, journal));
  $('clearHistory').disabled = active || !allJobs.some(job => ['success', 'skipped'].includes(job.status) && canDeleteJob(job, journal));
  $('stopScan').disabled = !active || activity !== 'scan';
  const running = allJobs.find(job => job.status === 'running');
  const current = allJobs.find(job => job.id === currentJobId && ['pending', 'running'].includes(job.status)) || running;
  $('currentTask').hidden = !current;
  if (current) {
    $('currentTaskTitle').textContent = current.note.title;
    $('currentTaskDetail').textContent = lookupState?.noteId === current.note.id && lookupState.status === 'searching' ? `正在定位 · 已查找 ${lookupState.seenCount} 篇` : current.action === 'uncollect' ? '正在取消收藏' : `归入「${current.board.name}」`;
  }
  $('activityIndicator').hidden = !active && !running;
  $('activityIndicator').textContent = activity === 'scan' ? (scanningKind === 'boards' ? '扫描专辑中' : '扫描收藏中') : activity === 'recover' ? '恢复中' : '执行中';
  $('pause').disabled = !active && !running;
  $('run').textContent = active && activity === 'run' ? '正在执行' : '开始 / 续接';
}
function renderSelectionActions() {
  const disabled = enqueuing || !canAppendJobs() || selected.size === 0;
  $('enqueue').disabled = disabled;
  $('uncollect').disabled = disabled;
}
function setJobsView(view) {
  if (!['filter', 'pending', 'completed'].includes(view)) return;
  jobsView = view;
  renderJobs();
}
const boardNameOrder = new Intl.Collator('zh-Hans-CN-u-co-pinyin', {numeric: true, sensitivity: 'base'});
function sortedBoards() {
  return [...inventory.boards].sort((a, b) => boardNameOrder.compare(a.name.normalize('NFKC').trim(), b.name.normalize('NFKC').trim()) || a.id.localeCompare(b.id));
}
function renderBoardOptions(savedBoardId) {
  const select = $('board');
  const boards = sortedBoards();
  const signature = JSON.stringify([account, boards.map(board => [board.id, board.name])]);
  // Progress, jobs and selection all trigger refresh(). Keep the option nodes
  // intact while the native picker is open unless its actual choices change.
  if (signature === boardOptionsSignature) return;
  const wanted = boardOptionsAccount === account ? select.value : savedBoardId || '';
  const placeholder = document.createElement('option');
  placeholder.value = ''; placeholder.textContent = inventory.boards.length ? '选择目标专辑' : '请先扫描专辑';
  const options = boards.map(board => {
    const option = document.createElement('option'); option.value = board.id; option.textContent = board.name; return option;
  });
  select.replaceChildren(placeholder, ...options);
  select.value = inventory.boards.some(board => board.id === wanted) ? wanted : '';
  boardOptionsAccount = account;
  boardOptionsSignature = signature;
}
async function refresh() {
  if (!account) return;
  const data = await chrome.storage.local.get(null);
  const savedCatalog = data[`catalog:${account}`], liveCatalog = data[`scan:${account}:notes`];
  catalog = liveCatalog && (!savedCatalog || liveCatalog.updatedAt > savedCatalog.updatedAt) ? liveCatalog : savedCatalog || liveCatalog || {records: [], complete: false};
  inventory = data[`boards:${account}`] || {boards: [], complete: false};
  allJobs = Object.entries(data).filter(([key, value]) => key.startsWith('job:') && value.account === account).map(([, value]) => value);
  journal = data.journal || null;
  renderBoardOptions(data[`settings:${account}`]?.boardId);
  const progress = data.scanProgress;
  const endedBelowTotal = catalog.complete && ['end', 'available'].includes(catalog.finishReason) && catalog.expected != null && catalog.records.length < catalog.expected;
  const coverage = endedBelowTotal ? `可见 ${catalog.records.length} / 页面标示 ${catalog.expected} 篇 · 已按可见内容完成扫描，差额可能为失效或不可见笔记` : `已扫描 ${catalog.records.length}${catalog.expected != null ? ' / ' + catalog.expected : ''} 篇 · ${catalog.complete ? (catalog.finishReason === 'available' ? '已按可见内容完成扫描' : catalog.finishReason === 'end' ? '已到列表末尾' : '已核对数量') : '搜索仅覆盖已扫描内容'}`;
  const checkedBoards = inventory.boards.filter(b => b.complete).length;
  const notesPlan = data[`scanPlan:${account}:notes`], boardsPlan = data[`scanPlan:${account}:boards`];
  const planStatus = plan => plan?.status === 'stale' ? ' · 收藏有变化，请重新扫描' : plan?.status === 'paused' || plan?.status === 'scanning' && !active ? ' · 可续接' : plan?.status === 'partial' ? ' · 尚未完整，可续接' : '';
  $('notesScanStatus').textContent = `${catalog.complete ? '已完成' : '已读取'} ${catalog.records.length} 篇${planStatus(notesPlan)}`;
  $('boardsScanStatus').textContent = `${inventory.complete ? '已完成归属核对' : `已核对 ${checkedBoards}/${inventory.boards.length} 个专辑`}${planStatus(boardsPlan)}`;
  const lookup = data.lookupProgress;
  lookupState = lookup || null;
  $('scanSummary').textContent = catalog.updatedAt || inventory.updatedAt ? `${catalog.records.length.toLocaleString('zh-CN')} 篇 · ${inventory.boards.length} 个专辑` : '尚未扫描';
  const operationProgress = active && activity === 'run' && lookup?.account === account && lookup.status === 'searching' ? `\n正在定位：${lookup.title || '所选笔记'} · 已查找 ${lookup.seenCount} 篇` : active && activity === 'scan' && progress?.account === account ? `\n当前页面：${progress.count}${progress.expected != null ? '/' + progress.expected : ''}${progress.finishReason === 'stalled' ? ' · 加载停滞，尚未确认到底' : ''}` : '';
  $('coverage').textContent = coverage + `；专辑 ${inventory.boards.length} 个 · ${inventory.complete ? '可见笔记原归属已核对' : `原归属已核对 ${checkedBoards}/${inventory.boards.length} 个专辑`}` + operationProgress;
  renderNotes(); renderJobs();
}
async function saveSelection() { if (account) await chrome.storage.local.set({[`selection:${account}`]: [...selected]}); }
async function saveSettings() { if (account) await chrome.storage.local.set({[`settings:${account}`]: {query: $('query').value, matchMode: $('matchMode').value, boardId: $('board').value, unassignedOnly, excludeQueued}}); }
async function paused() { return !!(await chrome.storage.local.get('control')).control?.pause; }
async function scanCollection() { return scanInventory('notes'); }
async function scanAlbums() { return scanInventory('boards'); }
async function scanInventory(kind) {
  if (active || enqueuing) throw Error('请等待当前操作结束后再扫描');
  if (!account) await connect();
  await refresh();
  if (active || enqueuing) throw Error('请等待当前操作结束后再扫描');
  if (journal) throw Error('请先恢复未完成的收藏');
  active = true; activity = 'scan'; scanningKind = kind; renderJobs();
  $('scanDetails').open = true;
  const planKey = `scanPlan:${account}:${kind}`;
  let plan;
  try {
    const state = await chrome.storage.local.get([planKey, `plan:${account}`]);
    plan = state[planKey];
    // Preserve unfinished album checkpoints from the former combined scanner.
    const legacy = state[`plan:${account}`];
    if (!plan && kind === 'boards' && legacy && legacy.status !== 'complete' && !inventory.complete) plan = {...legacy, kind};
    if (!plan || ['complete', 'stale'].includes(plan.status)) plan = {kind, startedAt: Date.now(), boardListDone: false, boards: [], completedBoardIds: []};
    plan.status = 'scanning';
    await chrome.storage.local.set({control: {pause: false}, [planKey]: plan});
    if (kind === 'notes') {
      const previousIds = new Set(catalog.records.map(note => note.id));
      say('正在扫描收藏。可暂停；扫描专辑需单独点击。');
      await goto(profileUrl + '?tab=fav&subTab=note');
      const result = await rpc('scan', {kind: 'notes'});
      await chrome.storage.local.set({[`catalog:${account}`]: result});
      const changed = result.records.some(note => !previousIds.has(note.id)) || result.complete && result.records.length !== previousIds.size;
      if (changed) {
        // New/deleted saves may have different membership. Keep the snapshot,
        // but require a fresh album check before modifying collection state.
        inventory = {...inventory, complete: false, boards: inventory.boards.map(board => ({...board, complete: false}))};
        await chrome.storage.local.set({[`boards:${account}`]: inventory,
          [`scanPlan:${account}:boards`]: {kind: 'boards', status: 'stale'}});
      }
      plan.status = result.paused ? 'paused' : result.complete ? 'complete' : 'partial';
      plan.count = result.records.length; plan.expected = result.expected;
      say(result.paused ? '收藏扫描已暂停，已读内容保留。点击「扫描收藏」可续接。' : result.complete ? `收藏扫描完成，共 ${result.records.length} 篇。${changed || !inventory.complete ? '请点击「扫描专辑」核对归属。' : '专辑归属记录已保留。'}` : '收藏扫描尚未完整，已读内容保留。可续接收藏扫描，也可单独扫描专辑。');
      return;
    }
    // Album scanning owns its own directory and membership checkpoints.
    plan.completedBoardIds = (plan.completedBoardIds || []).filter(boardId => inventory.boards.some(board => board.id === boardId && board.complete));
    inventory = {...inventory, complete: false, boards: inventory.boards.map(board => ({...board, complete: plan.completedBoardIds.includes(board.id)}))};
    await chrome.storage.local.set({[`boards:${account}`]: inventory});
    if (!plan.boardListDone && !await paused()) {
      say('正在读取已有专辑。');
      await goto(profileUrl + '?tab=fav&subTab=board');
      const result = await rpc('scan', {kind: 'boards'});
      if (result.paused) { say('专辑目录扫描已暂停。点击「扫描专辑」可续接。'); return; }
      if (!result.complete) throw Error('专辑列表尚未确认完整；请点击「扫描专辑」续接。');
      plan.boards = result.records; plan.boardListDone = true; plan.completedBoardIds = [];
      inventory = {account, boards: result.records.map(b => ({...b, complete: false, noteIds: []})), complete: false, updatedAt: Date.now()};
      await chrome.storage.local.set({[`boards:${account}`]: inventory, [planKey]: plan});
    }
    for (const board of plan.boards) {
      if (await paused()) return;
      if (plan.completedBoardIds.includes(board.id)) continue;
      plan.currentBoardId = board.id;
      await chrome.storage.local.set({[planKey]: plan});
      say(`核对原专辑归属：${board.name}。这一步不会修改收藏。`);
      await goto(board.url);
      const result = await rpc('scan', {kind: 'notes', boardId: board.id, expected: board.expected});
      inventory = (await chrome.storage.local.get(`boards:${account}`))[`boards:${account}`];
      inventory.boards = inventory.boards.map(b => b.id === board.id ? {...b, complete: result.complete, finishReason: result.finishReason, noteIds: result.records.map(n => n.id), expected: result.expected} : b);
      await chrome.storage.local.set({[`boards:${account}`]: inventory});
      if (result.paused) { say('专辑扫描已暂停。点击「扫描专辑」可续接，已核对的专辑会跳过。'); return; }
      if (!result.complete) throw Error(`「${board.name}」尚未确认完整，请继续扫描后再归类。`);
      plan.completedBoardIds.push(board.id);
      await chrome.storage.local.set({[planKey]: plan});
    }
    if (await paused()) return;
    inventory.complete = plan.boardListDone && inventory.boards.every(b => b.complete);
    inventory.updatedAt = Date.now(); plan.status = 'complete'; plan.currentBoardId = null;
    await chrome.storage.local.set({[`boards:${account}`]: inventory, [planKey]: plan});
    say(`专辑扫描完成，已核对 ${inventory.boards.length} 个专辑。${catalog.records.length ? '可以归类已扫描的笔记。' : '请点击「扫描收藏」读取笔记列表。'}`);
    await goto(profileUrl + '?tab=fav&subTab=note');
  } finally {
    active = false; activity = null; scanningKind = null;
    if (plan) {
      if (plan.status === 'scanning') plan.status = 'paused';
      await chrome.storage.local.set({[planKey]: {...plan, updatedAt: Date.now()}});
    }
    await refresh();
  }
}
function membershipScanMessage() {
  const pending = inventory.boards.filter(b => !b.complete);
  const detail = pending.length ? `尚有 ${pending.length} 个专辑未核对：${pending.slice(0, 3).map(b => `「${b.name}」`).join('、')}${pending.length > 3 ? '等' : ''}。` : '';
  return `${detail}请点击「扫描专辑」，完成后可归类已扫描的笔记。`;
}
async function enqueue(action = 'organize') {
  if (enqueuing) return;
  if (!canAppendJobs()) throw Error('请等待扫描或恢复结束后再加入待办');
  if (!inventory.complete) throw Error(membershipScanMessage());
  const uncollect = action === 'uncollect';
  const board = uncollect ? null : inventory.boards.find(b => b.id === $('board').value);
  if (!uncollect && !board) throw Error('请选择目标专辑');
  const notes = catalog.records.filter(n => selected.has(n.id));
  if (!notes.length) throw Error('请至少勾选一篇笔记');
  const target = board ? {id: board.id, name: board.name, url: board.url} : null;
  enqueuing = true; renderJobs();
  try {
    // Read current records, not the UI snapshot: the worker may have started or
    // finished a job since the last render. Never overwrite a live job.
    const data = await chrome.storage.local.get(null);
    if (!canAppendJobs(data.journal)) throw Error('存在待恢复任务，请先完成恢复');
    const latestInventory = data[`boards:${account}`] || inventory;
    if (!latestInventory.complete) throw Error(membershipScanMessage());
    const conflict = Object.entries(data).find(([key, job]) => key.startsWith('job:') && job.account === account && ['pending', 'running', 'recovery'].includes(job.status) && notes.some(note => note.id === job.note.id) && (job.action === 'uncollect') !== uncollect);
    if (conflict) throw Error(`「${conflict[1].note.title}」已有${uncollect ? '归类' : '取消收藏'}待办，请先处理或删除该待办，再添加不同操作。`);
    const update = {};
    let nextCreatedAt = Object.entries(data).filter(([key, job]) => key.startsWith('job:') && job.account === account).reduce((time, [, job]) => Math.max(time, job.createdAt || 0), Date.now() - 1);
    for (const note of notes) {
      const id = `${account}:${note.id}:${uncollect ? 'uncollect' : target.id}`;
      const existing = data[`job:${id}`];
      const alreadyAtTarget = !uncollect && latestInventory.boards.some(b => b.id === target.id && b.noteIds?.includes(note.id));
      if (existing && !(uncollect && existing.status === 'success') && !(existing.status === 'skipped' && !alreadyAtTarget)) continue;
      update[`job:${id}`] = {id, account, note, action, ...(target ? {board: target} : {}), status: 'pending', createdAt: ++nextCreatedAt, updatedAt: Date.now()};
    }
    await chrome.storage.local.set({...update, [`selection:${account}`]: []});
    selected.clear();
    $('selectionMore').open = false;
    say(`新增 ${Object.keys(update).length} 篇${uncollect ? '取消收藏' : ''}待办${target ? ' → ' + target.name : ''}。${active && activity === 'run' ? '已接入当前队列，将依次执行。' : '点击开始执行。'}`);
    await refresh();
  } finally {
    enqueuing = false; renderJobs();
  }
}
function canAppendJobs(recovery = journal) {
  return (!active || activity === 'run') && (!recovery || (active && activity === 'run' && recovery.account === account && recovery.stage !== 'recovery-required'));
}
function canDeleteJob(job, recovery) {
  return job.account === account && ['pending', 'failed', 'success', 'skipped'].includes(job.status) && recovery?.id !== job.id;
}
async function removeJobRecords(jobId = null, statuses = ['pending', 'failed']) {
  if (!account) throw Error('请先连接当前页面');
  const data = await chrome.storage.local.get(null);
  // An openNote operation still has a pending job. Check the shared lease as
  // well as status to prevent deleting it from a reopened/second side panel.
  if (active || data.lease?.expires > Date.now()) throw Error('当前页面仍在处理任务，请先暂停并等待当前笔记处理完毕');
  let entries = Object.entries(data).filter(([key, job]) => key.startsWith('job:') && job.account === account);
  if (jobId !== null) {
    entries = entries.filter(([, job]) => job.id === jobId);
    if (entries.some(([, job]) => !canDeleteJob(job, data.journal))) throw Error('处理中或待恢复的任务不能删除，请先完成收藏恢复');
  } else {
    entries = entries.filter(([, job]) => statuses.includes(job.status) && canDeleteJob(job, data.journal));
  }
  if (entries.length) await chrome.storage.local.remove(entries.map(([key]) => key));
  await refresh();
  return entries.length;
}
async function deleteJob(jobId) {
  const count = await removeJobRecords(jobId);
  say(count ? '已删除此任务记录。' : '此任务记录已不存在。');
}
async function clearJobs() {
  const count = await removeJobRecords();
  say(`已清除 ${count} 条待处理和失败任务。已完成记录保留。`);
}
async function clearHistory() {
  const count = await removeJobRecords(null, ['success', 'skipped']);
  say(`已清除 ${count} 条历史记录。`);
}
async function run() {
  if (!account) await connect();
  await refresh();
  if (journal) throw Error('存在未完成的收藏恢复记录，请先恢复');
  if (!inventory.complete) throw Error(membershipScanMessage());
  active = true; activity = 'run'; renderJobs();
  await chrome.storage.local.set({control: {pause: false}});
  try {
    await goto(profileUrl + '?tab=fav&subTab=note');
    while (!await paused()) {
      const data = await chrome.storage.local.get(null);
      const job = Object.entries(data).filter(([key, value]) => key.startsWith('job:') && value.account === account && value.status === 'pending').map(([,v]) => v).sort(compareQueueJobs)[0];
      if (!job) {
        if (enqueuing) { await sleep(100); continue; }
        say('本轮待办已处理完毕。请查看成功、保留跳过和失败记录。'); break;
      }
      say(job.action === 'uncollect' ? `正在取消收藏：${job.note.title}` : `正在归类：${job.note.title} → ${job.board.name}`);
      currentJobId = job.id; renderJobs();
      let noteOpened = false;
      try {
        const opened = await rpc('openNote', {note: job.note});
        if (opened.paused) break;
        noteOpened = true;
        const result = await rpc('runJob', {jobId: job.id});
        if (['failed', 'recovery'].includes(result.status)) { say(result.message + ' 已暂停后续待办。'); break; }
      } catch (error) {
        const latest = await chrome.storage.local.get([`job:${job.id}`, 'journal']);
        const current = latest[`job:${job.id}`];
        // Only a missing card during lookup is an item-level failure. Once a
        // note is opened, any failure must stop the run and preserve recovery.
        const notFound = error.code === 'NOTE_NOT_FOUND' || (!error.code && error.message.startsWith('收藏列表中未找到此笔记'));
        const continueQueue = !noteOpened && notFound && current?.status === 'pending' && !latest.journal;
        if (current?.status === 'pending') await chrome.storage.local.set({[`job:${job.id}`]: {...current, status: 'failed', errorCode: continueQueue ? 'NOTE_NOT_FOUND' : error.code, message: error.message, updatedAt: Date.now()}});
        if (!continueQueue) throw error;
        say(`未找到「${job.note.title}」，已记录失败，继续下一条。`);
      }
      await refresh();
      await sleep(1200);
    }
    if (await paused()) say('已暂停，当前笔记处理完毕。剩余待办可续接。');
  } finally { active = false; activity = null; currentJobId = null; await refresh(); }
}
async function recover() {
  await refresh(); if (!journal) return;
  if (journal.account !== account) throw Error('请切换回原账号再恢复收藏');
  active = true; activity = 'recover'; renderJobs();
  try { await goto(journal.note.url); const result = await rpc('recover'); say(result.message); }
  finally { active = false; activity = null; await refresh(); }
}
function action(id, fn) { $(id).addEventListener('click', () => Promise.resolve().then(fn).catch(e => say(e.message))); }
action('connect', connect); action('scan', scanCollection); action('run', run); action('enqueue', enqueue); action('recover', recover);
action('uncollect', () => enqueue('uncollect'));
action('scanBoards', scanAlbums);
action('clearJobs', clearJobs);
action('clearHistory', clearHistory);
action('unassigned', toggleUnassignedFilter);
action('excludeQueued', toggleQueuedFilter);
action('filterTab', () => setJobsView('filter'));
action('pendingTab', () => setJobsView('pending'));
action('completedTab', () => setJobsView('completed'));
for (const id of ['filterTab', 'pendingTab', 'completedTab']) $(id).addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const views = ['filter', 'pending', 'completed'];
  const view = event.key === 'Home' ? 'filter' : event.key === 'End' ? 'completed' : views[(views.indexOf(jobsView) + (event.key === 'ArrowRight' ? 1 : 2)) % 3];
  setJobsView(view);
  $(view + 'Tab').focus();
});
const menus = ['moreTools', 'scanDetails', 'selectionMore'];
for (const id of menus) $(id).addEventListener('toggle', () => {
  if ($(id).open) for (const other of menus) if (other !== id) $(other).open = false;
});
document.addEventListener('click', event => {
  if (!event.target.closest?.('details')) for (const id of menus) $(id).open = false;
}, true);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') for (const id of menus) $(id).open = false;
});
const pause = async () => {
  await chrome.storage.local.set({control: {pause: true}});
  say(activity === 'scan' ? `已请求暂停${scanningKind === 'boards' ? '专辑' : '收藏'}扫描，已读进度会保留。` : '已请求暂停；会先完成当前笔记的操作，再停下。');
};
action('pause', pause); action('stopScan', pause);
action('retry', async () => { await refresh(); const failed = allJobs.filter(j => j.status === 'failed'); for (const job of failed) await chrome.storage.local.set({[`job:${job.id}`]: {...job, status: 'pending', message: '等待重试', updatedAt: Date.now()}}); say(`已将 ${failed.length} 篇失败项放回待办。完成必要的重新扫描后，点击开始 / 续接。`); await refresh(); });
action('selectAll', async () => { filtered().forEach(n => selected.add(n.id)); await saveSelection(); renderNotes(); });
action('clearSelection', async () => { selected.clear(); await saveSelection(); renderNotes(); });
action('diagnose', async () => { $('diagnostics').textContent = JSON.stringify(await rpc('diagnose'), null, 2); });
action('export', async () => {
  const data = await chrome.storage.local.get(null);
  const scoped = Object.fromEntries(Object.entries(data).filter(([key, value]) => key !== 'aiPairingToken' && (key.includes(account) || (['journal', 'scanProgress', 'lookupProgress'].includes(key) && value.account === account))));
  const blob = new Blob([JSON.stringify({version: 1, exportedAt: new Date().toISOString(), data: scoped}, null, 2)], {type: 'application/json'});
  const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = '小红书收藏整理记录-' + new Date().toISOString().slice(0,10) + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
});
for (const field of ['query', 'matchMode', 'board']) $(field).addEventListener(field === 'query' ? 'input' : 'change', () => {
  if (field === 'query') {
    selected.clear();
    saveSelection().catch(error => say(error.message));
  }
  renderNotes(); saveSettings();
});
let refreshTimer;
chrome.storage.onChanged.addListener(changes => {
  const selection = changes[`selection:${account}`]?.newValue;
  if (Array.isArray(selection)) selected = new Set(selection);
  clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refresh().catch(e => say(e.message)), 250);
});
connect().catch(e => say(e.message));
