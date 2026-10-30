# Presina — segnapunti per più telefoni (Android)

I telefoni si collegano **direttamente tra loro** (Bluetooth + Wi-Fi diretto, tramite Google Nearby Connections):
niente internet, niente router, niente server. Un telefono crea la stanza ed è l'**host** (tiene i punteggi
ufficiali), gli altri entrano e inseriscono le proprie puntate e mani prese quando tocca a loro.

## Cartelle

| Cartella | Cosa c'è |
|---|---|
| `web/` | L'interfaccia e le regole (`presina-core.js`). È la parte che si vede sullo schermo. |
| `android/` | L'app Android: una finestra che mostra `web/` + il collegamento Bluetooth (`NearbyBridge.kt`). |
| `tests/` | Test automatici delle regole, della stanza e dell'interfaccia. |
| `.github/` | Per compilare l'APK online con GitHub, senza installare niente sul PC. |

## Come ottenere l'app sul telefono

### Strada A — Android Studio (sul PC)
1. Installa [Android Studio](https://developer.android.com/studio) (gratis).
2. **File → Open** e scegli la cartella `android`. Alla prima apertura scarica da solo quello che serve (qualche minuto).
3. **Build → Build Bundle(s) / APK(s) → Build APK(s)**. Il file è `android/app/build/outputs/apk/debug/app-debug.apk`.
4. Copia l'APK sui telefoni (cavo, Drive, WhatsApp…), aprilo e consenti l'installazione da origini sconosciute.

In alternativa collega un telefono col cavo (Opzioni sviluppatore → Debug USB) e premi il tasto ▶ **Run**.

### Strada B — GitHub (nessun programma da installare)
1. Crea un repository su GitHub e caricaci tutta questa cartella.
2. Vai nella scheda **Actions → Compila APK** e aspetta che finisca (qualche minuto).
3. Apri l'esecuzione e scarica **PPresina-apk**: dentro c'è `app-debug.apk`. Installalo come sopra.

> Se la compilazione si ferma perché non trova `play-services-nearby:19.3.0`, apri `android/app/build.gradle.kts`
> e metti la versione più recente indicata su [Maven](https://maven.google.com) (cerca *play-services-nearby*).

## Come si gioca
1. Tutti: Bluetooth e posizione accesi, telefoni vicini. Alla prima volta l'app chiede dei permessi: **consentili**.
2. Chi fa da host: scrive il suo nome → **Crea una stanza**.
3. Gli altri: scrivono il loro nome → **Unisciti a una stanza** → **Entra** sulla stanza trovata.
3b. **Per provare in fretta**: in lobby l'host sceglie le **carte del mazzo** (40 = partita normale; 8 = pochissimi round).
   Il mazzo ridotto resta nel file salvato (riga `@deck`) e lo vedono tutti i telefoni.
4. Ognuno può aggiungere **altre persone che giocano dallo stesso telefono** (campo «Aggiungi un'altra persona…»).
   L'host mette i giocatori **nell'ordine di gioco** (↑ ↓) e preme **Inizia partita**.
5. Lo schermo ha tre schede in basso: **Classifica**, **Partita**, **Storico**. A ogni cambiamento si torna in cima.
6. Ogni round: il mazziere conferma di aver distribuito → **ognuno sceglie la sua chiamata quando vuole, in qualsiasi
   ordine** (anche più persone dallo stesso telefono); il mazziere sceglie per ultimo e non può far tornare la somma al
   numero di carte; si va avanti solo quando hanno scelto tutti → si gioca → l'host passa alle mani prese → ognuno
   inserisce le sue → l'host applica i punteggi.
7. **Mazziere e ordine**: tra un round e l'altro l'host può toccare **Cambia mazziere o ordine** (utile se vi siete
   seduti in modo diverso). I punti restano agli stessi giocatori.
8. **Salva** (scheda Classifica) crea un file `.txt` con i **soli round finiti**: un round a metà non viene salvato.
   Dalla lobby l'host ha due modi per riprendere:
   - **Carica partita salvata**: legge il file; i telefoni già entrati vengono abbinati per nome, gli altri nomi restano
     posti liberi da prendere con «Sono io».
   - **Riprendi da punteggi**: si scrive solo l'**ultimo round finito** e il **totale di ogni giocatore** (anche negativo);
     lo storico riparte da lì. Nel file salvato questo punto di partenza è una riga `@base`.

L'host può inserire i numeri al posto di chiunque (utile per chi non ha il telefono o ha sbagliato).
Se un telefono perde il collegamento, riprova da solo a rientrare e ritrova il suo posto.

## Cose da sapere
- **Non provata su telefoni veri.** Le regole, la stanza e l'interfaccia sono provate con test automatici (4 telefoni
  finti in Chromium), ma il codice Android (`android/`) non è stato compilato né provato: la prima volta potrebbe
  servire qualche ritocco.
- Android 11 o precedente: serve anche la **Posizione** attiva (è una regola di Android per il Bluetooth).
- L'host deve tenere l'app aperta e lo schermo acceso (l'app lo tiene acceso da sola). Se l'host chiude l'app, la stanza finisce.
- Chiunque sia vicino e apra l'app vede la stanza e può entrare (poi l'host vede i nomi nella lista e può togliere chi non conosce).
- iPhone: non ancora.

## Test
```
cd tests
node --test presina-core.test.js   # regole + stanza (non serve altro)
node --test ui.test.js # interfaccia con più "telefoni" (serve playwright + Chromium)
```
Per provare l'interfaccia a mano nel browser: servi la cartella `web/` (per esempio `npx http-server web`) e apri più
schede dello stesso browser: ogni scheda è un telefono.

## Invito da browser (link e QR)

Chi crea la stanza nell'app Android apre anche un piccolo server: nella lobby compare «Invita da browser»
con un QR e un link (`http://<indirizzo>:8080/?join`). Chiunque lo apra da un browser (anche iPhone) entra
nella stanza e gioca come gli altri. Condizioni:

- i telefoni devono stare sulla stessa rete Wi-Fi, oppure collegati all'hotspot del telefono che ha creato la stanza;
- il telefono che ha creato la stanza deve restare con l'app aperta (c'è una notifica fissa che la tiene attiva);
- i telefoni con l'app continuano a collegarsi col Bluetooth, i due modi si possono mischiare.

Il server è in `android/.../WebServer.kt`, il trasporto del browser in `web/transport-ws.js`.
Prova senza telefono: `tests/ws.test.js`.

## Giocare con le carte nell'app

Nella lobby, se ogni giocatore ha un telefono tutto suo (nessuna persona aggiunta su un telefono), l'host può
attivare «Gioca con le carte nell'app». Ad ogni round l'app mescola il mazzo da briscola (40 carte) e dà a ognuno
tante carte quante dice il round.

- **Briscola:** una carta scelta tra quelle rimaste dopo la distribuzione. Se non ne restano (es. 4 giocatori a
  10 carte) non c'è briscola e in ogni mano fa da briscola il seme della prima carta giocata.
- **Chiamate:** come prima, in parallelo, col mazziere per ultimo; ognuno vede solo le proprie carte.
- **Giocate:** a turno, a partire da chi segue il mazziere; poi apre chi ha preso l'ultima mano. Si deve rispondere al
  seme della mano se si può. Prende la briscola più alta, altrimenti la carta più alta del seme di mano.
- **Valore delle carte:** Asso, Tre, Re, Cavallo, Fante, 7, 6, 5, 4, 2 (dalla più alta).
- **Prese:** si contano da sole; il mazziere applica i punteggi.

**Ultimo round (una carta, punti doppi):** si gioca «a occhi chiusi». Ognuno vede le carte degli altri ma non
la propria, e la gioca premendo «Gioca la tua carta». La mano del telefono non la riceve nemmeno: resta sull'host.
