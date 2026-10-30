const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const C = require('../web/presina-core.js');

/* --- Riferimento: le funzioni ORIGINALI estratte dall'html a un telefono --- */
const html = fs.readFileSync(path.join(__dirname, './reference/presina_v1_40-6.html'), 'utf8');
const grab = (re) => {
  const m = html.match(re);
  assert.ok(m, 'funzione non trovata nell\'html: ' + re);
  return m[0];
};
const orig = new Function(
  grab(/function buildRounds\(max\)\{.*\}/) + '\n' + grab(/function preview\(a,b,m\)\{.*\}/) +
    '\nreturn {buildRounds, preview};'
)();

test('round e punteggi identici all\'html a un telefono', () => {
  for (let max = 1; max <= 20; max++) {
    assert.deepEqual(C.buildRounds(max), orig.buildRounds(max), 'max=' + max);
  }
  for (let hand = 1; hand <= 10; hand++)
    for (let a = 0; a <= hand; a++)
      for (let b = 0; b <= hand; b++)
        for (const m of [1, 2]) assert.equal(C.scoreFor(a, b, m), orig.preview(a, b, m));
});

test('numero di round per numero di giocatori', () => {
  const counts = {};
  for (let n = 2; n <= 40; n++) counts[n] = C.roundsFor(n).length;
  assert.equal(counts[4], 20); // 10 carte: 1..10, 9..1, ultimo
  assert.equal(counts[5], 16);
  assert.equal(counts[40], 3); // 1 carta a testa: 1, 1, ultimo x2
  const r = C.roundsFor(4);
  assert.equal(r[19].multiplier, 2);
  assert.equal(r[0].pass, 1);
  assert.equal(r[10].pass, 2);
});

/* --- Utilita' per giocare un round con il motore --- */
function playRound(g, { betFn, takenFn, actorFor = (id) => id }) {
  let r = C.reduce(g, { type: 'startRound' }, 'host');
  assert.ok(r.ok, r.error);
  g = r.state;
  // Le puntate possono arrivare in qualsiasi ordine, ma il mazziere (ultimo in `order`) per ultimo.
  for (const idx of C.derive(g).order) {
    const d = C.derive(g);
    let v = betFn(idx, d);
    if (v === d.forbiddenBet) v = v === d.handSize ? v - 1 : v + 1; // schiva il vietato
    r = C.reduce(g, { type: 'bet', player: g.players[idx].id, value: v }, actorFor(g.players[idx].id));
    assert.ok(r.ok, r.error);
    g = r.state;
  }
  assert.equal(g.phase, 'play');
  g = C.reduce(g, { type: 'endPlay' }, 'host').state;
  const t = takenFn(g, C.derive(g));
  t.forEach((v, i) => {
    r = C.reduce(g, { type: 'setTaken', player: g.players[i].id, value: v }, actorFor(g.players[i].id));
    assert.ok(r.ok, r.error);
    g = r.state;
  });
  assert.equal(g.phase, 'review');
  r = C.reduce(g, { type: 'applyRound' }, 'host');
  assert.ok(r.ok, r.error);
  return r.state;
}

// Distribuzione casuale (ma con somma giusta) di `hand` mani tra n giocatori
function randomTaken(n, hand, rnd) {
  const t = Array(n).fill(0);
  for (let i = 0; i < hand; i++) t[Math.floor(rnd() * n)]++;
  return t;
}
function lcg(seed) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

test('partita completa a 4 giocatori: punteggi = formula, fine partita, undo', () => {
  const rnd = lcg(7);
  let g = C.createGame(['Pino', 'Gino', 'Tino', 'Luca']);
  const expected = [0, 0, 0, 0];
  while (g.phase !== 'finished') {
    const rd = g.rounds[g.roundIndex];
    let bets;
    const before = g.players.map((p) => p.score);
    g = playRound(g, {
      betFn: (idx, d) => Math.floor(rnd() * (d.handSize + 1)),
      takenFn: (st, d) => randomTaken(4, d.handSize, rnd),
    });
    const h = g.history[g.history.length - 1];
    h.changes.forEach((c, i) => {
      assert.equal(c.delta, orig.preview(c.bet, c.taken, rd.multiplier));
      expected[i] += c.delta;
      assert.equal(c.score, before[i] + c.delta);
    });
  }
  assert.deepEqual(g.players.map((p) => p.score), expected);
  assert.equal(g.history.length, 20);
  const st = C.standings(g);
  assert.equal(st[0].rank, 1);
  assert.ok(st.every((p, i) => i === 0 || st[i - 1].score >= p.score));

  // annulla l'ultimo round dalla schermata finale
  const u = C.reduce(g, { type: 'undoRound' }, 'host');
  assert.ok(u.ok);
  assert.equal(u.state.phase, 'dealer');
  assert.equal(u.state.roundIndex, 19);
  assert.equal(u.state.history.length, 19);
});

test('puntate in qualsiasi ordine, mazziere per ultimo, numero vietato, avanti solo quando hanno scelto tutti', () => {
  let g = C.createGame(['A', 'B', 'C']); // 13 carte, round 1 = 1 carta
  let d = C.derive(g);
  assert.equal(d.dealer, 2); // round 0: inizia A, mazziere C
  g = C.reduce(g, { type: 'startRound' }, 'host').state;
  // il mazziere non puo' scegliere finche' gli altri non hanno scelto
  assert.equal(C.reduce(g, { type: 'bet', player: 'p2', value: 0 }, 'p2').error, 'aspetta-gli-altri');
  // gli altri in ordine sparso (B prima di A), e si puo' cambiare idea
  g = C.reduce(g, { type: 'bet', player: 'p1', value: 1 }, 'p1').state;
  assert.equal(g.phase, 'betting');
  g = C.reduce(g, { type: 'bet', player: 'p1', value: 0 }, 'p1').state;
  assert.equal(g.bets[1], 0);
  g = C.reduce(g, { type: 'bet', player: 'p0', value: 0 }, 'p0').state;
  assert.equal(g.phase, 'betting'); // manca il mazziere: non si avanza
  d = C.derive(g);
  assert.deepEqual(d.pending, []);
  assert.equal(d.dealerReady, true);
  assert.equal(d.forbiddenBet, 1); // somma 0, 1 carta: il mazziere non puo' dire 1
  const bad = C.reduce(g, { type: 'bet', player: 'p2', value: 1 }, 'p2');
  assert.deepEqual([bad.ok, bad.error], [false, 'valore-vietato']);
  // fuori range
  assert.equal(C.reduce(g, { type: 'bet', player: 'p2', value: 5 }, 'p2').error, 'valore-non-valido');
  assert.equal(C.reduce(g, { type: 'bet', player: 'p2', value: 0.5 }, 'p2').error, 'valore-non-valido');
  const ok = C.reduce(g, { type: 'bet', player: 'p2', value: 0 }, 'p2');
  assert.ok(ok.ok);
  assert.equal(ok.state.phase, 'play'); // hanno scelto tutti
});

test('l\'ordine di dichiarazione ruota a ogni round', () => {
  let g = C.createGame(['A', 'B', 'C']);
  g = playRound(g, { betFn: () => 0, takenFn: () => [1, 0, 0] });
  const d = C.derive(g);
  assert.deepEqual(d.order, [1, 2, 0]);
  assert.equal(d.dealer, 0);
});

test('permessi: ognuno agisce solo per se stesso, l\'host per tutti', () => {
  let g = C.createGame(['A', 'B', 'C']);
  assert.equal(C.reduce(g, { type: 'startRound' }, 'p0').error, 'non-consentito'); // non e' il mazziere (p2)
  assert.ok(C.reduce(g, { type: 'startRound' }, 'p2').ok);
  g = C.reduce(g, { type: 'startRound' }, 'host').state;
  assert.equal(C.reduce(g, { type: 'bet', player: 'p0', value: 0 }, 'p1').error, 'non-consentito');
  assert.ok(C.reduce(g, { type: 'bet', player: 'p1', value: 0 }, 'p1').ok); // nessun turno: p1 puo' scegliere subito
  g = C.reduce(g, { type: 'bet', player: 'p0', value: 0 }, 'host').state; // host per conto di p0
  assert.equal(C.reduce(g, { type: 'endPlay' }, 'p1').error, 'fase-sbagliata');
  assert.equal(C.reduce(g, { type: 'applyRound' }, 'p1').error, 'fase-sbagliata');
  // un telefono con piu' giocatori (elenco di id) agisce per tutti i suoi, non per gli altri
  const two = ['p0', 'p1'];
  assert.ok(C.reduce(g, { type: 'bet', player: 'p0', value: 1 }, two).ok);
  assert.ok(C.reduce(g, { type: 'bet', player: 'p1', value: 1 }, two).ok);
  assert.equal(C.reduce(g, { type: 'bet', player: 'p2', value: 0 }, two).error, 'non-consentito');
  // "Indietro" da "Giocate": chiunque sia seduto o l'host, non un estraneo
  g = C.reduce(g, { type: 'bet', player: 'p1', value: 0 }, 'host').state;
  g = C.reduce(g, { type: 'bet', player: 'p2', value: 0 }, 'p2').state; // somma 0 su 1 carta: 0 e' permesso
  assert.equal(g.phase, 'play');
  assert.equal(C.reduce(g, { type: 'undoBet' }, 'estraneo').error, 'non-consentito');
  const back = C.reduce(g, { type: 'undoBet' }, 'p0');
  assert.ok(back.ok);
  assert.equal(back.state.phase, 'betting');
  assert.equal(back.state.bets[2], null); // si ripensa solo la puntata del mazziere
  assert.equal(back.state.bets[0], 0);
});

test('mani prese: somma sbagliata resta in attesa, correggibile anche da "review"', () => {
  let g = C.createGame(['A', 'B', 'C']);
  g = C.reduce(g, { type: 'startRound' }, 'host').state;
  for (const [p, v] of [['p0', 0], ['p1', 0], ['p2', 0]]) g = C.reduce(g, { type: 'bet', player: p, value: v }, 'host').state;
  g = C.reduce(g, { type: 'endPlay' }, 'host').state;
  assert.equal(g.phase, 'taken');
  g = C.reduce(g, { type: 'setTaken', player: 'p0', value: 1 }, 'p0').state;
  g = C.reduce(g, { type: 'setTaken', player: 'p1', value: 1 }, 'p1').state;
  g = C.reduce(g, { type: 'setTaken', player: 'p2', value: 0 }, 'p2').state;
  assert.equal(g.phase, 'taken'); // somma 2 su 1 carta: non si passa
  assert.equal(C.derive(g).sumTaken, 2);
  g = C.reduce(g, { type: 'setTaken', player: 'p1', value: 0 }, 'p1').state;
  assert.equal(g.phase, 'review');
  g = C.reduce(g, { type: 'setTaken', player: 'p1', value: 1 }, 'p1').state; // ci ripensa
  assert.equal(g.phase, 'taken');
});

test('lo stato in ingresso non viene mai modificato', () => {
  const g = C.createGame(['A', 'B']);
  const snap = JSON.stringify(g);
  C.reduce(g, { type: 'startRound' }, 'host');
  C.reduce(g, { type: 'bet', player: 'p0', value: 0 }, 'host');
  assert.equal(JSON.stringify(g), snap);
});

test('salvataggio .txt: stesso formato dell\'html, andata e ritorno', () => {
  const rnd = lcg(3);
  let g = C.createGame(['Pino', 'Gino', 'Tino']);
  for (let i = 0; i < 5; i++)
    g = playRound(g, { betFn: (_, d) => Math.floor(rnd() * (d.handSize + 1)), takenFn: (s, d) => randomTaken(3, d.handSize, rnd) });
  const text = C.exportText(g);
  assert.match(text.split('\n')[0], /^3, 6, Pino, Gino, Tino$/);
  const back = C.importText(text);
  assert.deepEqual(back.state.players.map((p) => p.score), g.players.map((p) => p.score));
  assert.deepEqual(back.state.players.map((p) => [p.wins, p.losses]), g.players.map((p) => [p.wins, p.losses]));
  assert.equal(back.state.roundIndex, g.roundIndex);
  assert.equal(C.exportText(back.state), text);
  // solo lista giocatori (round 0)
  const list = C.importText('3, 0, A, B, C\n');
  assert.equal(list.state, null);
  assert.deepEqual(list.names, ['A', 'B', 'C']);
  // file rovinati
  assert.throws(() => C.importText('3, 2, A, B, C\n1, 2\n'));
  assert.throws(() => C.importText('3, 5, A, B, C\n1, 2, 3\n'));
});

/* --- Stanza con telefoni finti (il "Bluetooth" e' una semplice lista di messaggi) --- */
function fakeNetwork() {
  const net = { phones: {}, queue: [], log: [] };
  net.room = new C.Room({
    send: (peerId, msg) => net.queue.push(() => net.phones[peerId] && net.phones[peerId].handle(msg)),
  });
  net.flush = () => { while (net.queue.length) net.queue.shift()(); };
  net.addPhone = (peerId, clientId, name) => {
    const c = new C.Client({ clientId, name, send: (msg) => { net.queue.push(() => net.room.handleMessage(peerId, msg)); net.flush(); } });
    net.phones[peerId] = c;
    return c;
  };
  return net;
}

test('stanza: 4 telefoni, lobby, partita, riconnessione e spettatore', () => {
  const net = fakeNetwork();
  const host = net.addPhone('local', 'host-dev', 'Pino');
  host.join();
  const hostCmd = (m) => { net.queue.push(() => net.room.handleMessage('local', m)); net.flush(); };

  const gino = net.addPhone('bt-1', 'dev-gino', 'Gino'); gino.join();
  const tino = net.addPhone('bt-2', 'dev-tino', 'Tino'); tino.join();
  hostCmd({ t: 'lobby', op: 'add', name: 'Luca (senza telefono)' }); // gioca dal telefono dell'host
  assert.deepEqual(host.view.members.map((m) => m.name), ['Pino', 'Gino', 'Tino', 'Luca (senza telefono)']);
  assert.deepEqual(host.view.mine, [host.view.members[0].id, host.view.members[3].id]); // l'host ha due posti

  // solo l'host gestisce la lobby e l'inizio
  gino.send({ t: 'start' }); net.flush();
  assert.equal(gino.lastError, 'solo-host');
  gino.send({ t: 'lobby', op: 'add', name: 'X' }); net.flush();
  assert.equal(gino.lastError, 'solo-host');

  // riordino: Luca prima di Tino
  hostCmd({ t: 'lobby', op: 'move', id: host.view.members[3].id, dir: -1 });
  assert.deepEqual(host.view.members.map((m) => m.name), ['Pino', 'Gino', 'Luca (senza telefono)', 'Tino']);
  hostCmd({ t: 'start' });
  const ids = host.view.game.players.map((p) => p.id);
  assert.equal(ids.length, 4);
  assert.equal(gino.view.you, ids[1]);
  assert.equal(tino.view.you, ids[3]);
  assert.equal(host.view.isHost, true);
  assert.equal(gino.view.isHost, false);

  // round 1: inizia Pino, mazziere Tino (ultimo). Tino avvia.
  tino.act({ type: 'startRound' });
  assert.equal(tino.view.game.phase, 'betting');
  // il mazziere non puo' scegliere per primo; Gino puo' scegliere subito (nessun turno) ma non per Luca
  tino.act({ type: 'bet', player: ids[3], value: 1 });
  assert.equal(tino.lastError, 'aspetta-gli-altri');
  gino.act({ type: 'bet', player: ids[2], value: 0 }); // Gino per Luca: non e' suo
  assert.equal(gino.lastError, 'non-consentito');
  gino.act({ type: 'bet', player: ids[1], value: 1 }); // Gino, prima di Pino
  assert.equal(gino.lastError, null);
  host.act({ type: 'bet', player: ids[0], value: 0 }); // Pino (host) per se'
  // Luca non ha telefono: punta l'host per lui
  host.act({ type: 'bet', player: ids[2], value: 0 });
  // Tino e' l'ultimo: somma finora 1, carte 1 -> vietato 0
  tino.act({ type: 'bet', player: ids[3], value: 0 });
  assert.equal(tino.lastError, 'valore-vietato');
  tino.act({ type: 'bet', player: ids[3], value: 1 });
  assert.equal(host.view.game.phase, 'play');
  assert.equal(C.derive(host.view.game).balance, 1);

  // Tino perde la connessione e rientra con un id di connessione diverso
  net.room.peerLeft('bt-2'); net.flush();
  assert.equal(host.view.members[3].connected, false);
  delete net.phones['bt-2'];
  const tino2 = net.addPhone('bt-9', 'dev-tino', 'Tino'); tino2.join();
  assert.equal(tino2.view.you, ids[3]); // stesso posto
  assert.equal(tino2.view.game.phase, 'play'); // e vede subito lo stato corrente

  gino.act({ type: 'endPlay' });
  assert.equal(gino.lastError, 'non-consentito'); // solo il mazziere (Tino) o l'host
  tino2.act({ type: 'endPlay' });
  assert.equal(host.view.game.phase, 'taken');
  // mani prese: Gino prende la mano. Ognuno inserisce la sua, Luca lo inserisce l'host
  host.act({ type: 'setTaken', player: ids[0], value: 0 });
  gino.act({ type: 'setTaken', player: ids[1], value: 1 });
  host.act({ type: 'setTaken', player: ids[2], value: 0 });
  tino2.act({ type: 'setTaken', player: ids[3], value: 0 });
  assert.equal(host.view.game.phase, 'review');
  gino.act({ type: 'applyRound' });
  assert.equal(gino.lastError, 'non-consentito');
  tino2.act({ type: 'applyRound' }); // lo applica il mazziere
  const sc = host.view.game.players.map((p) => p.score);
  // Pino 0=0 -> +10, Gino 1=1 -> +12, Luca 0=0 -> +10, Tino puntava 1 e ne ha prese 0 -> -2
  assert.deepEqual(sc, [10, 12, 10, -2]);
  // tutti i telefoni vedono gli stessi punteggi
  for (const p of [gino, tino2]) assert.deepEqual(p.view.game.players.map((x) => x.score), sc);
  assert.equal(host.view.game.phase, 'dealer');
  assert.equal(host.view.game.roundIndex, 1);

  // spettatore che entra a partita iniziata: vede ma non puo' agire; puo' prendere il posto di Luca
  const spy = net.addPhone('bt-5', 'dev-spy', 'Marco'); spy.join();
  assert.equal(spy.view.you, null);
  spy.act({ type: 'startRound' });
  assert.equal(spy.lastError, 'non-hai-un-posto');
  // Luca gioca dal telefono dell'host (e' occupato e collegato): Marco non puo' prenderlo
  spy.claim(ids[2]);
  assert.equal(spy.lastError, 'posto-occupato');
  assert.equal(spy.view.you, null);
  tino.act({ type: 'startRound' }); // tino (vecchio peer) non esiste piu': nessun effetto
  // il posto di Gino e' occupato e connesso: Marco non puo' prenderlo
  const spy2 = net.addPhone('bt-6', 'dev-spy2', 'Altro'); spy2.join();
  spy2.claim(ids[1]);
  assert.equal(spy2.lastError, 'posto-occupato');

  // annulla l'ultimo round (solo host) e lo stato torna a zero per tutti
  gino.act({ type: 'undoRound' });
  assert.equal(gino.lastError, 'solo-host');
  host.act({ type: 'undoRound' });
  assert.deepEqual(gino.view.game.players.map((p) => p.score), [0, 0, 0, 0]);
  assert.equal(gino.view.game.roundIndex, 0);
});

test('lobby: non si avvia in meno di 2, non si cambia a partita iniziata', () => {
  const net = fakeNetwork();
  const host = net.addPhone('local', 'h', 'Solo');
  host.join();
  const cmd = (m) => { net.queue.push(() => net.room.handleMessage('local', m)); net.flush(); };
  cmd({ t: 'start' });
  assert.equal(host.lastError, 'servono-almeno-2-giocatori');
  cmd({ t: 'lobby', op: 'add', name: 'B' });
  cmd({ t: 'start' });
  assert.ok(host.view.game);
  cmd({ t: 'lobby', op: 'add', name: 'C' });
  assert.equal(host.lastError, 'partita-gia-iniziata');
  cmd({ t: 'reset' });
  assert.equal(host.view.game, null);
  cmd({ t: 'lobby', op: 'add', name: 'C' });
  assert.equal(host.view.members.length, 3);
});

test('carica partita salvata: abbina i telefoni per nome, gli altri posti restano liberi', () => {
  const rnd = lcg(11);
  let g = C.createGame(['Pino', 'Gino', 'Tino']);
  for (let i = 0; i < 3; i++)
    g = playRound(g, { betFn: (_, d) => Math.floor(rnd() * (d.handSize + 1)), takenFn: (s, d) => randomTaken(3, d.handSize, rnd) });
  const saved = C.importText(C.exportText(g));

  const net = fakeNetwork();
  const host = net.addPhone('local', 'h', 'Pino'); host.join();
  const gino = net.addPhone('bt-1', 'dev-gino', 'gino'); gino.join(); // maiuscole/minuscole non contano
  const intruso = net.addPhone('bt-2', 'dev-x', 'Altro'); intruso.join();
  const cmd = (m) => { net.queue.push(() => net.room.handleMessage('local', m)); net.flush(); };

  cmd({ t: 'load', names: saved.names, state: saved.state });
  assert.deepEqual(host.view.members.map((m) => m.name), ['Pino', 'Gino', 'Tino']);
  assert.deepEqual(host.view.members.map((m) => m.hasPhone), [true, true, false]);
  assert.equal(host.view.game.roundIndex, 3);
  assert.deepEqual(host.view.game.players.map((p) => p.score), g.players.map((p) => p.score));
  const ids = host.view.members.map((m) => m.id);
  assert.deepEqual(host.view.game.players.map((p) => p.id), ids); // id dei giocatori = id dei posti
  assert.deepEqual(host.view.game.history[0].changes.map((c) => c.playerId), ids);
  assert.equal(gino.view.you, ids[1]);
  // "Altro" e' rimasto fuori dai posti: spettatore, puo' prendere il posto di Tino
  assert.equal(intruso.view.you, null);
  intruso.claim(ids[2]);
  assert.equal(intruso.view.you, ids[2]);
  // e si puo' continuare a giocare dal round 4
  assert.ok(C.derive(host.view.game).handSize > 0);
  intruso.act({ type: 'startRound' }); // dealer del round 4 (indice 3 % 3 = 0 inizia -> dealer = 2 = Tino)
  assert.equal(intruso.lastError, null);
  assert.equal(host.view.game.phase, 'betting');
  // file non valido
  cmd({ t: 'reset' });
  cmd({ t: 'load', names: ['solo uno'], state: null });
  assert.equal(host.lastError, 'file-non-valido');
});

test('piu\' persone su un telefono: addLocal/removeLocal, scelte in ordine sparso', () => {
  const net = fakeNetwork();
  const host = net.addPhone('local', 'h', 'Pino'); host.join();
  const gino = net.addPhone('bt-1', 'dev-gino', 'Gino'); gino.join();
  gino.addLocal('Gina');
  gino.addLocal('Gigi');
  assert.equal(gino.view.mine.length, 3);
  assert.deepEqual(host.view.members.map((m) => m.name), ['Pino', 'Gino', 'Gina', 'Gigi']);
  // si puo' togliere un proprio posto, non quello altrui, non l'ultimo
  const [ginoId, ginaId, gigiId] = gino.view.mine;
  host.view.members.forEach((m) => assert.equal(m.hasPhone, true));
  gino.removeLocal(gigiId); net.flush();
  assert.equal(gino.view.mine.length, 2);
  host.send({ t: 'lobby', op: 'add', name: 'Gigi' }); net.flush(); // lo riaggiunge l'host sul suo telefono
  const pinoId = host.view.mine[0];
  host.removeLocal(ginaId); net.flush();
  assert.equal(host.lastError, 'non-consentito');
  net.room.handleMessage('local', { t: 'start' }); net.flush();
  const ids = host.view.game.players.map((p) => p.id);
  assert.equal(ids.length, 4);

  // round 1: inizia Pino, mazziere = ultimo (Gigi, sul telefono dell'host)
  host.act({ type: 'startRound' });
  assert.equal(host.view.game.phase, 'betting');
  // il telefono di Gino sceglie per Gina e per Gino, in ordine sparso, ma non per Pino
  gino.act({ type: 'bet', player: ginaId, value: 1 });
  assert.equal(gino.lastError, null);
  gino.act({ type: 'bet', player: pinoId, value: 0 });
  assert.equal(gino.lastError, 'non-consentito');
  assert.equal(host.view.game.phase, 'betting'); // manca ancora chi non ha scelto
  gino.act({ type: 'bet', player: ginoId, value: 0 });
  host.act({ type: 'bet', player: pinoId, value: 0 });
  assert.equal(host.view.game.phase, 'betting'); // manca il mazziere
  const gigi = host.view.members.find((m) => m.name === 'Gigi').id;
  host.act({ type: 'bet', player: gigi, value: 1 }); // somma 1, 1 carta: vietato 0 -> 1 ok? 1+1=2 != 1
  assert.equal(host.view.game.phase, 'play');
  // il telefono di Gino cade e rientra: ritrova tutti e due i suoi posti
  net.room.peerLeft('bt-1'); delete net.phones['bt-1']; net.flush();
  const gino2 = net.addPhone('bt-7', 'dev-gino', 'Gino'); gino2.join();
  assert.deepEqual(gino2.view.mine.sort(), [ginoId, ginaId].sort());
});

test('mazziere e ordine a scelta (tra un round e l\'altro, solo host); i punti restano ai giocatori', () => {
  const rnd = lcg(5);
  let g = C.createGame(['A', 'B', 'C', 'D']);
  for (let i = 0; i < 2; i++)
    g = playRound(g, { betFn: (_, d) => Math.floor(rnd() * (d.handSize + 1)), takenFn: (s, d) => randomTaken(4, d.handSize, rnd) });
  const scoreOf = (s) => Object.fromEntries(s.players.map((p) => [p.id, p.score]));
  const before = scoreOf(g);

  assert.equal(C.reduce(g, { type: 'setDealer', player: 'p1' }, 'p0').error, 'solo-host');
  assert.equal(C.reduce(g, { type: 'setOrder', order: ['p3', 'p2', 'p1', 'p0'] }, 'p0').error, 'solo-host');

  // nuovo ordine: D, B, A, C ; mazziere = B
  let r = C.reduce(g, { type: 'setOrder', order: ['p3', 'p1', 'p0', 'p2'] }, 'host');
  assert.ok(r.ok);
  g = r.state;
  assert.deepEqual(g.players.map((p) => p.id), ['p3', 'p1', 'p0', 'p2']);
  assert.deepEqual(scoreOf(g), before); // stessi punti agli stessi giocatori
  g.history.forEach((h) => assert.deepEqual(h.changes.map((c) => c.playerId), ['p3', 'p1', 'p0', 'p2']));
  r = C.reduce(g, { type: 'setDealer', player: 'p1' }, 'host');
  assert.ok(r.ok);
  g = r.state;
  let d = C.derive(g);
  assert.equal(g.players[d.dealer].id, 'p1');
  assert.equal(g.players[d.order[0]].id, 'p0'); // inizia chi viene dopo il mazziere
  // storico e file restano coerenti con il nuovo ordine
  assert.match(C.exportText(g).split('\n')[0], /^4, 3, D, B, A, C$/);
  const again = C.importText(C.exportText(g)).state;
  assert.deepEqual(again.players.map((p) => p.score), g.players.map((p) => p.score));

  // dopo un round la rotazione prosegue da li' (il mazziere passa al giocatore dopo, nell'ordine scelto)
  g = playRound(g, { betFn: () => 0, takenFn: (s, dd) => randomTaken(4, dd.handSize, rnd) });
  d = C.derive(g);
  assert.equal(g.players[d.dealer].id, 'p0');

  // non a meta' round, e id sbagliati
  const mid = C.reduce(g, { type: 'startRound' }, 'host').state;
  assert.equal(C.reduce(mid, { type: 'setDealer', player: 'p1' }, 'host').error, 'fase-sbagliata');
  assert.equal(C.reduce(g, { type: 'setOrder', order: ['p0', 'p1'] }, 'host').error, 'ordine-non-valido');
  assert.equal(C.reduce(g, { type: 'setOrder', order: ['p0', 'p0', 'p1', 'p2'] }, 'host').error, 'ordine-non-valido');
  assert.equal(C.reduce(g, { type: 'setDealer', player: 'zz' }, 'host').error, 'giocatore-sconosciuto');
});

test('riprendi da punteggi: round + totali, lo storico parte da li\'', () => {
  const players = [
    { name: 'Pino', score: 120 },
    { name: 'Gino', score: -14 },
    { name: 'Tino', score: 66 },
  ];
  let g = C.createGameFromTotals(players, 5);
  assert.equal(g.roundIndex, 5); // 5 round finiti: si gioca il 6
  assert.equal(g.phase, 'dealer');
  assert.deepEqual(g.players.map((p) => p.score), [120, -14, 66]);
  assert.equal(g.history.length, 0);
  assert.deepEqual(g.base.rounds, 5);
  assert.equal(C.reduce(g, { type: 'undoRound' }, 'host').error, 'niente-da-annullare');
  // si gioca il round 6 con le carte giuste
  assert.equal(C.derive(g).handSize, g.rounds[5].handSize);
  const rnd = lcg(2);
  g = playRound(g, { betFn: (_, d) => Math.floor(rnd() * (d.handSize + 1)), takenFn: (s, d) => randomTaken(3, d.handSize, rnd) });
  assert.equal(g.history.length, 1);
  assert.equal(g.history[0].round, 6);
  assert.equal(g.history[0].changes[0].score, 120 + g.history[0].changes[0].delta);
  // file: la riga @base porta il punto di partenza; si rilegge identico
  const text = C.exportText(g);
  assert.match(text, /^3, 7, Pino, Gino, Tino\n@base, 5, 120, -14, 66\n/);
  const back = C.importText(text).state;
  assert.deepEqual(back.players.map((p) => p.score), g.players.map((p) => p.score));
  assert.equal(back.history.length, 1);
  assert.equal(back.history[0].round, 6);
  assert.equal(C.exportText(back), text);
  // annullando si torna al punto di partenza, non oltre
  const u = C.reduce(g, { type: 'undoRound' }, 'host').state;
  assert.deepEqual(u.players.map((p) => p.score), [120, -14, 66]);
  assert.equal(C.reduce(u, { type: 'undoRound' }, 'host').error, 'niente-da-annullare');
  // i file vecchi (senza @base) si leggono come prima
  assert.equal(C.importText('3, 1, A, B, C\n').state.roundIndex, 0);
  // valori non validi
  assert.throws(() => C.createGameFromTotals(players, -1));
  assert.throws(() => C.createGameFromTotals(players, 999));
  assert.throws(() => C.createGameFromTotals([{ name: 'A', score: 1.5 }, { name: 'B', score: 0 }], 1));
  assert.throws(() => C.importText('3, 7, A, B, C\n@base, 5, 1, 2\n'));
  // oltre l'ultimo round: partita finita
  const fin = C.createGameFromTotals(players, C.roundsFor(3).length);
  assert.equal(fin.phase, 'finished');
});

test('riprendi da punteggi nella stanza (startFrom) e scelta del mazziere', () => {
  const net = fakeNetwork();
  const host = net.addPhone('local', 'h', 'Pino'); host.join();
  const gino = net.addPhone('bt-1', 'dev-gino', 'Gino'); gino.join();
  const tino = net.addPhone('bt-2', 'dev-tino', 'Tino'); tino.join();
  const cmd = (m) => { net.queue.push(() => net.room.handleMessage('local', m)); net.flush(); };
  const [a, b, c] = host.view.members.map((m) => m.id);
  gino.send({ t: 'startFrom', lastRound: 3, scores: {} }); net.flush();
  assert.equal(gino.lastError, 'solo-host');
  cmd({ t: 'startFrom', lastRound: 99, scores: {} });
  assert.equal(host.lastError, 'round-non-valido');
  cmd({ t: 'startFrom', lastRound: 3, scores: { [a]: 40, [b]: '-8', [c]: 22 } });
  assert.deepEqual(host.view.game.players.map((p) => p.score), [40, -8, 22]);
  assert.equal(host.view.game.roundIndex, 3);
  assert.equal(gino.view.you, b); // i telefoni restano ai loro giocatori
  // l'host sceglie il mazziere; Gino no
  gino.act({ type: 'setDealer', player: b }); net.flush();
  assert.equal(gino.lastError, 'solo-host');
  host.act({ type: 'setDealer', player: b });
  const g = host.view.game;
  assert.equal(g.players[C.derive(g).dealer].id, b);
  // ora il mazziere e' Gino: puo' avviare il round dal suo telefono
  gino.act({ type: 'startRound' });
  assert.equal(host.view.game.phase, 'betting');
});

test('salvataggio: solo fino all\'ultimo round finito, a meta\' round non cambia nulla', () => {
  const rnd = lcg(9);
  let g = C.createGame(['A', 'B', 'C']);
  for (let i = 0; i < 2; i++)
    g = playRound(g, { betFn: (_, d) => Math.floor(rnd() * (d.handSize + 1)), takenFn: (s, d) => randomTaken(3, d.handSize, rnd) });
  const saved = C.exportText(g);
  // inizia il round 3, qualcuno ha gia' puntato / preso: il salvataggio e' identico
  let m = C.reduce(g, { type: 'startRound' }, 'host').state;
  assert.equal(C.exportText(m), saved);
  m = C.reduce(m, { type: 'bet', player: 'p0', value: 0 }, 'host').state; // round 3: il mazziere e' p1, p0 puo' puntare
  assert.equal(C.exportText(m), saved);
  assert.equal(saved.split('\n').length, 2 + 2 + 0); // intestazione + 2 round + riga finale vuota
  // e ricaricandolo si riparte dal round 3 con gli stessi punti
  const back = C.importText(saved).state;
  assert.equal(back.roundIndex, 2);
  assert.deepEqual(back.players.map((p) => p.score), g.players.map((p) => p.score));
});

test('mazzo ridotto per provare: meno round, salvato nel file, scelto dall\'host', () => {
  // 3 giocatori, 8 carte: 2 carte a testa al massimo -> 1, 2, 1, e l'ultimo x2
  const g0 = C.createGame(['A', 'B', 'C'], { deck: 8 });
  assert.deepEqual(g0.rounds.map((r) => r.handSize), [1, 2, 1, 1]);
  assert.equal(g0.rounds[3].multiplier, 2);
  const rnd = lcg(4);
  let g = g0;
  while (g.phase !== 'finished')
    g = playRound(g, { betFn: (_, d) => Math.floor(rnd() * (d.handSize + 1)), takenFn: (s, d) => randomTaken(3, d.handSize, rnd) });
  assert.equal(g.history.length, 4);
  // il file ricorda il mazzo (riga @deck) e si rilegge uguale; i file normali non cambiano
  const text = C.exportText(g);
  assert.match(text, /^3, 5, A, B, C\n@deck, 8\n/);
  const back = C.importText(text);
  assert.equal(back.deck, 8);
  assert.equal(back.state.phase, 'finished');
  assert.equal(C.exportText(back.state), text);
  assert.doesNotMatch(C.exportText(C.createGame(['A', 'B', 'C'])), /@deck/);
  assert.throws(() => C.importText('3, 1, A, B, C\n@deck, 2\n')); // meno carte dei giocatori
  assert.throws(() => C.importText('3, 1, A, B, C\n@deck, 99\n'));
  // insieme a @base
  const fb = C.createGameFromTotals([{ name: 'A', score: 5 }, { name: 'B', score: 1 }, { name: 'C', score: 0 }], 2, { deck: 8 });
  assert.match(C.exportText(fb), /^3, 3, A, B, C\n@deck, 8\n@base, 2, 5, 1, 0\n$/);
  assert.equal(C.importText(C.exportText(fb)).state.rounds.length, 4);

  // nella stanza: lo sceglie solo l'host, non piu' piccolo dei giocatori, vale anche per ripartire da punteggi
  const net = fakeNetwork();
  const host = net.addPhone('local', 'h', 'Pino'); host.join();
  const gino = net.addPhone('bt-1', 'dev-gino', 'Gino'); gino.join();
  const tino = net.addPhone('bt-2', 'dev-tino', 'Tino'); tino.join();
  const cmd = (m) => { net.queue.push(() => net.room.handleMessage('local', m)); net.flush(); };
  assert.equal(host.view.deck, 40);
  gino.send({ t: 'lobby', op: 'deck', value: 8 }); net.flush();
  assert.equal(gino.lastError, 'solo-host');
  cmd({ t: 'lobby', op: 'deck', value: 1 });
  assert.equal(host.lastError, 'mazzo-non-valido');
  cmd({ t: 'lobby', op: 'deck', value: 2 });
  cmd({ t: 'start' });
  assert.equal(host.lastError, 'mazzo-troppo-piccolo'); // 3 giocatori, 2 carte
  cmd({ t: 'lobby', op: 'deck', value: 8 });
  assert.equal(gino.view.deck, 8); // lo vedono tutti
  cmd({ t: 'start' });
  assert.equal(host.view.game.rounds.length, 4);
  assert.equal(host.view.deck, 8);
  cmd({ t: 'reset' });
  cmd({ t: 'startFrom', lastRound: 3, scores: {} });
  assert.equal(host.view.game.rounds.length, 4);
  assert.equal(host.view.game.roundIndex, 3);
  // caricare un file di prova rimette il mazzo giusto
  cmd({ t: 'reset' });
  cmd({ t: 'lobby', op: 'deck', value: 40 });
  const saved = C.importText(text);
  cmd({ t: 'load', names: saved.names, state: saved.state, deck: saved.deck });
  assert.equal(host.view.deck, 8);
});

test('lobby: scelta del primo mazziere', () => {
  const C2 = require('../web/presina-core.js');
  const sent = [];
  const room = new C2.Room({ send: (p, m) => sent.push([p, m]) });
  room.handleMessage('local', { t: 'join', clientId: 'h', name: 'A' });
  for (const n of ['B', 'C']) room.handleMessage('local', { t: 'lobby', op: 'add', name: n });
  const last = () => sent.filter(([p, m]) => p === 'local' && m.t === 'sync').pop()[1];
  assert.equal(last().firstDealer, room.members[2].id); // di base l'ultimo
  room.handleMessage('local', { t: 'lobby', op: 'dealer', id: room.members[0].id });
  room.handleMessage('local', { t: 'start' });
  const g = last().game;
  assert.equal(g.players[C2.derive(g).dealer].name, 'A');
});

/* --- Modalita' carte: l'app distribuisce, ognuno gioca dal suo telefono, le prese si contano da sole --- */
test('carte: valore, vincitore della presa, obbligo di seme', () => {
  // ordine della briscola: Asso > 3 > Re > Cavallo > Fante > 7 > 6 > 5 > 4 > 2
  assert.deepEqual(C.RANKS, ['2', '4', '5', '6', '7', 'F', 'Q', 'R', '3', 'A']);
  assert.equal(C.FULL_DECK.length, 40);
  assert.equal(new Set(C.FULL_DECK).size, 40);
  const t = (...cs) => cs.map((c, i) => ({ player: 'p' + i, card: c }));
  // vince il piu' alto del seme di mano, le altre carte non contano
  assert.equal(C.trickWinner(t('d5', 'dA', 'sA'), 'b'), 'p1');
  assert.equal(C.trickWinner(t('d5', 'd3', 'dR'), null), 'p1'); // il 3 batte il Re
  // una briscola batte tutto, anche l'asso del seme di mano; tra due briscole vince la piu' alta
  assert.equal(C.trickWinner(t('dA', 'b2', 'sA'), 'b'), 'p1');
  assert.equal(C.trickWinner(t('dA', 'b2', 'bQ'), 'b'), 'p2');
  // senza briscola (mazzo finito) conta il seme della prima carta
  assert.equal(C.trickWinner(t('s4', 'dA', 's6'), null), 'p2');
  // obbligo di seme
  assert.deepEqual(C.legalCards([{ player: 'x', card: 'd2' }], ['d5', 's3', 'dA']), ['d5', 'dA']);
  assert.deepEqual(C.legalCards([{ player: 'x', card: 'd2' }], ['s3', 'bA']), ['s3', 'bA']); // non hai il seme: libero
  assert.deepEqual(C.legalCards([], ['s3', 'bA']), ['s3', 'bA']); // apri tu: libero
});

function cardGame(n, deck = 40) {
  const g = C.createGame(Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'G' + i })), { deck, cards: true });
  return g;
}

test('carte: distribuzione, briscola dalle carte rimaste, nessuna briscola a mazzo finito', () => {
  // 3 giocatori, round 1 (1 carta a testa): 37 carte restano, la briscola e' una di quelle
  let g = cardGame(3);
  let r = C.reduce(g, { type: 'startRound', seed: 1 }, 'host', ['p0']);
  assert.equal(r.ok, true);
  g = r.state;
  const all = Object.values(g.cards.hands).flat();
  assert.equal(all.length, 3);
  assert.equal(g.cards.rest.length, 37);
  assert.ok(g.cards.rest.includes(g.cards.trumpCard));
  assert.equal(g.cards.trumpSuit, g.cards.trumpCard[0]);
  assert.equal(new Set([...all, ...g.cards.rest]).size, 40); // tutte le carte, nessuna doppia
  // lo stesso seme da' la stessa distribuzione, un altro seme una diversa
  const again = C.reduce(cardGame(3), { type: 'startRound', seed: 1 }, 'host', ['p0']).state;
  assert.deepEqual(again.cards.hands, g.cards.hands);
  const other = C.reduce(cardGame(3), { type: 'startRound', seed: 2 }, 'host', ['p0']).state;
  assert.notDeepEqual(other.cards.hands, g.cards.hands);

  // 4 giocatori, ultimo round di salita (10 carte a testa): il mazzo finisce, niente briscola
  let g4 = cardGame(4);
  g4.roundIndex = 9;
  g4.shift = 0;
  const d4 = C.derive(g4);
  assert.equal(d4.handSize, 10);
  g4 = C.reduce(g4, { type: 'startRound', seed: 5 }, 'host', [g4.players[d4.dealer].id]).state;
  assert.equal(g4.cards.rest.length, 0);
  assert.equal(g4.cards.trumpCard, null);
  assert.equal(g4.cards.trumpSuit, null);
  Object.values(g4.cards.hands).forEach((h) => assert.equal(h.length, 10));
});

// gioca un round intero con le regole: ognuno gioca la prima carta consentita
function playAllCards(g, pick = (legal) => legal[0]) {
  const log = [];
  while (g.phase === 'play') {
    const d = C.derive(g);
    const pid = g.players[d.turn].id;
    const legal = C.legalCards(g.cards.trick, g.cards.hands[pid]);
    const card = pick(legal, pid, g);
    const r = C.reduce(g, { type: 'playCard', player: pid, card }, pid, [pid]);
    assert.equal(r.ok, true, r.error);
    g = r.state;
    log.push([pid, card]);
  }
  return { g, log };
}

test('carte: un round intero, prese contate da sole, a turno e col seme obbligato', () => {
  let g = cardGame(3);
  const dealerId = () => g.players[C.derive(g).dealer].id;
  // round 1..3 di salita: si arriva a 3 carte a testa passando dal round 3
  g.roundIndex = 2;
  g = C.reduce(g, { type: 'startRound', seed: 7 }, 'host', [dealerId()]).state;
  assert.equal(C.derive(g).handSize, 3);
  // puntate in parallelo (il mazziere per ultimo)
  const d = C.derive(g);
  for (const idx of d.order.slice(0, 2)) g = C.reduce(g, { type: 'bet', player: g.players[idx].id, value: 1 }, g.players[idx].id, [g.players[idx].id]).state;
  assert.equal(g.phase, 'betting');
  const dl = g.players[d.dealer].id;
  g = C.reduce(g, { type: 'bet', player: dl, value: 0 }, dl, [dl]).state; // 1+1+0 = 2 (vietato sarebbe 1)
  assert.equal(g.phase, 'play');
  assert.deepEqual(g.taken, [0, 0, 0]);
  // non si puo' giocare fuori turno, ne' una carta che non si ha, ne' per un altro
  const first = g.players[C.derive(g).turn].id;
  const other = g.players.find((p) => p.id !== first).id;
  assert.equal(C.reduce(g, { type: 'playCard', player: other, card: g.cards.hands[other][0] }, other, [other]).error, 'non-e-il-tuo-turno');
  assert.equal(C.reduce(g, { type: 'playCard', player: first, card: 'zz' }, first, [first]).error, 'carta-non-in-mano');
  assert.equal(C.reduce(g, { type: 'playCard', player: first, card: g.cards.hands[first][0] }, other, [other]).error, 'non-consentito');
  // nemmeno l'host puo' giocare per un altro
  assert.equal(C.reduce(g, { type: 'playCard', player: first, card: g.cards.hands[first][0] }, 'host', [other]).error, 'non-consentito');
  // il round non si puo' piu' ritoccare a mano
  assert.equal(C.reduce(g, { type: 'setTaken', player: first, value: 1 }, 'host', [first]).error, 'automatico');
  assert.equal(C.reduce(g, { type: 'endPlay' }, 'host', [first]).error, 'automatico');

  // si gioca tutto: la risposta al seme e' rispettata e chi vince apre la presa dopo
  const handsBefore = JSON.parse(JSON.stringify(g.cards.hands));
  const { g: end, log } = playAllCards(g);
  assert.equal(end.phase, 'review');
  assert.equal(log.length, 9);
  assert.equal(end.taken.reduce((a, b) => a + b, 0), 3);
  Object.values(end.cards.hands).forEach((h) => assert.equal(h.length, 0));
  // ricostruisco le prese a mano per controllare i conteggi
  const won = { p0: 0, p1: 0, p2: 0 };
  for (let k = 0; k < 3; k++) {
    const trick = log.slice(k * 3, k * 3 + 3).map(([player, card]) => ({ player, card }));
    const lead = trick[0].card[0];
    trick.forEach((t) => { if (t.card[0] !== lead) assert.ok(!handsBefore[t.player].some((c) => c[0] === lead && !log.slice(0, k * 3 + trick.indexOf(t)).some(([, x]) => x === c)), 'seme non rispettato'); });
    won[C.trickWinner(trick, end.cards.trumpSuit)]++;
    if (k < 2) assert.equal(log[(k + 1) * 3][0], C.trickWinner(trick, end.cards.trumpSuit)); // chi vince apre
  }
  assert.deepEqual(end.players.map((p, i) => end.taken[i]), end.players.map((p) => won[p.id]));
  // solo il mazziere (o l'host) applica i punteggi; poi si riparte da zero carte
  const dl2 = end.players[C.derive(end).dealer].id;
  const notDealer = end.players.find((p) => p.id !== dl2).id;
  assert.equal(C.reduce(end, { type: 'applyRound' }, notDealer, [notDealer]).error, 'non-consentito');
  const applied = C.reduce(end, { type: 'applyRound' }, dl2, [dl2]);
  assert.equal(applied.ok, true);
  assert.equal(applied.state.phase, 'dealer');
  assert.deepEqual(applied.state.cards.hands, {});
  assert.equal(applied.state.history.length, 1);
  assert.deepEqual(applied.state.history[0].changes.map((c) => c.taken), end.taken);
});

test('carte: stanza, una persona per telefono, mani segrete e annullo chiamate', () => {
  const net = fakeNetwork();
  const host = net.addPhone('local', 'dev-pino', 'Pino'); host.join();
  const gino = net.addPhone('bt-1', 'dev-gino', 'Gino'); gino.join();
  const hostCmd = (m) => { host.send(m); net.flush(); };
  // non possibile con un posto aggiunto sullo stesso telefono
  hostCmd({ t: 'lobby', op: 'add', name: 'Luca' });
  assert.equal(host.view.cardsOk, false);
  hostCmd({ t: 'lobby', op: 'cards', value: true });
  hostCmd({ t: 'start' });
  assert.equal(host.lastError, 'una-persona-per-telefono');
  hostCmd({ t: 'lobby', op: 'remove', id: host.view.members[2].id });
  assert.equal(host.view.cardsOk, true);
  assert.equal(host.view.cardsMode, true);
  const tino = net.addPhone('bt-2', 'dev-tino', 'Tino'); tino.join();
  hostCmd({ t: 'start' });
  assert.equal(host.view.game.cards.on, true);
  assert.equal(gino.view.cardsMode, true);

  // il mazziere avvia il round dal suo telefono: ognuno vede solo la propria mano
  const ids = host.view.members.map((m) => m.id);
  const byName = { Pino: host, Gino: gino, Tino: tino };
  const dlId = host.view.game.players[C.derive(host.view.game).dealer].id;
  const dealerPhone = Object.values(byName).find((p) => p.view.mine[0] === dlId);
  dealerPhone.act({ type: 'startRound', seed: 'hack' }); // un seme mandato dal telefono viene ignorato
  assert.equal(host.view.game.phase, 'betting');
  for (const [name, ph] of Object.entries(byName)) {
    const hands = ph.view.game.cards.hands;
    assert.deepEqual(Object.keys(hands), ph.view.mine, name + ' vede solo la sua mano');
    assert.equal(hands[ph.view.mine[0]].length, C.derive(ph.view.game).handSize);
    assert.equal(ph.view.game.cards.rest, undefined);
    assert.equal(Object.keys(ph.view.game.cards.handCounts).length, 3);
  }
  // l'host non puo' puntare per un altro, nemmeno lui
  const otherThanHost = ids.find((id) => id !== host.view.mine[0] && id !== dlId);
  host.act({ type: 'bet', player: otherThanHost, value: 0 });
  assert.equal(host.lastError, 'non-consentito');
});

test('carte: ultimo round a occhi chiusi (si vedono le carte degli altri, non la propria)', () => {
  let g = cardGame(3);
  g.roundIndex = g.rounds.length - 1; // ultimo round: 1 carta, punti doppi
  assert.equal(C.derive(g).multiplier, 2);
  const dl = g.players[C.derive(g).dealer].id;
  g = C.reduce(g, { type: 'startRound', seed: 3 }, 'host', [dl]).state;
  // ogni telefono riceve le carte degli altri ma non la sua
  const v = C.redactGame(g, ['p1']);
  assert.equal(v.cards.blind, true);
  assert.deepEqual(Object.keys(v.cards.hands).sort(), ['p0', 'p2']);
  assert.deepEqual(v.cards.hands.p0, g.cards.hands.p0);
  assert.equal(v.cards.handCounts.p1, 1);
  // nei round normali resta il contrario
  let n = cardGame(3);
  n = C.reduce(n, { type: 'startRound', seed: 3 }, 'host', [n.players[C.derive(n).dealer].id]).state;
  assert.deepEqual(Object.keys(C.redactGame(n, ['p1']).cards.hands), ['p1']);
  assert.equal(C.redactGame(n, ['p1']).cards.blind, undefined);
  // si puo' giocare senza dire la carta: e' l'unica che si ha
  const d = C.derive(g);
  for (const idx of d.order) {
    const id = g.players[idx].id;
    const bet = idx === d.dealer ? (d.forbiddenBet === 0 ? 1 : 0) : 0;
    g = C.reduce(g, { type: 'bet', player: id, value: bet }, id, [id]).state;
  }
  assert.equal(g.phase, 'play');
  const first = g.players[C.derive(g).turn].id;
  const r = C.reduce(g, { type: 'playCard', player: first }, first, [first]);
  assert.equal(r.ok, true);
  assert.equal(r.state.cards.trick[0].card, g.cards.hands[first][0]);
});
