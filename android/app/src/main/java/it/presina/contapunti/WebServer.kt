package it.presina.contapunti

import android.content.res.AssetManager
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * Piccolo server web dentro l'app, senza librerie esterne:
 *  - serve i file dell'interfaccia (la cartella web/ dentro gli asset) a chi apre il link da un browser;
 *  - /info dice il nome della stanza;
 *  - /ws e' un WebSocket: ogni browser collegato e' un "giocatore" come quelli collegati col Bluetooth.
 * I messaggi dei browser vengono girati alla stanza (che gira nell'interfaccia dell'app) e viceversa.
 */
class WebServer(
    private val assets: AssetManager,
    private val roomName: () -> String,
    private val listener: Listener,
) {
    interface Listener {
        fun onOpen(id: String)
        fun onText(id: String, text: String)
        fun onClose(id: String)
    }

    private class Peer(val socket: Socket, val out: OutputStream) {
        @Synchronized
        fun write(opcode: Int, data: ByteArray) {
            val head = ByteArrayOutputStream()
            head.write(0x80 or opcode)
            val n = data.size
            when {
                n < 126 -> head.write(n)
                n < 65536 -> { head.write(126); head.write((n shr 8) and 0xFF); head.write(n and 0xFF) }
                else -> {
                    head.write(127)
                    for (i in 7 downTo 0) head.write(((n.toLong() shr (8 * i)) and 0xFF).toInt())
                }
            }
            out.write(head.toByteArray())
            out.write(data)
            out.flush()
        }

        fun close() {
            try { socket.close() } catch (e: Exception) { /* gia' chiuso */ }
        }
    }

    @Volatile var port = 0
        private set
    @Volatile var running = false
        private set

    private var server: ServerSocket? = null
    private val peers = ConcurrentHashMap<String, Peer>()
    private val counter = AtomicInteger(1)

    /** Avvia il server sulla prima porta libera tra 8080 e 8090. Ritorna false se non riesce. */
    @Synchronized
    fun start(): Boolean {
        if (running) return true
        for (p in 8080..8090) {
            try {
                val s = ServerSocket()
                s.reuseAddress = true
                s.bind(InetSocketAddress(p))
                server = s
                port = p
                break
            } catch (e: Exception) {
                server = null
            }
        }
        val s = server ?: return false
        running = true
        Thread({ acceptLoop(s) }, "presina-accept").start()
        return true
    }

    @Synchronized
    fun stop() {
        running = false
        try { server?.close() } catch (e: Exception) { /* niente */ }
        server = null
        port = 0
        for (p in peers.values) p.close()
        peers.clear()
    }

    /** Manda un messaggio di testo a un browser collegato. Ritorna false se non c'e' piu'. */
    fun send(id: String, text: String): Boolean {
        val p = peers[id] ?: return false
        return try {
            p.write(0x1, text.toByteArray(Charsets.UTF_8))
            true
        } catch (e: Exception) {
            p.close()
            false
        }
    }

    private fun acceptLoop(s: ServerSocket) {
        while (running) {
            try {
                val c = s.accept()
                Thread({ handle(c) }, "presina-conn").start()
            } catch (e: Exception) {
                if (!running) break
            }
        }
    }

    /* ---------------- HTTP ---------------- */

    private fun readLine(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b < 0) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) return sb.toString().trimEnd('\r')
            if (sb.length > 8192) return null
            sb.append(b.toChar())
        }
    }

    private fun handle(sock: Socket) {
        try {
            sock.soTimeout = 15000
            val input = BufferedInputStream(sock.getInputStream())
            val out = sock.getOutputStream()
            val requestLine = readLine(input) ?: return
            val headers = HashMap<String, String>()
            while (true) {
                val l = readLine(input) ?: return
                if (l.isEmpty()) break
                val i = l.indexOf(':')
                if (i > 0) headers[l.substring(0, i).trim().lowercase()] = l.substring(i + 1).trim()
            }
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val path = parts[1].substringBefore('?')
            if (path == "/ws" && headers["upgrade"]?.lowercase() == "websocket") {
                websocket(sock, input, out, headers)
            } else {
                serve(out, path)
            }
        } catch (e: Exception) {
            // collegamento caduto o richiesta strana: si chiude e basta
        } finally {
            try { sock.close() } catch (e: Exception) { /* gia' chiuso */ }
        }
    }

    private fun respond(out: OutputStream, status: String, type: String, body: ByteArray) {
        val head = "HTTP/1.1 $status\r\nContent-Type: $type\r\nContent-Length: ${body.size}\r\n" +
            "Cache-Control: no-store\r\nConnection: close\r\n\r\n"
        out.write(head.toByteArray(Charsets.UTF_8))
        out.write(body)
        out.flush()
    }

    private fun serve(out: OutputStream, path: String) {
        if (path == "/info") {
            val json = JSONObject().put("name", roomName()).toString()
            respond(out, "200 OK", "application/json; charset=utf-8", json.toByteArray(Charsets.UTF_8))
            return
        }
        val name = if (path == "/" || path.isEmpty()) "index.html" else path.trimStart('/')
        if (name.contains("..") || name.contains("\\")) {
            respond(out, "404 Not Found", "text/plain; charset=utf-8", "Non trovato".toByteArray())
            return
        }
        val bytes = try {
            assets.open(name).use { it.readBytes() }
        } catch (e: Exception) {
            null
        }
        if (bytes == null) {
            respond(out, "404 Not Found", "text/plain; charset=utf-8", "Non trovato".toByteArray())
            return
        }
        val type = when (name.substringAfterLast('.', "").lowercase()) {
            "html" -> "text/html; charset=utf-8"
            "js" -> "application/javascript; charset=utf-8"
            "css" -> "text/css; charset=utf-8"
            "json" -> "application/json; charset=utf-8"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            else -> "application/octet-stream"
        }
        respond(out, "200 OK", type, bytes)
    }

    /* ---------------- WebSocket (RFC 6455, solo testo) ---------------- */

    private fun readByte(input: InputStream): Int {
        val v = input.read()
        if (v < 0) throw EOFException()
        return v
    }

    private fun readFully(input: InputStream, buf: ByteArray) {
        var off = 0
        while (off < buf.size) {
            val n = input.read(buf, off, buf.size - off)
            if (n < 0) throw EOFException()
            off += n
        }
    }

    private fun websocket(sock: Socket, input: InputStream, out: OutputStream, headers: Map<String, String>) {
        val key = headers["sec-websocket-key"] ?: return
        val digest = MessageDigest.getInstance("SHA-1")
            .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.UTF_8))
        val accept = Base64.getEncoder().encodeToString(digest)
        out.write(
            ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: $accept\r\n\r\n").toByteArray(Charsets.UTF_8),
        )
        out.flush()
        sock.tcpNoDelay = true
        sock.soTimeout = 25000 // ogni 25 secondi di silenzio mando un ping; dopo due senza risposta chiudo

        val id = "ws:" + counter.getAndIncrement()
        val peer = Peer(sock, out)
        peers[id] = peer
        listener.onOpen(id)
        try {
            readFrames(input, peer, id)
        } finally {
            peers.remove(id)
            listener.onClose(id)
        }
    }

    private fun readFrames(input: InputStream, peer: Peer, id: String) {
        val message = ByteArrayOutputStream()
        var missed = 0
        while (running) {
            val b0 = try {
                readByte(input)
            } catch (e: SocketTimeoutException) {
                missed++
                if (missed >= 2) return
                peer.write(0x9, ByteArray(0)) // ping
                continue
            }
            missed = 0
            val b1 = readByte(input)
            val fin = (b0 and 0x80) != 0
            val opcode = b0 and 0x0F
            val masked = (b1 and 0x80) != 0
            var len = (b1 and 0x7F).toLong()
            if (len == 126L) {
                len = ((readByte(input) shl 8) or readByte(input)).toLong()
            } else if (len == 127L) {
                len = 0
                for (i in 0 until 8) len = (len shl 8) or readByte(input).toLong()
            }
            if (len > 1_000_000L) return
            val mask = ByteArray(4)
            if (masked) readFully(input, mask)
            val payload = ByteArray(len.toInt())
            readFully(input, payload)
            if (masked) {
                for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
            }
            when (opcode) {
                0x8 -> {
                    try { peer.write(0x8, ByteArray(0)) } catch (e: Exception) { /* chiuso */ }
                    return
                }
                0x9 -> peer.write(0xA, payload) // ping -> pong
                0x1, 0x0 -> {
                    message.write(payload)
                    if (fin) {
                        val text = message.toString("UTF-8")
                        message.reset()
                        listener.onText(id, text)
                    }
                }
                else -> { /* pong e dati binari: ignorati */ }
            }
        }
    }
}
