package it.presina.contapunti

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import com.google.android.gms.nearby.Nearby
import com.google.android.gms.nearby.connection.AdvertisingOptions
import com.google.android.gms.nearby.connection.ConnectionInfo
import com.google.android.gms.nearby.connection.ConnectionLifecycleCallback
import com.google.android.gms.nearby.connection.ConnectionResolution
import com.google.android.gms.nearby.connection.ConnectionsClient
import com.google.android.gms.nearby.connection.ConnectionsStatusCodes
import com.google.android.gms.nearby.connection.DiscoveredEndpointInfo
import com.google.android.gms.nearby.connection.DiscoveryOptions
import com.google.android.gms.nearby.connection.EndpointDiscoveryCallback
import com.google.android.gms.nearby.connection.Payload
import com.google.android.gms.nearby.connection.PayloadCallback
import com.google.android.gms.nearby.connection.PayloadTransferUpdate
import com.google.android.gms.nearby.connection.Strategy
import org.json.JSONArray
import org.json.JSONObject
import android.content.Intent
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.Collections

/**
 * Ponte tra l'interfaccia web (transport-android.js) e Google Nearby Connections.
 *
 * Il telefono "host" fa pubblicita' (advertising) e accetta i collegamenti; gli altri telefoni cercano
 * (discovery) e si collegano. Strategy.P2P_STAR = un host al centro, tanti giocatori collegati a lui.
 *
 * JavaScript -> Kotlin: i metodi con @JavascriptInterface (chiamati come window.AndroidNearby.xxx).
 * Kotlin -> JavaScript: emit(), che richiama window.__nearby.emit(tipo, dati).
 */
class NearbyBridge(
    private val activity: MainActivity,
    private val webView: WebView,
) {
    companion object {
        const val SERVICE_ID = "it.presina.contapunti"
        private const val MAX_BYTES = 32768 // limite di Nearby per un messaggio "BYTES"
    }

    private val client: ConnectionsClient = Nearby.getConnectionsClient(activity)
    private val strategy = Strategy.P2P_STAR
    private val connected = mutableSetOf<String>()
    private val incoming = mutableMapOf<String, Boolean>()
    private var afterPermissions: (() -> Unit)? = null
    @Volatile private var roomName = ""

    // Server per i browser: ogni browser collegato appare alla stanza come un telefono (id "ws:1", "ws:2"...).
    private val web = WebServer(
        activity.assets,
        { roomName },
        object : WebServer.Listener {
            override fun onOpen(id: String) {
                emit("connected", JSONObject().put("id", id).put("incoming", true))
            }
            override fun onText(id: String, text: String) {
                emit("message", JSONObject().put("id", id).put("data", text))
            }
            override fun onClose(id: String) {
                emit("disconnected", JSONObject().put("id", id))
            }
        },
    )

    /* ---------------- Kotlin -> JavaScript ---------------- */

    fun emit(type: String, payload: JSONObject = JSONObject()) {
        val js = "window.__nearby && window.__nearby.emit(${JSONObject.quote(type)}, $payload)"
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun error(message: String) {
        emit("error", JSONObject().put("message", message))
    }

    fun toast(text: String) {
        activity.runOnUiThread { Toast.makeText(activity, text, Toast.LENGTH_SHORT).show() }
    }

    /* ---------------- permessi ---------------- */

    private fun requiredPermissions(): List<String> {
        val list = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 31) {
            list += Manifest.permission.BLUETOOTH_ADVERTISE
            list += Manifest.permission.BLUETOOTH_CONNECT
            list += Manifest.permission.BLUETOOTH_SCAN
        }
        if (Build.VERSION.SDK_INT <= 31) {
            list += Manifest.permission.ACCESS_FINE_LOCATION
        }
        if (Build.VERSION.SDK_INT >= 33) {
            list += Manifest.permission.NEARBY_WIFI_DEVICES
        }
        return list
    }

    /** Esegue l'azione subito se i permessi ci sono, altrimenti li chiede e poi la esegue. (Thread UI) */
    private fun withPermissions(action: () -> Unit) {
        val missing = requiredPermissions().filter {
            activity.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) {
            action()
        } else {
            afterPermissions = action
            activity.requestPermissions(missing.toTypedArray(), MainActivity.REQ_PERMS)
        }
    }

    fun onPermissionsResult(granted: Boolean) {
        val action = afterPermissions
        afterPermissions = null
        if (granted && action != null) {
            action()
        } else {
            error("Servono i permessi per Bluetooth e dispositivi vicini. Concedili dalle impostazioni dell'app.")
        }
    }

    /* ---------------- callback di Nearby ---------------- */

    private val lifecycle = object : ConnectionLifecycleCallback() {
        override fun onConnectionInitiated(endpointId: String, info: ConnectionInfo) {
            incoming[endpointId] = info.isIncomingConnection
            // Tra amici nella stessa stanza: si accetta subito, da entrambe le parti.
            client.acceptConnection(endpointId, payloads)
        }

        override fun onConnectionResult(endpointId: String, result: ConnectionResolution) {
            val isIncoming = incoming.remove(endpointId) == true
            if (result.status.statusCode == ConnectionsStatusCodes.STATUS_OK) {
                connected.add(endpointId)
                emit("connected", JSONObject().put("id", endpointId).put("incoming", isIncoming))
            } else {
                val msg = result.status.statusMessage ?: "codice ${result.status.statusCode}"
                emit("connectFailed", JSONObject().put("id", endpointId).put("message", msg))
            }
        }

        override fun onDisconnected(endpointId: String) {
            connected.remove(endpointId)
            emit("disconnected", JSONObject().put("id", endpointId))
        }
    }

    private val payloads = object : PayloadCallback() {
        override fun onPayloadReceived(endpointId: String, payload: Payload) {
            if (payload.type != Payload.Type.BYTES) return
            val bytes = payload.asBytes() ?: return
            emit(
                "message",
                JSONObject().put("id", endpointId).put("data", String(bytes, Charsets.UTF_8)),
            )
        }

        override fun onPayloadTransferUpdate(endpointId: String, update: PayloadTransferUpdate) {
            // Messaggi piccoli: arrivano interi, niente da seguire.
        }
    }

    private val discovery = object : EndpointDiscoveryCallback() {
        override fun onEndpointFound(endpointId: String, info: DiscoveredEndpointInfo) {
            emit("found", JSONObject().put("id", endpointId).put("name", info.endpointName))
        }

        override fun onEndpointLost(endpointId: String) {
            emit("lost", JSONObject().put("id", endpointId))
        }
    }

    /* ---------------- JavaScript -> Kotlin ---------------- */

    @JavascriptInterface
    fun startHosting(name: String) {
        roomName = name
        val serverOk = web.start() // fuori dal thread dell'interfaccia: apre una porta di rete
        activity.runOnUiThread {
            if (serverOk) {
                try {
                    activity.startForegroundService(Intent(activity, KeepAliveService::class.java))
                } catch (e: Exception) { /* senza notifica: l'app funziona lo stesso finche' resta aperta */ }
            }
            withPermissions {
                client.stopAdvertising()
                val options = AdvertisingOptions.Builder().setStrategy(strategy).build()
                client.startAdvertising(name, SERVICE_ID, lifecycle, options)
                    .addOnFailureListener { error("Non riesco a creare la stanza: ${it.message}") }
            }
        }
    }

    @JavascriptInterface
    fun stopHosting() {
        web.stop()
        activity.runOnUiThread {
            activity.stopService(Intent(activity, KeepAliveService::class.java))
            client.stopAdvertising()
            client.stopAllEndpoints()
            connected.clear()
        }
    }

    @JavascriptInterface
    fun startScanning() {
        activity.runOnUiThread {
            withPermissions {
                client.stopDiscovery()
                val options = DiscoveryOptions.Builder().setStrategy(strategy).build()
                client.startDiscovery(SERVICE_ID, discovery, options)
                    .addOnFailureListener { error("Non riesco a cercare le stanze: ${it.message}") }
            }
        }
    }

    @JavascriptInterface
    fun stopScanning() {
        activity.runOnUiThread { client.stopDiscovery() }
    }

    @JavascriptInterface
    fun requestConnection(myName: String, endpointId: String) {
        activity.runOnUiThread {
            withPermissions {
                client.requestConnection(myName, endpointId, lifecycle)
                    .addOnFailureListener {
                        emit(
                            "connectFailed",
                            JSONObject().put("id", endpointId).put("message", it.message ?: "errore"),
                        )
                    }
            }
        }
    }

    @JavascriptInterface
    fun send(endpointId: String, json: String) {
        if (endpointId.startsWith("ws:")) {
            web.send(endpointId, json)
            return
        }
        val bytes = json.toByteArray(Charsets.UTF_8)
        if (bytes.size > MAX_BYTES) {
            error("Messaggio troppo grande (${bytes.size} byte).")
            return
        }
        client.sendPayload(endpointId, Payload.fromBytes(bytes))
    }

    @JavascriptInterface
    fun disconnect(endpointId: String) {
        activity.runOnUiThread {
            client.disconnectFromEndpoint(endpointId)
            connected.remove(endpointId)
        }
    }

    /** Indirizzi con cui i browser possono entrare (JSON: ["http://192.168.1.5:8080/?join", ...]). */
    @JavascriptInterface
    fun getLinks(): String {
        val links = JSONArray()
        if (!web.running) return links.toString()
        try {
            val found = mutableListOf<Pair<Boolean, String>>()
            for (nif in Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp || nif.isLoopback) continue
                val wifiLike = nif.name.startsWith("wlan") || nif.name.startsWith("ap") || nif.name.startsWith("swlan")
                for (addr in Collections.list(nif.inetAddresses)) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) {
                        found += Pair(wifiLike, "http://${addr.hostAddress}:${web.port}/?join")
                    }
                }
            }
            for ((_, url) in found.sortedBy { if (it.first) 0 else 1 }) links.put(url)
        } catch (e: Exception) { /* nessuna rete */ }
        return links.toString()
    }

    @JavascriptInterface
    fun shareText(text: String) {
        activity.runOnUiThread {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
            }
            activity.startActivity(Intent.createChooser(send, "Invita a Presina"))
        }
    }

    @JavascriptInterface
    fun saveText(filename: String, text: String) {
        activity.runOnUiThread { activity.createDocument(filename, text) }
    }

    @JavascriptInterface
    fun openText() {
        activity.runOnUiThread { activity.openDocument() }
    }

    /** Chiamato quando l'app viene chiusa. */
    fun shutdown() {
        web.stop()
        activity.stopService(Intent(activity, KeepAliveService::class.java))
        client.stopAdvertising()
        client.stopDiscovery()
        client.stopAllEndpoints()
    }
}
