// Qubit names: a small syntax, parsed once and drawn both in the editor (SVG) and
// in quantikz (TeX), so the two always agree. Pure functions, no DOM.
//
// A name is a run of letters, digits, Greek letters (ψ or \psi), spaces and
// ' + - , . ( ) with
//   x_1  x_{12}  x^2  x^{n}      a subscript / superscript (one character or braced)
//   |ψ⟩  |psi>  \ket{ψ}  \bra{φ}  a ket or bra around any of the above
// Anything else is refused, so no name can break the TeX or the drawing.

export const MAX_LABEL = 24;

const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ',
  tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};
const GREEK_TEX = Object.fromEntries(Object.entries(GREEK).map(([k, v]) => [v, `\\${k}`]));
const PLAIN = /[A-Za-z0-9'+\-,.() ]/;

// Parse a name into a tree: [{ text, tex } | { sub|sup|ket|bra: [...] }].
// Returns { items } or { error }.
export function parseLabel(src) {
  const s = String(src).trim();
  if (!s) return { error: 'a name cannot be empty' };
  if ([...s].length > MAX_LABEL) return { error: `a name is at most ${MAX_LABEL} characters` };
  let i = 0;
  const fail = (msg) => { throw new Error(msg); };
  // `until`: the character that ends this run (a closing brace, > or ⟩), if any
  const run = (until, depth) => {
    const items = [];
    // As in TeX, each base takes one subscript and one superscript; a run of primes
    // is a superscript, which a ^ may extend only right after it. Spaces do not
    // start a new base (TeX ignores them).
    let sub = false, sup = 'none', afterPrime = false;
    const base = () => { sub = false; sup = 'none'; };
    while (i < s.length && !until.includes(s[i])) {
      const ch = s[i];
      const prime = ch === "'";
      if (ch === '_' || ch === '^') {
        if (depth > 1) fail('a subscript cannot have its own subscript');
        if (ch === '_' && sub) fail('one subscript at a time: x_{12}, not x_1_2');
        if (ch === '^' && !(sup === 'none' || (sup === 'primes' && afterPrime))) fail('one superscript at a time: x^{ab}, not x^a^b');
        if (ch === '_') sub = true; else sup = 'done';
        i++;
        items.push({ [ch === '_' ? 'sub' : 'sup']: group(depth + 1) });
      } else if (prime) {
        if (!(sup === 'none' || (sup === 'primes' && afterPrime))) fail("a prime goes right after its letter: x'^2, not x^2'");
        sup = 'primes';
        items.push({ text: '′', tex: "'" }); i++;
      } else if (ch === '\\') {
        const m = /^\\([A-Za-z]+)/.exec(s.slice(i));
        if (!m) fail('a backslash starts a command, such as \\psi or \\ket{0}');
        i += m[0].length;
        if (Object.hasOwn(GREEK, m[1])) { base(); items.push({ text: GREEK[m[1]], tex: `\\${m[1]}` }); }
        else if (m[1] === 'ket' || m[1] === 'bra') {
          if (s[i] !== '{') fail(`\\${m[1]} takes its contents in braces`);
          i++;
          items.push({ [m[1]]: run('}', depth) });
          if (s[i] !== '}') fail('a { is not closed');
          i++;
          base();
        } else fail(`\\${m[1]} is not something a name can use`);
      } else if (ch === '|') {
        i++;
        const inner = run('>⟩', depth);
        if (s[i] !== '>' && s[i] !== '⟩') fail('a ket |… is closed with > or ⟩');
        i++;
        items.push({ ket: inner });
        base();
      } else if (Object.hasOwn(GREEK_TEX, ch)) {
        base();
        items.push({ text: ch, tex: GREEK_TEX[ch] }); i++;
      } else if (PLAIN.test(ch)) {
        if (ch !== ' ') base();
        items.push({ text: ch, tex: ch === ' ' ? '\\ ' : ch }); i++;
      } else fail(`“${ch}” cannot be used in a name`);
      afterPrime = prime;
    }
    return items;
  };
  // one character, or a braced run
  const group = (depth) => {
    if (s[i] === '{') {
      i++;
      const items = run('}', depth);
      if (s[i] !== '}') fail('a { is not closed');
      i++;
      return items;
    }
    const m = /^\\([A-Za-z]+)/.exec(s.slice(i));
    if (m && Object.hasOwn(GREEK, m[1])) { i += m[0].length; return [{ text: GREEK[m[1]], tex: `\\${m[1]}` }]; }
    const ch = s[i];
    if (ch && Object.hasOwn(GREEK_TEX, ch)) { i++; return [{ text: ch, tex: GREEK_TEX[ch] }]; }
    if (ch && ch !== ' ' && PLAIN.test(ch)) { i++; return [{ text: ch, tex: ch }]; }
    return fail('_ and ^ take one letter or digit, or more in braces: x_1, x_{12}');
  };
  try {
    const items = run('', 1);
    if (i < s.length) fail(`“${s[i]}” has nothing to close`);
    return { items };
  } catch (e) {
    return { error: e.message };
  }
}

export const labelError = (s) => parseLabel(s).error || null;

// TeX for the inside of $…$.
export function labelTex(items) {
  return items.map((it) => {
    if (it.sub) return `_{${labelTex(it.sub)}}`;
    if (it.sup) return `^{${labelTex(it.sup)}}`;
    if (it.ket) return `\\ket{${labelTex(it.ket)}}`;
    if (it.bra) return `\\bra{${labelTex(it.bra)}}`;
    return it.tex;
  }).join('');
}

// A flat list of pieces for drawing: [{ text, shift }], shift 0 on the line, 1 a
// subscript, -1 a superscript.
export function labelPieces(items, shift = 0) {
  const out = [];
  for (const it of items) {
    if (it.sub) out.push(...labelPieces(it.sub, 1));
    else if (it.sup) out.push(...labelPieces(it.sup, -1));
    else if (it.ket) out.push({ text: '|', shift }, ...labelPieces(it.ket, shift), { text: '⟩', shift });
    else if (it.bra) out.push({ text: '⟨', shift }, ...labelPieces(it.bra, shift), { text: '|', shift });
    else out.push({ text: it.text, shift });
  }
  // merge neighbours on the same level
  return out.reduce((acc, p) => {
    const last = acc[acc.length - 1];
    if (last && last.shift === p.shift) last.text += p.text;
    else acc.push({ ...p });
    return acc;
  }, []);
}

// A name as plain text, for tooltips and prose: what is drawn, with _ and ^ before
// the scripts (|ψ_1⟩, x_{12}, x′^2).
export function labelPlain(items) {
  return labelPieces(items).map((p) => {
    if (!p.shift) return p.text;
    const t = [...p.text].length > 1 ? `{${p.text}}` : p.text;
    return (p.shift === 1 ? '_' : '^') + t;
  }).join('');
}

// An OpenQASM identifier made from a name, for aliases and registers: Greek
// spelled out, kets and bras dropped, scripts and spaces joined with _
// (|ψ_1⟩ → psi_1, anc 1 → anc_1, x' → xp). The caller keeps it unique.
export function labelIdent(src) {
  const parsed = parseLabel(src);
  const LATIN = Object.fromEntries(Object.entries(GREEK).map(([k, v]) => [v, k]));
  const flat = (items) => items.map((it) => {
    if (it.sub || it.sup) return `_${flat(it.sub || it.sup)}`;
    if (it.ket || it.bra) return flat(it.ket || it.bra);
    if (it.text === '′') return 'p';
    return LATIN[it.text] || it.text;
  }).join('');
  let id = (parsed.items ? flat(parsed.items) : String(src)).replace(/[^A-Za-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  if (!id) id = 'q';
  if (/^\d/.test(id)) id = `q${id}`;
  return id;
}
