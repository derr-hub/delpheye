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
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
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
 * The home-screen widgets of 2.0, each drawn as one picture (gradients, rings, lines — what plain widget views
 * cannot do) with real buttons laid over it:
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

    private class Look(val bgTop: Int, val bgBottom: Int, val fg: Int, val muted: Int, val accent: Int, val line: Int)

    private fun look(ctx: Context): Look {
        val s = style(ctx)
        val a = (s.optDouble("opacity", 0.94).coerceIn(0.35, 1.0) * 255).toInt()
        fun withA(c: Int) = Color.argb(a, Color.red(c), Color.green(c), Color.blue(c))
        return when (s.optString("theme", "dark")) {
            "light" -> Look(withA(Color.parseColor("#F4F6FB")), withA(Color.parseColor("#E3E8F2")), Color.parseColor("#141821"), Color.parseColor("#5D6778"), Color.parseColor("#3B6FE0"), Color.parseColor("#D3DAE6"))
            "wall" -> if (Build.VERSION.SDK_INT >= 31) {
                val r = ctx.resources
                Look(withA(r.getColor(android.R.color.system_accent1_800, null)), withA(r.getColor(android.R.color.system_neutral1_900, null)), r.getColor(android.R.color.system_accent1_50, null), r.getColor(android.R.color.system_accent1_200, null), r.getColor(android.R.color.system_accent1_300, null), r.getColor(android.R.color.system_accent1_700, null))
            } else Look(withA(Color.parseColor("#1C2330")), withA(Color.parseColor("#0F1318")), Color.parseColor("#EEF2FA"), Color.parseColor("#94A0B0"), Color.parseColor("#7AA7FF"), Color.parseColor("#263040"))
            else -> Look(withA(Color.parseColor("#1E2636")), withA(Color.parseColor("#0C0F15")), Color.parseColor("#EEF2FA"), Color.parseColor("#94A0B0"), Color.parseColor("#7AA7FF"), Color.parseColor("#2A3446"))
        }
    }

    /** The widget's size now, in pixels (what the launcher gives it). */
    private fun size(ctx: Context, id: Int, w0: Int, h0: Int): Pair<Int, Int> {
        val o: Bundle = AppWidgetManager.getInstance(ctx).getAppWidgetOptions(id)
        val d = ctx.resources.displayMetrics.density
        val w = o.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, w0).takeIf { it > 0 } ?: w0
        val h = o.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, h0).takeIf { it > 0 } ?: h0
        return Pair((min(w, 420) * d).toInt(), (min(h, 420) * d).toInt())
    }

    private class Pen(val ctx: Context, val c: Canvas, val w: Float, val h: Float, val lk: Look) {
        val d = ctx.resources.displayMetrics.density
        fun sp(v: Float) = v * d
        fun text(t: String, x: Float, y: Float, size: Float, color: Int, bold: Boolean = false, alignRight: Boolean = false, maxW: Float = w) {
            val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                this.color = color
                textSize = sp(size)
                typeface = if (bold) Typeface.create("sans-serif-medium", Typeface.BOLD) else Typeface.create("sans-serif", Typeface.NORMAL)
                textAlign = if (alignRight) Paint.Align.RIGHT else Paint.Align.LEFT
            }
            var s = t
            while (s.length > 1 && p.measureText(s) > maxW) s = s.dropLast(2) + "…"
            c.drawText(s, x, y, p)
        }
        fun dot(x: Float, y: Float, r: Float, color: Int, glow: Boolean = true) {
            val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color }
            if (glow) p.setShadowLayer(r * 2.4f, 0f, 0f, color)
            c.drawCircle(x, y, r, p)
        }
        fun line(values: List<Int>, x: Float, y: Float, lw: Float, lh: Float, color: Int, max: Float = 100f) {
            if (values.size < 2) return
            val path = Path()
            values.forEachIndexed { i, v ->
                val px = x + lw * i / (values.size - 1)
                val py = y + lh - lh * (v.coerceAtMost(max.toInt()) / max)
                if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
            }
            val fill = Path(path).apply { lineTo(x + lw, y + lh); lineTo(x, y + lh); close() }
            c.drawPath(fill, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = LinearGradient(0f, y, 0f, y + lh, Color.argb(90, Color.red(color), Color.green(color), Color.blue(color)), Color.argb(0, 0, 0, 0), Shader.TileMode.CLAMP) })
            c.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color; style = Paint.Style.STROKE; strokeWidth = sp(2.2f); strokeJoin = Paint.Join.ROUND; strokeCap = Paint.Cap.ROUND })
        }
        fun ring(cx: Float, cy: Float, r: Float, v: Float, color: Int) {
            val rect = RectF(cx - r, cy - r, cx + r, cy + r)
            c.drawArc(rect, 0f, 360f, false, Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = lk.line; style = Paint.Style.STROKE; strokeWidth = sp(6f) })
            c.drawArc(rect, -90f, 360f * v.coerceIn(0f, 1f), false, Paint(Paint.ANTI_ALIAS_FLAG).apply { this.color = color; style = Paint.Style.STROKE; strokeWidth = sp(6f); strokeCap = Paint.Cap.ROUND })
        }
    }

    private fun canvas(ctx: Context, w: Int, h: Int, draw: Pen.() -> Unit): Bitmap {
        val bmp = Bitmap.createBitmap(w.coerceAtLeast(50), h.coerceAtLeast(50), Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        val lk = look(ctx)
        val d = ctx.resources.displayMetrics.density
        val r = 26 * d
        val bg = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = LinearGradient(0f, 0f, w * 0.6f, h.toFloat(), lk.bgTop, lk.bgBottom, Shader.TileMode.CLAMP) }
        c.drawRoundRect(RectF(0f, 0f, w.toFloat(), h.toFloat()), r, r, bg)
        // A soft light in the corner, as on the app's cards.
        c.drawRoundRect(RectF(0f, 0f, w.toFloat(), h.toFloat()), r, r, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = RadialGradient(w.toFloat(), 0f, w * 0.9f, Color.argb(46, Color.red(lk.accent), Color.green(lk.accent), Color.blue(lk.accent)), Color.TRANSPARENT, Shader.TileMode.CLAMP) })
        c.drawRoundRect(RectF(0.5f * d, 0.5f * d, w - 0.5f * d, h - 0.5f * d), r, r, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = lk.line; style = Paint.Style.STROKE; strokeWidth = d })
        Pen(ctx, c, w.toFloat(), h.toFloat(), lk).draw()
        return bmp
    }

    private fun stateColor(s: String) = when (s) { "active" -> SAFE; "asleep" -> SLEEP; "off" -> Color.parseColor("#5A6677"); else -> WARN }
    private fun stateWord(uk: Boolean, s: String) = when (s) {
        "active" -> if (uk) "працює" else "on"
        "asleep" -> if (uk) "спить" else "asleep"
        "off" -> if (uk) "вимкнений" else "off"
        else -> if (uk) "не відповідає" else "not answering"
    }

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

    private fun buttons(v: RemoteViews, list: List<Pair<String, PendingIntent>>) {
        v.setViewVisibility(R.id.w_actions, if (list.isEmpty()) View.GONE else View.VISIBLE)
        BTN.forEachIndexed { i, b ->
            if (i < list.size) {
                v.setViewVisibility(b, View.VISIBLE)
                v.setTextViewText(b, list[i].first)
                v.setOnClickPendingIntent(b, list[i].second)
            } else v.setViewVisibility(b, View.GONE)
        }
    }

    // ───────────── the widgets ─────────────

    fun render(ctx: Context, kind: String, id: Int): RemoteViews {
        val v = RemoteViews(ctx.packageName, R.layout.widget_canvas)
        val p = pic(ctx)
        val uk = uk(ctx)
        val admin = p.optString("role", "admin") == "admin"
        val devices = p.optJSONArray("devices") ?: JSONArray()
        val code = id * 10
        v.setOnClickPendingIntent(R.id.w_root, openApp(ctx, when (kind) { "eye" -> "eye-voice"; "net", "child" -> "network"; else -> "devices" }, code))
        val btns = mutableListOf<Pair<String, PendingIntent>>()
        val reserve = 46f
        when (kind) {
            "device" -> {
                val idx = HomeLink.prefs(ctx).getInt("w:dev:$id", 0)
                val dv = if (devices.length() > 0) devices.getJSONObject(idx % devices.length()) else null
                val (pw, ph) = size(ctx, id, 180, 180)
                val many = devices.length() > 1
                v.setImageViewBitmap(R.id.w_img, canvas(ctx, pw, ph) {
                    val pad = sp(16f)
                    if (dv == null) {
                        text(if (uk) "Під'єднай ПК у застосунку" else "Connect a PC in the app", pad, h / 2, 13f, lk.muted)
                        return@canvas
                    }
                    val st = dv.optString("state")
                    dot(pad + sp(4f), pad + sp(7f), sp(4.5f), stateColor(st))
                    text(dv.optString("name"), pad + sp(16f), pad + sp(12f), 14f, lk.fg, bold = true, maxW = w - pad * 2 - sp(16f))
                    text(stateWord(uk, st) + (if (dv.has("game")) " · 🎮 " + dv.optString("game") else ""), pad, pad + sp(30f), 11.5f, lk.muted, maxW = w - pad * 2)
                    val cpu = dv.optDouble("cpu", 0.0).toInt()
                    val big = if (st == "active") "$cpu" else "—"
                    text(big, pad, pad + sp(78f), 46f, lk.fg, bold = true)
                    val bw = Paint().apply { textSize = sp(46f); typeface = Typeface.create("sans-serif-medium", Typeface.BOLD) }.measureText(big)
                    text(if (uk) "% процесор" else "% CPU", pad + bw + sp(6f), pad + sp(78f), 12f, lk.muted)
                    val hist = dv.optJSONArray("hist")
                    val vals = (0 until (hist?.length() ?: 0)).map { hist!!.getInt(it) }
                    val bottom = h - pad - (if (many) sp(reserve) else 0f)
                    val lineTop = pad + sp(92f)
                    if (bottom - lineTop > sp(24f)) line(vals, pad, lineTop, w - pad * 2, bottom - lineTop - sp(22f), lk.accent)
                    val chips = mutableListOf("${if (uk) "пам'ять" else "mem"} ${dv.optDouble("ram", 0.0).toInt()}%")
                    if (dv.has("temp")) chips.add("${dv.optDouble("temp").toInt()}°")
                    if (dv.has("fps") && !dv.isNull("fps")) chips.add("${dv.optInt("fps")} FPS")
                    text(chips.joinToString("  ·  "), pad, bottom, 12f, lk.muted)
                })
                if (many) btns.add((if (uk) "⟳ Інший пристрій" else "⟳ Another device") to act(ctx, code + 1, mapOf("do" to "next", "widget" to "$id")))
            }
            "eye" -> {
                val (pw, ph) = size(ctx, id, 180, 180)
                v.setImageViewBitmap(R.id.w_img, canvas(ctx, pw, ph) {
                    val r = min(w, h) * 0.28f
                    val cx = w / 2
                    val cy = h * 0.42f
                    // The iris: a glow, fibres, the pupil, a glint.
                    c.drawCircle(cx, cy, r * 1.35f, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = RadialGradient(cx, cy, r * 1.35f, Color.argb(120, Color.red(lk.accent), Color.green(lk.accent), Color.blue(lk.accent)), Color.TRANSPARENT, Shader.TileMode.CLAMP) })
                    c.drawCircle(cx, cy, r, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = RadialGradient(cx, cy, r, intArrayOf(Color.parseColor("#0B1020"), Color.parseColor("#3B6FE0"), Color.parseColor("#9FD2FF"), Color.parseColor("#2A3B8A")), floatArrayOf(0.28f, 0.45f, 0.75f, 1f), Shader.TileMode.CLAMP) })
                    val fib = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(70, 255, 255, 255); strokeWidth = sp(0.8f) }
                    for (i in 0 until 48) {
                        val a = (i * 7.5 * Math.PI / 180)
                        c.drawLine(cx + (r * 0.34f * cos(a)).toFloat(), cy + (r * 0.34f * sin(a)).toFloat(), cx + (r * (0.8f + (i % 3) * 0.06f) * cos(a)).toFloat(), cy + (r * (0.8f + (i % 3) * 0.06f) * sin(a)).toFloat(), fib)
                    }
                    c.drawCircle(cx, cy, r * 0.3f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.parseColor("#05070D") })
                    c.drawCircle(cx - r * 0.12f, cy - r * 0.14f, r * 0.08f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE })
                    val t1 = if (uk) "Запитай Око" else "Ask the Eye"
                    val t2 = if (uk) "торкнись — і говори" else "tap — and talk"
                    val p1 = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = sp(14f); typeface = Typeface.create("sans-serif-medium", Typeface.BOLD); color = lk.fg; textAlign = Paint.Align.CENTER }
                    c.drawText(t1, cx, h * 0.82f, p1)
                    c.drawText(t2, cx, h * 0.82f + sp(16f), Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = sp(11f); color = lk.muted; textAlign = Paint.Align.CENTER })
                })
            }
            "net" -> {
                val home = p.optJSONObject("home")
                val fresh = home?.optJSONArray("fresh")?.optJSONObject(0)
                val (pw, ph) = size(ctx, id, 250, 120)
                v.setImageViewBitmap(R.id.w_img, canvas(ctx, pw, ph) {
                    val pad = sp(16f)
                    text(if (uk) "Удома в мережі" else "Online at home", pad, pad + sp(10f), 12f, lk.muted)
                    val n = home?.optInt("online") ?: 0
                    text(if (home == null) "—" else "$n", pad, pad + sp(52f), 40f, lk.fg, bold = true)
                    val strangers = home?.optInt("strangers") ?: 0
                    val un = home?.optInt("unsorted") ?: 0
                    val line = when {
                        strangers > 0 -> (if (uk) "чужих: $strangers" else "strangers: $strangers") to RISK
                        fresh != null -> ((if (uk) "новий: " else "new: ") + fresh.optString("name") + " · " + fresh.optString("ip")) to WARN
                        un > 0 -> (if (uk) "нерозібраних: $un" else "unsorted: $un") to WARN
                        else -> (if (uk) "усі свої ✓" else "all known ✓") to SAFE
                    }
                    text(line.first, pad + sp(84f), pad + sp(44f), 12.5f, line.second, maxW = w - pad * 2 - sp(84f))
                })
                if (fresh != null && admin) {
                    val mac = fresh.optString("mac")
                    btns.add((if (uk) "Моє" else "Mine") to act(ctx, code + 1, mapOf("do" to "trust", "mac" to mac, "trust" to "mine")))
                    btns.add((if (uk) "Гість" else "Guest") to act(ctx, code + 2, mapOf("do" to "trust", "mac" to mac, "trust" to "guest")))
                    btns.add((if (uk) "Чуже" else "Stranger") to act(ctx, code + 3, mapOf("do" to "trust", "mac" to mac, "trust" to "stranger")))
                }
            }
            "child" -> {
                val ch = p.optJSONObject("child")
                val (pw, ph) = size(ctx, id, 250, 120)
                v.setImageViewBitmap(R.id.w_img, canvas(ctx, pw, ph) {
                    val pad = sp(16f)
                    if (ch == null) {
                        text(if (uk) "👧 Дитина" else "👧 Child", pad, pad + sp(14f), 14f, lk.fg, bold = true)
                        text(if (uk) "Створи групу «Дитина» в застосунку" else "Make a “Child” group in the app", pad, pad + sp(36f), 12f, lk.muted, maxW = w - pad * 2)
                        return@canvas
                    }
                    val off = ch.optBoolean("off")
                    text("👧 " + ch.optString("name"), pad, pad + sp(14f), 14f, lk.fg, bold = true, maxW = w - pad * 2)
                    text(if (off) (if (uk) "Інтернет на паузі" else "Internet paused") else (if (uk) "Інтернет є" else "Online"), pad, pad + sp(46f), 22f, if (off) WARN else SAFE, bold = true)
                    if (off && !ch.isNull("until")) {
                        val t = java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date(ch.optLong("until") * 1000))
                        text((if (uk) "до " else "until ") + t, pad, pad + sp(64f), 12f, lk.muted)
                    }
                })
                if (ch != null && admin) {
                    val gid = ch.optString("id")
                    if (ch.optBoolean("off")) btns.add((if (uk) "Повернути інтернет" else "Bring it back") to act(ctx, code + 1, mapOf("do" to "child", "id" to gid, "on" to "1")))
                    else {
                        btns.add((if (uk) "Пауза 1 год" else "Pause 1 h") to act(ctx, code + 1, mapOf("do" to "child", "id" to gid, "on" to "0", "minutes" to "60")))
                        btns.add((if (uk) "До ранку" else "Till morning") to act(ctx, code + 2, mapOf("do" to "child", "id" to gid, "on" to "0", "minutes" to "morning")))
                    }
                }
            }
            "remote" -> {
                val main = p.optString("main")
                var dv: JSONObject? = null
                for (i in 0 until devices.length()) if (devices.getJSONObject(i).optString("id") == main) dv = devices.getJSONObject(i)
                if (dv == null && devices.length() > 0) dv = devices.getJSONObject(0)
                val (pw, ph) = size(ctx, id, 250, 120)
                val st = dv?.optString("state") ?: "lost"
                v.setImageViewBitmap(R.id.w_img, canvas(ctx, pw, ph) {
                    val pad = sp(16f)
                    text(if (uk) "Пульт" else "Remote", pad, pad + sp(10f), 12f, lk.muted)
                    dot(pad + sp(4f), pad + sp(30f), sp(4.5f), stateColor(st))
                    text(dv?.optString("name") ?: "—", pad + sp(16f), pad + sp(35f), 17f, lk.fg, bold = true, maxW = w - pad * 2 - sp(16f))
                    text(stateWord(uk, st), pad + sp(16f), pad + sp(52f), 12f, lk.muted)
                })
                if (dv != null && admin) {
                    val nid = dv.optString("id")
                    if (st != "active") btns.add((if (uk) "⏻ Розбудити" else "⏻ Wake") to act(ctx, code + 1, mapOf("do" to "wake", "node" to nid)))
                    else {
                        btns.add((if (uk) "🔒 Блок" else "🔒 Lock") to act(ctx, code + 1, mapOf("do" to "act", "node" to nid, "action" to "lock")))
                        btns.add((if (uk) "☾ Сон" else "☾ Sleep") to act(ctx, code + 2, mapOf("do" to "act", "node" to nid, "action" to "sleep")))
                        btns.add((if (uk) "▭ Екран" else "▭ Screen") to act(ctx, code + 3, mapOf("do" to "act", "node" to nid, "action" to "screen-off")))
                    }
                    p.optJSONObject("child")?.let { ch -> if (!ch.optBoolean("off")) btns.add((if (uk) "👧 Пауза" else "👧 Pause") to act(ctx, code + 4, mapOf("do" to "child", "id" to ch.optString("id"), "on" to "0", "minutes" to "60"))) }
                }
            }
        }
        buttons(v, btns.take(4))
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
