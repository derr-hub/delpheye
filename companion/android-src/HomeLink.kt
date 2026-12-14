package com.delpheye.companion

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Calendar

/**
 * What the app's Android parts (the background watch, notification buttons, home-screen widgets) share: one
 * request to a PC or server — over DelphEye's secure link (sealed in the app's Rust core) when the PC has a
 * key, in the open with the token otherwise — the quiet hours, and the latest picture of the home for widgets.
 */
object HomeLink {
    private val HOME = Regex("^(10\\.|192\\.168\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.|169\\.254\\.)")

    fun prefs(ctx: Context) = ctx.getSharedPreferences(WatchService.PREFS, Context.MODE_PRIVATE)

    fun uk(ctx: Context) = prefs(ctx).getString("lang", "uk") != "en"

    fun nodes(ctx: Context): List<JSONObject> = try {
        val a = JSONArray(prefs(ctx).getString("nodes", "[]"))
        (0 until a.length()).map { a.getJSONObject(it) }
    } catch (e: Exception) {
        emptyList()
    }

    /** One request to a node; null when it does not answer (or answers an error). */
    fun ask(ctx: Context, node: JSONObject, path: String, body: JSONObject, timeout: Int = 6000): JSONObject? {
        val host = node.optString("host")
        if (!HOME.containsMatchIn(host)) return null
        val base = "http://$host:${node.optInt("port")}"
        val pcKey = node.optString("key")
        val me = node.optString("me")
        if (pcKey.isNotEmpty() && me.isNotEmpty()) {
            fun once(): JSONObject? {
                val sealed = JSONObject(Link.request(pcKey, me, path, body.toString()))
                if (sealed.has("error")) return null
                val wire = post(ctx, "$base/v1/link", sealed.getJSONObject("wire").toString(), timeout) ?: return null
                val opened = JSONObject(Link.answer(sealed.getLong("id"), wire.toString()))
                return if (opened.has("error")) null else opened
            }
            return try {
                once() ?: run {
                    // No answer: if the PC's clock is far from the phone's, the link refuses ("stale") — learn
                    // the PC's time from its open "/hello" and try once more.
                    val now = hello(ctx, base)?.optLong("now", 0L) ?: 0L
                    if (now > 0 && Math.abs(now - System.currentTimeMillis()) > 60_000) {
                        Link.clock(now)
                        once()
                    } else null
                }
            } catch (e: Throwable) {
                null
            }
        }
        return post(ctx, "$base$path", JSONObject(body.toString()).put("token", node.optString("token")).toString(), timeout)
    }

    /** The device's open "/hello" (its name, version and clock); null when it does not answer. */
    private fun hello(ctx: Context, base: String): JSONObject? = try {
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        @Suppress("DEPRECATION")
        val wifi = cm.allNetworks.firstOrNull { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
        val u = URL("$base/hello")
        val c = (wifi?.openConnection(u) ?: u.openConnection()) as HttpURLConnection
        c.connectTimeout = 3000
        c.readTimeout = 3000
        val text = if (c.responseCode == 200) c.inputStream.bufferedReader().use { it.readText() } else null
        c.disconnect()
        text?.let { JSONObject(it) }
    } catch (e: Exception) {
        null
    }

    /** A POST pinned to Wi-Fi when there is one (the home network is there, not on mobile data). */
    fun post(ctx: Context, url: String, body: String, timeout: Int = 6000): JSONObject? {
        return try {
            val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            @Suppress("DEPRECATION")
            val wifi = cm.allNetworks.firstOrNull { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
            val u = URL(url)
            val c = (wifi?.openConnection(u) ?: u.openConnection()) as HttpURLConnection
            c.connectTimeout = 4000
            c.readTimeout = timeout
            c.useCaches = false
            c.requestMethod = "POST"
            c.doOutput = true
            c.setRequestProperty("Content-Type", "application/json")
            c.outputStream.use { it.write(body.toByteArray()) }
            if (c.responseCode != 200) {
                c.disconnect()
                return null
            }
            val text = c.inputStream.bufferedReader().use { it.readText() }
            c.disconnect()
            JSONObject(text)
        } catch (e: Exception) {
            null
        }
    }

    /** Quiet hours ("22:00-07:00", set in the app): alerts then arrive without sound, except threats. */
    fun quietNow(ctx: Context): Boolean {
        val q = prefs(ctx).getString("quiet", "") ?: ""
        val m = Regex("^(\\d{1,2}):(\\d{2})-(\\d{1,2}):(\\d{2})$").find(q) ?: return false
        val (h1, m1, h2, m2) = m.destructured
        val from = h1.toInt() * 60 + m1.toInt()
        val to = h2.toInt() * 60 + m2.toInt()
        val c = Calendar.getInstance()
        val now = c.get(Calendar.HOUR_OF_DAY) * 60 + c.get(Calendar.MINUTE)
        return if (from <= to) now in from until to else now >= from || now < to
    }

    /**
     * The home now, for the widgets: each PC and server (active, asleep, off, not answering, with its load) and
     * the latest alerts. Asks each device for its status; the main PC also for the network.
     */
    fun picture(ctx: Context): JSONObject {
        val list = JSONArray()
        val alerts = JSONArray()
        var online = 0
        var worst = "calm"
        for (n in nodes(ctx)) {
            val st = ask(ctx, n, "/status", JSONObject(), 4000)
            val d = JSONObject().put("name", n.optString("name")).put("kind", n.optString("kind"))
            if (st != null) {
                online++
                d.put("state", "active").put("cpu", st.optDouble("cpu", 0.0)).put("ram", st.optDouble("ram", 0.0))
                if (st.has("cpuTemp") && !st.isNull("cpuTemp")) d.put("temp", st.optDouble("cpuTemp"))
                // The device widget's details (1.2.2): the card, the disk, the network, how long it runs, the busiest.
                for (k in listOf("gpu", "gpuTemp", "diskFree", "diskTotal", "netRx", "netTx", "uptime")) if (st.has(k) && !st.isNull(k)) d.put(k, st.opt(k))
                st.optJSONObject("battery")?.let { d.put("battery", it) }
                st.optJSONArray("busy")?.optJSONObject(0)?.let { d.put("top", JSONObject().put("name", it.optString("name").removeSuffix(".exe")).put("cpu", it.optDouble("cpu", 0.0).toInt())) }
                st.optJSONObject("game")?.let { if (it.optString("name").isNotEmpty()) d.put("game", it.optString("name")) }
                if (st.has("fps") && !st.isNull("fps")) d.put("fps", st.optInt("fps"))
                val last = st.optJSONObject("lastAlert")
                if (last != null && System.currentTimeMillis() / 1000 - last.optLong("at") < 3600) {
                    if (last.optString("level") == "risk") worst = "alarm" else if (last.optString("level") == "warn" && worst == "calm") worst = "check"
                }
            } else {
                // What the home's centre said about it last (asleep, off), else simply not answering.
                d.put("state", prefs(ctx).getString("power:" + n.optString("id"), "lost"))
                if (worst == "calm") worst = "check"
            }
            list.put(d)
        }
        val last = prefs(ctx).getString("lastAlerts", "[]") ?: "[]"
        try {
            val a = JSONArray(last)
            for (i in 0 until minOf(3, a.length())) alerts.put(a.getJSONObject(i))
        } catch (e: Exception) {
        }
        // What only the app knows (the network, the child, the role, each device's id, history and wake address)
        // stays from the app's last picture; the CPU history grows here too.
        val old = try { JSONObject(prefs(ctx).getString("picture", "{}") ?: "{}") } catch (e: Exception) { JSONObject() }
        val before = old.optJSONArray("devices") ?: JSONArray()
        for (i in 0 until list.length()) {
            val d = list.getJSONObject(i)
            for (j in 0 until before.length()) {
                val b = before.getJSONObject(j)
                if (b.optString("name") != d.optString("name")) continue
                for (k in listOf("id", "wake")) if (b.has(k) && !d.has(k)) d.put(k, b.get(k))
                val h = b.optJSONArray("hist") ?: JSONArray()
                if (d.has("cpu")) h.put(d.optDouble("cpu").toInt())
                while (h.length() > 30) h.remove(0)
                d.put("hist", h)
            }
        }
        val p = JSONObject().put("at", System.currentTimeMillis()).put("level", worst).put("online", online).put("devices", list).put("alerts", alerts)
        for (k in listOf("home", "child", "role", "main", "uk")) if (old.has(k)) p.put(k, old.get(k))
        prefs(ctx).edit().putString("picture", p.toString()).apply()
        try { Widgets2.updateAll(ctx) } catch (e: Throwable) {}
        return p
    }

    /** Remembers the newest alerts (for the large widget). */
    fun remember(ctx: Context, node: String, a: JSONObject) {
        val uk = uk(ctx)
        val title = a.optString(if (uk) "titleUk" else "titleEn").ifEmpty { a.optString("title") }
        val list = try { JSONArray(prefs(ctx).getString("lastAlerts", "[]")) } catch (e: Exception) { JSONArray() }
        val out = JSONArray().put(JSONObject().put("title", title).put("node", node).put("at", a.optLong("at")).put("level", a.optString("level")))
        for (i in 0 until minOf(4, list.length())) out.put(list.getJSONObject(i))
        prefs(ctx).edit().putString("lastAlerts", out.toString()).apply()
    }
}
