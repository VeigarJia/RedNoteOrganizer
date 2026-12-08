const {test} = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');

test('space-separated keywords respect any and all matching', () => {
  assert.equal(C.matches('雅思口语提高技巧', '雅思 英语 口语', 'any'), true);
  assert.equal(C.matches('雅思口语提高技巧', '雅思 英语 口语', 'all'), false);
  assert.equal(C.matches('雅思英语口语提高技巧', '雅思 英语 口语', 'all'), true);
});
test('extra whitespace and full-width spaces do not create empty terms', () => {
  assert.deepEqual(C.keywords('  雅思　 英语\t口语  '), ['雅思', '英语', '口语']);
  assert.equal(C.matches('任意标题', '   ', 'all'), true);
});
test('previous comma-separated searches remain supported', () => {
  assert.equal(C.matches('雅思英语口语', '雅思，英语,口语', 'all'), true);
});
