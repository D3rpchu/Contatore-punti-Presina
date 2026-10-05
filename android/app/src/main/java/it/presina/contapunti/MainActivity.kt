package it.presina.contapunti

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject

/**
 * Una sola schermata: una WebView che mostra l'interfaccia (cartella web/ del progetto)
 * e il ponte NearbyBridge per collegare i telefoni.
 */
class MainActivity : Activity() {

    companion object {
        const val REQ_PERMS = 1
        const val REQ_SAVE = 2
        const val REQ_OPEN = 3
    }

    private lateinit var webView: WebView
    private lateinit var bridge: NearbyBridge
    private var pendingSaveText: String? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Durante la partita lo schermo resta acceso (se si spegne, il collegamento puo' cadere).
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        webView = WebView(this)
        webView.setBackgroundColor(Color.parseColor("#0B1020"))
        setContentView(webView)

        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.webViewClient = WebViewClient()
        webView.webChromeClient = WebChromeClient()

        bridge = NearbyBridge(this, webView)
        webView.addJavascriptInterface(bridge, "AndroidNearby")
        webView.loadUrl("file:///android_asset/index.html")
    }

    /* ---------------- salvare e aprire i file .txt ---------------- */

    fun createDocument(filename: String, text: String) {
        pendingSaveText = text
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "text/plain"
            putExtra(Intent.EXTRA_TITLE, filename)
        }
        startActivityForResult(intent, REQ_SAVE)
    }

    fun openDocument() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
        }
        startActivityForResult(intent, REQ_OPEN)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        val uri: Uri? = if (resultCode == RESULT_OK) data?.data else null
        when (requestCode) {
            REQ_SAVE -> {
                val text = pendingSaveText
                pendingSaveText = null
                if (uri != null && text != null) {
                    try {
                        contentResolver.openOutputStream(uri)?.use { it.write(text.toByteArray(Charsets.UTF_8)) }
                        bridge.toast("Partita salvata")
                    } catch (e: Exception) {
                        bridge.toast("Impossibile salvare il file")
                    }
                }
            }
            REQ_OPEN -> {
                var text: String? = null
                if (uri != null) {
                    try {
                        text = contentResolver.openInputStream(uri)
                            ?.bufferedReader(Charsets.UTF_8)
                            ?.use { it.readText() }
                    } catch (e: Exception) {
                        bridge.toast("Impossibile aprire il file")
                    }
                }
                bridge.emit("fileOpened", JSONObject().put("text", text ?: JSONObject.NULL))
            }
        }
    }

    /* ---------------- permessi ---------------- */

    @Deprecated("Deprecated in Java")
    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_PERMS) {
            val granted = grantResults.isNotEmpty() &&
                grantResults.all { it == PackageManager.PERMISSION_GRANTED }
            bridge.onPermissionsResult(granted)
        }
    }

    /* ---------------- tasto indietro ---------------- */

    // Dentro una stanza il tasto indietro non deve chiudere l'app per sbaglio:
    // lo decide l'interfaccia web; alla schermata iniziale l'app va solo in background.
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        webView.evaluateJavascript("window.__onBack ? window.__onBack() : false") { result ->
            if (result != "true") moveTaskToBack(true)
        }
    }

    override fun onDestroy() {
        bridge.shutdown()
        super.onDestroy()
    }
}
