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
        const val CH_QUIET = "quiet"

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

    private fun uk() = HomeLink.uk(this)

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
        for (node in HomeLink.nodes(this)) {
            val key = "last:" + node.optString("id")
            val last = p.getLong(key, -1)
            val after = if (last < 0) 0 else last
            val r = HomeLink.ask(this, node, "/alerts", JSONObject().put("after", after)) ?: continue
            val alerts = r.optJSONArray("alerts") ?: continue
            var max = last
            val fresh = mutableListOf<JSONObject>()
            for (j in 0 until alerts.length()) {
                val a = alerts.getJSONObject(j)
                val id = a.optLong("id")
                if (id > max) max = id
                // The first look only learns where the list stands. A group kept quiet on the centre: in the
                // history, without a notification.
                if (last >= 0 && id > last && !a.optBoolean("quiet")) fresh.add(a)
            }
            if (max != last) p.edit().putLong(key, max).apply()
            for (a in fresh.take(4).reversed()) {
                HomeLink.remember(this, node.optString("name"), a)
                notify(node, a)
                // "Find my phone" from the home's PC: ring out loud, even on silent, for a while.
                if (a.optString("kind") == "message" && a.optBoolean("ring")) ring()
            }
        }
        // The widgets show the home as it is now.
        HomeLink.picture(this)
        HomeWidget.updateAll(this)
    }

    private fun plain(md: String): String = md.lines()
        .filter { !it.trim().startsWith("```") && !it.trim().matches(Regex("^[|:\\- ]+$")) && !it.trim().startsWith("{\"") }
        .joinToString("\n") { it.replace(Regex("^\\s*#{1,6}\\s*"), "").replace(Regex("^\\s*>\\s?"), "").replace("**", "").replace("~~", "").replace("`", "") }
        .replace(Regex("\n{3,}"), "\n\n")
        .trim()

    private fun notify(node: JSONObject, a: JSONObject) {
        val uk = uk()
        val name = node.optString("name")
        val title = a.optString(if (uk) "titleUk" else "titleEn").ifEmpty { a.optString("title") }
        val raw = a.optString(if (uk) "bodyUk" else "bodyEn").ifEmpty { a.optString("body") }
        // The Eye writes Markdown; a notification shows plain words (the app shows it laid out).
        val text = if (a.optBoolean("eye")) plain(raw) else raw
        val risk = a.optString("level") == "risk"
        // Quiet hours: everything but a threat arrives without a sound.
        val quiet = !risk && HomeLink.quietNow(this)
        val full = if (name.isNotEmpty()) "$name · $text" else text
        val id = ("$name:${a.optLong("id")}").hashCode()
        val b = NotificationCompat.Builder(this, if (risk) CH_RISK else if (quiet) CH_QUIET else CH_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_eye)
            .setContentTitle(title)
            .setContentText(full)
            .setStyle(NotificationCompat.BigTextStyle().bigText(full))
            .setContentIntent(openApp())
            .setAutoCancel(true)
            .setPriority(if (risk) NotificationCompat.PRIORITY_HIGH else if (quiet) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_DEFAULT)
        // A device on the network: say whose it is right from the notification.
        val mac = a.optString("mac")
        if (mac.isNotEmpty() && a.optString("event") in listOf("new-device", "stranger", "guest-over")) {
            for ((trust, words) in listOf("mine" to (if (uk) "Моє" else "Mine"), "guest" to (if (uk) "Гість" else "Guest"), "stranger" to (if (uk) "Чуже" else "Stranger"))) {
                b.addAction(0, words, NotifyAction.intent(this, node, mac, trust, id, title))
            }
        }
        try {
            NotificationManagerCompat.from(this).notify(id, b.build())
        } catch (e: SecurityException) {
        }
    }

    /** Plays the alarm sound for 20 s at the alarm volume (which silent mode does not mute). */
    private fun ring() {
        try {
            val uri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_ALARM)
                ?: android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_RINGTONE)
            val tone = android.media.RingtoneManager.getRingtone(this, uri) ?: return
            tone.audioAttributes = android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_ALARM)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            tone.play()
            android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ tone.stop() }, 20_000)
        } catch (e: Exception) {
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
        m.createNotificationChannel(NotificationChannel(CH_QUIET, if (uk) "Тихі години" else "Quiet hours", NotificationManager.IMPORTANCE_LOW))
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
