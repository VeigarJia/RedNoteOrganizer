/* Shared pure helpers. No network requests or account credentials. */
(function (root) {
  const normalize = text => String(text || '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
  const keywords = text => String(text || '').split(/[\s,，;；]+/).map(normalize).filter(Boolean);
  const matches = (title, query, mode = 'any') => {
    const terms = keywords(query), value = normalize(title);
    return !terms.length || (mode === 'all' ? terms.every(k => value.includes(k)) : terms.some(k => value.includes(k)));
  };
  function noteId(href) {
    try {
      const url = new URL(href, 'https://www.xiaohongshu.com');
      if (url.origin !== 'https://www.xiaohongshu.com') return null;
      const patterns = [/^\/explore\/([a-f\d]{24})(?:\/|$)/i, /^\/user\/profile\/[a-f\d]{24}\/([a-f\d]{24})(?:\/|$)/i, /^\/board\/[a-f\d]{24}\/([a-f\d]{24})(?:\/|$)/i];
      return patterns.map(re => url.pathname.match(re)?.[1]).find(Boolean) || null;
    } catch { return null; }
  }
  function boardId(href) {
    try {
      const url = new URL(href, 'https://www.xiaohongshu.com');
      return url.origin === 'https://www.xiaohongshu.com' ? url.pathname.match(/^\/board\/([a-f\d]{24})\/?$/i)?.[1] || null : null;
    } catch { return null; }
  }
  function mergeNotes(old, incoming) {
    const map = new Map(old.map(n => [n.id, n]));
    for (const note of incoming) {
      const previous = map.get(note.id);
      map.set(note.id, {...previous, ...note, title: note.title || previous?.title || '无标题笔记'});
    }
    return [...map.values()];
  }
  function collectState(href, className = '', ariaPressed = null) {
    const symbol = String(href || '').split('#').pop()?.toLowerCase();
    if (['collected', 'collect-active', 'icon-collected', 'star-filled'].includes(symbol)) return true;
    if (['collect', 'icon-collect', 'star'].includes(symbol)) return false;
    if (ariaPressed === 'true') return true;
    if (ariaPressed === 'false') return false;
    // Unknown styles must never cause a blind toggle.
    return null;
  }
  const api = {normalize, keywords, matches, noteId, boardId, mergeNotes, collectState};
  root.RNO = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
