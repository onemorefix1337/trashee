package app.trashee.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.unit.dp
import app.trashee.player.SPECTRUM_BANDS
import kotlin.math.PI
import kotlin.math.sin

private const val RELEASE = 0.9f
private const val ATTACK = 0.24f
private const val SETTLED = 0.008f
private const val MIN_STEP_NANOS = 14_000_000L
private const val CURVE_POINTS = 44

private fun smoothBands(src: FloatArray, dst: FloatArray) {
    System.arraycopy(src, 0, dst, 0, src.size)
    val last = dst.lastIndex
    repeat(2) {
        var prev = dst[0]
        for (i in 0..last) {
            val next = dst[minOf(last, i + 1)]
            val cur = dst[i]
            dst[i] = prev * 0.22f + cur * 0.56f + next * 0.22f
            prev = cur
        }
    }
}

/** Liquid silk dual-ribbon spectrum wave along the bottom edge, tinted with the cover accent. */
@Composable
fun SpectrumBars(read: () -> FloatArray?, playing: Boolean, modifier: Modifier = Modifier) {
    val accent = LocalAccent.current
    val levels = remember { FloatArray(SPECTRUM_BANDS) }
    val blurred = remember { FloatArray(SPECTRUM_BANDS) }
    val xs = remember { FloatArray(CURVE_POINTS) }
    val ysPrimary = remember { FloatArray(CURVE_POINTS) }
    val ysHarmonic = remember { FloatArray(CURVE_POINTS) }
    val envLut = remember {
        FloatArray(CURVE_POINTS) { idx ->
            val s = sin((idx.toFloat() / (CURVE_POINTS - 1)) * PI).toFloat()
            s * s
        }
    }
    val fillPath = remember { Path() }
    val linePath = remember { Path() }
    var frame by remember { mutableLongStateOf(0L) }

    LaunchedEffect(playing) {
        var last = 0L
        while (true) {
            val now = androidx.compose.runtime.withFrameNanos { it }
            if (now - last < MIN_STEP_NANOS) continue
            last = now
            val measured = if (playing) read() else null
            var peak = 0f
            for (i in levels.indices) {
                val target = measured?.getOrNull(i) ?: 0f
                levels[i] = if (target > levels[i]) {
                    levels[i] + (target - levels[i]) * ATTACK
                } else {
                    levels[i] * RELEASE
                }
                peak = maxOf(peak, levels[i])
            }
            frame = now
            if (!playing && peak < SETTLED) break
        }
    }

    Canvas(modifier.fillMaxSize()) {
        @Suppress("UNUSED_EXPRESSION")
        frame
        val w = size.width
        val h = size.height
        if (w <= 4f || h <= 4f) return@Canvas

        smoothBands(levels, blurred)
        val bandLast = blurred.lastIndex
        for (p in 0 until CURVE_POINTS) {
            val u = p.toFloat() / (CURVE_POINTS - 1)
            xs[p] = u * w
            val env = envLut[p]

            val posA = kotlin.math.abs(u - 0.5f) * 2f * (bandLast * 0.78f)
            val loA = posA.toInt().coerceIn(0, bandLast)
            val hiA = (loA + 1).coerceAtMost(bandLast)
            val specA = blurred[loA] + (blurred[hiA] - blurred[loA]) * (posA - loA)

            val posB = u * (bandLast * 0.88f)
            val loB = posB.toInt().coerceIn(0, bandLast)
            val hiB = (loB + 1).coerceAtMost(bandLast)
            val specB = blurred[loB] + (blurred[hiB] - blurred[loB]) * (posB - loB)

            ysPrimary[p] = h - (specA * env * h * 0.82f).coerceAtLeast(1.5.dp.toPx())
            ysHarmonic[p] = h - (specB * env * h * 0.54f).coerceAtLeast(1.dp.toPx())
        }

        fun traceInto(target: Path, ys: FloatArray, closed: Boolean) {
            target.rewind()
            if (closed) {
                target.moveTo(0f, h)
                target.lineTo(xs[0], ys[0])
            } else {
                target.moveTo(xs[0], ys[0])
            }
            for (i in 0 until CURVE_POINTS - 1) {
                val mx = (xs[i] + xs[i + 1]) * 0.5f
                val my = (ys[i] + ys[i + 1]) * 0.5f
                target.quadraticTo(xs[i], ys[i], mx, my)
            }
            target.lineTo(xs[CURVE_POINTS - 1], ys[CURVE_POINTS - 1])
            if (closed) {
                target.lineTo(w, h)
                target.close()
            }
        }

        traceInto(fillPath, ysHarmonic, closed = true)
        drawPath(
            fillPath,
            Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.08f), Color.Transparent)),
        )
        traceInto(linePath, ysHarmonic, closed = false)
        drawPath(
            linePath,
            Color.White.copy(alpha = 0.16f),
            style = Stroke(width = 1.dp.toPx(), cap = StrokeCap.Round),
        )

        traceInto(fillPath, ysPrimary, closed = true)
        drawPath(
            fillPath,
            Brush.verticalGradient(listOf(accent.copy(alpha = 0.38f), Color.Transparent)),
        )
        traceInto(linePath, ysPrimary, closed = false)
        drawPath(
            linePath,
            accent.copy(alpha = 0.18f),
            style = Stroke(width = 6.dp.toPx(), cap = StrokeCap.Round),
        )
        drawPath(
            linePath,
            accent.copy(alpha = 0.64f),
            style = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round),
        )
    }
}
