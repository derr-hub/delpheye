package com.delpheye.companion

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Keeps watching the home while the app is closed: every 30 s it asks each paired PC and server for new
 * alerts and shows them as notifications. Only home-network addresses; nothing goes through any server.
 * The nodes (address and pairing token) are what the app saved in its own preferences.
 */
class WatchService : Service() {
    companion object {
        const val PREFS = "delpheye.watch"
        const val CH_WATCH = "watch"
        const val CH_ALERTS = "alerts"
        const val CH_RISK = "risk"

        @Volatile
        var running = false

        fun start(ctx: Context) {
            val i = Intent(ctx, WatchService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, WatchService::class.java))
        }

        private val HOME = Regex("^(10\\.|192\\.168\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.|169\\.254\\.)")
    }

    private var thread: Thread? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        channels()
    }

    private fun prefs() = getSharedPreferences(PREFS, MODE_PRIVATE)

    private fun uk() = prefs().getString("lang", "uk") != "en"

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val count = try { JSONArray(prefs().getString("nodes", "[]")).length() } catch (e: Exception) { 0 }
        val text = if (uk()) "Стежу за домом · пристроїв: $count" else "Watching the home · devices: $count"
        val n = NotificationCompat.Builder(this, CH_WATCH)
            .setSmallIcon(R.drawable.ic_stat_eye)
            .setContentTitle("DelphEye")
            .setContentText(text)
            .setOngoing(true)
            .setShowWhen(false)
            .setContentIntent(openApp())
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .build()
        val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0
        ServiceCompat.startForeground(this, 1, n, type)
        running = true
        if (thread?.isAlive != true) {
            thread = Thread { loop() }.also {
                it.isDaemon = true
                it.start()
            }
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        thread?.interrupt()
        super.onDestroy()
    }

    private fun loop() {
        while (running && !Thread.currentThread().isInterrupted) {
            try {
                once()
            } catch (e: Exception) {
            }
            try {
                Thread.sleep(30_000)
            } catch (e: InterruptedException) {
                break
            }
        }
    }

    private fun once() {
        val p = prefs()
        val nodes = JSONArray(p.getString("nodes", "[]"))
        for (i in 0 until nodes.length()) {
            val node = nodes.getJSONObject(i)
            val host = node.optString("host")
            if (!HOME.containsMatchIn(host)) continue
            val key = "last:" + node.optString("id")
            val last = p.getLong(key, -1)
            val after = if (last < 0) 0 else last
            val pcKey = node.optString("key")
            val me = node.optString("me")
            val r = if (pcKey.isNotEmpty() && me.isNotEmpty()) {
                // A PC on the secure link: sealed to its key, opened only if the PC itself answered.
                try {
                    val sealed = JSONObject(Link.request(pcKey, me, "/alerts", JSONObject().put("after", after).toString()))
                    if (sealed.has("error")) continue
                    val wire = post("http://$host:${node.optInt("port")}/v1/link", sealed.getJSONObject("wire").toString()) ?: continue
                    val opened = JSONObject(Link.answer(sealed.getLong("id"), wire.toString()))
                    if (opened.has("error")) continue
                    opened
                } catch (e: Throwable) {
                    continue
                }
            } else {
                val body = JSONObject().put("token", node.optString("token")).put("after", after)
                post("http://$host:${node.optInt("port")}/alerts", body.toString()) ?: continue
            }
            val alerts = r.optJSONArray("alerts") ?: continue
            var max = last
            val fresh = mutableListOf<JSONObject>()
            for (j in 0 until alerts.length()) {
                val a = alerts.getJSONObject(j)
                val id = a.optLong("id")
                if (id > max) max = id
                // The first look only learns where the list stands.
                // A group kept quiet on the centre: in the history, without a notification.
                if (last >= 0 && id > last && !a.optBoolean("quiet")) fresh.add(a)
            }
            if (max != last) p.edit().putLong(key, max).apply()
            for (a in fresh.take(4).reversed()) notify(node.optString("name"), a)
        }
    }

    private fun post(url: String, body: String): JSONObject? {
        return try {
            val cm = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
            @Suppress("DEPRECATION")
            val wifi = cm.allNetworks.firstOrNull { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
            val u = URL(url)
            val c = (wifi?.openConnection(u) ?: u.openConnection()) as HttpURLConnection
            c.connectTimeout = 4000
            c.readTimeout = 8000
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

    private fun notify(node: String, a: JSONObject) {
        val uk = uk()
        val title = a.optString(if (uk) "titleUk" else "titleEn").ifEmpty { a.optString("title") }
        val text = a.optString(if (uk) "bodyUk" else "bodyEn").ifEmpty { a.optString("body") }
        val risk = a.optString("level") == "risk"
        val full = if (node.isNotEmpty()) "$node · $text" else text
        val n = NotificationCompat.Builder(this, if (risk) CH_RISK else CH_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_eye)
            .setContentTitle(title)
            .setContentText(full)
            .setStyle(NotificationCompat.BigTextStyle().bigText(full))
            .setContentIntent(openApp())
            .setAutoCancel(true)
            .setPriority(if (risk) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
            .build()
        try {
            NotificationManagerCompat.from(this).notify(("$node:${a.optLong("id")}").hashCode(), n)
        } catch (e: SecurityException) {
        }
    }

    private fun openApp(): PendingIntent {
        val i = Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun channels() {
        if (Build.VERSION.SDK_INT < 26) return
        val m = getSystemService(NotificationManager::class.java)
        val uk = uk()
        m.createNotificationChannel(NotificationChannel(CH_WATCH, if (uk) "Нагляд за домом" else "Home watch", NotificationManager.IMPORTANCE_MIN))
        m.createNotificationChannel(NotificationChannel(CH_ALERTS, if (uk) "Події вдома" else "Home events", NotificationManager.IMPORTANCE_DEFAULT))
        m.createNotificationChannel(NotificationChannel(CH_RISK, if (uk) "Загрози" else "Threats", NotificationManager.IMPORTANCE_HIGH))
    }
}

/** After a restart of the phone the watch comes back by itself, if it was on. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED && ctx.getSharedPreferences(WatchService.PREFS, Context.MODE_PRIVATE).getBoolean("on", false)) {
            WatchService.start(ctx)
        }
    }
}
