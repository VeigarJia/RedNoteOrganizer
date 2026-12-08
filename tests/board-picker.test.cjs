const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture() {
  const select = {value: '', children: [], replacements: 0,
    replaceChildren(...options) { this.children = options; this.value = options[0]?.value || ''; this.replacements++; }};
  const context = vm.createContext({document: {getElementById: id => id === 'board' ? select : undefined, createElement: () => ({})}});
  vm.runInContext(fs.readFileSync(require.resolve('../panel.js'), 'utf8').split('function action(')[0], context);
  vm.runInContext("account = 'first'; inventory = {boards:[{id:'a',name:'英语'},{id:'b',name:'旅行'}]};", context);
  return {select, call: code => vm.runInContext(code, context)};
}

test('progress-only refreshes preserve the option nodes and current choice', () => {
  const f = fixture();
  f.call("renderBoardOptions('a')");
  const options = [...f.select.children];
  f.select.value = 'b';
  f.call("inventory.boards[0].noteIds = ['note']; inventory.boards[0].expected = 20; renderBoardOptions('a'); renderBoardOptions('a');");
  assert.equal(f.select.replacements, 1);
  assert.equal(f.select.value, 'b');
  assert.ok(options.every((option, index) => f.select.children[index] === option));
});
test('actual board changes update the choices while preserving a valid selection', () => {
  const f = fixture();
  f.call("renderBoardOptions('b'); inventory.boards[1].name = '旅行与生活'; renderBoardOptions('a');");
  assert.equal(f.select.value, 'b');
  assert.equal(f.select.children.find(option => option.value === 'b').textContent, '旅行与生活');
  assert.equal(f.select.replacements, 2);
  f.call("inventory.boards.pop(); renderBoardOptions('a')");
  assert.equal(f.select.value, '');
});
test('account changes restore that account choice instead of reusing the previous selection', () => {
  const f = fixture();
  f.call("renderBoardOptions('a'); account = 'second'; renderBoardOptions('b');");
  assert.equal(f.select.value, 'b');
  assert.equal(f.select.replacements, 2);
});
