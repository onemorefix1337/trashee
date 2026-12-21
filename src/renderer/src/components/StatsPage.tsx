import { useEffect, useState, type JSX } from 'react'
import { isTauri, rustStats, type StatsSummary } from '../lib/tauri-bridge'
import { artistNames, coverUrl } from '../lib/cover'
import { playTracks } from '../store/player'
import { navigate } from '../store/nav'
import { showToast } from '../store/toast'

const PERIODS: { label: string; days?: number }[] = [
  { label: '7 дней', days: 7 },
  { label: '30 дней', days: 30 },
  { label: 'Всё время', days: undefined }
]

export default function StatsPage(): JSX.Element {
  const [days, setDays] = useState<number | undefined>(30)
  const [data, setData] = useState<StatsSummary | null>(null)

  const load = (d: number | undefined): void => {
    if (!isTauri) return
    void rustStats
      .summary(d)
      .then(setData)
      .catch(() => {})
  }

  useEffect(() => {
    load(days)
  }, [days])

  const maxHour = Math.max(1, ...(data?.hourly ?? [1]))
  const hours = data ? (data.totalSec / 3600).toFixed(1) : '0.0'

  const playNightMix = (): void => {
    if (!data) return
    const night = data.recent
      .filter((e) => e.hour >= 22 || e.hour <= 5)
      .map((e) => e.track)
    const unique = night.filter((t, i, arr) => arr.findIndex((x) => x.id === t.id) === i)
    if (unique.length === 0) {
      showToast('Пока нет ночных прослушиваний')
      return
    }
    playTracks(unique, 0)
    navigate({ page: 'player' })
  }

  const playTopMix = (): void => {
    if (!data || data.topTracks.length === 0) return
    playTracks(
      data.topTracks.map((x) => x.track),
      0
    )
    navigate({ page: 'player' })
  }

  return (
    <div className="page stats-page">
      <div className="stats-head">
        <div>
          <h1>Мой звук</h1>
          <p className="muted">Локальная статистика прослушиваний — никуда не отправляется.</p>
        </div>
        <div className="stats-periods">
          {PERIODS.map((p) => (
            <button
              key={p.label}
              type="button"
              className={`chip${days === p.days ? ' on' : ''}`}
              onClick={() => setDays(p.days)}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            className="chip"
            onClick={() => {
              void rustStats.clear().then(() => {
                load(days)
                showToast('История очищена')
              })
            }}
          >
            Очистить
          </button>
        </div>
      </div>

      <div className="stats-kpi-grid">
        <div className="stats-card">
          <span className="stats-kpi-val">{data?.totalPlays ?? 0}</span>
          <span className="muted">прослушиваний</span>
        </div>
        <div className="stats-card">
          <span className="stats-kpi-val">{hours} ч</span>
          <span className="muted">время с музыкой</span>
        </div>
        <div className="stats-card">
          <span className="stats-kpi-val">{data?.topArtists.length ?? 0}</span>
          <span className="muted">любимых артистов</span>
        </div>
        <div className="stats-card">
          <span className="stats-kpi-val">{data?.skips ?? 0}</span>
          <span className="muted">пропусков</span>
        </div>
      </div>

      <div className="stats-smart-row">
        <button type="button" className="stats-smart-btn" onClick={playTopMix}>
          <strong>Топ периода</strong>
          <span className="muted">Запустить самые частые треки</span>
        </button>
        <button type="button" className="stats-smart-btn" onClick={playNightMix}>
          <strong>Ночной микс</strong>
          <span className="muted">Треки, которые играли с 22:00 до 05:00</span>
        </button>
      </div>

      <section className="stats-card">
        <h3>Активность по часам</h3>
        <div className="stats-hours">
          {(data?.hourly ?? Array(24).fill(0)).map((count, h) => (
            <div key={h} className="stats-hour-col" title={`${h}:00 — ${count}`}>
              <div
                className="stats-hour-bar"
                style={{ height: `${Math.max(4, (count / maxHour) * 100)}%` }}
              />
              {h % 4 === 0 && <span className="stats-hour-lbl">{h}</span>}
            </div>
          ))}
        </div>
      </section>

      <div className="stats-cols">
        <section className="stats-card">
          <h3>Топ треков</h3>
          {!data || data.topTracks.length === 0 ? (
            <p className="muted">Послушайте пару треков — здесь появится рейтинг.</p>
          ) : (
            <div className="stats-list">
              {data.topTracks.slice(0, 10).map((item, i) => {
                const art = coverUrl(item.track, '100x100')
                return (
                  <button
                    key={item.track.id}
                    type="button"
                    className="stats-row"
                    onClick={() => {
                      playTracks(
                        data.topTracks.map((x) => x.track),
                        i
                      )
                      navigate({ page: 'player' })
                    }}
                  >
                    <span className="stats-rank">{i + 1}</span>
                    {art ? (
                      <img src={art} alt="" className="stats-art" />
                    ) : (
                      <span className="stats-art stats-art-empty" />
                    )}
                    <span className="stats-row-meta">
                      <strong>{item.track.title}</strong>
                      <span className="muted">{artistNames(item.track)}</span>
                    </span>
                    <span className="muted">{item.plays}×</span>
                  </button>
                )
              })}
            </div>
          )}
        </section>

        <section className="stats-card">
          <h3>Топ артистов</h3>
          {!data || data.topArtists.length === 0 ? (
            <p className="muted">Данных пока нет.</p>
          ) : (
            <div className="stats-list">
              {data.topArtists.slice(0, 10).map((artist, i) => (
                <div key={artist.name} className="stats-row static">
                  <span className="stats-rank">{i + 1}</span>
                  <span className="stats-row-meta">
                    <strong>{artist.name}</strong>
                    <span className="muted">{Math.round(artist.totalSec / 60)} мин</span>
                  </span>
                  <span className="muted">{artist.plays}×</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {data && data.recent.length > 0 && (
        <section className="stats-card">
          <h3>Недавно играли</h3>
          <div className="stats-list">
            {data.recent.slice(0, 12).map((entry, idx) => {
              const art = coverUrl(entry.track, '100x100')
              return (
                <button
                  key={`${entry.track.id}-${entry.timestampMs}-${idx}`}
                  type="button"
                  className="stats-row"
                  onClick={() => {
                    playTracks(
                      data.recent.slice(0, 20).map((e) => e.track),
                      idx
                    )
                    navigate({ page: 'player' })
                  }}
                >
                  <span className="stats-rank">{idx + 1}</span>
                  {art ? (
                    <img src={art} alt="" className="stats-art" />
                  ) : (
                    <span className="stats-art stats-art-empty" />
                  )}
                  <span className="stats-row-meta">
                    <strong>{entry.track.title}</strong>
                    <span className="muted">{artistNames(entry.track)}</span>
                  </span>
                  <span className="muted">
                    {new Date(entry.timestampMs).toLocaleTimeString('ru-RU', {
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
}
