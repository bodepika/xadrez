import {
  parseFen, makeFen, setupPosition, defaultPosition, parseSan, makeSanAndPlay, parseUci, normalizeMove,
  parsePgn, startingPosition, parseVariant, makeVariant, parseSquare, makeSquare, kingCastlesTo,
} from './vendor/chessops.js';

const $ = (id) => document.getElementById(id);
// chessops rules name -> engine UCI_Variant name
const UCI_VARIANT = {
  chess: 'chess', antichess: 'giveaway', atomic: 'atomic', kingofthehill: 'kingofthehill',
  '3check': '3check', racingkings: 'racingkings', horde: 'horde',
};
const GLYPH = { king: '♚', queen: '♛', rook: '♜', bishop: '♝', knight: '♞', pawn: '♟' };
const MATE = 10000;

// The line shown on the board: positions[i] -> moves[i] -> positions[i+1]; evals[i] belongs to positions[i].
let variant = 'chess';
let positions = [defaultPosition('chess')];
let moves = [];
let evals = [];
let idx = 0;
let flipped = false;
let selected = null;
let targets = new Map();
let best = null; // { pos, lines: [info], move }
let running = null; // promise of the current engine search
let abort = false;
let busy = false;

// ---------- engine ----------
const wasm = typeof WebAssembly === 'object' && WebAssembly.validate(Uint8Array.of(0, 0x61, 0x73, 0x6d, 1, 0, 0, 0));
const engine = new Worker(wasm ? 'engine/stockfish.wasm.js' : 'engine/stockfish.js');
engine.postMessage('uci');

// White-perspective score; mate in N moves becomes +-(10000 - 2N).
function parseInfo(line, turn) {
  const s = / score (cp|mate) (-?\d+)/.exec(line);
  if (!s) return null;
  const v = +s[2];
  const cp = s[1] === 'cp' ? v : Math.sign(v) * (MATE - 2 * Math.abs(v));
  return {
    depth: +(/ depth (\d+)/.exec(line)?.[1] ?? 0),
    multipv: +(/ multipv (\d+)/.exec(line)?.[1] ?? 1),
    cp: turn === 'white' ? cp : -cp,
    pv: line.split(' pv ')[1].trim().split(' '),
  };
}

// Resolves with the engine's best move (UCI) or null.
function run(pos, depth, multipv, onInfo, searchmoves = '') {
  const turn = pos.turn;
  return (running = new Promise((resolve) => {
    engine.onmessage = (e) => {
      const l = String(e.data);
      if (l.startsWith('bestmove')) {
        running = null;
        const u = l.split(' ')[1];
        resolve(u && u !== '(none)' ? u : null);
      } else if (l.includes(' pv ') && !l.includes('bound')) { // bound lines are partial aspiration results
        const info = parseInfo(l, turn);
        if (info) onInfo(info);
      }
    };
    for (const c of [
      `setoption name UCI_Variant value ${UCI_VARIANT[variant]}`,
      `setoption name MultiPV value ${multipv}`,
      'ucinewgame', // clear the hash so repeated searches of a position agree
      `position fen ${makeFen(pos.toSetup())}`,
      `go depth ${depth}${searchmoves && ' searchmoves ' + searchmoves}`,
    ]) engine.postMessage(c);
  }));
}

async function stopSearch() {
  abort = true;
  if (running) {
    engine.postMessage('stop');
    await running;
  }
}

// ---------- helpers ----------
const fmt = (cp) => Math.abs(cp) === MATE ? '#' : Math.abs(cp) >= MATE - 1000
  ? (cp < 0 ? '-' : '') + 'M' + (MATE - Math.abs(cp)) / 2
  : (cp > 0 ? '+' : '') + (cp / 100).toFixed(2);

// Square the king visually lands on (chessops encodes castling as king takes own rook).
function shownTo(pos, mv) {
  const pc = pos.board.get(mv.from);
  return pc?.role === 'king' && pos.board.get(mv.to)?.color === pc.color
    ? kingCastlesTo(pc.color, mv.to > mv.from ? 'h' : 'a')
    : mv.to;
}

// Legal destinations of a piece: shown square -> actual move target.
function legalTargets(pos, from) {
  const map = new Map();
  for (const to of pos.dests(from)) map.set(shownTo(pos, { from, to }), to);
  return map;
}

// SAN for a UCI principal variation, with move numbers.
function pvSan(pos, pv, max = 10) {
  const p = pos.clone();
  const out = [];
  for (const u of pv.slice(0, max)) {
    const mv = parseUci(u);
    if (!mv || !p.isLegal(mv)) break;
    const num = p.turn === 'white' ? `${p.fullmoves}. ` : out.length ? '' : `${p.fullmoves}... `;
    out.push(num + makeSanAndPlay(p, normalizeMove(p, mv)));
  }
  return out.join(' ');
}

const bestSan = (pos, uci) => pvSan(pos, [uci], 1).replace(/^\d+\.+ /, '');

function showError(id, e) { $(id).textContent = e ? (e.message ?? String(e)) : ''; }

// ---------- state changes ----------
function reset(pos) {
  positions = [pos]; moves = []; evals = []; idx = 0; best = null;
  selected = null; targets = new Map();
  render();
}

function play(mv) {
  const p = positions[idx].clone();
  const to = shownTo(p, mv);
  const san = makeSanAndPlay(p, mv);
  positions.length = idx + 1;
  moves.length = idx;
  evals.length = Math.min(evals.length, idx + 1);
  positions.push(p);
  moves.push({ san, from: mv.from, to });
  idx++;
  best = null; selected = null; targets = new Map();
  render();
}

function goTo(i) {
  idx = Math.max(0, Math.min(positions.length - 1, i));
  selected = null; targets = new Map();
  render();
}

// ---------- rendering ----------
function render() {
  const pos = positions[idx];
  const last = moves[idx - 1];
  let html = '';
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const f = flipped ? 7 - c : c;
      const rk = flipped ? r : 7 - r;
      const sq = rk * 8 + f;
      const pc = pos.board.get(sq);
      const cls = ['sq', (f + rk) % 2 ? 'light' : 'dark'];
      if (sq === selected) cls.push('sel');
      if (last && (sq === last.from || sq === last.to)) cls.push('last');
      if (targets.has(sq)) cls.push('dest', ...(pc ? ['cap'] : []));
      html += `<div class="${cls.join(' ')}" data-sq="${sq}"${c === 0 ? ` data-r="${rk + 1}"` : ''}${r === 7 ? ` data-f="${'abcdefgh'[f]}"` : ''}>`
        + (pc ? `<span class="pc ${pc.color}">${GLYPH[pc.role]}︎</span>` : '') + '</div>';
    }
  }
  $('board').innerHTML = html;

  let status;
  if (pos.isEnd()) {
    const w = pos.outcome()?.winner;
    status = 'Fim de jogo: ' + (w ? (w === 'white' ? 'brancas vencem' : 'pretas vencem') : 'empate');
  } else {
    status = (pos.turn === 'white' ? 'Brancas' : 'Pretas') + ' jogam · lance ' + pos.fullmoves + (pos.isCheck() ? ' · xeque' : '');
  }
  $('status').textContent = status;
  $('btnTurn').textContent = 'Vez de: ' + (pos.turn === 'white' ? 'brancas' : 'pretas');
  if (document.activeElement !== $('fen')) $('fen').value = makeFen(pos.toSetup());
  $('promo').hidden = true;

  renderBest();
  renderMoves();
  renderEval();
}

function drawArrow(uci) {
  const svg = $('arrow');
  svg.innerHTML = '';
  if (!uci) return;
  const pt = (s) => {
    const sq = parseSquare(s);
    const f = sq & 7, r = sq >> 3;
    return [(flipped ? 7 - f : f) + 0.5, (flipped ? r : 7 - r) + 0.5];
  };
  const [x1, y1] = pt(uci.slice(0, 2));
  const [x2, y2] = pt(uci.slice(2, 4));
  const len = Math.hypot(x2 - x1, y2 - y1), ux = (x2 - x1) / len, uy = (y2 - y1) / len;
  const hx = x2 - ux * 0.35, hy = y2 - uy * 0.35; // base of the arrow head
  svg.innerHTML = `<g fill="#c9b98f" stroke="#c9b98f" opacity=".85">
    <line x1="${x1}" y1="${y1}" x2="${hx}" y2="${hy}" stroke-width=".16" stroke-linecap="round"/>
    <polygon stroke="none" points="${x2},${y2} ${hx - uy * 0.22},${hy + ux * 0.22} ${hx + uy * 0.22},${hy - ux * 0.22}"/></g>`;
}

function renderBest() {
  const b = best && best.pos === positions[idx] ? best : null;
  $('lines').innerHTML = b ? b.lines.map((l) =>
    `<li><b>${fmt(l.cp)}</b> <small>p${l.depth}</small> ${pvSan(b.pos, l.pv)}</li>`).join('') : '';
  $('depthText').textContent = b?.lines[0] ? `(profundidade ${b.lines[0].depth})` : '';
  drawArrow(b && (b.move ?? b.lines[0]?.pv[0]));
  $('btnPlayBest').disabled = busy || !b?.move;
}

function renderEval() {
  const e = evals[idx];
  $('evalText').textContent = e ? fmt(e.cp) : '—';
  $('evalfill').style.height = (e ? 50 + 50 * (2 / (1 + Math.exp(-e.cp / 400)) - 1) : 50) + '%';
  $('evalbar').classList.toggle('flip', flipped);
}

// Winning chances in [-1, 1] (lichess formula), so +15 -> +12 in a won game is not flagged.
const wc = (cp) => 2 / (1 + Math.exp(-0.00368208 * Math.max(-1000, Math.min(1000, cp)))) - 1;

// Mark for move i by the mover's drop in winning chances, or null when not analysed.
function classify(i) {
  const a = evals[i], b = evals[i + 1];
  if (!a || !b) return null;
  if (a.played === undefined) return '';
  // Best line vs. the played move, both searched from the same position at the same depth.
  const loss = (wc(a.cp) - wc(a.played)) * (positions[i].turn === 'white' ? 1 : -1);
  return loss >= 0.3 ? '?? Capivarada' : loss >= 0.2 ? '? Erro' : loss >= 0.1 ? '?! Imprecisão' : '';
}

function renderMoves() {
  $('moves').innerHTML = moves.map((m, i) => {
    const p = positions[i];
    const num = p.turn === 'white' ? `${p.fullmoves}. ` : i === 0 ? `${p.fullmoves}... ` : '';
    const mark = classify(i);
    const bestMove = mark && evals[i].best && bestSan(p, evals[i].best);
    const ev = evals[i + 1] ? fmt(evals[i + 1].cp) : '';
    return `<button class="mv${i + 1 === idx ? ' cur' : ''}" data-i="${i + 1}">${num}${m.san} <small>${ev}`
      + (mark ? ` <span class="q">${mark}</span>` : '')
      + (bestMove && bestMove !== m.san ? ` · melhor: ${bestMove}` : '') + '</small></button>';
  }).join('');
}

function setBusy(b) {
  busy = b;
  $('btnBest').disabled = $('btnAll').disabled = b;
  $('btnStop').disabled = !b;
  $('btnPlayBest').disabled = b || !best?.move;
}

// ---------- board interaction ----------
function choose(from, to) {
  const pos = positions[idx];
  const rank = to >> 3;
  if (pos.board.get(from)?.role !== 'pawn' || (rank !== 0 && rank !== 7)) return play({ from, to });
  const roles = ['queen', 'rook', 'bishop', 'knight', ...(variant === 'antichess' ? ['king'] : [])];
  const promo = $('promo');
  promo.innerHTML = roles.map((r) => `<button data-role="${r}">${GLYPH[r]}︎</button>`).join('');
  promo.onclick = (e) => {
    const role = e.target.closest('button')?.dataset.role;
    if (role) play({ from, to, promotion: role });
  };
  promo.hidden = false;
}

$('board').onclick = (e) => {
  const el = e.target.closest('.sq');
  if (!el) return;
  const sq = +el.dataset.sq;
  if (selected !== null && targets.has(sq)) return choose(selected, targets.get(sq));
  const pos = positions[idx];
  const pc = pos.board.get(sq);
  const mine = pc && pc.color === pos.turn && !pos.isEnd();
  selected = mine ? sq : null;
  targets = mine ? legalTargets(pos, sq) : new Map();
  render();
};

$('btnPrev').onclick = () => goTo(idx - 1);
$('btnNext').onclick = () => goTo(idx + 1);
document.addEventListener('keydown', (e) => {
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  if (e.key === 'ArrowLeft') goTo(idx - 1);
  if (e.key === 'ArrowRight') goTo(idx + 1);
});
$('moves').onclick = (e) => {
  const b = e.target.closest('.mv');
  if (b) goTo(+b.dataset.i);
};
$('btnFlip').onclick = () => { flipped = !flipped; render(); };
$('btnUndo').onclick = () => {
  if (moves.length === 0) return;
  moves.pop(); positions.pop(); evals.length = Math.min(evals.length, positions.length);
  best = null; goTo(positions.length - 1);
};
$('btnReset').onclick = async () => { await stopSearch(); reset(defaultPosition(variant)); };
$('variant').onchange = async (e) => {
  await stopSearch();
  variant = e.target.value;
  showError('fenErr'); showError('pgnErr');
  reset(defaultPosition(variant));
};

// ---------- position setup ----------
async function loadSetup(getSetup) {
  await stopSearch();
  try {
    reset(setupPosition(variant, getSetup()).unwrap());
    showError('fenErr');
  } catch (e) {
    showError('fenErr', new Error('FEN inválido: ' + (e.message || e)));
  }
}
$('btnFen').onclick = () => loadSetup(() => parseFen($('fen').value.trim()).unwrap());
$('btnTurn').onclick = () => loadSetup(() => {
  const s = positions[idx].toSetup();
  s.turn = s.turn === 'white' ? 'black' : 'white';
  s.epSquare = undefined;
  return s;
});

// ---------- best move ----------
$('btnBest').onclick = async () => {
  const pos = positions[idx], at = idx;
  if (pos.isEnd()) return;
  abort = false; setBusy(true);
  const b = (best = { pos, lines: [] });
  const move = await run(pos, +$('depth').value, 3, (info) => { b.lines[info.multipv - 1] = info; renderBest(); });
  b.move = move;
  if (b.lines[0] && positions[at] === pos) evals[at] = { cp: b.lines[0].cp, best: move };
  setBusy(false);
  render();
};
$('btnStop').onclick = stopSearch;
$('btnPlayBest').onclick = () => {
  const pos = positions[idx];
  if (best?.pos !== pos || !best.move) return;
  play(normalizeMove(pos, parseUci(best.move)));
};

// ---------- game analysis ----------
$('btnPgn').onclick = async () => {
  await stopSearch();
  showError('pgnErr');
  try {
    const game = parsePgn($('pgn').value)[0];
    if (!game) throw new Error('PGN vazio.');
    if (!game.headers.has('Variant')) {
      const v = makeVariant(variant);
      if (v) game.headers.set('Variant', v);
    }
    const rules = parseVariant(game.headers.get('Variant')) ?? 'chess';
    if (!UCI_VARIANT[rules]) throw new Error('Modalidade não suportada: ' + rules);
    let p = startingPosition(game.headers).unwrap();
    const ps = [p], ms = [];
    let warn = '';
    for (const node of game.moves.mainline()) {
      const mv = parseSan(p, node.san);
      if (!mv) { warn = `Lance ilegal no PGN: ${node.san} (carregado até aqui).`; break; }
      const q = p.clone();
      const to = shownTo(q, mv);
      ms.push({ san: makeSanAndPlay(q, mv), from: mv.from, to });
      ps.push(p = q);
    }
    variant = rules; $('variant').value = rules;
    positions = ps; moves = ms; evals = []; best = null;
    goTo(0);
    if (warn) showError('pgnErr', new Error(warn));
  } catch (e) {
    showError('pgnErr', new Error('PGN inválido: ' + (e.message || e)));
  }
};

$('btnAll').onclick = async () => {
  const snap = positions.slice();
  abort = false; setBusy(true);
  $('progress').hidden = false;
  for (let i = 0; i < snap.length && !abort; i++) {
    $('bar').max = snap.length; $('bar').value = i;
    $('progText').textContent = `Analisando posição ${i + 1} de ${snap.length}`;
    const pos = snap[i];
    let e;
    if (pos.isEnd()) {
      const w = pos.outcome()?.winner;
      e = { cp: w ? (w === 'white' ? MATE : -MATE) : 0 };
    } else {
      let cp = 0, played = cp;
      const depth = +$('depth').value;
      const move = await run(pos, depth, 1, (info) => { cp = info.cp; });
      e = { cp, best: move };
      const m = moves[i] && normalizeMove(pos, parseSan(pos, moves[i].san));
      let legal = 0;
      for (const ds of pos.allDests().values()) legal += [...ds].length;
      if (m && legal > 1) {
        // Engine move format: castling as king to g/c file, not king-takes-rook.
        const uci = makeSquare(m.from) + makeSquare(shownTo(pos, m)) + (m.promotion ? { queen: 'q', rook: 'r', bishop: 'b', knight: 'n', king: 'k' }[m.promotion] : '');
        played = cp;
        if (uci !== move && !abort) await run(pos, depth, 1, (info) => { played = info.cp; }, uci);
        e.played = played;
      }
    }
    if (abort || positions[i] !== pos) break; // stopped, or the line was edited meanwhile
    evals[i] = e;
    renderMoves(); renderEval();
  }
  $('progress').hidden = true;
  setBusy(false);
};

render();
