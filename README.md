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
3. Apri l'esecuzione e scarica **presina-apk**: dentro c'è `app-debug.apk`. Installalo come sopra.

> Se la compilazione si ferma perché non trova `play-services-nearby:19.3.0`, apri `android/app/build.gradle.kts`
> e metti la versione più recente indicata su [Maven](https://maven.google.com) (cerca *play-services-nearby*).

## Come si gioca
1. Tutti: Bluetooth e posizione accesi, telefoni vicini. Alla prima volta l'app chiede dei permessi: **consentili**.
2. Chi fa da host: scrive il suo nome → **Crea una stanza**.
3. Gli altri: scrivono il loro nome → **Unisciti a una stanza** → **Entra** sulla stanza trovata.
4. L'host mette i giocatori **nell'ordine di gioco** (↑ ↓), può aggiungere chi non ha il telefono e preme **Inizia partita**.
5. Ogni round: il mazziere conferma di aver distribuito → ognuno dichiara a turno quante mani punta → si gioca →
   l'host passa alle mani prese → ognuno inserisce le sue → l'host applica i punteggi.
6. **Salva** crea un file `.txt` (stesso formato di prima). **Carica partita salvata** (nella lobby) lo riprende:
   i telefoni già entrati vengono abbinati per nome, gli altri nomi restano posti liberi da prendere con «Sono io».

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
node --test            # regole + stanza (non serve altro)
node --test ui.test.js # interfaccia con più "telefoni" (serve playwright + Chromium)
```
Per provare l'interfaccia a mano nel browser: servi la cartella `web/` (per esempio `npx http-server web`) e apri più
schede dello stesso browser: ogni scheda è un telefono.
