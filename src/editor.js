// The WYSIWYG circuit canvas: SVG rendering and pointer/keyboard interaction.
//
// The editor never mutates the circuit it is shown directly. Every change goes
// through `host.commit(fn)`, which snapshots the circuit for undo, applies `fn`
// to it and re-renders; while dragging, the same edit is applied to a clone to
// show a live preview.

import {
  GATES, makeOp, numQubits, locate, opQubits, opSpan, isBox, findOp, fits,
  placeOp, replaceOp, removeOp, removeQubit, trimCols, ensureCbit, clone,
  drawnApart, insertCol, isHidden, displayRows, setHidden, opVisible, labelOf,
} from './model.js';
import { parseLabel, labelPieces } from './labels.js';

const ROW = 52;          // distance between wires
const TOP = 40;          // y of the first wire
const LEFT = 76;         // x where the first column starts, unless the labels need more
const MINW = 52;         // minimal column width
const BOX = 34;          // gate box height
const EXTRA_COLS = 3;    // empty columns drawn after the circuit

const SERIF = `'Latin Modern Roman', 'CMU Serif', 'Palatino Linotype', Palatino, Georgia, serif`;
const MONO = 'ui-monospace, Menlo, Consolas, monospace';
const EXPORT_CSS = `
.wire, .link { stroke: #000; stroke-width: 1.3; }
.box, .nctrl, .oplus { fill: #fff; stroke: #000; stroke-width: 1.4; }
.ctrl { fill: #000; }
.oplusx, .swapx, .meter { stroke: #000; stroke-width: 1.4; fill: none; }
.barrier { stroke: #666; stroke-width: 1.6; stroke-dasharray: 5 4; }
.glabel { font: 17px ${SERIF}; fill: #000; }
.glabel .sub { font-size: 12px; } .glabel .rest { font-size: 13px; }
.qlabel { font: 16px ${SERIF}; fill: #000; } .qlabel .idx { font-size: 11px; }
.dots { font: 20px ${SERIF}; fill: #000; }
.cbit, .tidx, .cond { font: 10px ${MONO}; fill: #555; }`.replace(/\n/g, ' ');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export const prettyExpr = (e) => e.replace(/\bpi\b/g, 'π').replace(/\btheta\b/g, 'θ').replace(/\bphi\b/g, 'φ')
  .replace(/\blambda\b/g, 'λ').replace(/\bgamma\b/g, 'γ').replace(/\s*\*\s*/g, '·');

// Text pieces of a gate label: [main, subscript, rest].
export function labelParts(op) {
  const def = Object.hasOwn(GATES, op.gate) && GATES[op.gate];
  let main = def ? def.label : op.gate;
  const sub = def && def.sub ? def.sub : '';
  let rest = '';
  if (op.inv) rest += '†';
  if (op.pow != null) rest += `^${prettyExpr(String(op.pow))}`;
  if (op.params.length) rest += `(${op.params.map(prettyExpr).join(', ')})`;
  return [main, sub, rest];
}

const textWidth = (s, px) => [...s].length * px;

// What a wire's label says: [{ text, shift }] as labelPieces gives them, from the
// qubit's own name or else its register name and index.
export function wireLabel(c, q) {
  const own = labelOf(c, q);
  const parsed = own != null && parseLabel(own);
  if (parsed && parsed.items) return labelPieces(parsed.items);
  const l = locate(c.qregs, q);
  return [{ text: l.reg.name, shift: 0 }, { text: String(l.idx), shift: 1 }];
}

const piecesWidth = (pieces) => pieces.reduce((w, p) => w + textWidth(p.text, p.shift ? 6.5 : 9), 0);

// SVG text content for label pieces: subscripts and superscripts as tspans.
const BASELINE = { 0: 0, 1: 4, '-1': -6 };
function piecesSvg(pieces) {
  let y = 0;
  return pieces.map((p) => {
    const dy = BASELINE[p.shift] - y;
    y = BASELINE[p.shift];
    return `<tspan${p.shift ? ' class="idx"' : ''}${dy ? ` dy="${dy}"` : ''}>${esc(p.text)}</tspan>`;
  }).join('');
}

function opWidth(op) {
  if (op.gate === 'barrier') return 16;
  if (op.gate === 'swap') return 24;
  if (op.gate === 'measure' || op.gate === 'reset') return BOX + 4;
  if (op.controls.length && (op.gate === 'x' || op.gate === 'z') && op.targets.length === 1) return 26;
  const [m, s, r] = labelParts(op);
  return Math.max(BOX, textWidth(m, 10.5) + textWidth(s, 7.5) + textWidth(r, 8.2) + 16);
}

// ---------------------------------------------------------------- editing

// Whether a palette tool is placed by dragging from its first qubit to its second.
export const spansTwo = (tool) => tool.kind === 'cnot' || tool.kind === 'cz' || tool.kind === 'ccx' ||
  (tool.kind === 'gate' && !!GATES[tool.gate] && GATES[tool.gate].qubits === 2);

// What a palette tool creates when dropped on qubit q. Returns an op, or a
// string explaining why it cannot be placed. A two-qubit tool goes from q (the
// control) to q2 (the target), or to a neighbour of q when q2 is not given.
export function opFromTool(tool, q, c, q2) {
  const n = numQubits(c);
  const pair = () => (q2 != null && q2 !== q ? [q, q2] : q + 1 < n ? [q, q + 1] : [q - 1, q]);
  switch (tool.kind) {
    case 'gate': {
      const def = GATES[tool.gate];
      const nq = (def && def.qubits) || 1;
      if (nq === 2 && n < 2) return 'this gate needs two qubits';
      return makeOp(tool.gate, nq === 2 ? pair().sort((a, b) => a - b) : [q]);
    }
    case 'cnot':
    case 'cz': {
      if (n < 2) return 'a controlled gate needs two qubits';
      const [a, b] = pair();
      const [ctl, tgt] = a === q ? [a, b] : [b, a];
      return makeOp(tool.kind === 'cnot' ? 'x' : 'z', [tgt], { controls: [{ q: ctl, neg: false }] });
    }
    case 'ccx': {
      if (n < 3) return 'a Toffoli gate needs three qubits';
      let ctl2, tgt;
      if (q2 != null && q2 !== q) {
        // the second control goes between the two, or else just past the target
        const dir = Math.sign(q2 - q);
        tgt = q2;
        ctl2 = Math.abs(q2 - q) > 1 ? q + dir : q2 + dir >= 0 && q2 + dir < n ? q2 + dir : q - dir;
      } else {
        const lo = Math.min(q, n - 3);
        [q, ctl2, tgt] = [lo, lo + 1, lo + 2];
      }
      return makeOp('x', [tgt], { controls: [{ q, neg: false }, { q: ctl2, neg: false }] });
    }
    case 'measure': {
      return makeOp('measure', [q], { cbit: q });
    }
    case 'barrier':
      return makeOp('barrier', Array.from({ length: n }, (_, i) => i));
    case 'custom': {
      const nq = Math.max(1, Math.min(tool.qubits || 1, n));
      const start = Math.min(q, n - nq);
      return makeOp(tool.gate, Array.from({ length: nq }, (_, i) => start + i), { params: [...(tool.params || [])] });
    }
    default:
      return 'unknown tool';
  }
}

// Apply a drop of `drag` at `cell` to circuit `c` (mutated). Returns null on
// success or an error message.
export function applyDrop(c, drag, cell) {
  const n = numQubits(c);
  const off = !cell || cell.q < 0 || cell.q >= n;
  if (drag.kind === 'new') {
    if (off) return 'drop the gate onto a wire';
    if (drag.tool.kind === 'ctrl') return attachControl(c, cell, drag.tool.neg);
    const op = opFromTool(drag.tool, cell.q, c, drag.q2);
    if (typeof op === 'string') return op;
    if (op.gate === 'measure') ensureCbit(c, op.cbit);
    placeOp(c, op, cell.col);
    drag.createdId = op.id;
    return null;
  }
  const found = findOp(c, drag.id);
  if (!found) return 'operation vanished';
  const op = found.op;
  const part = drag.part;
  if (part.startsWith('c') || part.startsWith('t')) {
    // move a single control dot / target to the cell; the rest of the gate keeps
    // its qubits and follows into the column
    const isCtrl = part.startsWith('c');
    const i = +part.slice(1);
    const moved = clone(op);
    if (off) {
      if (!isCtrl) { removeOp(c, op.id); return null; }
      moved.controls.splice(i, 1);
      replaceOp(c, op.id, moved);
      return null;
    }
    const from = isCtrl ? op.controls[i].q : op.targets[i];
    // onto another part of the same gate: the two trade places
    const swap = (x) => (x === cell.q ? from : x);
    moved.targets = op.targets.map(swap);
    moved.controls = op.controls.map((k) => ({ ...k, q: swap(k.q) }));
    if (isCtrl) moved.controls[i].q = cell.q;
    else moved.targets[i] = cell.q;
    // the two qubits of a SWAP or R_XX/YY/ZZ are interchangeable: keep them in order
    if (Object.hasOwn(GATES, op.gate) && GATES[op.gate].qubits === 2) moved.targets.sort((p, q) => p - q);
    c.cols[found.col] = c.cols[found.col].filter((o) => o.id !== op.id);
    placeOp(c, moved, cell.col);
    trimCols(c);
    return null;
  }
  // move the whole operation
  if (off) { removeOp(c, op.id); return null; }
  const dq = cell.q - drag.grabQ;
  const moved = clone(op);
  if (op.gate === 'barrier' && dq !== 0) return 'edit the barrier qubits in the side panel';
  moved.targets = op.targets.map((x) => x + dq);
  moved.controls = op.controls.map((k) => ({ ...k, q: k.q + dq }));
  if (opQubits(moved).some((x) => x < 0 || x >= n)) return 'the gate would leave the circuit';
  c.cols[found.col] = c.cols[found.col].filter((o) => o.id !== op.id);
  placeOp(c, moved, cell.col);
  trimCols(c);
  return null;
}

function attachControl(c, cell, neg) {
  const col = c.cols[cell.col] || [];
  const candidates = col.filter((o) => !(GATES[o.gate] && GATES[o.gate].noCtrl) && !opQubits(o).includes(cell.q));
  if (!candidates.length) return 'drop a control onto a column that contains a gate';
  const dist = (o) => { const [lo, hi] = opSpan(o); return cell.q < lo ? lo - cell.q : cell.q - hi; };
  candidates.sort((a, b) => dist(a) - dist(b));
  const op = candidates[0];
  const moved = clone(op);
  moved.controls.push({ q: cell.q, neg: !!neg });
  replaceOp(c, op.id, moved);
  return null;
}

// A symmetric two-qubit gate drawn as one box over two neighbouring wires.
const pairOnNeighbours = (op) => op.targets.length === 2 && op.gate !== 'swap' && !drawnApart(op) &&
  Object.hasOwn(GATES, op.gate) && GATES[op.gate].qubits === 2;

// ---------------------------------------------------------------- editor

export class Editor {
  // host: { circuit(), commit(fn) -> error|null, select(id), selected(), toast(msg),
  //         editLabel(q, current name or null, rect of the label) }
  constructor(svg, host) {
    this.svg = svg;
    this.host = host;
    this.drag = null;
    this.tool = null;
    this.hover = null;
    this.geom = null;
    svg.addEventListener('pointerdown', (e) => this.onDown(e));
    svg.addEventListener('pointermove', (e) => { if (!this.drag) this.onHover(e); });
    svg.addEventListener('pointerleave', () => { if (!this.drag && this.hover) { this.hover = null; this.render(); } });
    svg.addEventListener('contextmenu', (e) => this.onContext(e));
    svg.addEventListener('dblclick', (e) => {
      const hit = this.hitPart(e.target);
      if (hit) this.host.focusProps?.();
    });
    this.onMove = (e) => this.dragMove(e);
    this.onUp = (e) => this.dragEnd(e);
  }

  // ---- geometry

  // `spare`: whether to add the empty columns the editor offers for dropping into
  layout(c, spare = true) {
    const n = numQubits(c);
    const { rows, rowOf } = displayRows(c);
    const ncols = spare ? Math.max(c.cols.length + EXTRA_COLS, 8) : Math.max(c.cols.length, 1);
    const widths = [];
    for (let i = 0; i < ncols; i++) {
      const col = c.cols[i] || [];
      // a column whose operations are all hidden closes up, as in the quantikz
      if (col.length && !col.some((o) => opVisible(c, o))) { widths.push(0); continue; }
      widths.push(Math.max(MINW, ...col.map((o) => opWidth(o) + 18)));
    }
    // room on the left for the widest label, clear of the × and ⋮ buttons
    let left = LEFT;
    for (const row of rows) if (row.q != null) left = Math.max(left, piecesWidth(wireLabel(c, row.q)) + 46);
    left = Math.ceil(left);
    const lefts = [];
    let x = left;
    for (const w of widths) { lefts.push(x); x += w; }
    const hasCond = c.cols.some((col) => col.some((o) => o.cond));
    const top = TOP + (hasCond ? 12 : 0);
    return {
      n, ncols, widths, lefts, top, rows, left,
      cx: (i) => lefts[i] + widths[i] / 2,
      y: (q) => top + rowOf[q] * ROW,         // of a qubit: hidden ones sit on their dots row
      yRow: (r) => top + r * ROW,
      width: x + 24,
      height: top + Math.max(0, rows.length - 1) * ROW + 44,
    };
  }

  cellAt(clientX, clientY) {
    const g = this.geom;
    const r = this.svg.getBoundingClientRect();
    const x = clientX - r.left, y = clientY - r.top;
    if (x < 0 || y < 0 || x > r.width || y > r.height) return null;
    let col = g.ncols - 1;
    for (let i = 0; i < g.ncols; i++) if (x < g.lefts[i] + g.widths[i]) { col = i; break; }
    if (x < g.left - 10) return null;
    const rf = (y - g.top) / ROW;
    const nr = g.rows.length;
    if (rf < -0.75 || rf > nr - 0.25) return null;
    let row = Math.max(0, Math.min(nr - 1, Math.round(rf)));
    // nothing can be placed on a row of dots: take the visible wire nearest the pointer
    if (g.rows[row].dots) {
      const toward = rf < row ? -1 : 1;
      row = g.rows[row + toward] && !g.rows[row + toward].dots ? row + toward : row - toward;
    }
    return { col, q: g.rows[row].q };
  }

  hitPart(el) {
    const p = el.closest && el.closest('[data-part]');
    if (!p) return null;
    const g = p.closest('[data-id]');
    return g ? { id: g.dataset.id, part: p.dataset.part, q: +p.dataset.q } : null;
  }

  // ---- rendering

  render(preview) {
    const c = preview ? preview.circuit : this.host.circuit();
    const g = (this.geom = this.layout(c));
    const sel = this.host.selected();
    const ghost = preview && preview.id;
    const parts = [];
    const n = g.n;
    // column guides
    for (let i = 0, k = 0; i < g.ncols; i++) {
      if (g.widths[i] && k++ % 2 === 0) parts.push(`<rect class="colband" x="${g.lefts[i]}" y="${g.top - ROW / 2}" width="${g.widths[i]}" height="${Math.max(g.rows.length, 1) * ROW}"/>`);
    }
    if (this.hover && !this.drag && this.tool && this.hover.q < n) {
      const h = this.hover;
      parts.push(`<rect class="hovercell" x="${g.lefts[h.col] + 2}" y="${g.y(h.q) - ROW / 2 + 3}" width="${g.widths[h.col] - 4}" height="${ROW - 6}" rx="6"/>`);
    }
    if (preview && preview.cell && preview.cell.q < n) {
      const h = preview.cell;
      parts.push(`<rect class="dropcell${preview.error ? ' bad' : ''}" x="${g.lefts[h.col] + 2}" y="${g.y(h.q) - ROW / 2 + 3}" width="${g.widths[h.col] - 4}" height="${ROW - 6}" rx="6"/>`);
    }
    parts.push(this.wires(c, g, true));
    // above the wires, between columns: insert an empty column there
    if (!preview) {
      const y0 = g.top - ROW / 2 + 2, y1 = g.yRow(Math.max(g.rows.length - 1, 0)) + ROW / 2;
      for (let i = 0; i < c.cols.length; i++) {
        if (!g.widths[i]) continue;
        const x = g.lefts[i];
        parts.push(`<g class="inscol" data-inscol="${i}"><title>insert an empty column here</title>` +
          `<line class="insline" x1="${x}" y1="${y0 + 7}" x2="${x}" y2="${y1}"/>` +
          `<rect class="hit" x="${x - 9}" y="${y0 - 9}" width="18" height="18"/>` +
          `<circle cx="${x}" cy="${y0}" r="6.5"/><path d="M${x - 3.5} ${y0}H${x + 3.5}M${x} ${y0 - 3.5}V${y0 + 3.5}"/></g>`);
      }
    }
    // operations
    c.cols.forEach((col, ci) => {
      for (const op of col) parts.push(this.renderOp(op, ci, g, op.id === sel, op.id === ghost ? (preview.error ? 'ghost bad' : 'ghost') : ''));
    });
    this.svg.setAttribute('width', g.width);
    this.svg.setAttribute('height', g.height);
    this.svg.setAttribute('viewBox', `0 0 ${g.width} ${g.height}`);
    this.svg.classList.toggle('armed', !!this.tool);
    this.svg.innerHTML = parts.join('');
  }

  // Wires and their labels; a run of hidden qubits is one row of dots, with no
  // wire. `controls`: the buttons to remove, hide and show qubits.
  wires(c, g, controls) {
    // plain text of a label, for tooltips
    const name = (q) => wireLabel(c, q).map((p) => (p.shift === 1 ? `_${p.text}` : p.shift ? `^${p.text}` : p.text)).join('');
    const L = g.left;
    return g.rows.map((row, r) => {
      const y = g.yRow(r);
      if (row.dots) {
        const a = name(row.dots[0]);
        const which = row.dots.length > 1 ? `${a}–${name(row.dots[row.dots.length - 1])}` : a;
        return `<g class="dots"${controls ? ` data-showq="${row.dots.join(',')}"` : ''}>` +
          (controls ? `<title>show ${esc(which)}</title><rect class="hit" x="${L - 44}" y="${y - ROW / 2 + 4}" width="36" height="${ROW - 8}"/>` : '') +
          `<text x="${L - 26}" y="${y + 8}" text-anchor="middle">⋮</text></g>`;
      }
      const label = `<text${controls ? ` class="lname" data-nameq="${row.q}"` : ''} x="${L - 16}" y="${y + 5}" text-anchor="end">` +
        `${controls ? '<title>click to rename</title>' : ''}${piecesSvg(wireLabel(c, row.q))}</text>`;
      const wire = `<line class="wire" x1="${L - 8}" y1="${y}" x2="${g.width - 10}" y2="${y}"/>`;
      if (!controls) return `${wire}<g class="qlabel">${label}</g>`;
      return `${wire}<g class="qlabel" data-q="${row.q}">${label}` +
        `<g class="qdel" data-delq="${row.q}" transform="translate(12 ${y})"><title>remove this qubit</title><circle r="8"/><path d="M-3.5-3.5L3.5 3.5M3.5-3.5L-3.5 3.5"/></g>` +
        `<g class="qdel" data-hideq="${row.q}" transform="translate(12 ${y - 19})"><title>hide this qubit under ⋮</title><circle r="8"/><path class="dot" d="M0-4v0M0 0v0M0 4v0"/></g></g>`;
    }).join('');
  }

  // The circuit alone, as a standalone SVG document: no column guides, hover,
  // selection or delete buttons, and its own stylesheet in fixed light colours,
  // so it looks the same pasted anywhere. Returns { svg, width, height }.
  exportSvg() {
    const c = this.host.circuit();
    const g = this.layout(c, false);
    const parts = [this.wires(c, g, false)];
    c.cols.forEach((col, ci) => { for (const op of col) parts.push(this.renderOp(op, ci, g, false, '')); });
    const body = parts.join('').replace(/<rect class="hit"[^>]*\/>/g, '').replace(/ data-[a-z]+="[^"]*"/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${g.width}" height="${g.height}" viewBox="0 0 ${g.width} ${g.height}">` +
      `<style>${EXPORT_CSS}</style><rect width="100%" height="100%" fill="#fff"/>${body}</svg>`;
    return { svg, width: g.width, height: g.height };
  }

  renderOp(op, ci, g, selected, extra) {
    const c = this.host.circuit();
    if (!opVisible(c, op)) return '';
    const shown = (q) => !isHidden(c, q);
    const x = g.cx(ci);
    const y = g.y;
    const out = [];
    const [lo, hi] = opSpan(op);
    const w = opWidth(op);
    // what is drawn spans the visible parts only; see `stubs` below for the rest
    const vis = opQubits(op).filter(shown);
    const [ytop, ybot] = [Math.min(...vis.map(y)), Math.max(...vis.map(y))];
    let bbox = [x - w / 2, ytop - BOX / 2, w, ybot - ytop + BOX];

    if (op.gate === 'barrier') {
      const y0 = y(lo) - ROW / 2 + 6, y1 = y(hi) + ROW / 2 - 6;
      out.push(`<rect class="hit" data-part="b" data-q="${lo}" x="${x - 8}" y="${y0}" width="16" height="${y1 - y0}"/>`);
      out.push(`<line class="barrier" x1="${x}" y1="${y0}" x2="${x}" y2="${y1}"/>`);
      bbox = [x - 8, y0, 16, y1 - y0];
    } else {
      if (ybot > ytop) out.push(`<line class="link" x1="${x}" y1="${ytop}" x2="${x}" y2="${ybot}"/>`);
      // A part on a hidden qubit beyond the visible ones: a short stub toward its
      // dots, stopping well short of them, so that two operations reaching into the
      // same dots from above and below do not look like one.
      const ty = op.targets.filter(shown).map(y);
      const symbol = op.gate === 'swap' || (op.controls.length && ['x', 'z'].includes(op.gate) && op.targets.length === 1);
      const boxAt = (yy) => !symbol && ty.length > 0 &&
        (drawnApart(op) ? ty.includes(yy) : yy >= Math.min(...ty) && yy <= Math.max(...ty));
      for (const yy of new Set(opQubits(op).filter((q) => !shown(q)).map(y))) {
        const from = yy < ytop ? ytop : yy > ybot ? ybot : null;
        if (from == null) continue;
        // past wires in between, the line runs in full up to the wire next to the dots
        const dir = Math.sign(yy - from);
        const near = yy - dir * ROW;
        if (near !== from) out.push(`<line class="link" x1="${x}" y1="${from}" x2="${x}" y2="${near}"/>`);
        const len = (near === from && boxAt(from) ? BOX / 2 : 7) + 11;
        out.push(`<line class="link" x1="${x}" y1="${near}" x2="${x}" y2="${near + dir * len}"/>`);
      }
      // body hit area spanning the whole operation
      out.push(`<rect class="hit" data-part="b" data-q="${op.targets[0]}" x="${bbox[0]}" y="${bbox[1]}" width="${bbox[2]}" height="${bbox[3]}"/>`);
      if (op.gate === 'swap') {
        op.targets.forEach((t, i) => {
          if (shown(t)) out.push(`<g data-part="t${i}" data-q="${t}" class="part"><rect class="hit" x="${x - 11}" y="${y(t) - 11}" width="22" height="22"/>` +
            `<path class="swapx" d="M${x - 7} ${y(t) - 7}L${x + 7} ${y(t) + 7}M${x + 7} ${y(t) - 7}L${x - 7} ${y(t) + 7}"/></g>`);
        });
      } else if (!op.targets.some(shown)) {
        // the target is hidden: only the controls and the line into the dots are drawn
      } else if (op.controls.length && op.gate === 'x' && op.targets.length === 1) {
        const t = op.targets[0];
        out.push(`<g data-part="t0" data-q="${t}" class="part"><circle class="oplus" cx="${x}" cy="${y(t)}" r="11"/>` +
          `<path class="oplusx" d="M${x - 11} ${y(t)}H${x + 11}M${x} ${y(t) - 11}V${y(t) + 11}"/></g>`);
      } else if (op.controls.length && op.gate === 'z' && op.targets.length === 1) {
        const t = op.targets[0];
        out.push(`<g data-part="t0" data-q="${t}" class="part"><rect class="hit" x="${x - 10}" y="${y(t) - 10}" width="20" height="20"/>` +
          `<circle class="ctrl" cx="${x}" cy="${y(t)}" r="5.5"/></g>`);
      } else if (op.gate === 'measure') {
        const t = op.targets[0];
        const yy = y(t);
        out.push(`<g data-part="b" data-q="${t}" class="part"><rect class="box" x="${x - BOX / 2}" y="${yy - BOX / 2}" width="${BOX}" height="${BOX}"/>` +
          `<path class="meter" d="M${x - 11} ${yy + 7}A12 12 0 0 1 ${x + 11} ${yy + 7}M${x} ${yy + 7}L${x + 7} ${yy - 9}"/></g>`);
        if (op.cbit != null) {
          const cl = locate(this.host.circuit().cregs, op.cbit);
          if (cl) out.push(`<text class="cbit" x="${x + BOX / 2 + 2}" y="${yy + BOX / 2 + 9}">${esc(cl.reg.name)}[${cl.idx}]</text>`);
        }
      } else if (op.gate === 'reset') {
        const t = op.targets[0];
        out.push(`<g data-part="b" data-q="${t}" class="part"><rect class="box" x="${x - w / 2}" y="${y(t) - BOX / 2}" width="${w}" height="${BOX}"/>` +
          `<text class="glabel" x="${x}" y="${y(t) + 6}" text-anchor="middle">|0⟩</text></g>`);
      } else if (drawnApart(op)) {
        const [m, s, r] = labelParts(op);
        for (const t of op.targets.filter(shown)) {
          out.push(`<g data-part="t${op.targets.indexOf(t)}" data-q="${t}" class="part"><rect class="box" x="${x - w / 2}" y="${y(t) - BOX / 2}" width="${w}" height="${BOX}"/>` +
            `<text class="glabel" x="${x}" y="${y(t) + 6}" text-anchor="middle">${esc(m)}${s ? `<tspan class="sub" dy="4">${esc(s)}</tspan>` : ''}${r ? `<tspan class="rest"${s ? ' dy="-4"' : ''}>${esc(r)}</tspan>` : ''}</text></g>`);
        }
      } else {
        const tlo = Math.min(...op.targets.filter(shown)), thi = Math.max(...op.targets.filter(shown));
        const [m, s, r] = labelParts(op);
        const yc = (y(tlo) + y(thi)) / 2;
        // the box of a controlled single-target gate is its target, dragged on its own
        const bpart = op.controls.length && op.targets.length === 1 ? 't0' : 'b';
        out.push(`<g data-part="${bpart}" data-q="${op.targets[0]}" class="part"><rect class="box" x="${x - w / 2}" y="${y(tlo) - BOX / 2}" width="${w}" height="${y(thi) - y(tlo) + BOX}"/>` +
          `<text class="glabel" x="${x}" y="${yc + 6}" text-anchor="middle">${esc(m)}${s ? `<tspan class="sub" dy="4">${esc(s)}</tspan>` : ''}${r ? `<tspan class="rest"${s ? ' dy="-4"' : ''}>${esc(r)}</tspan>` : ''}</text></g>`);
        if (pairOnNeighbours(op) && op.targets.every(shown)) {
          // each half of the box drags its own end; the band around the label, the gate
          const mid = (y(op.targets[0]) + y(op.targets[1])) / 2;
          op.targets.forEach((t, i) => {
            const [y0, y1] = y(t) < mid ? [y(t) - BOX / 2, mid - 9] : [mid + 9, y(t) + BOX / 2];
            out.push(`<rect class="hit" data-part="t${i}" data-q="${t}" x="${x - w / 2}" y="${y0}" width="${w}" height="${y1 - y0}"/>`);
          });
        }
        if (isBox(op)) {
          const contiguous = thi - tlo + 1 === op.targets.length;
          const ordered = op.targets.every((t, i) => i === 0 || t > op.targets[i - 1]);
          if (!contiguous || !ordered) {
            op.targets.forEach((t, i) => shown(t) && out.push(`<text class="tidx" x="${x - w / 2 + 3}" y="${y(t) + 4}">${i}</text>`));
          }
        }
      }
      op.controls.forEach((k, i) => {
        if (shown(k.q)) out.push(`<g data-part="c${i}" data-q="${k.q}" class="part"><rect class="hit" x="${x - 10}" y="${y(k.q) - 10}" width="20" height="20"/>` +
          `<circle class="${k.neg ? 'nctrl' : 'ctrl'}" cx="${x}" cy="${y(k.q)}" r="5.5"/></g>`);
      });
    }
    if (op.cond) out.push(`<text class="cond" x="${x}" y="${y(lo) - BOX / 2 - 5}" text-anchor="middle">if ${esc(op.cond)}</text>`);
    if (selected) out.unshift(`<rect class="selbox" x="${bbox[0] - 5}" y="${bbox[1] - 5}" width="${bbox[2] + 10}" height="${bbox[3] + 10}" rx="7"/>`);
    return `<g class="op ${extra}" data-id="${op.id}">${out.join('')}</g>`;
  }

  // ---- tools

  setTool(tool) {
    this.tool = tool;
    this.render();
  }

  onHover(e) {
    const cell = this.tool ? this.cellAt(e.clientX, e.clientY) : null;
    const same = (a, b) => (a && b ? a.col === b.col && a.q === b.q : a === b);
    if (!same(cell, this.hover)) { this.hover = cell; this.render(); }
  }

  // ---- dragging

  // Start dragging a palette tool (called by the UI on pointerdown in the palette).
  beginNew(tool, e, label) {
    this.startDrag({ kind: 'new', tool, x0: e.clientX, y0: e.clientY, label }, e);
  }

  startDrag(drag, e) {
    this.drag = { ...drag, moved: false, cell: null };
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onUp);
    e.preventDefault();
  }

  onDown(e) {
    if (e.button !== 0) return;
    const vis = e.target.closest && e.target.closest('[data-hideq], [data-showq]');
    if (vis) {
      const hide = 'hideq' in vis.dataset;
      const qs = (hide ? vis.dataset.hideq : vis.dataset.showq).split(',').map(Number);
      const err = this.host.commit((c) => setHidden(c, qs, hide));
      if (err) this.host.toast(err);
      return;
    }
    // a click on a wire's label renames the qubit (the field lives outside the SVG,
    // which is redrawn all the time)
    const lname = e.target.closest && e.target.closest('[data-nameq]');
    if (lname && !this.tool) {
      e.preventDefault();
      const q = +lname.dataset.nameq;
      this.host.editLabel?.(q, labelOf(this.host.circuit(), q), lname.getBoundingClientRect());
      return;
    }
    const ins = e.target.closest && e.target.closest('[data-inscol]');
    if (ins) {
      const err = this.host.commit((c) => insertCol(c, +ins.dataset.inscol));
      if (err) this.host.toast(err);
      return;
    }
    const del = e.target.closest && e.target.closest('[data-delq]');
    if (del) {
      const q = +del.dataset.delq;
      const err = this.host.commit((c) => {
        if (numQubits(c) <= 1) return 'a circuit needs at least one qubit';
        removeQubit(c, q);
        return null;
      });
      if (err) this.host.toast(err);
      return;
    }
    const hit = this.hitPart(e.target);
    if (hit) {
      // a gate moves by as many wires as the pointer does, from wherever it was grabbed
      const at = this.cellAt(e.clientX, e.clientY);
      this.startDrag({ kind: 'op', id: hit.id, part: hit.part, grabQ: at ? at.q : hit.q, x0: e.clientX, y0: e.clientY }, e);
      return;
    }
    if (this.tool) {
      const cell = this.cellAt(e.clientX, e.clientY);
      if (cell && spansTwo(this.tool) && numQubits(this.host.circuit()) > 1) {
        // press on the control, drag to the target
        this.startDrag({ kind: 'span', tool: this.tool, from: cell, q2: null, shift: e.shiftKey, x0: e.clientX, y0: e.clientY }, e);
        return;
      }
      if (cell) {
        const drag = { kind: 'new', tool: this.tool };
        const err = this.host.commit((c) => applyDrop(c, drag, cell));
        if (err) this.host.toast(err);
        else if (drag.createdId && !e.shiftKey) this.host.select(drag.createdId);
        if (!e.shiftKey && this.tool.kind !== 'ctrl') this.host.setTool(null);
      }
      return;
    }
    this.host.select(null);
  }

  dragMove(e) {
    const d = this.drag;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 5) return;
    d.moved = true;
    this.host.showGhost?.(d.kind === 'new' ? d.label : null, e);
    const cell = this.cellAt(e.clientX, e.clientY);
    const same = d.cell && cell && d.cell.col === cell.col && d.cell.q === cell.q;
    if (d.started && (same || (!d.cell && !cell))) return;
    d.started = true;
    d.cell = cell;
    if (d.kind === 'span') {
      // the column stays where the press was; only the qubit follows the pointer
      if (cell) d.q2 = cell.q;
      const c = clone(this.host.circuit());
      const probe = { kind: 'new', tool: d.tool, q2: d.q2 };
      const error = applyDrop(c, probe, d.from);
      if (error) this.render({ circuit: this.host.circuit(), cell: d.from, error });
      else this.render({ circuit: c, id: probe.createdId, cell: d.from });
      return;
    }
    if (d.kind === 'new' && !cell) { this.render(); return; }
    const c = clone(this.host.circuit());
    const probe = { ...d };
    const error = applyDrop(c, probe, cell);
    const id = d.kind === 'new' ? probe.createdId : d.id;
    if (error) this.render({ circuit: this.host.circuit(), id: d.id, cell, error });
    else this.render({ circuit: c, id, cell });
  }

  dragEnd(e) {
    const d = this.drag;
    this.drag = null;
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('pointercancel', this.onUp);
    this.host.showGhost?.(null);
    if (e.type === 'pointercancel') { this.render(); return; }
    if (d.kind === 'span') {
      // a click without dragging pairs the qubit with its neighbour
      const drag = { kind: 'new', tool: d.tool, q2: d.moved ? d.q2 : null };
      const err = this.host.commit((c) => applyDrop(c, drag, d.from));
      if (err) this.host.toast(err);
      else if (!d.shift) this.host.select(drag.createdId);
      if (!d.shift) this.host.setTool(null);
      this.render();
      return;
    }
    if (!d.moved) {
      if (d.kind === 'new') this.host.setTool(this.tool && this.tool.key === d.tool.key ? null : d.tool);
      else this.host.select(d.id);
      this.render();
      return;
    }
    const cell = this.cellAt(e.clientX, e.clientY);
    if (d.kind === 'new' && !cell) { this.render(); return; }
    const err = this.host.commit((c) => applyDrop(c, d, cell));
    if (err) this.host.toast(err);
    else this.host.select(d.kind === 'new' ? d.createdId : (findOp(this.host.circuit(), d.id) ? d.id : null));
    this.render();
  }

  onContext(e) {
    const hit = this.hitPart(e.target);
    if (!hit) return;
    e.preventDefault();
    this.host.commit((c) => {
      const f = findOp(c, hit.id);
      if (!f) return null;
      if (hit.part.startsWith('c')) {
        const moved = clone(f.op);
        moved.controls.splice(+hit.part.slice(1), 1);
        replaceOp(c, f.op.id, moved);
      } else removeOp(c, hit.id);
      return null;
    });
  }

  // Keyboard moves of the selected operation.
  nudge(id, dcol, dq) {
    return this.host.commit((c) => {
      const f = findOp(c, id);
      if (!f) return null;
      const n = numQubits(c);
      let moved;
      // up and down step over hidden qubits, to the next wire that is drawn
      for (let step = dq; ; step += dq) {
        moved = clone(f.op);
        moved.targets = moved.targets.map((x) => x + step);
        moved.controls = moved.controls.map((k) => ({ ...k, q: k.q + step }));
        if (opQubits(moved).some((x) => x < 0 || x >= n)) return 'the gate would leave the circuit';
        if (!dq || !isHidden(c, moved.targets[0])) break;
      }
      let col = f.col + dcol;
      if (col < 0) return null;
      c.cols[f.col] = c.cols[f.col].filter((o) => o.id !== id);
      // hop over columns where it does not fit, rather than inserting new ones
      while (dcol && col < c.cols.length && !fits(c, col, moved)) col += dcol;
      if (col < 0) col = 0;
      placeOp(c, moved, col);
      trimCols(c);
      return null;
    });
  }
}
