package com.delpheye.companion

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.Shader
import android.os.Build
import android.os.Bundle
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/**
 * The home-screen widgets (redone in 1.2.2): real views — sharp text at any size, the chosen theme — with only
 * small pictures (a load line, the Eye) and buttons. Before, each was one picture the size of the widget, which
 * went over Android's limit, so some would not add and the rest showed one or two numbers:
 * - Device: one PC live — its load as a big number and a line, memory, temperature, the game; switch PCs;
 * - Eye: the living iris — tap and talk;
 * - Network: who is online and the newest unknown device, with "Mine / Guest / Stranger" right on it;
 * - Child: the child's internet — pause for an hour, until morning, bring it back;
 * - Remote: wake, lock, sleep the main PC, pause the child;
 * - Report: the home's Stories as a stack of cards to flick through.
 * Their look (dark, light, the wallpaper's colours; how see-through) is chosen in the app.
 */
object Widgets2 {
    const val ACT = "com.delpheye.companion.W2_ACT"

    private val SAFE = Color.parseColor("#4BC7B0")
    private val WARN = Color.parseColor("#F1B45B")
    private val RISK = Color.parseColor("#E0707A")
    private val SLEEP = Color.parseColor("#7C8FFF")

    fun providerOf(kind: String): Class<*>? = when (kind) {
        "device" -> DeviceWidget::class.java
        "eye" -> EyeWidget::class.java
        "net" -> NetWidget::class.java
        "child" -> ChildWidget::class.java
        "remote" -> RemoteWidget::class.java
        "story" -> StoryWidget::class.java
        "pulse" -> HomeWidgetMedium::class.java
        else -> null
    }

    private val KINDS = listOf("device" to DeviceWidget::class.java, "eye" to EyeWidget::class.java, "net" to NetWidget::class.java, "child" to ChildWidget::class.java, "remote" to RemoteWidget::class.java)

    fun updateAll(ctx: Context) {
        val m = AppWidgetManager.getInstance(ctx)
        for ((kind, cls) in KINDS) {
            for (id in m.getAppWidgetIds(ComponentName(ctx, cls))) {
                try {
                    m.updateAppWidget(id, render(ctx, kind, id))
                } catch (e: Throwable) {
                }
            }
        }
        val stories = m.getAppWidgetIds(ComponentName(ctx, StoryWidget::class.java))
        if (stories.isNotEmpty()) {
            for (id in stories) m.updateAppWidget(id, StoryWidget.views(ctx, id))
            @Suppress("DEPRECATION")
            m.notifyAppWidgetViewDataChanged(stories, R.id.w_stack)
        }
    }

    // ───────────── data and look ─────────────

    fun pic(ctx: Context): JSONObject = try { JSONObject(HomeLink.prefs(ctx).getString("picture", "{}") ?: "{}") } catch (e: Exception) { JSONObject() }
    private fun style(ctx: Context): JSONObject = try { JSONObject(HomeLink.prefs(ctx).getString("widgetStyle", "{}") ?: "{}") } catch (e: Exception) { JSONObject() }
    fun uk(ctx: Context) = pic(ctx).optString("uk", if (HomeLink.uk(ctx)) "1" else "") == "1" || HomeLink.uk(ctx)

    /** A theme: the card's background, its text colours, the buttons. */
    private class Look(val bg: Int, val fg: Int, val muted: Int, val accent: Int, val line: Int, val btn: Int, val btnText: Int, val alpha: Int)

    private fun look(ctx: Context): Look {
        val s = style(ctx)
        val a = (s.optDouble("opacity", 0.94).coerceIn(0.35, 1.0) * 255).toInt()
        return when (s.optString("theme", "dark")) {
            "light" -> Look(R.drawable.wcard_light, Color.parseColor("#141821"), Color.parseColor("#5D6778"), Color.parseColor("#3B6FE0"), Color.parseColor("#C9D2E2"), R.drawable.wbtn_light, Color.parseColor("#2448A8"), a)
            "wall" -> if (Build.VERSION.SDK_INT >= 31) {
                val r = ctx.resources
                Look(R.drawable.wcard_wall, r.getColor(android.R.color.system_accent1_50, null), r.getColor(android.R.color.system_accent1_200, null), r.getColor(android.R.color.system_accent1_300, null), r.getColor(android.R.color.system_accent1_700, null), R.drawable.widget_btn2, Color.WHITE, a)
            } else dark(a)
            else -> dark(a)
        }
    }

    private fun dark(a: Int) = Look(R.drawable.wcard_dark, Color.parseColor("#EEF2FA"), Color.parseColor("#94A0B0"), Color.parseColor("#7AA7FF"), Color.parseColor("#2A3446"), R.drawable.widget_btn2, Color.WHITE, a)

    /** The widget's size now, in dp (what the launcher gives it). */
    private fun sizeDp(ctx: Context, id: Int, w0: Int, h0: Int): Pair<Int, Int> {
        val o: Bundle = AppWidgetManager.getInstance(ctx).getAppWidgetOptions(id)
        val w = o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, w0).takeIf { it > 0 } ?: w0
        val h = o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, h0).takeIf { it > 0 } ?: h0
        return Pair(w, h)
    }

    /**
     * A small picture: at most [maxPx] on its long side, so a widget never comes near the ~1 MB Android lets
     * through (a full-size picture of 1500 × 1500 px was 9 MB, and the launcher answered "could not add").
     */
    private fun small(ctx: Context, wDp: Float, hDp: Float, maxPx: Int, draw: (Canvas, Float, Float, Float) -> Unit): Bitmap {
        val d = ctx.resources.displayMetrics.density
        val scale = min(d, maxPx / maxOf(wDp, hDp))
        val w = (wDp * scale).toInt().coerceAtLeast(8)
        val h = (hDp * scale).toInt().coerceAtLeast(8)
        val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        draw(Canvas(bmp), w.toFloat(), h.toFloat(), scale)
        return bmp
    }

    /** A load line with a soft fill under it. */
    private fun chart(ctx: Context, values: List<Int>, wDp: Int, color: Int, line: Int): Bitmap = small(ctx, wDp.toFloat(), 34f, 480) { c, w, h, s ->
        val grid = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = line; strokeWidth = s * 0.8f }
        c.drawLine(0f, h - s, w, h - s, grid)
        if (values.size < 2) return@small
        val top = maxOf(25f, values.maxOrNull()?.toFloat() ?: 0f) * 1.15f
        val path = Path()
        values.forEachIndexed { i, v ->
            val x = w * i / (values.size - 1)
            val y = (h - 3 * s) - (h - 6 * s) * (v.coerceIn(0, 100) / top.coerceAtMost(100f))
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        val fill = Path(path).apply { lineTo(w, h); lineTo(0f, h); close() }
        c.drawPath(fill, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = LinearGradient(0f, 0f, 0f, h, Color.argb(110, Color.red(color), Color.green(color), Color.blue(color)), Color.argb(0, 0, 0, 0), Shader.TileMode.CLAMP) })
        c.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color; style = Paint.Style.STROKE; strokeWidth = 2.2f * s; strokeJoin = Paint.Join.ROUND; strokeCap = Paint.Cap.ROUND })
    }

    /** The Eye: a glow, the iris with its fibres, the pupil, a glint. */
    private fun iris(ctx: Context, accent: Int): Bitmap = small(ctx, 96f, 96f, 300) { c, w, h, _ ->
        val cx = w / 2
        val cy = h / 2
        val r = w * 0.34f
        c.drawCircle(cx, cy, r * 1.45f, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = RadialGradient(cx, cy, r * 1.45f, Color.argb(120, Color.red(accent), Color.green(accent), Color.blue(accent)), Color.TRANSPARENT, Shader.TileMode.CLAMP) })
        c.drawCircle(cx, cy, r, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = RadialGradient(cx, cy, r, intArrayOf(Color.parseColor("#0B1020"), Color.parseColor("#3B6FE0"), Color.parseColor("#9FD2FF"), Color.parseColor("#2A3B8A")), floatArrayOf(0.28f, 0.45f, 0.75f, 1f), Shader.TileMode.CLAMP) })
        val fib = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(70, 255, 255, 255); strokeWidth = w / 160f }
        for (i in 0 until 48) {
            val a = (i * 7.5 * Math.PI / 180)
            val o = r * (0.8f + (i % 3) * 0.06f)
            c.drawLine(cx + (r * 0.34f * cos(a)).toFloat(), cy + (r * 0.34f * sin(a)).toFloat(), cx + (o * cos(a)).toFloat(), cy + (o * sin(a)).toFloat(), fib)
        }
        c.drawCircle(cx, cy, r * 0.3f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#05070D") })
        c.drawCircle(cx - r * 0.12f, cy - r * 0.14f, r * 0.08f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE })
    }

    private fun stateColor(s: String) = when (s) { "active" -> SAFE; "asleep" -> SLEEP; "off" -> Color.parseColor("#5A6677"); else -> WARN }
    private fun stateWord(uk: Boolean, s: String) = when (s) {
        "active" -> if (uk) "працює" else "on"
        "asleep" -> if (uk) "спить" else "asleep"
        "off" -> if (uk) "вимкнений" else "off"
        else -> if (uk) "не відповідає" else "not answering"
    }

    private fun gb(b: Double, uk: Boolean): String {
        val g = b / 1_073_741_824.0
        val s = if (g >= 100) "%.0f".format(g) else "%.1f".format(g)
        return (if (uk) s.replace('.', ',') else s) + if (uk) " ГБ" else " GB"
    }
    private fun rate(b: Double, uk: Boolean): String = when {
        b >= 1_048_576 -> "%.1f".format(b / 1_048_576).let { if (uk) it.replace('.', ',') else it } + if (uk) " МБ/с" else " MB/s"
        else -> "%.0f".format(maxOf(0.0, b / 1024)) + if (uk) " КБ/с" else " KB/s"
    }
    private fun span(sec: Long, uk: Boolean): String {
        val d = sec / 86_400; val h = (sec % 86_400) / 3600; val m = (sec % 3600) / 60
        return when {
            d > 0 -> if (uk) "$d д $h год" else "${d}d ${h}h"
            h > 0 -> if (uk) "$h год $m хв" else "${h}h ${m}m"
            else -> if (uk) "$m хв" else "${m} min"
        }
    }

    private fun clock(ms: Long) = if (ms > 0) java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date(ms)) else ""

    // ───────────── intents ─────────────

    fun openApp(ctx: Context, launch: String, code: Int): PendingIntent {
        val i = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)!!.apply {
            putExtra("launch", launch)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        }
        return PendingIntent.getActivity(ctx, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun act(ctx: Context, code: Int, extras: Map<String, String>): PendingIntent {
        val i = Intent(ctx, WidgetAct::class.java).setAction(ACT)
        for ((k, v) in extras) i.putExtra(k, v)
        return PendingIntent.getBroadcast(ctx, code, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private val BTN = listOf(R.id.w_a0, R.id.w_a1, R.id.w_a2, R.id.w_a3)
    private val ROWS = listOf(
        arrayOf(R.id.w_r0, R.id.w_rd0, R.id.w_rl0, R.id.w_rr0), arrayOf(R.id.w_r1, R.id.w_rd1, R.id.w_rl1, R.id.w_rr1), arrayOf(R.id.w_r2, R.id.w_rd2, R.id.w_rl2, R.id.w_rr2),
        arrayOf(R.id.w_r3, R.id.w_rd3, R.id.w_rl3, R.id.w_rr3), arrayOf(R.id.w_r4, R.id.w_rd4, R.id.w_rl4, R.id.w_rr4))

    /** One line of detail: a coloured dot (or none), what, and its value on the right. */
    class Row(val left: String, val right: String = "", val dot: Int? = null, val rightColor: Int? = null)

    private val STAT = listOf(Triple(R.id.w_s0, R.id.w_v0, R.id.w_l0), Triple(R.id.w_s1, R.id.w_v1, R.id.w_l1), Triple(R.id.w_s2, R.id.w_v2, R.id.w_l2))

    /** One widget being filled in: what each part says, in the chosen look. */
    private class Card(val v: RemoteViews, val lk: Look) {
        fun title(t: String, dot: Int? = null, corner: String = "") {
            v.setTextViewText(R.id.w_title, t)
            v.setTextColor(R.id.w_title, lk.fg)
            v.setViewVisibility(R.id.w_dot, if (dot == null) View.GONE else View.VISIBLE)
            if (dot != null) v.setInt(R.id.w_dot, "setColorFilter", dot)
            v.setTextViewText(R.id.w_corner, corner)
            v.setTextColor(R.id.w_corner, lk.muted)
        }
        fun sub(t: String, color: Int = lk.muted) {
            v.setViewVisibility(R.id.w_sub, if (t.isEmpty()) View.GONE else View.VISIBLE)
            v.setTextViewText(R.id.w_sub, t)
            v.setTextColor(R.id.w_sub, color)
        }
        fun big(value: String, unit: String = "", color: Int = lk.fg, size: Float = 34f) {
            v.setViewVisibility(R.id.w_bigrow, if (value.isEmpty()) View.GONE else View.VISIBLE)
            v.setTextViewText(R.id.w_big, value)
            v.setTextColor(R.id.w_big, color)
            v.setTextViewTextSize(R.id.w_big, android.util.TypedValue.COMPLEX_UNIT_SP, size)
            v.setTextViewText(R.id.w_unit, unit)
            v.setTextColor(R.id.w_unit, lk.muted)
        }
        fun stats(list: List<Pair<String, String>>, colors: List<Int?> = emptyList()) {
            v.setViewVisibility(R.id.w_stats, if (list.isEmpty()) View.GONE else View.VISIBLE)
            STAT.forEachIndexed { i, (cell, value, label) ->
                if (i < list.size) {
                    v.setViewVisibility(cell, View.VISIBLE)
                    v.setTextViewText(value, list[i].first)
                    v.setTextColor(value, colors.getOrNull(i) ?: lk.fg)
                    v.setTextViewText(label, list[i].second)
                    v.setTextColor(label, lk.muted)
                } else v.setViewVisibility(cell, View.GONE)
            }
        }
        fun rows(list: List<Row>, max: Int) {
            val shown = list.take(max.coerceIn(0, 5))
            v.setViewVisibility(R.id.w_rows, if (shown.isEmpty()) View.GONE else View.VISIBLE)
            ROWS.forEachIndexed { i, (row, dot, left, right) ->
                if (i < shown.size) {
                    val r = shown[i]
                    v.setViewVisibility(row, View.VISIBLE)
                    v.setViewVisibility(dot, if (r.dot == null) View.GONE else View.VISIBLE)
                    if (r.dot != null) v.setInt(dot, "setColorFilter", r.dot)
                    v.setTextViewText(left, r.left)
                    v.setTextColor(left, lk.fg)
                    v.setTextViewText(right, r.right)
                    v.setTextColor(right, r.rightColor ?: lk.muted)
                } else v.setViewVisibility(row, View.GONE)
            }
        }
        fun chart(b: Bitmap?) {
            v.setViewVisibility(R.id.w_chart, if (b == null) View.GONE else View.VISIBLE)
            if (b != null) v.setImageViewBitmap(R.id.w_chart, b)
        }
        fun art(b: Bitmap?) {
            v.setViewVisibility(R.id.w_art, if (b == null) View.GONE else View.VISIBLE)
            if (b != null) v.setImageViewBitmap(R.id.w_art, b)
        }
        fun buttons(list: List<Pair<String, PendingIntent>>) {
            v.setViewVisibility(R.id.w_actions, if (list.isEmpty()) View.GONE else View.VISIBLE)
            BTN.forEachIndexed { i, b ->
                if (i < list.size) {
                    v.setViewVisibility(b, View.VISIBLE)
                    v.setTextViewText(b, list[i].first)
                    v.setTextColor(b, lk.btnText)
                    v.setInt(b, "setBackgroundResource", lk.btn)
                    v.setOnClickPendingIntent(b, list[i].second)
                } else v.setViewVisibility(b, View.GONE)
            }
        }
    }

    // ───────────── the widgets ─────────────

    fun render(ctx: Context, kind: String, id: Int): RemoteViews {
        val v = RemoteViews(ctx.packageName, R.layout.widget_card)
        val lk = look(ctx)
        v.setImageViewResource(R.id.w_bg, lk.bg)
        v.setInt(R.id.w_bg, "setImageAlpha", lk.alpha)
        val card = Card(v, lk)
        val p = pic(ctx)
        val uk = uk(ctx)
        val admin = p.optString("role", "admin") == "admin"
        val devices = p.optJSONArray("devices") ?: JSONArray()
        val code = id * 10
        val at = clock(p.optLong("at"))
        val (wDp, hDp) = sizeDp(ctx, id, 180, 180)
        // A low widget keeps the essentials: no line, fewer words.
        val roomy = hDp >= 150
        v.setOnClickPendingIntent(R.id.w_root, openApp(ctx, when (kind) { "eye" -> "eye-voice"; "net", "child" -> "network"; else -> "devices" }, code))
        val btns = mutableListOf<Pair<String, PendingIntent>>()
        card.chart(null)
        card.art(null)
        card.stats(emptyList())
        card.rows(emptyList(), 0)
        // How many lines of detail fit under the essentials (header, the big number, its stats, buttons).
        fun room(used: Int) = ((hDp - 26 - used) / 22).coerceIn(0, 5)
        when (kind) {
            "device" -> {
                val idx = HomeLink.prefs(ctx).getInt("w:dev:$id", 0)
                val dv = if (devices.length() > 0) devices.getJSONObject(idx % devices.length()) else null
                if (dv == null) {
                    card.title("DelphEye")
                    card.sub("")
                    card.big("—", if (uk) "Під'єднай ПК у застосунку" else "Connect a PC in the app")
                } else {
                    val st = dv.optString("state")
                    val many = devices.length() > 1
                    card.title(dv.optString("name"), stateColor(st), if (many) "${idx % devices.length() + 1}/${devices.length()}" else at)
                    val game = dv.optString("game")
                    val fps = if (dv.has("fps") && !dv.isNull("fps")) dv.optInt("fps") else null
                    card.sub(stateWord(uk, st) + (if (st == "active" && dv.has("uptime")) (if (uk) " · " else " · ") + span(dv.optLong("uptime"), uk) else ""), if (st == "active") lk.muted else stateColor(st))
                    if (many) btns.add((if (uk) "Інший ПК" else "Next PC") to act(ctx, code + 1, mapOf("do" to "next", "widget" to "$id")))
                    if (st == "active") {
                        val cpu = dv.optDouble("cpu", 0.0).toInt()
                        card.big("$cpu%", if (uk) "процесор" else "CPU", if (cpu >= 90) WARN else lk.fg)
                        val ram = dv.optDouble("ram", 0.0).toInt()
                        val stats = mutableListOf("$ram%" to (if (uk) "пам'ять" else "memory"))
                        val colors = mutableListOf<Int?>(if (ram >= 90) WARN else null)
                        if (dv.has("temp")) {
                            val t = dv.optDouble("temp").toInt()
                            stats.add("$t°" to (if (uk) "процесор" else "CPU temp"))
                            colors.add(if (t >= 90) RISK else if (t >= 80) WARN else null)
                        }
                        if (fps != null) { stats.add("$fps" to "FPS"); colors.add(null) }
                        else if (dv.has("gpu")) {
                            stats.add("${dv.optDouble("gpu").toInt()}%" to (if (uk) "відеокарта" else "GPU"))
                            colors.add(null)
                        }
                        card.stats(stats, colors)
                        // The lines: what is happening on it, as many as the height holds.
                        val rows = mutableListOf<Row>()
                        if (game.isNotEmpty()) rows.add(Row((if (uk) "Гра: " else "Game: ") + game, fps?.let { "$it FPS" } ?: "", SAFE))
                        dv.optJSONObject("top")?.let { if (it.optInt("cpu") >= 3 && game.isEmpty()) rows.add(Row((if (uk) "Навантажує: " else "Busiest: ") + it.optString("name"), "${it.optInt("cpu")}%")) }
                        if (dv.has("diskTotal") && dv.optDouble("diskTotal") > 0) {
                            val free = dv.optDouble("diskFree"); val total = dv.optDouble("diskTotal")
                            rows.add(Row(if (uk) "Диск" else "Disk", (if (uk) "вільно " else "free ") + gb(free, uk) + (if (uk) " з " else " of ") + gb(total, uk), null, if (free / total < 0.1) WARN else null))
                        }
                        if (dv.has("netRx")) rows.add(Row(if (uk) "Мережа" else "Network", "↓ " + rate(dv.optDouble("netRx"), uk) + "  ↑ " + rate(dv.optDouble("netTx", 0.0), uk)))
                        if (dv.has("gpuTemp")) rows.add(Row(if (uk) "Відеокарта" else "Graphics card", "${dv.optDouble("gpu", 0.0).toInt()}% · ${dv.optDouble("gpuTemp").toInt()}°"))
                        dv.optJSONObject("battery")?.let { b -> rows.add(Row(if (uk) "Батарея" else "Battery", "${b.optInt("percent")}%" + if (b.optBoolean("charging")) (if (uk) " · заряджається" else " · charging") else if (b.optBoolean("plugged")) (if (uk) " · від мережі" else " · plugged in") else "", null, if (b.optInt("percent") <= 15 && !b.optBoolean("plugged")) WARN else null)) }
                        val hist = dv.optJSONArray("hist")
                        val vals = (0 until (hist?.length() ?: 0)).map { hist!!.getInt(it) }
                        val withChart = hDp >= 230 && vals.size >= 2
                        if (withChart) card.chart(chart(ctx, vals, wDp, lk.accent, lk.line))
                        card.rows(rows, room(18 + 16 + 44 + 40 + (if (withChart) 40 else 0) + (if (btns.isNotEmpty()) 42 else 0)))
                    } else {
                        card.big("—", if (st == "asleep") (if (uk) "ПК спить" else "the PC sleeps") else if (st == "off") (if (uk) "ПК вимкнений" else "the PC is off") else (if (uk) "немає зв'язку" else "no link"))
                        if (admin && (dv.optJSONArray("wake")?.length() ?: 0) > 0) btns.add(0, (if (uk) "Розбудити" else "Wake") to act(ctx, code + 2, mapOf("do" to "wake", "node" to dv.optString("id"))))
                    }
                }
            }
            "eye" -> {
                card.title(if (uk) "Око" else "The Eye", null, "")
                card.art(iris(ctx, lk.accent))
                card.big(if (uk) "Запитай Око" else "Ask the Eye", "", lk.fg, 16f)
                card.stats(emptyList())
                // The hint under the name, on its own line (beside it, it broke into "торкн-ись").
                v.setTextViewText(R.id.w_unit, "")
                card.sub(if (uk) "торкнись — і говори" else "tap — and talk")
                if (hDp >= 150) {
                    btns.add((if (uk) "Голосом" else "By voice") to openApp(ctx, "eye-voice", code + 1))
                    if (wDp >= 200) btns.add((if (uk) "Текстом" else "By text") to openApp(ctx, "eye", code + 2))
                }
            }
            "net" -> {
                val home = p.optJSONObject("home")
                val fresh = home?.optJSONArray("fresh")?.optJSONObject(0)
                val strangers = home?.optInt("strangers") ?: 0
                val un = home?.optInt("unsorted") ?: 0
                val level = if (strangers > 0) RISK else if (fresh != null) WARN else SAFE
                card.title(if (uk) "Мережа дому" else "Home network", if (home == null) null else level, at)
                card.big(if (home == null) "—" else "${home.optInt("online")}", if (home == null) (if (uk) "відкрий застосунок удома" else "open the app at home") else (if (uk) "у мережі зараз" else "online now"))
                card.sub(when {
                    home == null -> ""
                    strangers > 0 -> if (uk) "Чужі в мережі: $strangers" else "Strangers online: $strangers"
                    fresh != null -> (if (uk) "Новий: " else "New: ") + fresh.optString("name").ifEmpty { fresh.optString("ip") } + (if (uk) " — чий він?" else " — whose is it?")
                    else -> if (uk) "Усі пристрої свої" else "All devices known"
                }, if (fresh != null || strangers > 0) level else SAFE)
                if (home != null) card.stats(listOf("${home.optInt("mine", 0)}" to (if (uk) "своїх" else "mine"), "${home.optInt("guests", 0)}" to (if (uk) "гостей" else "guests"), "$un" to (if (uk) "нових" else "new"), ).let { l -> if (strangers > 0) listOf(l[0], l[2], "$strangers" to (if (uk) "чужих" else "strangers")) else l }, listOf(SAFE, null, if (un > 0) WARN else null).let { c -> if (strangers > 0) listOf(SAFE, if (un > 0) WARN else null, RISK) else c })
                if (fresh != null && admin) {
                    val mac = fresh.optString("mac")
                    btns.add((if (uk) "Моє" else "Mine") to act(ctx, code + 1, mapOf("do" to "trust", "mac" to mac, "trust" to "mine")))
                    btns.add((if (uk) "Гість" else "Guest") to act(ctx, code + 2, mapOf("do" to "trust", "mac" to mac, "trust" to "guest")))
                    btns.add((if (uk) "Чуже" else "Stranger") to act(ctx, code + 3, mapOf("do" to "trust", "mac" to mac, "trust" to "stranger")))
                }
                // Who is online: the new and strangers first, then the home's own.
                val list = home?.optJSONArray("list")
                val rows = (0 until (list?.length() ?: 0)).mapNotNull { list!!.optJSONObject(it) }.map { d ->
                    val t = d.optString("t")
                    val tag = when {
                        d.optBoolean("pc") -> if (uk) "цей ПК" else "this PC"
                        d.optBoolean("router") -> if (uk) "роутер" else "router"
                        t == "new" -> if (uk) "новий" else "new"
                        t == "stranger" -> if (uk) "чужий" else "stranger"
                        t == "guest" -> if (uk) "гість" else "guest"
                        else -> d.optString("ip")
                    }
                    Row(d.optString("name").ifEmpty { d.optString("ip") }, tag, when (t) { "new" -> WARN; "stranger" -> RISK; "guest" -> SLEEP; else -> SAFE }, when (t) { "new" -> WARN; "stranger" -> RISK; else -> null })
                }
                card.rows(rows, room(18 + 16 + 44 + 40 + (if (btns.isNotEmpty()) 42 else 0)))
            }
            "child" -> {
                val ch = p.optJSONObject("child")
                if (ch == null) {
                    card.title(if (uk) "Дитина" else "Child")
                    card.sub("")
                    card.big("", "")
                    card.sub(if (uk) "Створи групу «Дитина» — і звідси можна буде ставити паузу інтернету." else "Make a “Child” group — then the internet can be paused from here.")
                    v.setInt(R.id.w_sub, "setMaxLines", 3)
                    btns.add((if (uk) "Створити групу" else "Make a group") to openApp(ctx, "network", code + 1))
                } else {
                    val off = ch.optBoolean("off")
                    card.title(ch.optString("name"), if (off) WARN else SAFE, at)
                    val until = if (off && !ch.isNull("until") && ch.optLong("until") > 0) clock(ch.optLong("until") * 1000) else ""
                    card.big(if (off) (if (uk) "Пауза" else "Paused") else (if (uk) "Онлайн" else "Online"), if (until.isNotEmpty()) (if (uk) "до $until" else "until $until") else if (off) "" else (if (uk) "інтернет є" else "internet on"), if (off) WARN else SAFE, 26f)
                    card.sub(if (uk) "Інтернет дитини" else "The child's internet")
                    if (admin) {
                        val gid = ch.optString("id")
                        if (off) btns.add((if (uk) "Повернути" else "Bring back") to act(ctx, code + 1, mapOf("do" to "child", "id" to gid, "on" to "1")))
                        else {
                            btns.add((if (uk) "Пауза 1 год" else "Pause 1 h") to act(ctx, code + 1, mapOf("do" to "child", "id" to gid, "on" to "0", "minutes" to "60")))
                            btns.add((if (uk) "До ранку" else "Till morning") to act(ctx, code + 2, mapOf("do" to "child", "id" to gid, "on" to "0", "minutes" to "morning")))
                        }
                    }
                }
            }
            "remote" -> {
                val main = p.optString("main")
                var dv: JSONObject? = null
                for (i in 0 until devices.length()) if (devices.getJSONObject(i).optString("id") == main) dv = devices.getJSONObject(i)
                if (dv == null && devices.length() > 0) dv = devices.getJSONObject(0)
                val st = dv?.optString("state") ?: "lost"
                card.title(dv?.optString("name") ?: (if (uk) "Пульт" else "Remote"), if (dv == null) null else stateColor(st), if (uk) "пульт" else "remote")
                card.big(stateWord(uk, st).replaceFirstChar { it.uppercase() }, "", if (st == "active") lk.fg else stateColor(st), 22f)
                card.sub("")
                if (dv != null && st == "active") card.stats(listOfNotNull("${dv.optDouble("cpu", 0.0).toInt()}%" to (if (uk) "процесор" else "CPU"), "${dv.optDouble("ram", 0.0).toInt()}%" to (if (uk) "пам'ять" else "memory"), if (dv.has("temp")) "${dv.optDouble("temp").toInt()}°" to (if (uk) "темп." else "temp") else null))
                if (dv != null && admin) {
                    val nid = dv.optString("id")
                    if (st != "active") btns.add((if (uk) "Розбудити" else "Wake") to act(ctx, code + 1, mapOf("do" to "wake", "node" to nid)))
                    else {
                        btns.add((if (uk) "Блок" else "Lock") to act(ctx, code + 1, mapOf("do" to "act", "node" to nid, "action" to "lock")))
                        btns.add((if (uk) "Сон" else "Sleep") to act(ctx, code + 2, mapOf("do" to "act", "node" to nid, "action" to "sleep")))
                        btns.add((if (uk) "Екран" else "Screen") to act(ctx, code + 3, mapOf("do" to "act", "node" to nid, "action" to "screen-off")))
                    }
                    if (wDp >= 250) p.optJSONObject("child")?.let { ch -> if (!ch.optBoolean("off")) btns.add((if (uk) "Дитина" else "Child") to act(ctx, code + 4, mapOf("do" to "child", "id" to ch.optString("id"), "on" to "0", "minutes" to "60"))) }
                }
            }
        }
        // A low widget (two rows on most home screens): the name, the main number and the buttons.
        if (hDp < 130 && btns.isNotEmpty()) {
            v.setViewVisibility(R.id.w_stats, View.GONE)
            v.setViewVisibility(R.id.w_sub, View.GONE)
        }
        // Narrow widgets fit three buttons at most.
        card.buttons(btns.take(if (wDp < 200) 2 else if (wDp < 280) 3 else 4))
        return v
    }

    // ───────────── doing ─────────────

    fun magicPacket(macText: String, ip: String) {
        val mac = macText.split(":", "-").map { it.toInt(16).toByte() }
        require(mac.size == 6) { "bad-mac" }
        val packet = ByteArray(6 + 16 * 6)
        for (i in 0 until 6) packet[i] = 0xFF.toByte()
        for (r in 0 until 16) for (i in 0 until 6) packet[6 + r * 6 + i] = mac[i]
        val targets = mutableListOf("255.255.255.255")
        val parts = ip.split(".")
        if (parts.size == 4) targets.add("${parts[0]}.${parts[1]}.${parts[2]}.255")
        DatagramSocket().use { sock ->
            sock.broadcast = true
            for (t in targets) for (port in listOf(9, 7)) repeat(3) { sock.send(DatagramPacket(packet, packet.size, InetAddress.getByName(t), port)) }
        }
    }

    fun mainNode(ctx: Context): JSONObject? {
        val main = pic(ctx).optString("main")
        val all = HomeLink.nodes(ctx)
        return all.firstOrNull { it.optString("id") == main } ?: all.firstOrNull { it.optString("kind") != "linux" }
    }
}

/** A widget's button: done in the background, then a word on screen and the widgets drawn again. */
class WidgetAct : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val pending = goAsync()
        val uk = Widgets2.uk(ctx)
        Thread {
            var ok = false
            try {
                when (intent.getStringExtra("do")) {
                    "next" -> {
                        val id = intent.getStringExtra("widget") ?: "0"
                        val p = HomeLink.prefs(ctx)
                        p.edit().putInt("w:dev:$id", p.getInt("w:dev:$id", 0) + 1).apply()
                        ok = true
                    }
                    "act" -> {
                        val node = HomeLink.nodes(ctx).firstOrNull { it.optString("id") == intent.getStringExtra("node") }
                        ok = node != null && HomeLink.ask(ctx, node, "/act", JSONObject().put("action", intent.getStringExtra("action"))) != null
                    }
                    "wake" -> {
                        val nid = intent.getStringExtra("node")
                        val devs = Widgets2.pic(ctx).optJSONArray("devices") ?: JSONArray()
                        for (i in 0 until devs.length()) {
                            val d = devs.getJSONObject(i)
                            if (d.optString("id") != nid) continue
                            val cards = d.optJSONArray("wake") ?: JSONArray()
                            for (j in 0 until cards.length()) {
                                val c = cards.getJSONObject(j)
                                Widgets2.magicPacket(c.optString("mac"), c.optString("ip"))
                                ok = true
                            }
                        }
                    }
                    "trust" -> {
                        val main = Widgets2.mainNode(ctx)
                        val trust = intent.getStringExtra("trust") ?: ""
                        val body = JSONObject().put("mac", intent.getStringExtra("mac")).put("trust", trust)
                        if (trust == "guest") body.put("days", 1)
                        ok = main != null && HomeLink.ask(ctx, main, "/home/set", body) != null
                    }
                    "child" -> {
                        val main = Widgets2.mainNode(ctx)
                        val body = JSONObject().put("id", intent.getStringExtra("id")).put("action", "wifi").put("on", intent.getStringExtra("on") == "1")
                        when (val m = intent.getStringExtra("minutes")) {
                            null -> {}
                            "morning" -> {
                                val c = java.util.Calendar.getInstance()
                                val now = c.timeInMillis
                                c.set(java.util.Calendar.HOUR_OF_DAY, 7); c.set(java.util.Calendar.MINUTE, 0); c.set(java.util.Calendar.SECOND, 0)
                                if (c.timeInMillis < now) c.add(java.util.Calendar.DAY_OF_MONTH, 1)
                                body.put("minutes", (c.timeInMillis - now) / 60000)
                            }
                            else -> body.put("minutes", m.toLong())
                        }
                        val r = if (main != null) HomeLink.ask(ctx, main, "/home/group/act", body, 15000) else null
                        ok = r != null
                        // The picture's child at once, so the widget shows the new state before the next look.
                        if (ok) {
                            val p = Widgets2.pic(ctx)
                            p.optJSONObject("child")?.put("off", intent.getStringExtra("on") != "1")
                            HomeLink.prefs(ctx).edit().putString("picture", p.toString()).apply()
                        }
                    }
                }
            } catch (e: Throwable) {
                ok = false
            }
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                if (intent.getStringExtra("do") != "next") Toast.makeText(ctx, if (ok) (if (uk) "DelphEye: готово" else "DelphEye: done") else (if (uk) "DelphEye: не вдалося — ПК не відповідає" else "DelphEye: failed — the PC does not answer"), Toast.LENGTH_SHORT).show()
                Widgets2.updateAll(ctx)
                pending.finish()
            }
        }.start()
    }
}

open class W2Base(private val kind: String) : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, m: AppWidgetManager, ids: IntArray) {
        for (id in ids) m.updateAppWidget(id, Widgets2.render(ctx, kind, id))
        HomeWidget.refresh(ctx)
    }

    override fun onAppWidgetOptionsChanged(ctx: Context, m: AppWidgetManager, id: Int, o: Bundle) {
        m.updateAppWidget(id, Widgets2.render(ctx, kind, id))
    }
}

class DeviceWidget : W2Base("device")
class EyeWidget : W2Base("eye")
class NetWidget : W2Base("net")
class ChildWidget : W2Base("child")
class RemoteWidget : W2Base("remote")

/** The home's Stories as a stack of cards on the home screen, flicked through with a finger. */
class StoryWidget : AppWidgetProvider() {
    companion object {
        fun views(ctx: Context, id: Int): RemoteViews {
            val v = RemoteViews(ctx.packageName, R.layout.widget_story)
            val svc = Intent(ctx, StoryService::class.java).putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
            svc.data = android.net.Uri.parse(svc.toUri(Intent.URI_INTENT_SCHEME))
            @Suppress("DEPRECATION")
            v.setRemoteAdapter(R.id.w_stack, svc)
            v.setEmptyView(R.id.w_stack, R.id.w_story_empty)
            v.setTextViewText(R.id.w_story_empty, if (Widgets2.uk(ctx)) "Звіт дому з'явиться, щойно ПК відповість" else "The home's report appears once the PC answers")
            v.setPendingIntentTemplate(R.id.w_stack, Widgets2.openApp(ctx, "stories", id * 10 + 7))
            return v
        }
    }

    override fun onUpdate(ctx: Context, m: AppWidgetManager, ids: IntArray) {
        for (id in ids) m.updateAppWidget(id, views(ctx, id))
        @Suppress("DEPRECATION")
        m.notifyAppWidgetViewDataChanged(ids, R.id.w_stack)
    }
}

class StoryService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = object : RemoteViewsFactory {
        var cards = JSONArray()
        override fun onCreate() {}
        override fun onDataSetChanged() {
            val main = Widgets2.mainNode(applicationContext) ?: return
            val r = HomeLink.ask(applicationContext, main, "/stories", JSONObject().put("en", !Widgets2.uk(applicationContext)), 20000)
            if (r != null) cards = r.optJSONArray("cards") ?: JSONArray()
        }
        override fun onDestroy() {}
        override fun getCount() = cards.length()
        override fun getViewAt(i: Int): RemoteViews {
            val c = cards.optJSONObject(i) ?: JSONObject()
            val v = RemoteViews(packageName, R.layout.widget_story_card)
            v.setTextViewText(R.id.w_s_kind, "${i + 1} / ${cards.length()}")
            v.setTextViewText(R.id.w_s_title, c.optString("title"))
            val big = when (c.optString("kind")) {
                "crash" -> c.optString("app")
                "todo" -> (c.optJSONArray("items")?.length() ?: 0).let { if (it == 0) "✓" else "$it" }
                else -> c.opt("big")?.toString() ?: ""
            }
            v.setTextViewText(R.id.w_s_big, big)
            val line = when (c.optString("kind")) {
                "crash" -> c.optString("cause")
                "watch" -> c.optString("text")
                "events" -> c.optJSONArray("items")?.optJSONObject(0)?.let { it.optString("title").ifEmpty { it.optString("fallback") } } ?: ""
                "todo" -> c.optJSONArray("items")?.optJSONObject(0)?.optString("text") ?: ""
                "night" -> c.optJSONArray("periods")?.optJSONObject(0)?.optString("words") ?: ""
                else -> ""
            }
            v.setTextViewText(R.id.w_s_line, line)
            v.setInt(R.id.w_s_root, "setBackgroundResource", when (c.optString("kind")) { "night" -> R.drawable.story_night; "crash" -> R.drawable.story_crash; "todo" -> R.drawable.story_todo; else -> R.drawable.story_events })
            v.setOnClickFillInIntent(R.id.w_s_root, Intent())
            return v
        }
        override fun getLoadingView(): RemoteViews? = null
        override fun getViewTypeCount() = 1
        override fun getItemId(i: Int) = i.toLong()
        override fun hasStableIds() = false
    }
}

/** The Quick Settings tile "Стан дому": the home's word, a tap looks again. */
class HomeTile : TileService() {
    override fun onStartListening() = paint()

    override fun onClick() {
        HomeWidget.refresh(applicationContext) { android.os.Handler(android.os.Looper.getMainLooper()).post { paint() } }
        qsTile?.let {
            it.subtitle = if (Widgets2.uk(applicationContext)) "перевіряю…" else "checking…"
            it.updateTile()
        }
    }

    private fun paint() {
        val t = qsTile ?: return
        val p = Widgets2.pic(applicationContext)
        val uk = Widgets2.uk(applicationContext)
        val level = p.optString("level", "")
        t.label = if (uk) "Стан дому" else "Home"
        if (Build.VERSION.SDK_INT >= 29) t.subtitle = when (level) {
            "alarm" -> if (uk) "Тривога!" else "Alarm!"
            "check" -> if (uk) "Є що перевірити" else "Something to check"
            "calm" -> (if (uk) "Спокійно · " else "Calm · ") + "${p.optInt("online")}/${p.optJSONArray("devices")?.length() ?: 0}"
            else -> if (uk) "відкрий застосунок" else "open the app"
        }
        t.state = if (level == "alarm" || level == "check") Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        t.updateTile()
    }
}
