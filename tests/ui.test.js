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

test('interfaccia: stanza, lobby, un round completo, riconnessione, salvataggio', async () => {
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext();
  const errors = [];
  const phone = async (name) => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error') errors.push(name + ' console: ' + m.text()); });
    await p.goto(url);
    return p;
  };
  const scores = (p) => p.evaluate(() => window.__presina.app.client.view.game.players.map((x) => x.score));
  const phase = (p) => p.evaluate(() => window.__presina.app.client.view.game.phase);
  const waitPhase = async (p, ph) => {
    for (let i = 0; i < 60; i++) { if ((await phase(p)) === ph) return; await sleep(50); }
    throw new Error('fase non raggiunta: ' + ph + ' (ora ' + (await phase(p)) + ')');
  };
  const click = (p, sel) => p.click(sel);

  try {
    const host = await phone('Pino');
    await host.fill('#name', 'Pino');
    await click(host, '[data-act=host]');
    await host.waitForSelector('text=Stanza di Pino');

    const join = async (name) => {
      const p = await phone(name);
      await p.fill('#name', name);
      await click(p, '[data-act=join]');
      await p.waitForSelector('[data-act=joinRoom]', { timeout: 8000 });
      await click(p, '[data-act=joinRoom]');
      await p.waitForSelector('text=Stanza di Pino', { timeout: 8000 });
      return p;
    };
    const gino = await join('Gino');
    const tino = await join('Tino');

    // giocatore senza telefono, aggiunto dall'host
    await host.fill('#newName', 'Luca');
    await click(host, '[data-act=addMember]');
    await host.waitForSelector('text=Luca');
    await gino.waitForSelector('text=Luca'); // lo vedono tutti
    // un giocatore non puo' avviare: non ha nemmeno il pulsante
    assert.equal(await gino.locator('[data-act=start]').count(), 0);
    await click(host, '[data-act=start]');
    for (const p of [host, gino, tino]) await p.waitForSelector('text=Chi è il mazziere?');

    // round 1: inizia Pino, mazziere Luca (senza telefono) -> avvia l'host per lui
    assert.match(await host.locator('.currentPlayer').innerText(), /Luca/);
    assert.equal(await gino.locator('[data-act=startRound]').count(), 0);
    await click(host, '[data-act=startRound]');
    await waitPhase(gino, 'betting');

    // Pino 0, Gino 1, Tino 0, Luca (ultimo, vietato 0): 1
    await click(host, '[data-act=bet][data-value="0"]');
    await gino.waitForSelector('text=Tocca a te');
    await click(gino, '[data-act=bet][data-value="1"]');
    await tino.waitForSelector('text=Tocca a te');
    await click(tino, '[data-act=bet][data-value="0"]');
    await host.waitForSelector('text=Inserisci tu la puntata di Luca');
    // il numero vietato e' disabilitato
    assert.equal(await host.locator('[data-act=bet][data-value="0"]').isDisabled(), true);
    await click(host, '[data-act=bet][data-value="1"]');
    for (const p of [host, gino, tino]) await p.waitForSelector('text=Giocate');

    // l'host passa alle mani prese (gli altri non hanno il pulsante)
    assert.equal(await gino.locator('[data-act=endPlay]').count(), 0);
    await click(host, '[data-act=endPlay]');
    await waitPhase(tino, 'taken');

    // Tino perde il collegamento nel mezzo: rientra da solo e ritrova il suo posto
    await tino.evaluate(() => Net._simulateLoss());
    await tino.waitForSelector('text=Collegamento perso', { timeout: 3000 }).catch(() => {});
    await tino.waitForSelector('text=Mani prese', { timeout: 10000 });
    assert.equal(await tino.evaluate(() => !!window.__presina.app.client.view.you), true);

    await click(host, '[data-act=setTaken][data-value="0"]'); // Pino
    await click(gino, '[data-act=setTaken][data-value="1"]');
    await click(tino, '[data-act=setTaken][data-value="0"]');
    // Luca: l'host sceglie la riga di Luca e inserisce 0
    await host.click('[data-act=pickTaken][data-player]:has-text("Luca")');
    await click(host, '[data-act=setTaken][data-value="0"]');
    for (const p of [host, gino, tino]) await p.waitForSelector('text=Controlla il round');
    assert.equal(await gino.locator('[data-act=apply]').count(), 0);
    await click(host, '[data-act=apply]');
    await waitPhase(gino, 'dealer');

    // Pino 0=0 +10, Gino 1=1 +12, Tino 0=0 +10, Luca 1/0 -2
    for (const p of [host, gino, tino]) assert.deepEqual(await scores(p), [10, 12, 10, -2]);
    // classifica sullo schermo
    assert.match(await gino.locator('text=Classifica').locator('..').innerText(), /Gino[\s\S]*12/);

    // salvataggio: file .txt compatibile con l'html originale
    const [download] = await Promise.all([host.waitForEvent('download'), click(host, '[data-act=save]')]);
    const text = fs.readFileSync(await download.path(), 'utf8');
    assert.equal(text, '4, 2, Pino, Gino, Tino, Luca\n10, 12, 10, -2\n');

    // annulla ultimo round: serve il secondo tocco
    await click(host, '[data-act=undoRound]');
    assert.deepEqual(await scores(host), [10, 12, 10, -2]); // non ancora annullato
    await click(host, '[data-act=undoRound]');
    await waitPhase(gino, 'dealer');
    for (const p of [host, gino, tino]) assert.deepEqual(await scores(p), [0, 0, 0, 0]);

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
