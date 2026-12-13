package app.trashee.ui

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color

object Palette {
    val Bg = Color(0xFF050508)
    val Surface = Color(0xFF0F0E17)
    val SurfaceHover = Color(0xFF171622)
    val Glass = Color(0xD612111C)
    val GlassStrong = Color(0xEB151422)
    val GlassRim = Color(0x1CFFFFFF)
    val GlassRimBright = Color(0x30FFFFFF)
    val Line = Color(0xFF1F1E2B)
    val Text = Color(0xFFF6F6FA)
    val Muted = Color(0xFF9494A3)
    val Danger = Color(0xFFFF7A7A)
    val Heart = Color(0xFFFF4D6D)
}

val BrandGradient = Brush.linearGradient(
    listOf(Color(0xFFFF5C8A), Color(0xFFB36BFF), Color(0xFF6B8BFF)),
)

/** The color of the current cover, animated; everything that glows or is highlighted reads it. */
val LocalAccent = compositionLocalOf { Color(0xFFC084FC) }

@Composable
fun TrasheeTheme(accentTarget: Color, content: @Composable () -> Unit) {
    val accent by animateColorAsState(accentTarget, tween(900), label = "accent")
    val scheme = darkColorScheme(
        background = Palette.Bg,
        surface = Palette.Surface,
        onBackground = Palette.Text,
        onSurface = Palette.Text,
        primary = accent,
        onPrimary = Color.Black,
    )
    CompositionLocalProvider(LocalAccent provides accent) {
        MaterialTheme(colorScheme = scheme, content = content)
    }
}
