/*
 * Prova dell'interfaccia: 4 "telefoni" (schede di Chromium) collegati col trasporto di prova.
 * Richiede playwright e Chromium (gia' presenti in questo ambiente).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('/opt/npm-tools/node_modules/playwright')); }

const webDir = path.join(__dirname, '../web');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

function serve() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const f = path.join(webDir, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
      fs.readFile(f, (err, data) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
        res.end(data);
      });
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SCREEN = { width: 390, height: 560 };

async function setup() {
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: SCREEN, acceptDownloads: true });
  const errors = [];
  const phone = async (name) => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(name + ' console: ' + m.text()); });
    await p.goto(url);
    return p;
  };
  const host = async (name) => {
    const p = await phone(name);
    await p.fill('#name', name);
    await p.click('[data-act=host]');
    await p.waitForSelector(`text=Stanza di ${name}`);
    return p;
  };
  const join = async (name, hostName) => {
    const p = await phone(name);
    await p.fill('#name', name);
    await p.click('[data-act=join]');
    await p.waitForSelector('[data-act=joinRoom]', { timeout: 8000 });
    await p.click('[data-act=joinRoom]');
    await p.waitForSelector(`text=Stanza di ${hostName}`, { timeout: 8000 });
    return p;
  };
  const addPerson = async (p, name) => {
    await p.fill('#newName', name);
    await p.click('[data-act=addMember]');
    await p.waitForSelector(`.item:has-text("${name}")`);
  };
  const game = (p) => p.evaluate(() => window.__presina.app.client.view.game);
  const scores = async (p) => (await game(p)).players.map((x) => x.score);
  const waitPhase = async (p, ph) => {
    for (let i = 0; i < 80; i++) { if ((await game(p)).phase === ph) return; await sleep(50); }
    throw new Error('fase non raggiunta: ' + ph + ' (ora ' + (await game(p)).phase + ')');
  };
  const close = async () => { await browser.close(); server.close(); };
  return { phone, host, join, addPerson, game, scores, waitPhase, close, errors };
}

test('interfaccia: round completo, schede, torna in cima, riconnessione, mazziere/ordine, salvataggio', async () => {
  const t = await setup();
  try {
    const host = await t.host('Pino');
    const gino = await t.join('Gino', 'Pino');
    const tino = await t.join('Tino', 'Pino');
    // Luca gioca dal telefono dell'host (che ha quindi due giocatori)
    await t.addPerson(host, 'Luca');
    await gino.waitForSelector('text=Luca');
    assert.equal(await gino.locator('[data-act=start]').count(), 0); // solo l'host avvia
    await host.click('[data-act=start]');
    for (const p of [host, gino, tino]) await p.waitForSelector('text=Chi è il mazziere?');
    // le tre schede ci sono
    for (const p of [host, gino, tino]) assert.equal(await p.locator('.tabs button').count(), 3);

    // round 1: inizia Pino, mazziere Luca (telefono dell'host)
    assert.match(await host.locator('.currentPlayer').innerText(), /Luca/);
    assert.equal(await gino.locator('[data-act=startRound]').count(), 0);
    await host.click('[data-act=startRound]');
    await t.waitPhase(gino, 'betting');

    // Le puntate arrivano in ordine sparso. Pino (host) sceglie per primo? No: prima Tino.
    await tino.click('.item:has-text("Tino") [data-act=bet][data-value="0"]');
    await host.waitForSelector('.item:has-text("Tino") strong');
    // torna in cima: l'host scorre in basso, poi un cambiamento lo riporta su
    await host.evaluate(() => window.scrollTo(0, 99999));
    assert.ok((await host.evaluate(() => window.scrollY)) > 0, 'la pagina dovrebbe essere scorribile');
    await gino.click('.item:has-text("Gino") [data-act=bet][data-value="1"]');
    await host.waitForSelector('.item:has-text("Gino") strong');
    assert.equal(await host.evaluate(() => window.scrollY), 0);
    // il mazziere (Luca) non puo' ancora scegliere; Pino si': l'host lo sceglie
    assert.equal(await host.locator('.item:has-text("Luca") [data-act=bet]').count(), 0);
    await host.click('.item:has-text("Pino") [data-act=bet][data-value="0"]'); // Pino
    // ora il mazziere Luca e' pronto: auto-selezionato, 0 vietato (somma 1 su 1 carta)
    await host.waitForSelector('.item:has-text("Luca") [data-act=bet]');
    assert.equal(await host.locator('.item:has-text("Luca") [data-act=bet][data-value="0"]').isDisabled(), true);
    // chi ha gia' scelto non puo' andare avanti da solo: finche' manca Luca, si resta nelle puntate
    assert.equal((await t.game(gino)).phase, 'betting');
    await host.click('.item:has-text("Luca") [data-act=bet][data-value="1"]');
    for (const p of [host, gino, tino]) await p.waitForSelector('text=Giocate');

    // schede: classifica e storico sul telefono di Gino, poi si torna alla partita
    await gino.click('[data-tab=classifica]');
    await gino.waitForSelector('h2:has-text("Classifica")');
    assert.equal(await gino.locator('text=Gino').count() > 0, true);
    await gino.click('[data-tab=storico]');
    await gino.waitForSelector('text=Nessun round ancora finito');
    await gino.click('[data-tab=partita]');
    await gino.waitForSelector('text=Giocate');

    // l'host passa alle mani prese; gli altri non hanno il pulsante
    assert.equal(await gino.locator('[data-act=endPlay]').count(), 0);
    await host.click('[data-act=endPlay]');
    await t.waitPhase(tino, 'taken');

    // Tino perde il collegamento: rientra da solo e ritrova il suo posto
    await tino.evaluate(() => Net._simulateLoss());
    await tino.waitForSelector('.stepTitle:has-text("Prese")', { timeout: 10000 });
    assert.equal(await tino.evaluate(() => window.__presina.app.client.view.mine.length), 1);

    // mani prese: l'host inserisce Pino e poi Luca (passa da solo al successivo dei suoi)
    await host.click('.item:has-text("Pino") [data-act=setTaken][data-value="0"]');
    await host.click('.item:has-text("Luca") [data-act=setTaken][data-value="0"]');
    await gino.click('.item:has-text("Gino") [data-act=setTaken][data-value="1"]');
    await tino.click('.item:has-text("Tino") [data-act=setTaken][data-value="0"]');
    for (const p of [host, gino, tino]) await p.waitForSelector('text=Controlla il round');
    assert.equal(await gino.locator('[data-act=apply]').count(), 0);
    await host.click('[data-act=apply]');
    await t.waitPhase(gino, 'dealer');
    // Pino 0=0 +10, Gino 1=1 +12, Tino 0=0 +10, Luca 1/0 -2
    for (const p of [host, gino, tino]) assert.deepEqual(await t.scores(p), [10, 12, 10, -2]);

    // classifica sullo schermo e storico con il round appena giocato
    await gino.click('[data-tab=classifica]');
    assert.match(await gino.locator('.item:has-text("Gino")').first().innerText(), /12/);
    await gino.click('[data-tab=storico]');
    await gino.waitForSelector('td:has-text("Gino: +12")');
    await gino.click('[data-tab=partita]');

    // salvataggio: solo round finiti, compatibile con l'html originale
    await host.click('[data-tab=classifica]');
    assert.match(await host.locator('[data-act=save]').innerText(), /fino al round 1 finito/);
    const [download] = await Promise.all([host.waitForEvent('download'), host.click('[data-act=save]')]);
    assert.equal(fs.readFileSync(await download.path(), 'utf8'), '4, 2, Pino, Gino, Tino, Luca\n10, 12, 10, -2\n');
    await host.click('[data-tab=partita]');

    // scelta del mazziere e dell'ordine (solo l'host)
    assert.equal(await gino.locator('[data-act=openTable]').count(), 0);
    assert.match(await host.locator('.currentPlayer').innerText(), /Pino/); // round 2: mazziere Pino
    await host.click('[data-act=openTable]');
    await host.click('.item:has-text("Gino") [data-act=tableDealer]');
    await host.click('.item:has-text("Tino") [data-act=tableUp]'); // Pino, Gino, Tino -> ordine Pino, Tino, Gino, Luca
    await host.click('[data-act=tableSave]');
    await host.waitForSelector('.currentPlayer:has-text("Gino")');
    const g2 = await t.game(gino);
    assert.deepEqual(g2.players.map((p) => p.name), ['Pino', 'Tino', 'Gino', 'Luca']); // Tino spostato sopra Gino
    assert.deepEqual(Object.fromEntries(g2.players.map((p) => [p.name, p.score])), { Pino: 10, Gino: 12, Tino: 10, Luca: -2 }); // i punti restano ai giocatori
    for (const p of [host, gino, tino]) await p.waitForSelector('.currentPlayer:has-text("Gino")');

    // annulla ultimo round: serve il secondo tocco
    await host.click('[data-tab=classifica]');
    await host.click('[data-act=undoRound]');
    assert.deepEqual((await t.scores(host)).sort((a, b) => a - b), [-2, 10, 10, 12]); // non ancora annullato
    await host.click('[data-act=undoRound]');
    for (const p of [host, gino, tino]) assert.deepEqual(await t.scores(p), [0, 0, 0, 0]);

    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('interfaccia: piu\' persone su un telefono e partita ripresa da round + punteggi', async () => {
  const t = await setup();
  try {
    const host = await t.host('Pino');
    const gino = await t.join('Gino', 'Pino');
    await t.addPerson(gino, 'Gina'); // due persone sul telefono di Gino
    await gino.waitForSelector('text=(questo telefono)');
    await host.waitForSelector('.item:has-text("Gina")');

    // riprendi da punteggi: ultimo round finito 4, totali anche negativi
    await host.click('[data-act=fromScoresOpen]');
    await host.fill('#lastRound', '4');
    await host.fill('.item:has-text("Pino") input', '120');
    await host.fill('.item:has-text("Gino") input', '-8');
    await host.fill('.item:has-text("Gina") input', '35');
    // un ridisegno (arriva un messaggio) non deve cancellare quello che sto scrivendo
    const tino = await t.join('Tino', 'Pino');
    await host.waitForSelector('text=Mi collego', { timeout: 500 }).catch(() => {});
    assert.equal(await host.inputValue('#lastRound'), '4');
    await host.fill('.item:has-text("Pino") input', '120');
    // Tino e' entrato dopo: ora i giocatori sono 4, ripartiamo dal modulo per dare anche il suo punteggio
    assert.equal(await host.locator('.item:has-text("Tino") input').count(), 1);
    await host.fill('.item:has-text("Tino") input', '60');
    await host.click('[data-act=fromScoresGo]');
    for (const p of [host, gino, tino]) await p.waitForSelector('text=Partita ripresa dopo il round 4'.replace('Partita ripresa', 'ripresa'), { timeout: 8000 }).catch(() => {});
    await t.waitPhase(host, 'dealer');
    const g = await t.game(host);
    assert.equal(g.roundIndex, 4);
    assert.deepEqual(g.players.map((p) => [p.name, p.score]), [['Pino', 120], ['Gino', -8], ['Gina', 35], ['Tino', 60]]);
    assert.equal(g.history.length, 0);

    // storico: si riparte dal round 4; classifica con i totali
    await host.click('[data-tab=storico]');
    await host.waitForSelector('text=Si riparte dal round 4');
    await host.click('[data-tab=classifica]');
    assert.match(await host.locator('.item:has-text("Pino")').first().innerText(), /120/);
    assert.equal(await host.locator('[data-act=undoRound]').isDisabled(), true); // non si torna prima del punto di partenza
    await host.click('[data-tab=partita]');
    assert.match(await host.locator('.banner').first().innerText(), /ripresa dopo il round 4/);

    // il telefono di Gino ha due giocatori e lo dice
    await gino.waitForSelector('text=Da questo telefono giocano');
    assert.equal(await gino.evaluate(() => window.__presina.app.client.view.mine.length), 2);

    // l'host sceglie il mazziere: Gina (sul telefono di Gino), che avvia il round dal suo telefono
    await host.click('[data-act=openTable]');
    await host.click('.item:has-text("Gina") [data-act=tableDealer]');
    await host.click('[data-act=tableSave]');
    await gino.waitForSelector('.currentPlayer:has-text("Gina")');
    await gino.click('[data-act=startRound]');
    await t.waitPhase(host, 'betting');

    // Gino sceglie per se' e per Gina dallo stesso telefono, in ordine libero.
    // Round 5: inizia chi viene dopo Gina (Tino), mazziere Gina: Gino sceglie, poi Gina deve aspettare gli altri.
    await gino.click('.item:has-text("Gino") [data-act=bet][data-value="1"]');
    assert.equal((await t.game(gino)).phase, 'betting');
    await gino.waitForSelector('text=Hai scelto', { timeout: 500 }).catch(() => {});
    assert.equal(await gino.locator('.item:has-text("Gina") [data-act=bet]').count(), 0); // il mazziere non ancora
    await host.click('.item:has-text("Pino") [data-act=bet][data-value="0"]');
    await tino.click('.item:has-text("Tino") [data-act=bet][data-value="0"]');
    // ora Gina e' pronta e auto-selezionata sul telefono di Gino: 5 carte? round 5 ha meno carte, il vietato e' somma
    await gino.waitForSelector('.item:has-text("Gina") [data-act=bet]');
    const d = await gino.evaluate(() => { const c = window.PresinaCore; return c.derive(window.__presina.app.client.view.game); });
    assert.equal(d.dealerReady, true);
    if (d.forbiddenBet !== null) assert.equal(await gino.locator(`.item:has-text("Gina") [data-act=bet][data-value="${d.forbiddenBet}"]`).isDisabled(), true);
    const ok = d.forbiddenBet === 0 ? 1 : 0;
    await gino.click(`.item:has-text("Gina") [data-act=bet][data-value="${ok}"]`);
    await t.waitPhase(host, 'play');

    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('interfaccia: mazzo ridotto per provare (scelta in lobby, meno round)', async () => {
  const t = await setup();
  try {
    const host = await t.host('Pino');
    const gino = await t.join('Gino', 'Pino');
    const tino = await t.join('Tino', 'Pino');
    await host.waitForSelector('.item:has-text("Tino")');
    // il numero di carte e' nascosto dietro il tasto Debug
    assert.equal(await host.locator('[data-act=deck]').count(), 0);
    await host.click('[data-act=debug]');
    // di base: mazzo da 40 (3 giocatori -> 26 round); le scelte piu' piccole dei giocatori sono disattivate
    await host.waitForSelector('text=26 round');
    assert.equal(await host.locator('[data-act=deck][data-value="8"]').isDisabled(), false);
    await host.click('[data-act=deck][data-value="8"]');
    await host.waitForSelector('text=mazzo ridotto, per provare');
    assert.match(await host.locator('text=4 round').first().innerText(), /4 round/);
    // gli altri lo vedono ma non possono cambiarlo
    await gino.waitForSelector('text=Mazzo ridotto per provare: 8 carte');
    assert.equal(await gino.locator('[data-act=deck]').count(), 0);
    await host.click('[data-act=start]');
    for (const p of [host, gino, tino]) await p.waitForSelector('text=Mazzo ridotto (prova): 8 carte');
    assert.equal(await host.locator('.big').first().innerText(), '1 / 4');
    // il salvataggio ricorda il mazzo
    await host.click('[data-tab=classifica]');
    const [download] = await Promise.all([host.waitForEvent('download'), host.click('[data-act=save]')]);
    assert.equal(fs.readFileSync(await download.path(), 'utf8'), '3, 1, Pino, Gino, Tino\n@deck, 8\n');
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('interfaccia: partita con le carte nell\'app, un giocatore per telefono', async () => {
  const t = await setup();
  try {
    const host = await t.host('Pino');
    const gino = await t.join('Gino', 'Pino');
    const tino = await t.join('Tino', 'Pino');
    await host.waitForSelector('.item:has-text("Tino")');
    const phones = { Pino: host, Gino: gino, Tino: tino };
    // con un posto aggiunto sullo stesso telefono non si puo'; senza si'
    await t.addPerson(host, 'Luca');
    assert.equal(await host.locator('[data-act=cards]').isDisabled(), true);
    await host.click('.item:has-text("Luca") [data-act=remove]');
    await host.waitForFunction(() => !document.querySelector('[data-act=cards]').disabled);
    await host.click('[data-act=cards]');
    await gino.waitForSelector('text=Si gioca con le carte');
    await host.click('[data-act=start]');
    for (const p of Object.values(phones)) await p.waitForSelector('text=Chi è il mazziere?');

    // il mazziere distribuisce dal suo telefono
    const dealer = (await host.locator('.currentPlayer').innerText()).trim();
    await phones[dealer].click('[data-act=startRound]');
    for (const p of Object.values(phones)) await p.waitForSelector('text=Chiamate');
    // ognuno vede solo la sua carta (1 carta a testa) e la briscola
    for (const p of Object.values(phones)) {
      await p.waitForSelector('.handRow .pcard');
      assert.equal(await p.locator('.handRow .pcard').count(), 1);
      assert.equal(await p.locator('text=Briscola:').count(), 1);
      assert.deepEqual(await p.evaluate(() => Object.keys(window.__presina.app.client.view.game.cards.hands).length), 1);
    }
    // chiamate: tutti 0 (il mazziere per ultimo)
    const others = Object.keys(phones).filter((n) => n !== dealer);
    for (const n of others) await phones[n].click(`.item:has-text("${n}") [data-act=bet][data-value="0"]`);
    await phones[dealer].waitForSelector(`.item:has-text("${dealer}") [data-act=bet]`);
    await phones[dealer].click(`.item:has-text("${dealer}") [data-act=bet][data-value="0"]`);
    for (const p of Object.values(phones)) await p.waitForSelector('text=Presa 1 di 1');
    // si gioca a turno: la carta e' cliccabile solo per chi ha il turno
    for (let k = 0; k < 3; k++) {
      let played = false;
      for (let i = 0; i < 60 && !played; i++) {
        for (const p of Object.values(phones)) {
          const btn = p.locator('button.pcard:not([disabled])');
          if (await btn.count()) { await btn.first().click(); played = true; break; }
        }
        if (!played) await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(played, 'nessuno poteva giocare');
    }
    await t.waitPhase(host, 'review');
    for (const p of Object.values(phones)) await p.waitForSelector('text=Controlla il round');
    // le prese si sono contate da sole: chi ha vinto la mano (0 chiamato, 1 presa) perde 2 punti
    assert.equal(await host.locator('[data-act=setTaken]').count(), 0);
    assert.equal(await gino.locator('[data-act=apply]').count() + await tino.locator('[data-act=apply]').count() + await host.locator('[data-act=apply]').count(), 1);
    await phones[dealer].click('[data-act=apply]');
    await t.waitPhase(host, 'dealer');
    assert.deepEqual((await t.scores(host)).slice().sort((a, b) => a - b), [-2, 10, 10]);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});

test('interfaccia: ultimo round a occhi chiusi con le carte', async () => {
  const t = await setup();
  try {
    const host = await t.host('Pino');
    const gino = await t.join('Gino', 'Pino');
    const tino = await t.join('Tino', 'Pino');
    await host.waitForSelector('.item:has-text("Tino")');
    const phones = { Pino: host, Gino: gino, Tino: tino };
    await host.click('[data-act=cards]');
    await host.click('[data-act=start]');
    for (const p of Object.values(phones)) await p.waitForSelector('text=Chi è il mazziere?');
    // salto all'ultimo round (come se fossero finiti tutti gli altri)
    await host.evaluate(() => { const r = window.__presina.app.room; r.game.roundIndex = r.game.rounds.length - 1; r.game.version++; r.syncAll(); });
    await host.waitForSelector('text=Chi è il mazziere?');
    const dealer = (await host.locator('.currentPlayer').innerText()).trim();
    await phones[dealer].click('[data-act=startRound]');
    for (const p of Object.values(phones)) await p.waitForSelector('text=A OCCHI CHIUSI');
    for (const [name, p] of Object.entries(phones)) {
      // si vedono 2 carte (quelle degli altri), mai la propria
      assert.equal(await p.locator('.sumBox .tcard .pcard').count(), 2, name);
      const keys = await p.evaluate(() => Object.keys(window.__presina.app.client.view.game.cards.hands));
      assert.equal(keys.length, 2);
      assert.ok(!keys.includes(await p.evaluate(() => window.__presina.app.client.view.mine[0])));
    }
    const others = Object.keys(phones).filter((n) => n !== dealer);
    for (const n of others) await phones[n].click(`.item:has-text("${n}") [data-act=bet][data-value="0"]`);
    await phones[dealer].waitForSelector(`.item:has-text("${dealer}") [data-act=bet]`);
    await phones[dealer].click(`.item:has-text("${dealer}") [data-act=bet][data-value="0"]`);
    for (const p of Object.values(phones)) await p.waitForSelector('text=Presa 1 di 1');
    for (let k = 0; k < 3; k++) {
      let played = false;
      for (let i = 0; i < 60 && !played; i++) {
        for (const p of Object.values(phones)) {
          const btn = p.locator('button:has-text("Gioca la tua carta")');
          if (await btn.count()) { await btn.click(); played = true; break; }
        }
        if (!played) await new Promise((r) => setTimeout(r, 50));
      }
      assert.ok(played, 'nessuno poteva giocare');
    }
    await t.waitPhase(host, 'review');
    await phones[dealer].click('[data-act=apply]');
    await t.waitPhase(host, 'finished');
    // ultimo round doppio: chi ha preso la mano chiamando 0 perde 4, gli altri fanno 20
    assert.deepEqual((await t.scores(host)).slice().sort((a, b) => a - b), [-4, 20, 20]);
    assert.deepEqual(t.errors, []);
  } finally {
    await t.close();
  }
});
