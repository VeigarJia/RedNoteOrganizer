// A single global lease prevents two windows from modifying saves simultaneously.
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true}).catch(console.error);
let serial = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!['lease.claim', 'lease.renew', 'lease.release'].includes(message.type)) return;
  serial = serial.catch(() => {}).then(async () => {
    const {lease} = await chrome.storage.local.get('lease');
    const now = Date.now();
    if (message.type === 'lease.claim') {
      const replacedDocument = sender.tab?.id === lease?.tabId && sender.documentId && lease?.documentId && sender.documentId !== lease.documentId;
      if (lease && lease.expires > now && lease.token !== message.token && !replacedDocument) return {ok: false, error: '另一个整理操作正在进行，请先暂停它。'};
      await chrome.storage.local.set({lease: {token: message.token, tabId: sender.tab?.id, documentId: sender.documentId, expires: now + 120000}});
    } else if (lease?.token === message.token) {
      if (message.type === 'lease.release') await chrome.storage.local.remove('lease');
      else await chrome.storage.local.set({lease: {...lease, expires: now + 120000}});
    }
    return {ok: true};
  });
  serial.then(respond, error => respond({ok: false, error: error.message}));
  return true;
});
