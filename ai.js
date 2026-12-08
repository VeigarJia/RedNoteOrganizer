(function (root) {
  'use strict';
  const queuedStatuses = ['pending', 'running', 'failed', 'recovery'];
  function otherBoard(boards) {
    const matches = boards.filter(board => board.name.trim() === '其他');
    if (matches.length !== 1) throw Error('请先在小红书创建唯一的「其他」专辑，再重新扫描专辑。');
    return matches[0];
  }
  function candidates(notes, jobs, boards, unassigned) {
    const queued = new Set(jobs.filter(job => queuedStatuses.includes(job.status)).map(job => job.note.id));
    const assigned = new Set(boards.flatMap(board => board.noteIds || []));
    return notes.filter(note => !queued.has(note.id) && (!unassigned || !assigned.has(note.id)));
  }
  function validateResults(response, notes, boards) {
    const other = otherBoard(boards);
    const known = new Set(boards.map(board => board.id)), seen = new Set();
    if (!Array.isArray(response?.items) || response.items.length !== notes.length) throw Error('AI 分类结果不完整，请重试。');
    const ids = new Set(notes.map(note => note.id));
    const items = new Map();
    for (const item of response.items) {
      if (!item || !ids.has(item.noteId) || seen.has(item.noteId) || !known.has(item.boardId) || typeof item.uncertain !== 'boolean' || typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 500) throw Error('AI 分类结果与本批笔记或专辑不匹配，请重试。');
      seen.add(item.noteId);
      items.set(item.noteId, {...item, boardId: item.uncertain ? other.id : item.boardId});
    }
    return notes.map(note => ({note, ...items.get(note.id), checked: true}));
  }
  function planJobs({account, assignments, catalog, inventory, jobs, now}) {
    if (!inventory.complete || !inventory.boards.every(board => board.complete)) throw Error('专辑归属已变化，请重新核对专辑后再确认。');
    const notes = new Map(catalog.records.map(note => [note.id, note]));
    const boards = new Map(inventory.boards.map(board => [board.id, board]));
    const currentJobs = jobs.filter(job => job.account === account);
    const queued = new Set(currentJobs.filter(job => queuedStatuses.includes(job.status)).map(job => job.note.id));
    const existing = new Map(currentJobs.map(job => [job.id, job]));
    const update = {}, seen = new Set();
    let skipped = 0, nextTime = currentJobs.reduce((max, job) => Math.max(max, job.createdAt || 0), now - 1);
    for (const assignment of assignments) {
      const note = notes.get(assignment.noteId), board = boards.get(assignment.boardId);
      if (!note || !board || seen.has(note.id)) throw Error('笔记或目标专辑已变化，请重新生成分类建议。');
      seen.add(note.id);
      const id = `${account}:${note.id}:${board.id}`, previous = existing.get(id);
      if (queued.has(note.id) || board.noteIds?.includes(note.id) || (previous && previous.status !== 'skipped')) { skipped++; continue; }
      update[`job:${id}`] = {id, account, note, board: {id: board.id, name: board.name, url: board.url}, action: 'organize',
        status: 'pending', createdAt: ++nextTime, updatedAt: now};
    }
    return {update, skipped};
  }
  const api = {otherBoard, candidates, validateResults, planJobs};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RNOAI = api;
})(globalThis);
