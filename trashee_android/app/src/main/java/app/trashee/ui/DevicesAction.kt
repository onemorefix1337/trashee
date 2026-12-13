package app.trashee.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.trashee.R
import app.trashee.sync.LinkState
import app.trashee.sync.SyncCommand
import kotlinx.coroutines.launch

/** The player's button for the computer paired with this phone: take over what it plays, hand over what plays here. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DevicesAction() {
    val app = LocalApp.current
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    val paired by app.sync.paired.collectAsState()
    val state by app.sync.state.collectAsState()
    val host by app.sync.host.collectAsState()
    val accent = LocalAccent.current
    var open by remember { mutableStateOf(false) }
    val online = state is LinkState.Online

    IconAction(R.drawable.ic_devices, "Устройства", tint = if (paired != null && online) accent else Palette.Muted) { open = true }

    if (open) {
        ModalBottomSheet(
            onDismissRequest = { open = false },
            containerColor = Palette.Surface,
            dragHandle = { SheetDragHandle() },
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 18.dp)
                    .padding(bottom = 22.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text("Устройства", color = Palette.Text, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 2.dp))
                val computer = paired
                if (computer == null) {
                    SheetGroup {
                        SheetActionRow(
                            icon = R.drawable.ic_devices,
                            title = "Подключить компьютер",
                            subtitle = "Передавать и забирать треки с ПК",
                            iconTint = accent,
                            badgeBg = accent.copy(alpha = 0.14f),
                            showChevron = true,
                        ) {
                            open = false
                            nav.tab(Route.Settings)
                        }
                    }
                } else {
                    val cardShape = RoundedCornerShape(18.dp)
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(cardShape)
                            .background(if (online) accent.copy(alpha = 0.10f) else Palette.SurfaceHover)
                            .border(1.dp, if (online) accent.copy(alpha = 0.30f) else Palette.GlassRim, cardShape)
                            .padding(horizontal = 14.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Box(
                            Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(Color.White.copy(alpha = 0.06f)),
                            contentAlignment = Alignment.Center,
                        ) { Ic(R.drawable.ic_devices, tint = if (online) accent else Palette.Muted, size = 20.dp) }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(computer.serverName, color = Palette.Text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(
                                if (!online) "Не в сети"
                                else host?.track?.let { "${it.title} · ${if (host?.playing == true) "играет" else "на паузе"}" } ?: "Ничего не играет",
                                color = Palette.Muted,
                                fontSize = 12.5.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Box(
                            Modifier
                                .size(8.dp)
                                .clip(CircleShape)
                                .background(if (online) Color(0xFF4ADE80) else Palette.Muted.copy(alpha = 0.45f)),
                        )
                    }

                    if (online) {
                        SheetGroup {
                            SheetActionRow(R.drawable.ic_devices, "Играть на компьютере") {
                                open = false
                                scope.launch { app.sync.handOver() }
                            }
                            if (host?.track != null) {
                                SheetDivider()
                                SheetActionRow(R.drawable.ic_play, "Забрать с компьютера") {
                                    open = false
                                    scope.launch { app.sync.pull() }
                                }
                                SheetDivider()
                                SheetActionRow(
                                    if (host?.playing == true) R.drawable.ic_pause else R.drawable.ic_play,
                                    if (host?.playing == true) "Пауза на компьютере" else "Играть на компьютере (там)",
                                ) {
                                    scope.launch { app.sync.control(SyncCommand("toggle")) }
                                }
                                SheetDivider()
                                SheetActionRow(R.drawable.ic_next, "Следующий на компьютере") {
                                    scope.launch { app.sync.control(SyncCommand("next")) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
