package app.trashee.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.trashee.R
import app.trashee.TrasheeApp
import app.trashee.data.CollectionRef
import app.trashee.data.Toasts
import app.trashee.data.Track
import app.trashee.data.saveTrackFile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Saves a track as a music file and says where it went. Runs on the app's scope, so leaving the screen does not stop it. */
fun downloadTrackFile(app: TrasheeApp, track: Track) {
    app.scope.launch {
        Toasts.say("Скачиваем «${track.title}»…")
        try {
            val name = saveTrackFile(app, app.caches, track)
            Toasts.say("Сохранено в Музыка/trashee: $name")
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            Toasts.say("Не удалось скачать «${track.title}»")
        }
    }
}

/** The "..." of a track: opens the track action sheet. */
@Composable
fun TrackMenuButton(track: Track) {
    val nav = LocalNav.current
    IconAction(R.drawable.ic_more, "Ещё", tint = Palette.Muted, iconSize = 22.dp, box = 40.dp) {
        nav.trackMenuTarget = track
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TrackMenuSheet(track: Track, onDismiss: () -> Unit) {
    val app = LocalApp.current
    val nav = LocalNav.current
    val accent = LocalAccent.current
    val scope = rememberCoroutineScope()
    val likedIds by app.repo.likedIds.collectAsState()
    val isLiked = track.id in likedIds

    val navTargets = buildList<Triple<Int, Pair<String, String>, CollectionRef>> {
        track.albums.firstOrNull()?.let { album ->
            add(Triple(R.drawable.ic_album, "Альбом" to album.title, CollectionRef.AlbumRef(album.id)))
        }
        track.artists.forEach { artist ->
            add(Triple(R.drawable.ic_artist, "Исполнитель" to artist.name, CollectionRef.ArtistRef(artist.id)))
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = Palette.Surface,
        dragHandle = { SheetDragHandle() },
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 18.dp)
                .padding(bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Cover(track.coverUri, Modifier.size(54.dp), size = "200x200", radius = 12.dp)
                Column(Modifier.weight(1f)) {
                    Text(
                        buildString {
                            append(track.title)
                            track.version?.let { append(" · $it") }
                        },
                        color = Palette.Text,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                        "${track.artistNames} · ${formatTime(track.durationMs)}",
                        color = Palette.Muted,
                        fontSize = 13.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                QuickActionTile(
                    icon = if (isLiked) R.drawable.ic_heart_filled else R.drawable.ic_heart,
                    label = if (isLiked) "Убрать лайк" else "Нравится",
                    tint = if (isLiked) Palette.Heart else Palette.Text,
                    highlight = if (isLiked) Palette.Heart else null,
                    modifier = Modifier.weight(1f),
                ) {
                    onDismiss()
                    scope.launch { app.repo.toggleLike(track) }
                }
                QuickActionTile(
                    icon = R.drawable.ic_wave,
                    label = "Волна",
                    tint = accent,
                    highlight = accent,
                    modifier = Modifier.weight(1f),
                ) {
                    onDismiss()
                    app.engine.startWaveAfterCurrent("track:${track.id}")
                }
                QuickActionTile(
                    icon = R.drawable.ic_share,
                    label = "Поделиться",
                    tint = Palette.Text,
                    modifier = Modifier.weight(1f),
                ) {
                    onDismiss()
                    nav.shareTarget = ShareItem.TrackItem(track)
                }
            }

            SheetGroup {
                SheetActionRow(R.drawable.ic_queue, "Играть дальше") {
                    onDismiss()
                    app.engine.enqueueNext(listOf(track))
                }
                SheetDivider()
                SheetActionRow(R.drawable.ic_playlist_add, "Добавить в плейлист") {
                    onDismiss()
                    nav.playlistTarget = track
                }
                SheetDivider()
                SheetActionRow(R.drawable.ic_download, "Скачать файл") {
                    onDismiss()
                    downloadTrackFile(app, track)
                }
                SheetDivider()
                SheetActionRow(
                    R.drawable.ic_thumb_down,
                    "Не нравится",
                    iconTint = Palette.Danger,
                    badgeBg = Palette.Danger.copy(alpha = 0.12f),
                ) {
                    onDismiss()
                    if (app.engine.ui.value.track?.id == track.id) {
                        app.engine.dislikeCurrent()
                    } else {
                        scope.launch { app.repo.dislikeTrack(track) }
                    }
                }
            }

            if (navTargets.isNotEmpty()) {
                SheetGroup {
                    navTargets.forEachIndexed { index, (icon, labels, ref) ->
                        if (index > 0) SheetDivider()
                        SheetActionRow(
                            icon = icon,
                            title = labels.first,
                            subtitle = labels.second,
                            showChevron = true,
                        ) {
                            onDismiss()
                            nav.push(Route.Collection(ref))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun QuickActionTile(
    @DrawableRes icon: Int,
    label: String,
    tint: Color,
    modifier: Modifier = Modifier,
    highlight: Color? = null,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(16.dp)
    val bg = highlight?.copy(alpha = 0.14f) ?: Palette.SurfaceHover
    val rim = highlight?.copy(alpha = 0.34f) ?: Palette.GlassRim
    Column(
        modifier
            .height(68.dp)
            .clip(shape)
            .background(bg)
            .border(1.dp, rim, shape)
            .pressable(scaleTo = 0.95f, onClick = onClick)
            .padding(horizontal = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Ic(icon, tint = tint, size = 21.dp)
        Spacer(Modifier.height(6.dp))
        Text(
            label,
            color = if (highlight != null) tint else Palette.Text,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
