/*
 * Prova del collegamento da browser (link/QR): un "telefono server" finto (come WebServer.kt: file, /info e /ws)
 * e una pagina dentro l'app finta (AndroidNearby) che fa da host. Un browser entra dal link con ?join.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
let chromium, WebSocketServer;
try { ({ chromium } = require('playwright')); } catch (e) { ({ chromium } = require('/opt/npm-tools/node_modules/playwright')); }
try { ({ WebSocketServer } = require('ws')); } catch (e) { ({ WebSocketServer } = require('/opt/npm-tools/node_modules/ws')); }

const webDir = path.join(__dirname, '../web');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

test('browser entra dal link e gioca con il telefono host', async () => {
  let roomName = '';
  const peers = new Map();
  let n = 1;
  let hostPage = null;
  const server = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    if (p === '/info') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ name: roomName })); }
    const f = path.join(webDir, p === '/' ? 'index.html' : p);
    fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  const wss = new WebSocketServer({ server, path: '/ws' });
  const emit = (type, p) => hostPage.evaluate(([t, d]) => window.__nearby.emit(t, d), [type, p]).catch(() => {});
  wss.on('connection', (ws) => {
    const id = 'ws:' + n++;
    peers.set(id, ws);
    emit('connected', { id, incoming: true });
    ws.on('message', (d) => emit('message', { id, data: d.toString() }));
    ws.on('close', () => { peers.delete(id); emit('disconnected', { id }); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 700 } });
  const errors = [];
  try {
    hostPage = await ctx.newPage();
    hostPage.on('pageerror', (e) => errors.push('host: ' + e.message));
    await hostPage.exposeFunction('__srvSend', (id, json) => { const w = peers.get(id); if (w) w.send(json); });
    await hostPage.exposeFunction('__srvName', (name) => { roomName = name; });
    await hostPage.addInitScript((url) => {
      window.AndroidNearby = {
        startHosting: (name) => window.__srvName(name),
        stopHosting() {}, startScanning() {}, stopScanning() {}, requestConnection() {}, disconnect() {},
        send: (id, json) => window.__srvSend(id, json),
        getLinks: () => JSON.stringify([url + '/?join']),
        saveText() {}, openText() {}, shareText() {},
      };
    }, base);
    await hostPage.goto(base + '/');
    await hostPage.fill('#name', 'Pino');
    await hostPage.click('[data-act=host]');
    await hostPage.waitForSelector('text=Invita da browser');
    assert.ok(await hostPage.locator('.qr svg').count() === 1, 'QR');
    assert.match(await hostPage.locator('.sumBox b').first().innerText(), /\/\?join$/);

    // un browser (iPhone) entra dal link
    const guestCtx = await browser.newContext({ viewport: { width: 390, height: 700 } });
    const guest = await guestCtx.newPage();
    guest.on('pageerror', (e) => errors.push('guest: ' + e.message));
    await guest.goto(base + '/?join');
    assert.equal(await guest.locator('[data-act=host]').count(), 0); // dal browser non si crea la stanza
    await guest.fill('#name', 'Gino');
    await guest.click('[data-act=join]');
    await guest.waitForSelector('[data-act=joinRoom]');
    await guest.click('[data-act=joinRoom]');
    await guest.waitForSelector('text=Stanza di Pino');
    await hostPage.waitForSelector('.item:has-text("Gino")');

    // si gioca: il browser sceglie la sua chiamata
    await hostPage.click('[data-act=start]');
    await guest.waitForSelector('text=Chi è il mazziere?');
    const dealer = await guest.locator('.currentPlayer').innerText();
    const starter = dealer.trim() === 'Pino' ? hostPage : guest;
    await starter.click('[data-act=startRound]');
    await hostPage.click('.item:has-text("Pino") [data-act=bet][data-value="0"]'); // il mazziere (Gino) sceglie per ultimo
    await guest.waitForSelector('.item:has-text("Gino") [data-act=bet]');
    await guest.click('.item:has-text("Gino") [data-act=bet][data-value="0"]');
    await hostPage.waitForSelector('.item:has-text("Gino") strong');

    // il browser perde la connessione e rientra da solo nello stesso posto
    await guest.evaluate(() => Net.disconnect());
    for (const w of peers.values()) w.close();
    await guest.reload();
    await guest.fill('#name', 'Gino');
    await guest.click('[data-act=join]');
    await guest.click('[data-act=joinRoom]');
    await guest.waitForSelector('.item:has-text("Gino")', { timeout: 5000 }).catch(async () => { console.log('GUEST:', await guest.locator('body').innerText()); throw new Error('rientro fallito'); });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
});
