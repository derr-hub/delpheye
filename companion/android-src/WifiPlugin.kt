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
                invoke.reject(e.toString())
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
        invoke.resolve(JSObject())
    }

    @Command
    fun watchState(invoke: Invoke) {
        val ret = JSObject()
        ret.put("running", WatchService.running)
        ret.put("on", activity.applicationContext.getSharedPreferences(WatchService.PREFS, Context.MODE_PRIVATE).getBoolean("on", false))
        invoke.resolve(ret)
    }
}
