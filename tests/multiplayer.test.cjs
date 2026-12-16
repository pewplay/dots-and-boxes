// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// dots-and-boxes online relay, finto Firebase semantica RTDB vera, diretto off.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];

/* bot: chiudi se puoi, altrimenti mossa sicura, altrimenti prima libera */
function pickEdge(edges, N) {
  const H = {}, V = {};
  edges.forEach(e => { (e.t === 'h' ? H : V)[e.r + ',' + e.c] = e.taken; });
  const sides = (r, c) => (H[r + ',' + c] ? 1 : 0) + (H[(r + 1) + ',' + c] ? 1 : 0) + (V[r + ',' + c] ? 1 : 0) + (V[r + ',' + (c + 1)] ? 1 : 0);
  const boxesOf = e => e.t === 'h'
    ? [[e.r - 1, e.c], [e.r, e.c]].filter(([r]) => r >= 0 && r < N)
    : [[e.r, e.c - 1], [e.r, e.c]].filter(([, c]) => c >= 0 && c < N);
  const free = edges.filter(e => !e.taken);
  return free.find(e => boxesOf(e).some(([r, c]) => sides(r, c) === 3))
      || free.find(e => boxesOf(e).every(([r, c]) => sides(r, c) < 2))
      || free[0] || null;
}

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try {
      localStorage.setItem('dots-and-boxes:muted', 'true');
      localStorage.setItem('dots-and-boxes:size', '0'); // 3x3, 24 linee
    } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(3000);

  const info = async p => p.evaluate(() => {
    const edges = [...document.querySelectorAll('#board .edge')].map(b => ({
      k: b.dataset.k, t: b.dataset.t, r: +b.dataset.r, c: +b.dataset.c,
      taken: b.classList.contains('p1') ? 1 : b.classList.contains('p2') ? 2 : 0,
    }));
    return {
      hudTurn: ((document.querySelector('.sb-side.active .sb-name') || {}).textContent || '') + ' ' +
        document.getElementById('sb-turn').textContent.replace(/^Y/, 'y'),
      hudScore: document.getElementById('sb-name-l').textContent + ' ' + document.getElementById('sb-score-l').textContent +
        ' · ' + document.getElementById('sb-name-r').textContent + ' ' + document.getElementById('sb-score-r').textContent,
      hudLeft: document.getElementById('hud-mode-sub').textContent,
      ping: document.getElementById('ping').classList.contains('hidden') ? '' : document.getElementById('ping-ms').textContent,
      result: document.getElementById('result').textContent,
      hint: document.getElementById('hint').textContent,
      edges,
      boxes1: document.querySelectorAll('#board .box.p1').length,
      boxes2: document.querySelectorAll('#board .box.p2').length,
      panel: !document.getElementById('overlay').classList.contains('hidden'),
      ovName: document.getElementById('ov-name').textContent,
      ovText: document.getElementById('ov-text').textContent,
    };
  });
  const show = async label => {
    const h = await info(host), g = await info(guest);
    console.log(label, 'HOST', h.hudTurn, '|', h.hudScore, '|', h.result, '|| GUEST', g.hudTurn, '|', g.hudScore, '|', g.result);
  };
  await show('join');
  const j = await info(guest), jh = await info(host);
  const joinOk = j.edges.length === 24 && j.edges.every(e => !e.taken)
    && /Rival to play/.test(j.hudTurn) && /Waiting/.test(j.hint)
    && /first line/.test(j.result) && /3×3 · 9 boxes left/.test(j.hudLeft)
    && /your turn/.test(jh.hudTurn) && /first line/.test(jh.result);
  console.log('join ok', joinOk, 'ping host', jh.ping, 'guest', j.ping);
  const pingOk = /\d+ ms/.test(jh.ping) && /\d+ ms/.test(j.ping);

  async function fullMatch(label) {
    let moves = 0, idle = 0;
    while (moves < 60) {
      const h = await info(host), g = await info(guest);
      if (h.panel && g.panel) break;
      const taken = x => x.edges.map(e => e.taken).join('');
      if (taken(h) !== taken(g) || h.boxes1 !== g.boxes1 || h.boxes2 !== g.boxes2) {
        if (++idle > 40) { console.log(label, 'DESYNC', h.hudScore, g.hudScore); return false; }
        await sleep(200); continue;
      }
      const moverIsHost = /your turn/.test(h.hudTurn);
      const moverIsGuest = /your turn/.test(g.hudTurn);
      if (!moverIsHost && !moverIsGuest) {
        if (h.edges.every(e => e.taken)) { await sleep(400); continue; } // pannello in arrivo
        if (++idle > 40) { console.log(label, 'NO MOVER'); await show(label); return false; }
        await sleep(200); continue;
      }
      idle = 0;
      const e = pickEdge(h.edges, 3);
      if (!e) { console.log(label, 'NO EDGE'); return false; }
      const page = moverIsHost ? host : guest;
      await page.evaluate(k => document.querySelector('#board .edge[data-k="' + k + '"]').click(), e.k);
      moves++;
      await sleep(250);
    }
    for (let i = 0; i < 30; i++) {
      const h = await info(host), g = await info(guest);
      if (h.panel && g.panel) break;
      await sleep(300);
    }
    const h = await info(host), g = await info(guest);
    const nums = t => (t.match(/\d+/g) || []).join('-');
    const mirror = (h.ovName === 'You win!' && g.ovName === 'Rival wins')
      || (g.ovName === 'You win!' && h.ovName === 'Rival wins')
      || (h.ovName === 'A draw!' && g.ovName === 'A draw!');
    const ok = h.panel && g.panel && mirror && moves === 24
      && h.boxes1 + h.boxes2 === 9 && h.boxes1 === g.boxes1 && h.boxes2 === g.boxes2
      && nums(h.hudScore) === nums(g.hudScore) && nums(h.ovText) === nums(g.ovText);
    console.log(label, 'over moves', moves, 'boxes', h.boxes1 + '-' + h.boxes2,
      'hostPanel', h.ovName, 'guestPanel', g.ovName, 'ok', ok);
    await show(label + ' over');
    return ok;
  }
  let ok1 = joinOk && pingOk && await fullMatch('m1');
  console.log('match1 ok', ok1);

  let ok2 = false;
  if (ok1) {
    await guest.click('#ov-primary');
    await sleep(800);
    await host.click('#ov-primary');
    let started = false;
    for (let i = 0; i < 60 && !started; i++) {
      const h = await info(host), g = await info(guest);
      started = !h.panel && !g.panel
        && g.edges.length === 24 && g.edges.every(e => !e.taken) && h.edges.every(e => !e.taken)
        && /your turn/.test(g.hudTurn) && /■/.test(g.hudTurn) && /first line/.test(g.result)
        && /Rival to play/.test(h.hudTurn) && /9 boxes left/.test(g.hudLeft);
      if (!started) await sleep(250);
    }
    await show('rematch');
    console.log('rematch started guest first:', started);
    if (started) {
      ok2 = await fullMatch('m2');
      console.log('match2 ok', ok2);
    }
  }
  console.log('--- ERROR LOGS (' + logs.length + ') ---');
  logs.slice(0, 15).forEach(l => console.log(l));
  await browser.close(); server.close();
  process.exit(logs.length || !ok1 || !ok2 ? 2 : 0);
})().catch(e => { console.error('SCRIPT FAIL', e.message); logs.slice(0, 15).forEach(l => console.log(l)); process.exit(1); });
