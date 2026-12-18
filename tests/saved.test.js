import test from 'node:test';
import assert from 'node:assert/strict';
import { readSaved, putSaved, dropSaved, savedNameError, MAX_SAVED_NAME } from '../src/saved.js';

test('saved circuits: newest first, a name saved again replaces the old one', () => {
  let list = readSaved(null);
  assert.deepEqual(list, []);
  list = putSaved(list, 'bell', 'c=a', 't1');
  list = putSaved(list, ' ghz ', 'c=b', 't2');
  assert.deepEqual(list.map((e) => e.name), ['ghz', 'bell']);
  list = putSaved(list, 'bell', 'c=c', 't3');
  assert.deepEqual(list, [{ name: 'bell', fragment: 'c=c', at: 't3' }, { name: 'ghz', fragment: 'c=b', at: 't2' }]);
  assert.deepEqual(readSaved(JSON.stringify(list)), list);
  assert.deepEqual(dropSaved(list, 'bell').map((e) => e.name), ['ghz']);
});

test('saved circuits: broken storage reads as an empty list, bad entries are skipped', () => {
  assert.deepEqual(readSaved('{nope'), []);
  assert.deepEqual(readSaved('{"a":1}'), []);
  assert.deepEqual(readSaved('[null, {"name":""}, {"name":"x"}, {"name":"ok","fragment":"c=a","at":"t"}]').map((e) => e.name), ['ok']);
});

test('saved circuits: names', () => {
  assert.ok(savedNameError('  '));
  assert.ok(savedNameError('x'.repeat(MAX_SAVED_NAME + 1)));
  assert.equal(savedNameError('my circuit'), null);
});
