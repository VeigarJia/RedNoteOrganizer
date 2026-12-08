const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const C = require('../core.js');

function fixture() {
  const opened = [];
  const context = vm.createContext({URL, RNO: C, chrome: {tabs: {create: async value => { opened.push(value); }}}});
  vm.runInContext(fs.readFileSync(require.resolve('../panel.js'), 'utf8').split('function action(')[0], context);
  return {opened, open: note => {
    context.note = note;
    return vm.runInContext('openNotePreview(note)', context);
  }};
}
test('note preview opens a new active tab preserving the scanned URL parameters', async () => {
  const f = fixture(), id = 'a'.repeat(24);
  const url = `https://www.xiaohongshu.com/explore/${id}?xsec_token=test-token&xsec_source=pc_user`;
  await f.open({id, url});
  assert.equal(f.opened.length, 1);
  assert.equal(f.opened[0].url, url);
  assert.equal(f.opened[0].active, true);
});
test('external or mismatched note URLs cannot open a preview', async () => {
  const f = fixture(), id = 'a'.repeat(24);
  for (const url of [`https://example.com/explore/${id}`, `https://www.xiaohongshu.com/explore/${'b'.repeat(24)}`]) {
    await assert.rejects(f.open({id, url}), /只允许|不匹配/);
  }
  assert.equal(f.opened.length, 0);
});
