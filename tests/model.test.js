import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyCircuit, setHidden, displayRows, removeQubit, insertCol, setLabel } from '../src/model.js';
import { parseQasm } from '../src/qasm.js';
import { circuitToFragment, fragmentToCircuit } from '../src/links.js';

test('hidden qubits: runs become one row, and indices follow removals', () => {
  const c = emptyCircuit(6);
  assert.equal(setHidden(c, [1, 2, 4], true), null);
  assert.deepEqual(displayRows(c).rows, [{ q: 0 }, { dots: [1, 2] }, { q: 3 }, { dots: [4] }, { q: 5 }]);
  assert.deepEqual(displayRows(c).rowOf, [0, 1, 1, 2, 3, 4]);
  removeQubit(c, 0);
  assert.deepEqual(c.hidden, [0, 1, 3]);
  assert.match(setHidden(c, [2, 4], true), /at least one/);
  assert.deepEqual(c.hidden, [0, 1, 3], 'a refused change changes nothing');
  setHidden(c, [0, 1, 3], false);
  assert.equal(c.hidden, undefined);
  // deleting the last visible qubit shows the rest rather than nothing
  const d = emptyCircuit(2);
  setHidden(d, [1], true);
  removeQubit(d, 0);
  assert.equal(d.hidden, undefined);
});

test('an inserted empty column stays where it was put', () => {
  const c = parseQasm('OPENQASM 3.0; include "stdgates.inc"; qubit[1] q; h q[0]; x q[0];').circuit;
  assert.equal(insertCol(c, 1), null);
  assert.deepEqual(c.cols.map((col) => col.map((o) => o.gate)), [['h'], [], ['x']]);
  assert.match(insertCol(c, 3) || '', /no column/);
  // and a link keeps it
  const back = fragmentToCircuit(circuitToFragment(c)).circuit;
  assert.deepEqual(back.cols.map((col) => col.map((o) => o.gate)), [['h'], [], ['x']]);
});

test('qubit names: set, refused, cleared, and shifted when a qubit goes', () => {
  const c = emptyCircuit(4);
  assert.equal(setLabel(c, 1, 'a'), null);
  assert.equal(setLabel(c, 3, '|ψ⟩'), null);
  assert.match(setLabel(c, 2, 'a&b') || '', /cannot be used/);
  assert.match(setLabel(c, 4, 'b') || '', /no such qubit/);
  removeQubit(c, 0);
  assert.deepEqual(c.labels, { 0: 'a', 2: '|ψ⟩' });
  removeQubit(c, 0);
  assert.deepEqual(c.labels, { 1: '|ψ⟩' });
  assert.equal(setLabel(c, 1, ''), null);
  assert.equal(c.labels, undefined);
});
