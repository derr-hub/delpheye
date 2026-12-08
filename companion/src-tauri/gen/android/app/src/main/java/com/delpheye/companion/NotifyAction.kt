package com.delpheye.companion

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject

/**
 * The buttons on a notification about a device ("Mine", "Guest", "Stranger"): the answer goes to the home's
 * PC over the secure link right from the notification, without opening the app. Only the device's id travels
 * in the button; the keys stay in the app's own storage.
 */
class NotifyAction : BroadcastReceiver() {
    companion object {
        fun intent(ctx: Context, node: JSONObject, mac: String, trust: String, notification: Int, title: String): PendingIntent {
            val i = Intent(ctx, NotifyAction::class.java)
                .putExtra("node", node.optString("id"))
                .putExtra("mac", mac)
                .putExtra("trust", trust)
                .putExtra("notification", notification)
                .putExtra("title", title)
            return PendingIntent.getBroadcast(ctx, (notification.toString() + trust).hashCode(), i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
    }

    override fun onReceive(ctx: Context, intent: Intent) {
        val pending = goAsync()
        Thread {
            try {
                val uk = HomeLink.uk(ctx)
                val trust = intent.getStringExtra("trust") ?: ""
                val node = HomeLink.nodes(ctx).firstOrNull { it.optString("id") == intent.getStringExtra("node") }
                val body = JSONObject().put("mac", intent.getStringExtra("mac")).put("trust", trust)
                if (trust == "guest") body.put("days", 3)
                val ok = node != null && HomeLink.ask(ctx, node, "/home/set", body) != null
                val word = when (trust) {
                    "mine" -> if (uk) "твоє" else "yours"
                    "guest" -> if (uk) "гість на 3 дні" else "a guest for 3 days"
                    else -> if (uk) "чуже — тривога щоразу, як з'явиться" else "a stranger — an alarm each time it appears"
                }
                val text = if (ok) (if (uk) "Позначено: $word." else "Marked: $word.") else (if (uk) "Не вдалося — відкрий застосунок удома." else "Could not — open the app at home.")
                val n = NotificationCompat.Builder(ctx, WatchService.CH_ALERTS)
                    .setSmallIcon(R.drawable.ic_stat_eye)
                    .setContentTitle(intent.getStringExtra("title") ?: "DelphEye")
                    .setContentText(text)
                    .setAutoCancel(true)
                    .setTimeoutAfter(if (ok) 6000 else 0)
                    .build()
                NotificationManagerCompat.from(ctx).notify(intent.getIntExtra("notification", 0), n)
            } catch (e: Throwable) {
            } finally {
                pending.finish()
            }
        }.start()
    }
}
