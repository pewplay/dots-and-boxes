/* Dots and Boxes by PewPlay — original PewPlay game, revised.
   Rules, board sizes (3x3 to 6x6 boxes), colours (coral red vs blue
   on notebook paper) and the computer levels are kept from the
   original: players draw one line between neighbouring dots, closing
   the fourth side of a box claims it and earns another line, most
   boxes wins. Easy sometimes misses a box and sometimes opens one,
   Medium takes boxes, plays safe and gives away as little as it can,
   Hard counts the whole greedy chain before sacrificing.
   Shell rebuilt on the common PewPlay UI: vs Computer (Easy/Medium/
   Hard), 2 players on one device and Online (common lobby, host
   arbitrates). Dots and Boxes is turn-based, so there is no
   pewplay-net.js / latency rule 4a and no lag-test: the board is
   public, the guest sends only the line it wants to draw and the host
   validates turn and edge, then broadcasts the board. Zero-bar HUD on
   the notebook page: mode panel top-left, big coral-vs-blue scoreboard
   top-centre, red fullscreen + pause/sound top-right (fullscreen also
   in the menu), mini ping bottom-left online only (ping/pong probes
   older clients simply ignore). */
(function () {
  'use strict';
  var GAME_ID = 'dots-and-boxes';
  var SIZES = [3, 4, 5, 6];
  var LEVELS = ['Easy', 'Medium', 'Hard'];
  var MARKS = ['●', '■'];   // shape per player, besides colour
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  /* old save keys/formats kept: dots-and-boxes:mode, :level, :size,
     :stats-0/1/2 ({w,l} vs Computer), :muted (JSON). */
  function store(k, v) {
    try {
      if (v === undefined) {
        var raw = localStorage.getItem(GAME_ID + ':' + k);
        return raw === null ? null : JSON.parse(raw);
      }
      localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) { return null; }
  }
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- sound (WebAudio, from code) ---------- */
  var muted = store('muted') === true;
  var AC = null;
  function audio() {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
    if (AC && AC.state === 'suspended') AC.resume();
    return AC;
  }
  function tone(freq, dur, type, vol, slide) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, slide), t + dur);
    g.gain.setValueAtTime(vol || 0.05, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur);
  }
  function noise(dur, vol, freq) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var n = Math.floor(ac.sampleRate * dur), buf = ac.createBuffer(1, n, ac.sampleRate), d = buf.getChannelData(0);
    for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    var src = ac.createBufferSource(); src.buffer = buf;
    var f = ac.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 2000;
    var g = ac.createGain(); g.gain.value = vol || 0.05;
    src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
  }
  function sClick() { tone(660, 0.07, 'triangle', 0.04); }
  function sLine(p) { noise(0.05, 0.06, 2800); tone(p === 0 ? 520 : 420, 0.05, 'square', 0.05); }
  function sBox(double) {
    (double ? [660, 880, 1100] : [660, 880]).forEach(function (f, i) {
      setTimeout(function () { tone(f, 0.14, 'triangle', 0.09); }, i * 70);
    });
  }
  function sBad() { tone(170, 0.08, 'square', 0.04); }
  function sWin() { [392, 523, 659, 784, 1046].forEach(function (f, i) { setTimeout(function () { tone(f, 0.2, 'triangle', 0.07); }, i * 110); }); }
  function sLose() { tone(330, 0.28, 'triangle', 0.06, 196); }

  /* ---------- DOM ---------- */
  function $(id) { return document.getElementById(id); }
  var startEl = $('start'), stageEl = $('stage'), hudEl = $('hud'), overlayEl = $('overlay');
  var resultEl = $('result'), hintEl = $('hint'), recordEl = $('record'), boardEl = $('board');
  var hudModeName = $('hud-mode-name'), hudModeSub = $('hud-mode-sub');
  var sbNameL = $('sb-name-l'), sbNameR = $('sb-name-r');
  var sbScoreL = $('sb-score-l'), sbScoreR = $('sb-score-r'), sbTurn = $('sb-turn');
  var sbSideL = $('sb-side-l'), sbSideR = $('sb-side-r');
  var pingEl = $('ping'), pingMs = $('ping-ms'), btnFs = $('btn-fullscreen');

  /* ---------- state ---------- */
  var mode = 'cpu';                 // cpu | duo | online
  var level = clamp(store('level') === null ? 1 : store('level'), 0, 2);
  var sizeIdx = clamp(store('size') === null ? 1 : store('size'), 0, 3);
  var playing = false, paused = false, panelOpen = false, counted = false;
  var sessionFirst = 0, hintEdge = null;
  var room = null, mySlot = 0;
  var stateSeq = 0, appliedSeq = 0, localLock = false;
  var againMe = false, againPeer = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;
  var timers = [];
  function after(sec, fn) { timers.push({ t: sec, fn: fn }); }

  var S = null;   // authoritative state (cpu / duo / online host)
  var G = null;   // guest snapshot view (online guest)

  function names() {
    if (mode === 'cpu') return ['You', 'Computer'];
    if (mode === 'duo') return ['Red', 'Blue'];
    return mySlot === 0 ? ['You', 'Rival'] : ['Rival', 'You'];
  }
  function isYou(p) { return mode !== 'duo' && p === (mode === 'cpu' ? 0 : mySlot); }
  function verb(p, third, second) { return isYou(p) ? second : third; }

  function resetGame(first, szIdx) {
    var N = SIZES[szIdx];
    function grid(rows, cols) {
      var a = [];
      for (var r = 0; r < rows; r++) { a.push([]); for (var c = 0; c < cols; c++) a[r].push(0); }
      return a;
    }
    S = {
      N: N, sizeIdx: szIdx,
      h: grid(N + 1, N), v: grid(N, N + 1), owner: grid(N, N),
      turn: first, first: first, scores: [0, 0],
      phase: 'play', winner: -2, last: null, moves: 0
    };
  }
  function view() {
    if (mode === 'online' && mySlot === 1) return G;
    return S;
  }
  function myTurn() {
    var v = view();
    if (!playing || !v || v.phase !== 'play' || panelOpen || localLock) return false;
    if (mode === 'duo') return true;
    if (mode === 'cpu') return v.turn === 0;
    return v.turn === mySlot;
  }

  /* ---------- rules (original) ---------- */
  function sides(N, H, V, r, c) {
    return (H[r][c] ? 1 : 0) + (H[r + 1][c] ? 1 : 0) + (V[r][c] ? 1 : 0) + (V[r][c + 1] ? 1 : 0);
  }
  function boxesOf(N, e) {
    var out = [];
    if (e.t === 'h') { if (e.r > 0) out.push([e.r - 1, e.c]); if (e.r < N) out.push([e.r, e.c]); }
    else { if (e.c > 0) out.push([e.r, e.c - 1]); if (e.c < N) out.push([e.r, e.c]); }
    return out;
  }
  function freeEdges(N, H, V) {
    var out = [], r, c;
    for (r = 0; r <= N; r++) for (c = 0; c < N; c++) if (!H[r][c]) out.push({ t: 'h', r: r, c: c });
    for (r = 0; r < N; r++) for (c = 0; c <= N; c++) if (!V[r][c]) out.push({ t: 'v', r: r, c: c });
    return out;
  }
  function edgeTaken(H, V, e) { return (e.t === 'h' ? H : V)[e.r][e.c]; }
  function validEdge(N, e) {
    if (!e || (e.t !== 'h' && e.t !== 'v')) return false;
    if (typeof e.r !== 'number' || typeof e.c !== 'number') return false;
    return e.t === 'h'
      ? e.r >= 0 && e.r <= N && e.c >= 0 && e.c < N
      : e.r >= 0 && e.r < N && e.c >= 0 && e.c <= N;
  }

  function applyMove(p, e) {
    if (!S || S.phase !== 'play' || S.turn !== p || !validEdge(S.N, e)) return false;
    if (edgeTaken(S.h, S.v, e)) return false;
    (e.t === 'h' ? S.h : S.v)[e.r][e.c] = p + 1;
    S.moves++;
    var closed = 0;
    boxesOf(S.N, e).forEach(function (bc) {
      if (sides(S.N, S.h, S.v, bc[0], bc[1]) === 4 && !S.owner[bc[0]][bc[1]]) {
        S.owner[bc[0]][bc[1]] = p + 1; closed++; S.scores[p]++;
      }
    });
    S.last = { p: p, edge: { t: e.t, r: e.r, c: e.c }, closed: closed };
    hintEdge = null;
    if (closed) sBox(closed === 2); else sLine(p);
    if (S.scores[0] + S.scores[1] === S.N * S.N) {
      S.phase = 'end';
      S.winner = S.scores[0] > S.scores[1] ? 0 : S.scores[1] > S.scores[0] ? 1 : -1;
      if (mode === 'online') broadcast();
      render();
      after(reduced ? 0.4 : 0.9, gameOverPanel);
      return true;
    }
    if (!closed) S.turn = 1 - p;   // closing a box earns another line
    if (mode === 'online') broadcast();
    render();
    if (mode === 'cpu') maybeCpu(closed);
    return true;
  }

  /* ---------- computer player (original logic) ----------
     Easy: takes a box 80% of the time, plays safe 70% of the time.
     Medium/Hard: always take, then safe, then sacrifice the shortest
     greedy chain (Medium stops looking once it finds a 1-box giveaway,
     Hard counts every chain). */
  function givesAway(N, H, V, e) {
    return boxesOf(N, e).some(function (bc) { return sides(N, H, V, bc[0], bc[1]) === 2; });
  }
  function completes(N, H, V, e) {
    return boxesOf(N, e).some(function (bc) { return sides(N, H, V, bc[0], bc[1]) === 3; });
  }
  function sacrifice(N, H0, V0, e) {
    var H = H0.map(function (r) { return r.slice(); });
    var V = V0.map(function (r) { return r.slice(); });
    (e.t === 'h' ? H : V)[e.r][e.c] = 9;
    var taken = 0, again = true, r, c;
    while (again) {
      again = false;
      for (r = 0; r < N && !again; r++) for (c = 0; c < N && !again; c++) {
        if (sides(N, H, V, r, c) === 3) {
          var eds = [{ t: 'h', r: r, c: c }, { t: 'h', r: r + 1, c: c },
                     { t: 'v', r: r, c: c }, { t: 'v', r: r, c: c + 1 }];
          for (var i = 0; i < 4; i++) if (!edgeTaken(H, V, eds[i])) {
            (eds[i].t === 'h' ? H : V)[eds[i].r][eds[i].c] = 9; break;
          }
          taken++; again = true;
        }
      }
    }
    return taken;
  }
  function pickMove(N, H, V, lvl) {
    var free = freeEdges(N, H, V);
    for (var i = free.length - 1; i > 0; i--) {
      var j = (Math.random() * (i + 1)) | 0, t = free[i]; free[i] = free[j]; free[j] = t;
    }
    function pick(a) { return a[(Math.random() * a.length) | 0]; }
    var take = null;
    for (i = 0; i < free.length; i++) if (completes(N, H, V, free[i])) { take = free[i]; break; }
    if (lvl === 0) {
      if (take && Math.random() < 0.8) return take;
      var safe0 = free.filter(function (e) { return !givesAway(N, H, V, e); });
      return Math.random() < 0.7 && safe0.length ? pick(safe0) : pick(free);
    }
    if (take) return take;
    var safe = free.filter(function (e) { return !givesAway(N, H, V, e); });
    if (safe.length) return pick(safe);
    var best = free[0], bv = Infinity;
    for (i = 0; i < free.length; i++) {
      var s = sacrifice(N, H, V, free[i]);
      if (s < bv) { bv = s; best = free[i]; }
      if (lvl === 1 && bv <= 1) break;
    }
    return best;
  }
  function maybeCpu(closed) {
    if (mode !== 'cpu' || !playing || !S || S.phase !== 'play' || S.turn === 0) return;
    after(reduced ? 0.25 : closed ? 0.35 : 0.55, function () {
      if (mode !== 'cpu' || !playing || !S || S.phase !== 'play' || S.turn === 0) return;
      applyMove(1, pickMove(S.N, S.h, S.v, level));
    });
  }

  /* ---------- text ---------- */
  function edgeName(e) {
    return e.t === 'h'
      ? 'row ' + (e.r + 1) + ', between dots ' + (e.c + 1) + ' and ' + (e.c + 2)
      : 'column ' + (e.c + 1) + ', between dots ' + (e.r + 1) + ' and ' + (e.r + 2);
  }
  function lastText() {
    var v = view(); if (!v) return '';
    var n = names();
    if (!v.last) return n[v.turn] + verb(v.turn, ' draws', ' draw') + ' the first line.';
    var L = v.last;
    var s = n[L.p] + verb(L.p, ' draws', ' draw') + ' a line (' + edgeName(L.edge) + ').';
    if (L.closed === 2) s += ' Two boxes at once — ' + n[L.p] + verb(L.p, ' plays', ' play') + ' again!';
    else if (L.closed === 1) s += ' Box claimed — ' + n[L.p] + verb(L.p, ' plays', ' play') + ' again!';
    else if (v.phase === 'play') s += ' ' + n[v.turn] + ' to play.';
    return s;
  }

  /* ---------- rendering (DOM board: every line is a real button) ---------- */
  function render() {
    var v = view(); if (!v) return;
    var n = names(), N = v.N, cell = 100 / N;
    var focusKey = null;
    if (boardEl.contains(document.activeElement) && document.activeElement.dataset) {
      focusKey = document.activeElement.dataset.k || null;
    }
    boardEl.innerHTML = '';
    boardEl.style.setProperty('--n', N);
    boardEl.className = 'turn' + (v.turn + 1);
    var r, c;
    for (r = 0; r < N; r++) for (c = 0; c < N; c++) {
      if (!v.owner[r][c]) continue;
      var box = document.createElement('div');
      var fresh = v.last && v.last.closed && boxesOf(N, v.last.edge).some(function (bc) {
        return bc[0] === r && bc[1] === c;
      });
      box.className = 'box p' + v.owner[r][c] + (fresh && !reduced ? ' fresh' : '');
      box.style.left = ((c + 0.07) * cell) + '%';
      box.style.top = ((r + 0.07) * cell) + '%';
      box.style.width = (cell * 0.86) + '%';
      box.style.height = (cell * 0.86) + '%';
      box.innerHTML = '<span class="mark">' + MARKS[v.owner[r][c] - 1] + '</span>';
      box.setAttribute('aria-hidden', 'true');
      boardEl.appendChild(box);
    }
    function edgeButton(e) {
      var taken = edgeTaken(v.h, v.v, e);
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.k = e.t + e.r + '-' + e.c;
      btn.dataset.t = e.t; btn.dataset.r = e.r; btn.dataset.c = e.c;
      var isLast = v.last && v.last.edge.t === e.t && v.last.edge.r === e.r && v.last.edge.c === e.c;
      var isHint = hintEdge && hintEdge.t === e.t && hintEdge.r === e.r && hintEdge.c === e.c;
      btn.className = 'edge ' + e.t + (taken ? ' p' + taken : ' free') +
        (isLast ? ' last' : '') + (isHint ? ' hinting' : '');
      if (e.t === 'h') {
        btn.style.left = ((e.c + 0.06) * cell) + '%';
        btn.style.width = (cell * 0.88) + '%';
        btn.style.top = ((e.r - 0.19) * cell) + '%';
        btn.style.height = (cell * 0.38) + '%';
      } else {
        btn.style.top = ((e.r + 0.06) * cell) + '%';
        btn.style.height = (cell * 0.88) + '%';
        btn.style.left = ((e.c - 0.19) * cell) + '%';
        btn.style.width = (cell * 0.38) + '%';
      }
      btn.setAttribute('aria-label', taken
        ? 'Line ' + edgeName(e) + ', drawn by ' + n[taken - 1]
        : 'Draw line: ' + edgeName(e));
      if (taken) btn.setAttribute('aria-disabled', 'true');
      btn.addEventListener('click', function (ev) {
        if (ev.detail > 0) ev.currentTarget.blur();
        humanMove(e);
      });
      boardEl.appendChild(btn);
    }
    for (r = 0; r <= N; r++) for (c = 0; c < N; c++) edgeButton({ t: 'h', r: r, c: c });
    for (r = 0; r < N; r++) for (c = 0; c <= N; c++) edgeButton({ t: 'v', r: r, c: c });
    var dotSize = Math.max(7, Math.min(15, 340 / N * 0.16));
    for (r = 0; r <= N; r++) for (c = 0; c <= N; c++) {
      var dot = document.createElement('div');
      dot.className = 'dot';
      dot.style.left = (c * cell) + '%';
      dot.style.top = (r * cell) + '%';
      dot.style.width = dotSize + 'px';
      dot.style.height = dotSize + 'px';
      boardEl.appendChild(dot);
    }
    if (focusKey) {
      var again = boardEl.querySelector('[data-k="' + focusKey + '"]') ||
        boardEl.querySelector('.edge.free');
      if (again) again.focus({ preventScroll: true });
    }
    var leftBoxes = N * N - v.scores[0] - v.scores[1];
    hudModeName.textContent = mode === 'cpu' ? 'vs Computer · ' + LEVELS[level]
      : mode === 'duo' ? '2 players' : 'Online';
    hudModeSub.textContent = N + '×' + N + ' · ' + leftBoxes + (leftBoxes === 1 ? ' box' : ' boxes') + ' left';
    sbNameL.textContent = MARKS[0] + ' ' + n[0];
    sbNameR.textContent = MARKS[1] + ' ' + n[1];
    sbScoreL.textContent = v.scores[0];
    sbScoreR.textContent = v.scores[1];
    sbSideL.classList.toggle('active', v.phase === 'play' && v.turn === 0);
    sbSideR.classList.toggle('active', v.phase === 'play' && v.turn === 1);
    sbTurn.textContent = v.phase !== 'play' ? 'Game over'
      : myTurn() && mode !== 'duo' ? 'Your turn'
      : n[v.turn] + ' to play';
    hintEl.textContent = v.phase !== 'play' ? ''
      : myTurn() ? 'Tap between two dots to draw a line. Close a box to play again.'
      : mode === 'cpu' ? 'Computer is thinking…'
      : 'Waiting for your rival…';
    resultEl.textContent = lastText();
  }

  /* ---------- human input ---------- */
  function humanMove(e) {
    var v = view(); if (!v || v.phase !== 'play') return;
    if (edgeTaken(v.h, v.v, e)) {
      resultEl.textContent = 'That line is already drawn — pick a free gap between two dots.';
      sBad(); return;
    }
    if (!myTurn()) {
      resultEl.textContent = mode === 'cpu' ? 'Wait for the Computer to draw.' : 'Wait for your rival to draw.';
      sBad(); return;
    }
    if (mode === 'online' && mySlot === 1) {
      localLock = true; hintEdge = null; render();
      var m = { k: 'move', edge: e };
      if (!room.sendDirect(m, { reliable: true })) room.send('move', m);
      return;
    }
    applyMove(mode === 'duo' ? S.turn : mySlot, e);
  }
  $('btn-hint').addEventListener('click', function (ev) {
    ev.currentTarget.blur();
    var v = view();
    if (!v || v.phase !== 'play' || !myTurn()) return;
    hintEdge = pickMove(v.N, v.h, v.v, 2);
    sClick(); render();
    resultEl.textContent = 'Hint: draw the line at ' + edgeName(hintEdge) +
      (completes(v.N, v.h, v.v, hintEdge) ? ' — it closes a box.'
        : givesAway(v.N, v.h, v.v, hintEdge) ? ' — every move gives a box away; this one gives the fewest.'
        : ' — it does not hand over a box.');
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' || e.key === 'p' || e.key === 'P') {
      if (e.key === 'Escape' && fsElement()) return; // Esc leaves fullscreen, no pause
      if (panelOpen && paused) { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if (!/^Arrow/.test(e.key) || !boardEl.contains(document.activeElement)) return;
    var cur = document.activeElement.getBoundingClientRect();
    var cx = cur.left + cur.width / 2, cy = cur.top + cur.height / 2;
    var dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    var best = null, bestScore = Infinity;
    boardEl.querySelectorAll('.edge').forEach(function (b) {
      if (b === document.activeElement) return;
      var r = b.getBoundingClientRect();
      var dx = r.left + r.width / 2 - cx, dy = r.top + r.height / 2 - cy;
      var along = dx * dir[0] + dy * dir[1];
      if (along <= 4) return;
      var score = along + Math.abs(dx * dir[1] - dy * dir[0]) * 2.2;
      if (score < bestScore) { bestScore = score; best = b; }
    });
    if (best) { best.focus({ preventScroll: true }); e.preventDefault(); }
  });

  /* ---------- panels / game over ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, title, text, primary, pf, secondary, sf) {
    $('ov-title').textContent = eyebrow;
    $('ov-name').textContent = title;
    $('ov-text').textContent = text;
    var p = $('ov-primary'), s = $('ov-secondary');
    p.textContent = primary; s.textContent = secondary;
    primaryFn = pf; secondaryFn = sf;
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
  }
  function hidePanel() { overlayEl.classList.add('hidden'); panelOpen = false; paused = false; }
  $('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  $('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function gameOverPanel() {
    var v = view();
    if (!v || v.phase !== 'end' || panelOpen) return;
    var n = names(), w = v.winner;
    var youWon = mode === 'duo' || w < 0 ? null : isYou(w);
    if (mode === 'cpu' && !counted) {
      counted = true;
      var st = store('stats-' + level) || { w: 0, l: 0 };
      if (w === 0) st.w++; else if (w === 1) st.l++;
      store('stats-' + level, st);
      updateRecord();
    }
    if (youWon) sWin(); else if (youWon === false) sLose(); else sBox(true);
    var stText = '';
    if (mode === 'cpu') {
      var st2 = store('stats-' + level) || { w: 0, l: 0 };
      stText = '\n' + LEVELS[level] + ': ' + st2.w + (st2.w === 1 ? ' win' : ' wins') +
        ' · ' + st2.l + (st2.l === 1 ? ' loss' : ' losses') + ' vs Computer.';
    }
    showPanel(v.N + '×' + v.N + ' board',
      w < 0 ? 'A draw!' : mode === 'duo' ? n[w] + ' wins!' : youWon ? 'You win!' : n[w] + ' wins',
      MARKS[0] + ' ' + n[0] + ' ' + v.scores[0] + ' · ' + MARKS[1] + ' ' + n[1] + ' ' + v.scores[1] +
        ' boxes.' + stText +
        (mode === 'online' ? '\nPlay again if your rival agrees too.' : ''),
      'Play again', function () {
        hidePanel();
        if (mode === 'online') requestRematch();
        else startLocal(mode, true);
      },
      'Main menu', openMenu);
  }

  /* ---------- mini ping (online only) ---------- */
  var pingRtt = null, pingTimer = null;
  function updatePing() {
    var show = playing && mode === 'online' && pingRtt != null;
    pingEl.classList.toggle('hidden', !show);
    if (show) {
      var ms = Math.round(pingRtt);
      pingMs.textContent = ms + ' ms';
      pingEl.className = ms <= 150 ? '' : ms <= 400 ? 'warn' : 'bad';
    }
  }
  function sendMsg(m) {
    if (!room) return;
    if (!room.sendDirect(m, { reliable: true })) room.send(m.k, m);
  }
  function pingProbe() { sendMsg({ k: 'ping', t: performance.now() }); }
  function pingReceive(msg) {
    if (msg.k === 'ping') { sendMsg({ k: 'pong', t: msg.t }); return true; }
    if (msg.k === 'pong') {
      if (msg.t) { var r = performance.now() - msg.t; pingRtt = pingRtt == null ? r : pingRtt + (r - pingRtt) * 0.4; updatePing(); }
      return true;
    }
    return false;
  }
  function startPing() {
    pingRtt = null; updatePing();
    pingProbe();
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(pingProbe, 2000);
  }
  function stopPing() {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    pingRtt = null; updatePing();
  }

  /* ---------- online: host arbitrates (turn-based) ---------- */
  function snapshot() {
    return {
      seq: ++stateSeq, N: S.N, sizeIdx: S.sizeIdx,
      h: S.h, v: S.v, owner: S.owner, turn: S.turn, first: S.first,
      scores: S.scores, phase: S.phase, winner: S.winner, last: S.last, moves: S.moves
    };
  }
  function broadcast() { if (room) room.replaceState(snapshot()); }
  function hostReceive(m) {
    if (!room || !room.isHost || !S) return;
    if (m.k === 'move') applyMove(1, m.edge);   // validates turn and edge
    else if (m.k === 'again') { againPeer = true; checkRematch(); }
  }
  function applySnapshot(snap) {
    if (!snap || snap.seq <= appliedSeq) return;
    if (room && room.isHost) { appliedSeq = snap.seq; return; }  // host is authoritative
    var wasEnd = G && G.phase === 'end';
    appliedSeq = snap.seq; G = snap; localLock = false; hintEdge = null;
    if (snap.last) { if (snap.last.closed) sBox(snap.last.closed === 2); else sLine(snap.last.p); }
    if (snap.phase === 'play' && panelOpen) hidePanel();   // rematch started
    if (snap.phase === 'play') { againMe = false; againPeer = false; }
    render();
    if (snap.phase === 'end' && !wasEnd) after(reduced ? 0.4 : 0.9, gameOverPanel);
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Game over', 'Rematch?', 'Waiting for your rival to accept the rematch…',
      'Waiting…', function () {}, 'Leave game', openMenu);
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel(); counted = false; timers = []; hintEdge = null;
    sessionFirst = 1 - sessionFirst;
    resetGame(sessionFirst, S.sizeIdx);
    broadcast(); render();
  }
  function startOnline(r) {
    room = r; mode = 'online'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; counted = false;
    localLock = false; hintEdge = null;
    againMe = false; againPeer = false; timers = [];
    stateSeq = 0; appliedSeq = 0; G = null; waitingShown = false;
    sessionFirst = 0;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); hudEl.classList.remove('hidden');
    hidePanel();
    if (r.isHost) {
      resetGame(0, sizeIdx);
      broadcast(); render();
    } else {
      resultEl.textContent = 'Sharpening the pencils…';
    }
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    function onMsg(m) {
      if (!m || m.mine) return;
      lastPeerSeen = performance.now();
      var d = m.d || m;
      if (!d.k && m.type) d = { k: m.type, edge: d.edge };
      if (pingReceive(d)) return;
      hostReceive(d);
    }
    r.on('event', onMsg);
    r.on('direct-message', onMsg);
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    startPing();
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', 'Game over', text, 'Main menu', openMenu, 'Main menu', openMenu);
  }
  function leaveOnline() {
    stopPing();
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- screens ---------- */
  function startLocal(m, swapFirst) {
    leaveOnline();
    mode = m; playing = true; paused = false; counted = false; timers = [];
    hintEdge = null;
    sessionFirst = swapFirst ? 1 - sessionFirst : 0;
    store('mode', m === 'duo' ? 1 : 0);
    store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden'); hudEl.classList.remove('hidden');
    hidePanel();
    resetGame(sessionFirst, sizeIdx);
    render();
    if (m === 'cpu') maybeCpu(false);
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false; hintEdge = null; timers = [];
    hidePanel();
    stageEl.classList.add('hidden'); hudEl.classList.add('hidden');
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function pauseGame() {
    if (!playing || panelOpen) return;
    var v = view(); if (!v || v.phase !== 'play') return;
    if (mode === 'online') {
      showPanel('Paused', 'Dots and Boxes', 'Online games keep going — your rival can still draw.',
        'Resume', hidePanel, 'Leave game', openMenu);
    } else {
      paused = true;
      var pn = names();
      showPanel('Paused', 'Dots and Boxes',
        MARKS[0] + ' ' + pn[0] + ' ' + v.scores[0] + ' · ' + MARKS[1] + ' ' + pn[1] + ' ' + v.scores[1] +
        ' · ' + v.N + '×' + v.N + ' board.',
        'Resume', hidePanel, 'Main menu', openMenu);
    }
  }
  function updateRecord() {
    var st = store('stats-' + level) || { w: 0, l: 0 };
    var played = store('played') || 0;
    recordEl.textContent = (st.w || st.l || played)
      ? LEVELS[level] + ' vs Computer: ' + st.w + (st.w === 1 ? ' win' : ' wins') +
        ' · ' + st.l + (st.l === 1 ? ' loss' : ' losses') +
        (played ? ' · ' + played + (played === 1 ? ' game' : ' games') + ' played' : '')
      : '';
  }

  function segGroup(selector, attr, current, apply) {
    document.querySelectorAll(selector).forEach(function (b) {
      var val = +b.dataset[attr];
      b.setAttribute('aria-pressed', String(val === current));
      b.classList.toggle('on', val === current);
      b.addEventListener('click', function () {
        apply(val); sClick();
        document.querySelectorAll(selector).forEach(function (x) {
          var xv = +x.dataset[attr];
          x.classList.toggle('on', xv === val);
          x.setAttribute('aria-pressed', String(xv === val));
        });
        b.blur();
      });
    });
  }
  segGroup('.seg-btn.lvl', 'level', level, function (v) { level = v; store('level', v); updateRecord(); });
  segGroup('.seg-btn.sz', 'size', sizeIdx, function (v) { sizeIdx = v; store('size', v); });
  $('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  $('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  $('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Dots and Boxes', onReady: startOnline, onCancel: openMenu });
  });
  $('btn-pause').addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  var soundBtn = $('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  soundBtn.addEventListener('click', function (e) {
    e.currentTarget.blur(); muted = !muted; store('muted', muted); syncSound();
    if (!muted) sClick();
  });
  syncSound(); updateRecord();

  /* fullscreen: red button inside the game, also in the menu.
     Safari iPhone has no element fullscreen: button hidden.
     If the request is refused (iframe without allowfullscreen) it hides. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function () {
    sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
    btnFs.blur();
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 'online' && !panelOpen) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- main loop: timers + online heartbeat ---------- */
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (playing && (!paused || mode === 'online')) {
      for (var i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) { var fn = timers[i].fn; timers.splice(i, 1); fn(); }
      }
    }
    if (mode === 'online' && room && playing) {
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} }
      var v = view();
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && v && v.phase === 'play') { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && v && v.phase === 'play' && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting…', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave game', openMenu);
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
  }
  resetGame(0, sizeIdx);
  playing = false;
  requestAnimationFrame(frame);
})();
