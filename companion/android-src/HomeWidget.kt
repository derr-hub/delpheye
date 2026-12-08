package com.delpheye.companion

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * DelphEye on the home screen, in three sizes:
 * - small: the home's pulse (one arc per PC and server, coloured by how it is) and one word — calm, check, alarm;
 * - medium: the pulse and every device with its state (active, asleep, off, not answering) and load;
 * - large: all that, the latest alerts, and buttons — look again now, ask the Eye.
 * The picture comes from the background watch (every half minute while it is on), the widget's own refresh
 * (every half hour) and the "look again" button. Tapping it opens the app.
 */
object HomeWidget {
    const val REFRESH = "com.delpheye.companion.WIDGET_REFRESH"

    private val SAFE = Color.parseColor("#4BC7B0")
    private val WARN = Color.parseColor("#F1B45B")
    private val RISK = Color.parseColor("#E0707A")
    private val SLEEP = Color.parseColor("#7C8FFF")
    private val DIM = Color.parseColor("#36445A")

    fun updateAll(ctx: Context) {
        val m = AppWidgetManager.getInstance(ctx)
        for ((cls, layout) in listOf(HomeWidgetSmall::class.java to R.layout.widget_small, HomeWidgetMedium::class.java to R.layout.widget_medium, HomeWidgetLarge::class.java to R.layout.widget_large)) {
            val ids = m.getAppWidgetIds(ComponentName(ctx, cls))
            if (ids.isNotEmpty()) m.updateAppWidget(ids, render(ctx, layout))
        }
    }

    /** Asks the home again, off the main thread, then redraws every widget. */
    fun refresh(ctx: Context, done: (() -> Unit)? = null) {
        Thread {
            try {
                HomeLink.picture(ctx)
                updateAll(ctx)
            } catch (e: Throwable) {
            } finally {
                done?.invoke()
            }
        }.start()
    }

    private fun color(state: String, level: String = "") = when {
        state == "active" && level == "alarm" -> RISK
        state == "active" -> SAFE
        state == "asleep" -> SLEEP
        state == "off" -> DIM
        else -> WARN
    }

    /** The pulse ring as a picture: RemoteViews cannot draw, so the ring is drawn here. */
    private fun ring(devices: JSONArray, level: String, size: Int): Bitmap {
        val b = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val c = Canvas(b)
        val stroke = size * 0.09f
        val r = RectF(stroke, stroke, size - stroke, size - stroke)
        val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = stroke
            strokeCap = Paint.Cap.ROUND
        }
        p.color = Color.parseColor("#202833")
        c.drawArc(r, 0f, 360f, false, p)
        val n = maxOf(1, devices.length())
        val gap = if (n > 1) 14f else 0f
        val seg = 360f / n
        for (i in 0 until devices.length()) {
            val d = devices.getJSONObject(i)
            p.color = color(d.optString("state"), if (level == "alarm") "alarm" else "")
            c.drawArc(r, -90f + i * seg + gap / 2, seg - gap, false, p)
        }
        if (devices.length() == 0) {
            p.color = DIM
            c.drawArc(r, 0f, 360f, false, p)
        }
        return b
    }

    private fun stateWord(uk: Boolean, s: String) = when (s) {
        "active" -> if (uk) "активний" else "active"
        "asleep" -> if (uk) "спить" else "asleep"
        "off" -> if (uk) "вимкнений" else "off"
        else -> if (uk) "не відповідає" else "not answering"
    }

    fun render(ctx: Context, layout: Int): RemoteViews {
        val uk = HomeLink.uk(ctx)
        val pic = try { JSONObject(HomeLink.prefs(ctx).getString("picture", "{}") ?: "{}") } catch (e: Exception) { JSONObject() }
        val devices = pic.optJSONArray("devices") ?: JSONArray()
        val level = pic.optString("level", "calm")
        val v = RemoteViews(ctx.packageName, layout)

        val open = PendingIntent.getActivity(ctx, 10, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        v.setOnClickPendingIntent(R.id.w_root, open)
        v.setImageViewBitmap(R.id.w_ring, ring(devices, level, 220))

        val word = when {
            devices.length() == 0 -> if (uk) "Під'єднай ПК" else "Connect a PC"
            level == "alarm" -> if (uk) "Тривога" else "Alarm"
            level == "check" -> if (uk) "Перевір" else "Check"
            else -> if (uk) "Спокійно" else "Calm"
        }
        v.setTextViewText(R.id.w_word, word)
        v.setTextColor(R.id.w_word, if (level == "alarm") RISK else if (level == "check") WARN else Color.parseColor("#E8EDF3"))
        v.setTextViewText(R.id.w_count, "${pic.optInt("online")}/${devices.length()} " + (if (uk) "на зв'язку" else "online"))
        val at = pic.optLong("at")
        v.setTextViewText(R.id.w_time, if (at > 0) SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(at)) else "—")

        if (layout != R.layout.widget_small) {
            val rows = listOf(R.id.w_row0, R.id.w_row1, R.id.w_row2, R.id.w_row3)
            val names = listOf(R.id.w_name0, R.id.w_name1, R.id.w_name2, R.id.w_name3)
            val infos = listOf(R.id.w_info0, R.id.w_info1, R.id.w_info2, R.id.w_info3)
            val dots = listOf(R.id.w_dot0, R.id.w_dot1, R.id.w_dot2, R.id.w_dot3)
            for (i in rows.indices) {
                if (i < devices.length()) {
                    val d = devices.getJSONObject(i)
                    val s = d.optString("state")
                    v.setViewVisibility(rows[i], View.VISIBLE)
                    v.setTextViewText(names[i], d.optString("name"))
                    val load = if (s == "active") " · ${d.optDouble("cpu").toInt()}% · ${d.optDouble("ram").toInt()}%" + (if (d.has("temp")) " · ${d.optDouble("temp").toInt()}°" else "") else ""
                    v.setTextViewText(infos[i], stateWord(uk, s) + load)
                    v.setInt(dots[i], "setColorFilter", color(s))
                } else {
                    v.setViewVisibility(rows[i], View.GONE)
                }
            }
        }

        if (layout == R.layout.widget_large) {
            val alerts = pic.optJSONArray("alerts") ?: JSONArray()
            val lines = listOf(R.id.w_alert0, R.id.w_alert1, R.id.w_alert2)
            for (i in lines.indices) {
                if (i < alerts.length()) {
                    val a = alerts.getJSONObject(i)
                    val t = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(a.optLong("at") * 1000))
                    v.setViewVisibility(lines[i], View.VISIBLE)
                    v.setTextViewText(lines[i], "$t  ${a.optString("title")} · ${a.optString("node")}")
                    v.setTextColor(lines[i], if (a.optString("level") == "risk") RISK else if (a.optString("level") == "warn") WARN else Color.parseColor("#94A0B0"))
                } else {
                    v.setViewVisibility(lines[i], View.GONE)
                }
            }
            v.setViewVisibility(R.id.w_quiet, if (alerts.length() == 0) View.VISIBLE else View.GONE)
            v.setTextViewText(R.id.w_quiet, if (uk) "Тихо: жодних подій." else "Quiet: nothing happened.")
            val refresh = PendingIntent.getBroadcast(ctx, 11, Intent(ctx, HomeWidgetLarge::class.java).setAction(REFRESH), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            v.setOnClickPendingIntent(R.id.w_refresh, refresh)
            v.setTextViewText(R.id.w_refresh, if (uk) "Перевірити" else "Look again")
            v.setOnClickPendingIntent(R.id.w_eye, open)
            v.setTextViewText(R.id.w_eye, if (uk) "Запитати Око" else "Ask the Eye")
        }
        return v
    }
}

/** The three sizes share one drawing; each is its own provider so a person can pick the size they like. */
open class HomeWidgetBase : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, m: AppWidgetManager, ids: IntArray) {
        // Draw what is known at once, then look again in the background.
        HomeWidget.updateAll(ctx)
        val pending = goAsync()
        HomeWidget.refresh(ctx) { pending.finish() }
    }

    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action == HomeWidget.REFRESH) {
            val pending = goAsync()
            HomeWidget.refresh(ctx) { pending.finish() }
            return
        }
        super.onReceive(ctx, intent)
    }
}

class HomeWidgetSmall : HomeWidgetBase()
class HomeWidgetMedium : HomeWidgetBase()
class HomeWidgetLarge : HomeWidgetBase()
