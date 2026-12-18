// Qubit names: what the syntax accepts, and how it is drawn and typeset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLabel, labelTex, labelPieces, labelError, labelPlain } from '../src/labels.js';

const tex = (s) => labelTex(parseLabel(s).items);
const drawn = (s) => labelPieces(parseLabel(s).items).map((p) => (p.shift === 1 ? `_${p.text}` : p.shift ? `^${p.text}` : p.text)).join('');

test('names: plain text, scripts, Greek, kets and bras', () => {
  assert.equal(tex('anc 1'), 'anc\\ 1');
  assert.equal(tex('x_1'), 'x_{1}');
  assert.equal(tex('x_{12}^2'), 'x_{12}^{2}');
  assert.equal(tex('|ψ⟩'), '\\ket{\\psi}');
  assert.equal(tex('|\\psi_1>'), '\\ket{\\psi_{1}}');
  assert.equal(tex('\\bra{φ}'), '\\bra{\\phi}');
  assert.equal(drawn('|\\psi_1>'), '|ψ_1⟩');
  assert.equal(drawn('\\ket{0}'), '|0⟩');
  assert.equal(drawn('x^2_a'), 'x^2_a');
  // fine in TeX: primes, a prime then ^, one of each script, a new base after a space-free run
  for (const s of ["x''", "x'^2", "x'_1", 'x^2_1', 'x_1y_2', '|a>_1', "\\ket{0}'"]) assert.equal(labelError(s), null, s);
});

test('names: anything that could break the TeX or the drawing is refused', () => {
  for (const s of ['', ' ', 'a&b', '50%', 'a#b', '$x$', '\\input{x}', '\\\\', '{', 'x}', 'x_', '|a', '<b>', 'q_{a_b}', 'x'.repeat(25),
    // what TeX calls a double subscript or superscript
    'x_1_2', 'x^a^b', "x^2'", "x'_1'", 'x^2 ^3', '|a>_1_2']) {
    assert.ok(labelError(s), `${JSON.stringify(s)} should be refused`);
  }
});

test('names as plain text', () => {
  const plain = (s) => labelPlain(parseLabel(s).items);
  assert.equal(plain('|ψ_1>'), '|ψ_1⟩');
  assert.equal(plain('|psi>'), '|psi⟩');
  assert.equal(plain('x_{12}'), 'x_{12}');
  assert.equal(plain("x'^2"), 'x′^2');
  assert.equal(plain('anc 1'), 'anc 1');
  assert.equal(plain('\\bra{\\phi}'), '⟨φ|');
});
