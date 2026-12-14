package com.delpheye.companion

import android.Manifest
import android.app.Activity
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import android.os.SystemClock
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.nio.ByteBuffer
import java.util.Collections
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@InvokeArg
class DiscoverArgs {
    var port: Int = 47811
    /** Several doors at once: DelphEye on PCs (47811) and the agent on servers (47812). */
    var ports: IntArray? = null
}

@InvokeArg
class WatchArgs {
    /** The paired PCs and servers: [{id, name, host, port, token}], as JSON. */
    var nodes: String = "[]"
    var lang: String = "uk"
    var on: Boolean = true
    /** Quiet hours, "22:00-07:00" (empty: none). */
    var quiet: String = ""
}

@InvokeArg
class WidgetStyleArgs {
    var style: String = "{}"
}

@InvokeArg
class PinArgs {
    var kind: String = ""
}

@InvokeArg
class WakeArgs {
    var mac: String = ""
    var ip: String = ""
}

@InvokeArg
class PhotoArgs {
    /** "camera" or "gallery". */
    var source: String = "camera"
}

@InvokeArg
class ConfirmArgs {
    var title: String = ""
    var subtitle: String = ""
}

@InvokeArg
class SpeakArgs {
    var text: String = ""
    var lang: String = "uk-UA"
}

@InvokeArg
class ListenArgs {
    var lang: String = "uk-UA"
    var prompt: String = ""
}

@InvokeArg
class OpenArgs {
    /** Only an address on the home network: the app's own new version, served by the home's PC. */
    var url: String = ""
}

@InvokeArg
class WidgetArgs {
    /** The home now, as the app sees it: {level, online, devices:[{name, kind, state, cpu, ram, temp}], alerts}. */
    var picture: String = "{}"
}

@InvokeArg
class HttpArgs {
    lateinit var url: String
    var body: String? = null
    /** How long to wait for the answer, ms (the Eye may think for a minute). */
    var timeout: Int = 4000
}

/**
 * The Wi-Fi the phone hears, from Android's WifiManager. Android hands out scan results only to
 * apps with the location permission, and limits how often a scan may be started (4 per 2 minutes
 * unless "Wi-Fi scan throttling" is off in the developer options); between scans the last results
 * come back, with their age.
 */
@TauriPlugin(
    permissions = [
        Permission(strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION], alias = "location"),
        // Newer Android asks before an app may reach devices on the home network.
        Permission(strings = ["android.permission.NEARBY_WIFI_DEVICES", "android.permission.ACCESS_LOCAL_NETWORK"], alias = "nearby"),
    ],
)
class WifiPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun scan(invoke: Invoke) {
        val wm = activity.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        @Suppress("DEPRECATION")
        val started = try { wm.startScan() } catch (e: Exception) { false }
        val now = SystemClock.elapsedRealtime() * 1000
        val results = JSArray()
        val list = try { wm.scanResults } catch (e: SecurityException) { emptyList() }
        for (r in list) {
            val o = JSObject()
            o.put("bssid", r.BSSID ?: "")
            @Suppress("DEPRECATION")
            o.put("ssid", r.SSID ?: "")
            o.put("rssi", r.level)
            o.put("freq", r.frequency)
            o.put("age", (now - r.timestamp) / 1000)
            results.put(o)
        }
        val ret = JSObject()
        ret.put("started", started)
        ret.put("device", if (Build.MODEL.startsWith(Build.MANUFACTURER, true)) Build.MODEL else "${Build.MANUFACTURER} ${Build.MODEL}")
        ret.put("results", results)
        @Suppress("DEPRECATION")
        val info = wm.connectionInfo
        if (info != null && info.networkId != -1) {
            ret.put("linkBssid", info.bssid)
            ret.put("linkRssi", info.rssi)
        }
        invoke.resolve(ret)
    }

    /**
     * One request to DelphEye on the computer, sent explicitly over the Wi-Fi network: some phones
     * route an app's traffic over mobile data (even to home addresses) while Wi-Fi is connected.
     */
    @Command
    fun http(invoke: Invoke) {
        val args = invoke.parseArgs(HttpArgs::class.java)
        Thread {
            // Once connected, the request may already be with the PC: the app must not send it again.
            var sent = false
            try {
                val cm = activity.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
                @Suppress("DEPRECATION")
                val wifi = cm.allNetworks.firstOrNull { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
                val url = URL(args.url)
                val conn = (wifi?.openConnection(url) ?: url.openConnection()) as HttpURLConnection
                conn.connectTimeout = 4000
                conn.readTimeout = args.timeout.coerceIn(1000, 120_000)
                conn.useCaches = false
                val body = args.body
                if (body != null) {
                    conn.requestMethod = "POST"
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type", "application/json")
                }
                conn.connect()
                sent = true
                if (body != null) {
                    conn.outputStream.use { it.write(body.toByteArray()) }
                }
                val status = conn.responseCode
                val text = (if (status >= 400) conn.errorStream else conn.inputStream)?.bufferedReader()?.use { it.readText() } ?: ""
                conn.disconnect()
                val ret = JSObject()
                ret.put("status", status)
                ret.put("body", text)
                ret.put("wifi", wifi != null)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(if (sent) "[sent] $e" else e.toString())
            }
        }.start()
    }
    /**
     * Finds computers with DelphEye's phone door open: knocks on its port at every address of the
     * Wi-Fi network the phone is on (at most the 254 neighbours of a home network), over Wi-Fi only.
     * Nothing leaves the home network.
     */
    @Command
    fun discover(invoke: Invoke) {
        val args = invoke.parseArgs(DiscoverArgs::class.java)
        Thread {
            val ret = JSObject()
            val hosts = JSArray()
            try {
                val cm = activity.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
                @Suppress("DEPRECATION")
                val wifi = cm.allNetworks.firstOrNull { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
                val la = wifi?.let { cm.getLinkProperties(it) }?.linkAddresses?.firstOrNull { it.address is Inet4Address }
                if (wifi != null && la != null) {
                    val own = ByteBuffer.wrap(la.address.address).int
                    val prefix = maxOf(la.prefixLength, 24)
                    val mask = -1 shl (32 - prefix)
                    val net = own and mask
                    val ports = args.ports ?: intArrayOf(args.port)
                    val found = Collections.synchronizedList(mutableListOf<String>())
                    val doors = Collections.synchronizedList(mutableListOf<Pair<String, Int>>())
                    val pool = Executors.newFixedThreadPool(64)
                    for (i in 1 until (1 shl (32 - prefix)) - 1) {
                        val ip = net + i
                        if (ip == own) continue
                        val addr = InetAddress.getByAddress(ByteBuffer.allocate(4).putInt(ip).array())
                        for (port in ports) {
                            pool.execute {
                                try {
                                    Socket().use { s ->
                                        wifi.bindSocket(s)
                                        s.connect(InetSocketAddress(addr, port), 600)
                                        val h = addr.hostAddress ?: ""
                                        if (!found.contains(h)) found.add(h)
                                        doors.add(Pair(h, port))
                                    }
                                } catch (e: Exception) {
                                }
                            }
                        }
                    }
                    pool.shutdown()
                    pool.awaitTermination(10, TimeUnit.SECONDS)
                    pool.shutdownNow()
                    synchronized(found) { for (h in found) if (h.isNotEmpty()) hosts.put(h) }
                    val list = JSArray()
                    synchronized(doors) {
                        for ((h, p) in doors) {
                            val o = JSObject()
                            o.put("host", h)
                            o.put("port", p)
                            list.put(o)
                        }
                    }
                    ret.put("found", list)
                    ret.put("own", la.address.hostAddress)
                }
                ret.put("wifi", wifi != null)
                ret.put("hosts", hosts)
                ret.put("device", if (Build.MODEL.startsWith(Build.MANUFACTURER, true)) Build.MODEL else "${Build.MANUFACTURER} ${Build.MODEL}")
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(e.toString())
            }
        }.start()
    }

    /**
     * The background watch: saves the paired PCs and servers for the watch service and starts it (or stops
     * it). It then tells new alerts as notifications even while the app is closed.
     */
    @Command
    fun watch(invoke: Invoke) {
        val args = invoke.parseArgs(WatchArgs::class.java)
        val ctx = activity.applicationContext
        ctx.getSharedPreferences(WatchService.PREFS, Context.MODE_PRIVATE).edit().putString("nodes", args.nodes).putString("lang", args.lang).putBoolean("on", args.on).putString("quiet", args.quiet).apply()
        HomeWidget.updateAll(ctx)
        try {
            if (args.on) WatchService.start(ctx) else WatchService.stop(ctx)
            val ret = JSObject()
            ret.put("running", args.on)
            invoke.resolve(ret)
        } catch (e: Exception) {
            invoke.reject(e.toString())
        }
    }

    /** The app, while open, keeps the home-screen widgets current with what it sees. */
    /**
     * Wake-on-LAN: the "magic packet" (six 0xFF, then the card's address sixteen times) to the whole home
     * network, on the usual ports. The PC's card and BIOS must allow waking; nothing answers either way.
     */
    @Command
    fun wake(invoke: Invoke) {
        val args = invoke.parseArgs(WakeArgs::class.java)
        Executors.newSingleThreadExecutor().execute {
            try {
                Widgets2.magicPacket(args.mac, args.ip)
                invoke.resolve(JSObject().put("sent", true))
            } catch (e: Exception) {
                invoke.reject(e.message ?: "wake-failed")
            }
        }
    }

    private var photoFile: java.io.File? = null

    /**
     * "Photo → explain": the camera (or a picture from the gallery), then the text on it read right here on the
     * phone (ML Kit, nothing leaves the phone for that). Resolves {image: JPEG base64 (≤ ~300 KB), text}.
     */
    @Command
    fun photo(invoke: Invoke) {
        val args = invoke.parseArgs(PhotoArgs::class.java)
        if (args.source == "gallery") {
            val i = android.content.Intent(android.content.Intent.ACTION_GET_CONTENT).setType("image/*")
            startActivityForResult(invoke, i, "photoTaken")
            return
        }
        if (androidx.core.content.ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            androidx.core.app.ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.CAMERA), 4711)
            invoke.reject("camera-permission")
            return
        }
        val dir = java.io.File(activity.cacheDir, "eye").apply { mkdirs() }
        val f = java.io.File(dir, "photo.jpg").apply { delete() }
        photoFile = f
        val uri = androidx.core.content.FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", f)
        val i = android.content.Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE)
            .putExtra(android.provider.MediaStore.EXTRA_OUTPUT, uri)
            .addFlags(android.content.Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        try {
            startActivityForResult(invoke, i, "photoTaken")
        } catch (e: Exception) {
            invoke.reject("no-camera")
        }
    }

    @app.tauri.annotation.ActivityCallback
    fun photoTaken(invoke: Invoke, result: androidx.activity.result.ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK) { invoke.reject("cancelled"); return }
        Executors.newSingleThreadExecutor().execute {
            try {
                val picked = result.data?.data
                val bitmap = if (picked != null) decode({ activity.contentResolver.openInputStream(picked)!! }) else decode({ java.io.FileInputStream(photoFile!!) }, photoFile!!.absolutePath)
                photoFile?.delete()
                if (bitmap == null) { invoke.reject("no-photo"); return@execute }
                // The photo for the PC: small enough for the link, sharp enough to read.
                var quality = 80
                var bytes: ByteArray
                do {
                    val out = java.io.ByteArrayOutputStream()
                    bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, quality, out)
                    bytes = out.toByteArray()
                    quality -= 12
                } while (bytes.size > 280_000 && quality > 20)
                val b64 = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
                val recognizer = com.google.mlkit.vision.text.TextRecognition.getClient(com.google.mlkit.vision.text.latin.TextRecognizerOptions.DEFAULT_OPTIONS)
                recognizer.process(com.google.mlkit.vision.common.InputImage.fromBitmap(bitmap, 0))
                    .addOnSuccessListener { t -> invoke.resolve(JSObject().put("image", b64).put("text", t.text)) }
                    .addOnFailureListener { invoke.resolve(JSObject().put("image", b64).put("text", "")) }
            } catch (e: Exception) {
                invoke.reject(e.message ?: "no-photo")
            }
        }
    }

    /** A picture at most 1600 px on its long side, turned upright. */
    private fun decode(open: () -> java.io.InputStream, path: String? = null): android.graphics.Bitmap? {
        val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
        open().use { android.graphics.BitmapFactory.decodeStream(it, null, bounds) }
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= 1600) sample *= 2
        val raw = open().use { android.graphics.BitmapFactory.decodeStream(it, null, android.graphics.BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return null
        val turn = try {
            val exif = if (path != null) android.media.ExifInterface(path) else open().use { android.media.ExifInterface(it) }
            when (exif.getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1)) {
                android.media.ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                android.media.ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                android.media.ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
        } catch (e: Exception) { 0f }
        val long = maxOf(raw.width, raw.height)
        val scale = if (long > 1600) 1600f / long else 1f
        if (turn == 0f && scale == 1f) return raw
        val m = android.graphics.Matrix().apply { postScale(scale, scale); postRotate(turn) }
        return android.graphics.Bitmap.createBitmap(raw, 0, 0, raw.width, raw.height, m, true)
    }

    /**
     * The person confirms an admin action with a fingerprint or face (or the phone's PIN): Android's own prompt.
     * Resolves {ok: true} when it is them; rejects otherwise.
     */
    @Command
    fun confirmIdentity(invoke: Invoke) {
        val args = invoke.parseArgs(ConfirmArgs::class.java)
        if (Build.VERSION.SDK_INT < 30) {
            // Older Android: the screen lock's own check.
            val km = activity.getSystemService(android.content.Context.KEYGUARD_SERVICE) as android.app.KeyguardManager
            if (!km.isDeviceSecure) { invoke.resolve(JSObject().put("ok", true).put("unsecured", true)); return }
            val i = km.createConfirmDeviceCredentialIntent(args.title, args.subtitle)
            if (i == null) { invoke.resolve(JSObject().put("ok", true)); return }
            startActivityForResult(invoke, i, "confirmed")
            return
        }
        val prompt = android.hardware.biometrics.BiometricPrompt.Builder(activity)
            .setTitle(args.title)
            .setSubtitle(args.subtitle)
            .setAllowedAuthenticators(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG or android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL)
            .build()
        val cancel = android.os.CancellationSignal()
        activity.runOnUiThread {
            prompt.authenticate(cancel, activity.mainExecutor, object : android.hardware.biometrics.BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: android.hardware.biometrics.BiometricPrompt.AuthenticationResult?) {
                    invoke.resolve(JSObject().put("ok", true))
                }
                override fun onAuthenticationError(code: Int, msg: CharSequence?) {
                    invoke.reject(msg?.toString() ?: "cancelled")
                }
            })
        }
    }

    @app.tauri.annotation.ActivityCallback
    fun confirmed(invoke: Invoke, result: androidx.activity.result.ActivityResult) {
        if (result.resultCode == Activity.RESULT_OK) invoke.resolve(JSObject().put("ok", true)) else invoke.reject("cancelled")
    }

    // The Eye's voice: Android's own speech (Google's neural voices where installed), offline.
    private var tts: android.speech.tts.TextToSpeech? = null
    private var ttsReady = false
    private val waiting = HashMap<String, Invoke>()

    private fun voice(then: () -> Unit) {
        if (tts != null && ttsReady) { then(); return }
        tts = android.speech.tts.TextToSpeech(activity.applicationContext) { status ->
            ttsReady = status == android.speech.tts.TextToSpeech.SUCCESS
            tts?.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                override fun onStart(id: String?) {}
                override fun onDone(id: String?) { id?.let { waiting.remove(it)?.resolve() } }
                @Deprecated("Deprecated in Java")
                override fun onError(id: String?) { id?.let { waiting.remove(it)?.reject("tts") } }
            })
            then()
        }
    }

    /** Says the text aloud; resolves when it has been said (so a talk can listen again). */
    @Command
    fun speak(invoke: Invoke) {
        val args = invoke.parseArgs(SpeakArgs::class.java)
        voice {
            val t = tts
            if (t == null || !ttsReady) { invoke.reject("no-voice"); return@voice }
            val loc = java.util.Locale.forLanguageTag(args.lang)
            if (t.isLanguageAvailable(loc) >= android.speech.tts.TextToSpeech.LANG_AVAILABLE) t.language = loc
            // The best voice for the language: a network-free neural one if Android has it.
            t.voices?.filter { it.locale.language == loc.language && !it.isNetworkConnectionRequired }?.maxByOrNull { it.quality }?.let { t.voice = it }
            val id = System.nanoTime().toString()
            waiting[id] = invoke
            t.speak(args.text, android.speech.tts.TextToSpeech.QUEUE_FLUSH, null, id)
        }
    }

    @Command
    fun stopSpeaking(invoke: Invoke) {
        tts?.stop()
        waiting.values.forEach { it.resolve() }
        waiting.clear()
        invoke.resolve()
    }

    /** A spoken question for the Eye: Android's own speech recognition, the text comes back. */
    @Command
    fun listen(invoke: Invoke) {
        val args = invoke.parseArgs(ListenArgs::class.java)
        val i = android.content.Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL, android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE, args.lang)
            .putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, args.prompt)
        try {
            startActivityForResult(invoke, i, "spoken")
        } catch (e: Exception) {
            invoke.reject("no-speech")
        }
    }

    @app.tauri.annotation.ActivityCallback
    fun spoken(invoke: Invoke, result: androidx.activity.result.ActivityResult) {
        val text = result.data?.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS)?.firstOrNull() ?: ""
        val ret = JSObject()
        ret.put("text", text)
        invoke.resolve(ret)
    }

    /** The colours Android takes from the wallpaper (Android 12+): the app may wear them if the person wants. */
    @Command
    fun systemColors(invoke: Invoke) {
        val ret = JSObject()
        if (Build.VERSION.SDK_INT >= 31) {
            val ctx = activity.applicationContext
            fun hex(id: Int) = String.format("#%06X", 0xFFFFFF and ctx.getColor(id))
            ret.put("accent", hex(android.R.color.system_accent1_300))
            ret.put("accentLight", hex(android.R.color.system_accent1_600))
            ret.put("second", hex(android.R.color.system_accent3_300))
            ret.put("secondLight", hex(android.R.color.system_accent3_600))
        }
        invoke.resolve(ret)
    }

    /** Opens the app's new version from the home's PC: the browser downloads it, Android asks to install. */
    @Command
    fun openUrl(invoke: Invoke) {
        val args = invoke.parseArgs(OpenArgs::class.java)
        val u = android.net.Uri.parse(args.url)
        val host = u.host ?: ""
        val home = Regex("^(10|127|192\\.168|172\\.(1[6-9]|2[0-9]|3[01]))\\.").containsMatchIn(host)
        if (u.scheme != "http" || !home || !(u.path ?: "").endsWith(".apk")) {
            invoke.reject("not-home")
            return
        }
        try {
            activity.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, u).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject(e.message ?: "no-browser")
        }
    }

    @Command
    fun widget(invoke: Invoke) {
        val args = invoke.parseArgs(WidgetArgs::class.java)
        val ctx = activity.applicationContext
        val p = HomeLink.prefs(ctx)
        // The alerts the app knows join those the watch remembered.
        p.edit().putString("picture", args.picture).apply()
        HomeWidget.updateAll(ctx)
        Widgets2.updateAll(ctx)
        invoke.resolve(JSObject())
    }

    /** The widgets' look, chosen in the app: theme ("dark", "light", "wall"), opacity, which device. */
    @Command
    fun widgetStyle(invoke: Invoke) {
        val args = invoke.parseArgs(WidgetStyleArgs::class.java)
        val ctx = activity.applicationContext
        HomeLink.prefs(ctx).edit().putString("widgetStyle", args.style).apply()
        HomeWidget.updateAll(ctx)
        Widgets2.updateAll(ctx)
        invoke.resolve(JSObject())
    }

    /** "Add to the home screen" from inside the app (Android 8+, when the launcher allows it). */
    @Command
    fun pinWidget(invoke: Invoke) {
        val args = invoke.parseArgs(PinArgs::class.java)
        val ctx = activity.applicationContext
        val m = android.appwidget.AppWidgetManager.getInstance(ctx)
        val cls = Widgets2.providerOf(args.kind)
        if (cls == null || Build.VERSION.SDK_INT < 26 || !m.isRequestPinAppWidgetSupported) { invoke.reject("unsupported"); return }
        m.requestPinAppWidget(android.content.ComponentName(ctx, cls), null, null)
        invoke.resolve(JSObject().put("asked", true))
    }

    /** What the app was opened for from a widget ("eye-voice", "stories", "network"), once. */
    @Command
    fun launchAction(invoke: Invoke) {
        val a = activity.intent?.getStringExtra("launch") ?: ""
        activity.intent?.removeExtra("launch")
        invoke.resolve(JSObject().put("action", a))
    }

    @Command
    fun watchState(invoke: Invoke) {
        val ret = JSObject()
        ret.put("running", WatchService.running)
        ret.put("on", activity.applicationContext.getSharedPreferences(WatchService.PREFS, Context.MODE_PRIVATE).getBoolean("on", false))
        invoke.resolve(ret)
    }
}
