'use strict';
const aiHost = 'com.rednote.organizer';
let aiAccount = null, aiRows = [], aiController = null, aiGenerating = false;
const aiSay = message => { $('aiStatus').textContent = message; };
function aiCandidates() {
  const notes = $('aiScope').value === 'selected' ? filtered().filter(note => selected.has(note.id)) : filtered();
  return RNOAI.candidates(notes, allJobs, inventory.boards, $('aiUnassigned').checked);
}
function aiCount() {
  const count = aiCandidates().length;
  const limit = Math.max(1, Math.min(2000, Number($('aiLimit').value) || 50));
  $('aiCount').textContent = `符合条件 ${count} 篇，本次发送前 ${Math.min(count, limit)} 篇。始终排除已有待办。`;
}
function aiControls() {
  $('aiGenerate').disabled = aiGenerating || enqueuing;
  $('aiStop').hidden = !aiGenerating;
  $('aiConfirm').disabled = aiGenerating || enqueuing || !aiRows.some(row => row.checked);
  $('aiConfirm').textContent = `确认 ${aiRows.filter(row => row.checked).length} 篇并加入待办`;
  $('aiCheck').disabled = aiGenerating || enqueuing;
  $('aiClose').disabled = enqueuing;
  for (const field of ['aiScope', 'aiLimit', 'aiUnassigned', 'aiRules']) $(field).disabled = aiGenerating;
}
function aiRequest(type, data, signal) {
  return new Promise((resolve, reject) => {
    let port, timeout, done = false;
    const finish = (error, result) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      if (port) { try { port.disconnect(); } catch {} }
      error ? reject(error) : resolve(result);
    };
    const abort = () => finish(Error('已停止生成建议，已断开本机助手并请求终止当前 Codex 进程；已消耗的额度不会退回。'));
    if (signal?.aborted) { abort(); return; }
    try {
      port = chrome.runtime.connectNative(aiHost);
      port.onMessage.addListener(response => {
        if (!response?.ok) { finish(Error(response?.error || '本机助手返回错误')); return; }
        const result = response.result;
        if (type === 'health' && (result?.provider !== 'codex' || result?.auth !== 'chatgpt')) {
          finish(Error('本机助手版本不匹配，请重新安装本机助手。')); return;
        }
        finish(null, result);
      });
      port.onDisconnect.addListener(() => {
        const detail = chrome.runtime.lastError?.message || '';
        if (done) return;
        const setup = /not found|forbidden|permission|not registered|specified native/i.test(detail);
        finish(Error(setup ? '本机助手尚未安装或未授权此扩展，请按连接设置中的命令安装一次。' : '本机助手连接中断，请检查安装和 Codex 登录后重试。'));
      });
      signal?.addEventListener('abort', abort, {once: true});
      timeout = setTimeout(() => finish(Error('Codex 分类等待超时，已断开本机助手，请减少篇数后重试。')), 215000);
      port.postMessage({type, ...(data ? {data} : {})});
    } catch {
      finish(Error('无法启动本机助手，请重新加载扩展并按连接设置完成一次安装。'));
    }
  });
}
async function aiSaveSettings() {
  await chrome.storage.local.set({[`aiSettings:${aiAccount}`]: {rules: $('aiRules').value, unassigned: $('aiUnassigned').checked, limit: $('aiLimit').value}});
}
async function openAI() {
  if (aiGenerating || enqueuing) throw Error('请等待当前分类或加入待办结束后再打开。');
  if (!account) throw Error('请先连接页面，分别扫描收藏和专辑。');
  await refresh();
  if (aiAccount !== account) {
    aiRows = [];
    aiAccount = account;
    const state = await chrome.storage.local.get(`aiSettings:${account}`);
    const settings = state[`aiSettings:${account}`] || {};
    $('aiRules').value = settings.rules || '';
    $('aiUnassigned').checked = settings.unassigned !== false;
    $('aiLimit').value = settings.limit || '50';
    $('aiScope').value = selected.size ? 'selected' : 'filtered';
  }
  $('aiInstallCommand').textContent = `python3 -B install_native_host.py --extension-id ${chrome.runtime.id}`;
  $('aiBoards').textContent = sortedBoards().map(board => board.name).join('、') || '尚未扫描专辑';
  aiSay('先生成建议，再确认加入待办。无法判断的笔记归入「其他」。');
  aiCount(); renderAI();
  $('aiDialog').showModal();
}
function renderAI() {
  $('aiResults').replaceChildren();
  $('aiReview').hidden = !aiRows.length;
  for (const row of aiRows) {
    const item = document.createElement('div'); item.className = 'ai-result';
    const heading = document.createElement('div'); heading.className = 'ai-result-heading';
    const check = document.createElement('input'); check.type = 'checkbox'; check.checked = row.checked;
    check.setAttribute('aria-label', '加入待办：' + row.note.title);
    check.addEventListener('change', () => { row.checked = check.checked; aiControls(); });
    const title = document.createElement('button'); title.className = 'note-title'; title.textContent = row.note.title;
    title.title = '双击查看原帖'; title.addEventListener('dblclick', () => openNotePreview(row.note).catch(error => aiSay(error.message)));
    title.addEventListener('keydown', event => { if (event.key === 'Enter') openNotePreview(row.note).catch(error => aiSay(error.message)); });
    heading.append(check, title);
    const board = document.createElement('select'); board.setAttribute('aria-label', '目标专辑：' + row.note.title);
    for (const optionBoard of sortedBoards()) {
      const option = document.createElement('option'); option.value = optionBoard.id; option.textContent = optionBoard.name; board.append(option);
    }
    board.value = row.boardId;
    board.addEventListener('change', () => { row.boardId = board.value; });
    const reason = document.createElement('p'); reason.className = 'hint';
    const same = inventory.boards.find(b => b.id === row.boardId)?.noteIds?.includes(row.note.id);
    reason.textContent = `${same ? '已在目标专辑 · ' : ''}${row.uncertain ? '判断不明确，建议其他 · ' : ''}${row.reason}`;
    item.append(heading, board, reason); $('aiResults').append(item);
  }
  aiControls();
}
async function generateAI() {
  if (aiGenerating) return;
  if (account !== aiAccount) throw Error('账号已变化，请关闭并重新打开 AI 分类。');
  await refresh();
  if (!membershipReady()) throw Error(membershipScanMessage());
  if (!canAppendJobs()) throw Error('请等待扫描或恢复结束后再生成分类建议。');
  RNOAI.otherBoard(inventory.boards);
  const limit = Number($('aiLimit').value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 2000) throw Error('本次篇数请输入 1–2000 的整数。');
  const notes = aiCandidates().slice(0, limit);
  if (!notes.length) throw Error('没有符合条件的笔记，可切换范围或取消「仅未归类」。');
  const requestAccount = account, boards = inventory.boards.map(({id, name}) => ({id, name}));
  const rules = $('aiRules').value;
  aiRows = []; aiGenerating = true; aiController = new AbortController(); renderAI();
  let processed = 0;
  try {
    aiSay('正在检查本机 Codex 登录…');
    await aiRequest('health', undefined, aiController.signal);
    await aiSaveSettings();
    for (let offset = 0; offset < notes.length; offset += 40) {
      if (aiController.signal.aborted) throw Error('已停止后续分类。');
      if (account !== requestAccount) throw Error('账号已变化，已停止后续分类。');
      aiSay(`正在生成建议 ${processed} / ${notes.length} 篇…`);
      const batch = notes.slice(offset, offset + 40);
      const result = await aiRequest('classify', {notes: batch.map(({id, title}) => ({id, title})), boards, rules}, aiController.signal);
      if (account !== requestAccount || aiController.signal.aborted) throw Error('分类已停止或账号已变化，请重新打开 AI 分类。');
      aiRows.push(...RNOAI.validateResults(result, batch, boards));
      processed += batch.length;
      renderAI();
    }
    aiSay(`已生成 ${processed} 篇建议。请检查目标专辑，取消不需要的项，再确认加入待办。`);
  } catch (error) {
    aiSay(`${error.message}${processed ? ` 已保留前 ${processed} 篇建议，可检查后加入待办。` : ''}`);
  } finally {
    aiGenerating = false; aiController = null; renderAI();
  }
}
async function confirmAI() {
  if (aiGenerating || enqueuing) return;
  if (account !== aiAccount) throw Error('账号已变化，请重新生成分类建议。');
  if (!canAppendJobs()) throw Error('请等待扫描或恢复结束后再加入待办。');
  const assignments = aiRows.filter(row => row.checked).map(row => ({noteId: row.note.id, boardId: row.boardId}));
  if (!assignments.length) throw Error('请至少勾选一篇分类建议。');
  enqueuing = true; renderJobs(); aiControls();
  try {
    const data = await chrome.storage.local.get(null);
    if (account !== aiAccount || !canAppendJobs(data.journal)) throw Error('账号或恢复状态已变化，请检查后再确认。');
    const freshCatalog = data[`catalog:${account}`], liveCatalog = data[`scan:${account}:notes`];
    const latestCatalog = liveCatalog && (!freshCatalog || liveCatalog.updatedAt > freshCatalog.updatedAt) ? liveCatalog : freshCatalog || liveCatalog || {records: []};
    const {update, skipped} = RNOAI.planJobs({account, assignments, catalog: latestCatalog,
      inventory: data[`boards:${account}`] || {boards: [], complete: false},
      jobs: Object.entries(data).filter(([key]) => key.startsWith('job:')).map(([, job]) => job), now: Date.now()});
    const count = Object.keys(update).length;
    await chrome.storage.local.set({...update, [`selection:${account}`]: []});
    selected.clear(); aiRows = []; renderAI();
    $('aiDialog').close();
    await refresh();
    say(`AI 分类已加入 ${count} 篇待办${skipped ? `，跳过 ${skipped} 篇已有任务、历史记录或已在目标专辑的笔记` : ''}。${active ? '新任务已追加到队尾。' : '到「待办」页点击开始执行。'}`);
  } finally {
    enqueuing = false; renderJobs(); aiControls();
  }
}
async function checkAIConnection() {
  $('aiCheck').disabled = true;
  $('aiConnectionStatus').textContent = '正在检查本机 Codex 连接…';
  try {
    const status = await aiRequest('health');
    await aiSaveSettings();
    $('aiConnectionStatus').textContent = '本机助手可用 · 按需启动 · ChatGPT 登录 · ' + status.model;
  } catch (error) {
    $('aiConnectionStatus').textContent = error.message;
  } finally {
    aiControls();
  }
}
const aiAction = (id, callback) => $(id).addEventListener('click', () => Promise.resolve().then(callback).catch(error => aiSay(error.message)));
action('aiOpen', openAI);
aiAction('aiGenerate', generateAI);
aiAction('aiConfirm', confirmAI);
aiAction('aiCheck', checkAIConnection);
aiAction('aiStop', () => aiController?.abort());
aiAction('aiClose', () => { aiController?.abort(); $('aiDialog').close(); });
aiAction('aiSelectAll', () => { aiRows.forEach(row => { row.checked = true; }); renderAI(); });
aiAction('aiSelectNone', () => { aiRows.forEach(row => { row.checked = false; }); renderAI(); });
$('aiDialog').addEventListener('cancel', event => { if (enqueuing) event.preventDefault(); else aiController?.abort(); });
for (const id of ['aiScope', 'aiLimit', 'aiUnassigned']) $(id).addEventListener('input', aiCount);
