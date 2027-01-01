package app.trashee.ui

import androidx.annotation.DrawableRes
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.trashee.R
import app.trashee.player.coverUrl
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.crossfade

/** Shrinks a little while pressed and springs back; the whole app uses it for anything tappable. */
@Composable
fun Modifier.pressable(enabled: Boolean = true, scaleTo: Float = 0.94f, onClick: () -> Unit): Modifier {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val scale by animateFloatAsState(
        if (pressed) scaleTo else 1f,
        spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessMedium),
        label = "press",
    )
    return this
        .graphicsLayer { scaleX = scale; scaleY = scale }
        .clickable(interactionSource = source, indication = null, enabled = enabled, onClick = onClick)
}

@Composable
fun Ic(@DrawableRes id: Int, modifier: Modifier = Modifier, tint: Color = Palette.Text, size: Dp = 24.dp) {
    Icon(painterResource(id), contentDescription = null, tint = tint, modifier = modifier.size(size))
}

@Composable
fun IconAction(
    @DrawableRes id: Int,
    label: String,
    modifier: Modifier = Modifier,
    tint: Color = Palette.Text,
    iconSize: Dp = 24.dp,
    box: Dp = 44.dp,
    onClick: () -> Unit,
) {
    Box(
        modifier = modifier
            .size(box)
            .clip(CircleShape)
            .semantics { contentDescription = label; role = Role.Button }
            .pressable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) { Ic(id, tint = tint, size = iconSize) }
}

/** Translucent frosted dark glass with a delicate optical top-to-bottom specular bevel rim. */
fun Modifier.crystalGlass(
    shape: Shape,
    surface: Color = Palette.Glass,
    rim: Brush = Brush.verticalGradient(listOf(Palette.GlassRimBright, Palette.GlassRim.copy(alpha = 0.04f))),
): Modifier = this
    .clip(shape)
    .background(surface)
    .border(1.dp, rim, shape)

@Composable
fun Cover(
    coverUri: String?,
    modifier: Modifier = Modifier,
    size: String = "400x400",
    radius: Dp = 14.dp,
    round: Boolean = false,
) {
    val context = LocalContext.current
    val shape = if (round) CircleShape else RoundedCornerShape(radius)
    Box(
        modifier
            .clip(shape)
            .background(Palette.SurfaceHover)
            .border(1.dp, Palette.GlassRim, shape),
    ) {
        if (coverUri != null) {
            val request = remember(context, coverUri, size) {
                ImageRequest.Builder(context).data(coverUrl(coverUri, size)).crossfade(350).build()
            }
            AsyncImage(
                model = request,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier = modifier.padding(horizontal = 20.dp, vertical = 8.dp),
        color = Palette.Text,
        fontSize = 20.sp,
        fontWeight = FontWeight.Bold,
    )
}

/** A row of options with a pill that slides to the selected one. */
@Composable
fun <T> Segmented(options: List<Pair<T, String>>, value: T, onChange: (T) -> Unit, modifier: Modifier = Modifier) {
    val accent = LocalAccent.current
    var width by remember { mutableFloatStateOf(0f) }
    val index = options.indexOfFirst { it.first == value }.coerceAtLeast(0)
    val offset by animateFloatAsState(
        index.toFloat(),
        spring(dampingRatio = 0.75f, stiffness = Spring.StiffnessMedium),
        label = "segment",
    )
    val shape = RoundedCornerShape(16.dp)
    Box(
        modifier
            .crystalGlass(shape, surface = Palette.Glass)
            .padding(4.dp)
            .onSizeChanged { width = it.width.toFloat() },
    ) {
        val count = options.size
        Box(
            Modifier
                .height(36.dp)
                .fillMaxWidth(1f / count)
                .graphicsLayer { translationX = offset * (width / count) }
                .clip(RoundedCornerShape(12.dp))
                .background(Brush.horizontalGradient(listOf(accent.copy(alpha = 0.28f), accent.copy(alpha = 0.14f))))
                .border(1.dp, accent.copy(alpha = 0.45f), RoundedCornerShape(12.dp)),
        )
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            options.forEach { (key, label) ->
                Box(
                    Modifier
                        .weight(1f)
                        .height(36.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { onChange(key) },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        label,
                        color = if (key == value) Palette.Text else Palette.Muted,
                        fontSize = 13.sp,
                        fontWeight = if (key == value) FontWeight.SemiBold else FontWeight.Medium,
                    )
                }
            }
        }
    }
}

/** One way of the slow drift, 0 to 1 and back, over [period] ms: what a linear reversing animation does. */
private fun drift(timeMs: Long, period: Long): Float {
    val phase = (timeMs % (2 * period)).toFloat() / period
    return if (phase <= 1f) phase else 2f - phase
}

private const val AMBIENT_SCALE = 4f
private const val AMBIENT_STEP_MS = 42L

/**
 * Slowly drifting color blobs behind the interface; they brighten while music plays. The blobs are soft, so they are
 * drawn at a sixteenth of the pixels into a texture that the screen only stretches, and they move about 24 times a
 * second: three full-screen gradients redrawn on every refresh of a 120 Hz screen took most of a frame by themselves.
 * [animate] false freezes them (under the full-screen player nobody sees them move).
 */
@Composable
fun Ambient(playing: Boolean, modifier: Modifier = Modifier, animate: Boolean = true) {
    val accent = LocalAccent.current
    val strength by animateFloatAsState(if (playing) 0.34f else 0.18f, tween(1400), label = "strength")
    var time by remember { mutableLongStateOf(0L) }
    LaunchedEffect(animate) {
        while (animate) {
            time = android.os.SystemClock.uptimeMillis()
            kotlinx.coroutines.delay(AMBIENT_STEP_MS)
        }
    }
    BoxWithConstraints(modifier.fillMaxSize()) {
        Box(
            Modifier
                .align(Alignment.TopStart)
                .requiredSize(maxWidth / AMBIENT_SCALE, maxHeight / AMBIENT_SCALE)
                .graphicsLayer {
                    scaleX = AMBIENT_SCALE
                    scaleY = AMBIENT_SCALE
                    transformOrigin = TransformOrigin(0f, 0f)
                    compositingStrategy = CompositingStrategy.Offscreen
                }
                .drawBehind {
                    val a = drift(time, 26_000)
                    val b = drift(time, 32_000)
                    val c = drift(time, 38_000)
                    fun blob(cx: Float, cy: Float, radius: Float) = drawCircle(
                        brush = Brush.radialGradient(
                            listOf(accent.copy(alpha = strength), Color.Transparent),
                            center = Offset(cx, cy),
                            radius = radius,
                        ),
                        radius = radius,
                        center = Offset(cx, cy),
                    )
                    blob(size.width * (0.1f + 0.5f * a), size.height * (0.05f + 0.2f * b), size.width * 0.9f)
                    blob(size.width * (0.9f - 0.5f * b), size.height * (0.35f + 0.2f * c), size.width * 0.8f)
                    blob(size.width * (0.3f + 0.4f * c), size.height * (0.95f - 0.25f * a), size.width * 1.0f)
                },
        )
    }
}

/** Thin seek bar: drag or tap; reports the position only when the finger lifts. */
@Composable
fun SeekBar(positionMs: Long, durationMs: Long, onSeek: (Long) -> Unit, modifier: Modifier = Modifier) {
    val accent = LocalAccent.current
    var dragFraction by remember { mutableStateOf<Float?>(null) }
    val fraction = dragFraction ?: if (durationMs > 0) (positionMs.toFloat() / durationMs).coerceIn(0f, 1f) else 0f
    val thumb by animateFloatAsState(if (dragFraction != null) 1f else 0f, tween(150), label = "thumb")
    Canvas(
        modifier
            .fillMaxWidth()
            .height(28.dp)
            .pointerInput(durationMs) {
                detectTapGestures { offset -> onSeek((offset.x / size.width * durationMs).toLong()) }
            }
            .pointerInput(durationMs) {
                detectDragGestures(
                    onDragStart = { dragFraction = (it.x / size.width).coerceIn(0f, 1f) },
                    onDragEnd = {
                        dragFraction?.let { f -> onSeek((f * durationMs).toLong()) }
                        dragFraction = null
                    },
                    onDragCancel = { dragFraction = null },
                ) { change, _ ->
                    change.consume()
                    dragFraction = (change.position.x / size.width).coerceIn(0f, 1f)
                }
            },
    ) {
        val y = size.height / 2
        val trackHeight = 3.5.dp.toPx() + 2.dp.toPx() * thumb
        val fillWidth = (size.width * fraction).coerceAtLeast(trackHeight)
        drawRoundRect(Color.White.copy(alpha = 0.14f), Offset(0f, y - trackHeight / 2), androidx.compose.ui.geometry.Size(size.width, trackHeight), androidx.compose.ui.geometry.CornerRadius(trackHeight / 2))
        drawRoundRect(
            Brush.horizontalGradient(listOf(accent.copy(alpha = 0.85f), Color.White)),
            Offset(0f, y - trackHeight / 2),
            androidx.compose.ui.geometry.Size(fillWidth, trackHeight),
            androidx.compose.ui.geometry.CornerRadius(trackHeight / 2),
        )
        drawCircle(accent.copy(alpha = 0.32f), radius = (9.dp.toPx() * (0.55f + 0.45f * thumb)), center = Offset(size.width * fraction, y))
        drawCircle(Color.White, radius = (4.dp.toPx() + 3.dp.toPx() * thumb), center = Offset(size.width * fraction, y))
    }
}

fun formatBytes(bytes: Long): String = when {
    bytes >= 1L shl 30 -> "%.1f ГБ".format(bytes / (1L shl 30).toDouble())
    bytes >= 1L shl 20 -> "${bytes shr 20} МБ"
    bytes > 0 -> "${maxOf(1, bytes shr 10)} КБ"
    else -> "0"
}

fun formatTime(ms: Long): String {
    val total = (ms.coerceAtLeast(0) / 1000).toInt()
    return "%d:%02d".format(total / 60, total % 60)
}

/** "1 трек", "2 трека", "5 треков", "21 трек" */
fun trackWord(count: Int): String {
    val lastTwo = count % 100
    val last = count % 10
    val word = when {
        lastTwo in 11..14 -> "треков"
        last == 1 -> "трек"
        last in 2..4 -> "трека"
        else -> "треков"
    }
    return "$count $word"
}

/** Fades and lifts an item in once, a little later for the ones further down; used on first appearance of lists. */
@Composable
fun Modifier.appear(index: Int): Modifier {
    val progress = remember { androidx.compose.animation.core.Animatable(0f) }
    LaunchedEffect(Unit) {
        kotlinx.coroutines.delay(minOf(index, 10) * 30L)
        progress.animateTo(1f, spring(stiffness = Spring.StiffnessMediumLow))
    }
    return this.graphicsLayer {
        alpha = progress.value
        translationY = (1f - progress.value) * 24.dp.toPx()
    }
}

@Composable
fun SheetDragHandle() {
    Box(Modifier.fillMaxWidth().padding(vertical = 12.dp), contentAlignment = Alignment.Center) {
        Box(
            Modifier
                .size(width = 38.dp, height = 4.dp)
                .clip(CircleShape)
                .background(Palette.GlassRimBright),
        )
    }
}

@Composable
fun SheetGroup(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(18.dp)
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Palette.SurfaceHover)
            .border(1.dp, Palette.GlassRim, shape),
        content = content,
    )
}

@Composable
fun SheetDivider() {
    Box(Modifier.fillMaxWidth().padding(start = 64.dp, end = 14.dp).height(1.dp).background(Palette.Line))
}

@Composable
fun SheetActionRow(
    @DrawableRes icon: Int,
    title: String,
    subtitle: String? = null,
    iconTint: Color = Palette.Text,
    titleColor: Color = Palette.Text,
    badgeBg: Color = Color.White.copy(alpha = 0.06f),
    showChevron: Boolean = false,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .pressable(scaleTo = 0.98f, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)).background(badgeBg),
            contentAlignment = Alignment.Center,
        ) { Ic(icon, tint = iconTint, size = 19.dp) }
        Column(Modifier.weight(1f)) {
            Text(title, color = titleColor, fontSize = 15.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) {
                Text(subtitle, color = Palette.Muted, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        if (showChevron) Ic(R.drawable.ic_chevron_right, tint = Palette.Muted, size = 18.dp)
    }
}
