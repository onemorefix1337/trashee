package app.trashee.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.trashee.R
import app.trashee.player.SLEEP_MINUTES
import app.trashee.player.Sleep
import app.trashee.player.formatRemaining

/** The sleep timer button of the player: pick a time or "after this track", and the music fades out and stops. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SleepAction() {
    val engine = LocalApp.current.engine
    val sleep by engine.sleep.collectAsState()
    val accent = LocalAccent.current
    var open by remember { mutableStateOf(false) }

    IconAction(
        R.drawable.ic_moon, "Таймер сна",
        tint = if (sleep == Sleep.Off) Palette.Muted else accent,
    ) { open = true }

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
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                Column(Modifier.padding(horizontal = 2.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text("Таймер сна", color = Palette.Text, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    val status = when (val state = sleep) {
                        is Sleep.Timer -> "Осталось ${formatRemaining(state.remainingMs)}"
                        Sleep.AfterTrack -> "Остановится после текущего трека"
                        Sleep.Off -> "Плавное затухание и остановка"
                    }
                    Text(
                        status,
                        color = if (sleep == Sleep.Off) Palette.Muted else accent,
                        fontSize = 13.sp,
                        fontWeight = if (sleep == Sleep.Off) FontWeight.Normal else FontWeight.Medium,
                    )
                }

                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SLEEP_MINUTES.forEach { minutes ->
                        val shape = RoundedCornerShape(14.dp)
                        Box(
                            Modifier
                                .weight(1f)
                                .height(46.dp)
                                .clip(shape)
                                .background(Palette.SurfaceHover)
                                .border(1.dp, Palette.GlassRim, shape)
                                .pressable(scaleTo = 0.94f) {
                                    engine.startSleep(minutes)
                                    open = false
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            Text("$minutes м", color = Palette.Text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }

                SheetGroup {
                    val afterActive = sleep == Sleep.AfterTrack
                    SheetActionRow(
                        icon = R.drawable.ic_moon,
                        title = "После этого трека",
                        subtitle = if (afterActive) "Таймер уже включён" else "Доиграть текущий и остановиться",
                        iconTint = if (afterActive) accent else Palette.Text,
                        badgeBg = if (afterActive) accent.copy(alpha = 0.14f) else Color.White.copy(alpha = 0.06f),
                    ) {
                        engine.sleepAfterTrack()
                        open = false
                    }
                    if (sleep != Sleep.Off) {
                        SheetDivider()
                        SheetActionRow(
                            icon = R.drawable.ic_close,
                            title = "Выключить таймер",
                            iconTint = Palette.Danger,
                            titleColor = Palette.Danger,
                            badgeBg = Palette.Danger.copy(alpha = 0.12f),
                        ) {
                            engine.cancelSleep()
                            open = false
                        }
                    }
                }
            }
        }
    }
}
