(function (root) {
  function originalDetails(job) {
    const ids = job.originalBoards || [];
    const details = job.originalBoardDetails || [];
    if (ids.some(id => !details.some(board => board.id === id && board.name))) throw Error('原专辑详情缺失，请重新扫描后再执行');
    return ids.map(id => details.find(board => board.id === id));
  }
  async function restore(job, adapter) {
    if (job.action === 'uncollect' && job.stage === 'uncollect-confirmed') {
      await adapter.setSaved(false);
      if (await adapter.saved() !== false) throw Error('尚未确认取消收藏状态');
      return;
    }
    await adapter.setSaved(true);
    if (await adapter.saved() !== true) throw Error('仍无法确认已收藏');
    const originals = originalDetails(job);
    if (originals.length) {
      // Reset any uncertain target membership, then reconstruct the snapshot.
      // The persisted journal remains in place throughout this recovery pair.
      await adapter.setSaved(false);
      await adapter.setSaved(true);
      for (const board of originals) await adapter.addToBoard(board);
      if (await adapter.saved() !== true) throw Error('恢复原专辑后无法确认收藏状态');
    }
  }
  async function execute(job, adapter, store) {
    const uncollect = job.action === 'uncollect';
    let journal = null, attemptedBoard = false;
    const finish = async (status, message) => {
      const result = {...job, status, message, updatedAt: Date.now()};
      await store.job(result);
      return result;
    };
    // Always inspect before changing anything. Unknown state is an error.
    const initialSaved = await adapter.saved();
    if (initialSaved !== true) return finish('failed', initialSaved === false ? '执行前页面显示未收藏，未修改收藏。' : '执行前无法识别收藏状态，未修改收藏。');
    if (!uncollect && job.originalBoards.includes(job.board.id)) return finish('skipped', '已经在目标专辑中，保留原收藏。');
    try { originalDetails(job); }
    catch (error) { return finish('failed', error.message); }
    try {
      journal = {...job, stage: 'before-unsave', updatedAt: Date.now()};
      await store.journal(journal); // Persist before the first reversible mutation.
      await adapter.setSaved(false);
      if (uncollect) {
        if (await adapter.saved() !== false) throw Error('无法确认取消收藏状态');
        journal.stage = 'uncollect-confirmed';
        await store.journal(journal);
        await store.uncollect(job.note.id);
        const result = await finish('success', '已确认取消收藏，并更新本地收藏及专辑记录。');
        await store.journal(null);
        return result;
      }
      journal.stage = 'restore-save';
      await store.journal(journal);
      await adapter.setSaved(true); // A pause request never interrupts this pair.
      journal.stage = 'add-board';
      await store.journal(journal);
      attemptedBoard = true;
      await adapter.addToBoard(job.board);
      if (await adapter.saved() !== true) throw Error('入夹后无法确认收藏状态');
      await store.membership(job.note.id, job.board.id);
      const result = await finish('success', job.originalBoards.length ? '已确认移动到目标专辑。' : '已确认重新收藏及加入专辑。');
      await store.journal(null);
      return result;
    } catch (error) {
      if (uncollect && journal?.stage === 'uncollect-confirmed') {
        // The requested cancellation succeeded. Preserve that intent across a
        // local-storage failure instead of re-saving an intentionally removed note.
        await store.journal({...journal, error: error.message});
        return finish('recovery', '已确认取消收藏，但本地记录未同步完成，请点击恢复以完成同步。' + error.message);
      }
      let restored = false, restoreError = '';
      try { await restore(job, adapter); restored = true; }
      catch (e) { restoreError = e.message; }
      if (attemptedBoard || job.originalBoards.length) await store.invalidate();
      let savedNow = false;
      try { savedNow = await adapter.saved() === true; } catch { /* Keep recovery journal. */ }
      const detail = restored ? (job.originalBoards.length ? '已恢复收藏及原专辑归属。请重新扫描后重试。' : '已确认收藏保留。') : (savedNow ? '收藏已保留，原专辑归属尚未确认，请先点击恢复。' : '收藏状态未确认，必须先恢复。') + restoreError;
      const result = await finish(restored ? 'failed' : 'recovery', `${error.message}。${detail}`);
      if (restored) await store.journal(null);
      else if (journal) await store.journal({...journal, stage: 'recovery-required', error: result.message});
      return result;
    }
  }
  root.RNOTransaction = {execute, restore};
  if (typeof module !== 'undefined') module.exports = {execute, restore};
})(globalThis);
