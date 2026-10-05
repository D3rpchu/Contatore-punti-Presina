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
  let d = C.derive(g);
  for (let k = 0; k < g.players.length; k++) {
    d = C.derive(g);
    const idx = d.currentBettor;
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

test('ordine di dichiarazione, mazziere e numero vietato', () => {
  let g = C.createGame(['A', 'B', 'C']); // 13 carte, round 1 = 1 carta
  let d = C.derive(g);
  assert.equal(d.dealer, 2); // round 0: inizia A, mazziere C (ultimo a dichiarare)
  g = C.reduce(g, { type: 'startRound' }, 'host').state;
  g = C.reduce(g, { type: 'bet', player: 'p0', value: 0 }, 'p0').state;
  g = C.reduce(g, { type: 'bet', player: 'p1', value: 0 }, 'p1').state;
  d = C.derive(g);
  assert.equal(d.currentBettor, 2);
  assert.equal(d.forbiddenBet, 1); // somma 0, 1 carta: l'ultimo non puo' dire 1
  const bad = C.reduce(g, { type: 'bet', player: 'p2', value: 1 }, 'p2');
  assert.deepEqual([bad.ok, bad.error], [false, 'valore-vietato']);
  assert.ok(C.reduce(g, { type: 'bet', player: 'p2', value: 0 }, 'p2').ok);
  // fuori range
  assert.equal(C.reduce(g, { type: 'bet', player: 'p2', value: 5 }, 'p2').error, 'valore-non-valido');
  assert.equal(C.reduce(g, { type: 'bet', player: 'p2', value: 0.5 }, 'p2').error, 'valore-non-valido');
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
  assert.equal(C.reduce(g, { type: 'bet', player: 'p1', value: 0 }, 'p1').error, 'non-e-il-tuo-turno');
  g = C.reduce(g, { type: 'bet', player: 'p0', value: 0 }, 'host').state; // host per conto di p0
  assert.equal(C.reduce(g, { type: 'endPlay' }, 'p1').error, 'fase-sbagliata');
  assert.equal(C.reduce(g, { type: 'applyRound' }, 'p1').error, 'fase-sbagliata');
  // il giocatore puo' annullare la propria puntata, non quella degli altri
  assert.equal(C.reduce(g, { type: 'undoBet' }, 'p1').error, 'non-consentito');
  assert.ok(C.reduce(g, { type: 'undoBet' }, 'p0').ok);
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
  hostCmd({ t: 'lobby', op: 'add', name: 'Luca (senza telefono)' });
  assert.deepEqual(host.view.members.map((m) => m.name), ['Pino', 'Gino', 'Tino', 'Luca (senza telefono)']);
  assert.equal(host.view.members[3].hasPhone, false);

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
  // Gino prova a puntare fuori turno e per un altro
  gino.act({ type: 'bet', player: ids[1], value: 0 });
  assert.equal(gino.lastError, 'non-e-il-tuo-turno');
  host.act({ type: 'bet', player: ids[0], value: 0 }); // Pino (host) per se'
  gino.act({ type: 'bet', player: ids[2], value: 0 }); // Gino per Luca
  assert.equal(gino.lastError, 'non-e-il-tuo-turno'); // ed e' anche il turno di Gino
  gino.act({ type: 'bet', player: ids[1], value: 1 });
  assert.equal(gino.lastError, null);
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
  assert.equal(gino.lastError, 'solo-host');
  host.act({ type: 'endPlay' });
  // mani prese: Gino prende la mano. Ognuno inserisce la sua, Luca lo inserisce l'host
  host.act({ type: 'setTaken', player: ids[0], value: 0 });
  gino.act({ type: 'setTaken', player: ids[1], value: 1 });
  host.act({ type: 'setTaken', player: ids[2], value: 0 });
  tino2.act({ type: 'setTaken', player: ids[3], value: 0 });
  assert.equal(host.view.game.phase, 'review');
  gino.act({ type: 'applyRound' });
  assert.equal(gino.lastError, 'solo-host');
  host.act({ type: 'applyRound' });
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
  spy.claim(ids[2]);
  assert.equal(spy.view.you, ids[2]);
  tino.act({ type: 'startRound' }); // tino (vecchio peer) non esiste piu': nessun effetto
  // round 2: inizia Gino (idx 1), mazziere Pino (idx 0). Non e' Marco (Luca) -> non consentito
  spy.act({ type: 'startRound' });
  assert.equal(spy.lastError, 'non-consentito');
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
