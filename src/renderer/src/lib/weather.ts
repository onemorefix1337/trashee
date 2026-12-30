export type WeatherEffect = 'none' | 'snow' | 'rain' | 'storm' | 'fog' | 'stars'

export interface WeatherSnapshot {
  effect: WeatherEffect
  tempC: number
  city: string
  code: number
  isDay: boolean
  label: string
  updatedAt: number
}

const CACHE_KEY = 'trashee.weather.cache.v1'
const CACHE_TTL_MS = 30 * 60 * 1000

export function mapWmoToEffect(
  code: number,
  isDay: boolean
): { effect: WeatherEffect; label: string } {
  if (code >= 95) return { effect: 'storm', label: 'Гроза' }
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return { effect: 'snow', label: 'Снег' }
  }
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return { effect: 'rain', label: 'Дождь' }
  }
  if (code === 45 || code === 48) return { effect: 'fog', label: 'Туман' }
  if (!isDay) {
    if (code === 0 || code === 1) return { effect: 'stars', label: 'Ясная ночь' }
    return { effect: 'stars', label: 'Ночь' }
  }
  if (code === 0) return { effect: 'none', label: 'Ясно' }
  if (code === 1 || code === 2) return { effect: 'none', label: 'Переменная облачность' }
  if (code === 3) return { effect: 'fog', label: 'Пасмурно' }
  return { effect: 'none', label: 'Ясно' }
}

export function readCachedWeather(cityHint?: string): WeatherSnapshot | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as WeatherSnapshot
    if (!parsed || typeof parsed.updatedAt !== 'number') return null
    if (Date.now() - parsed.updatedAt > CACHE_TTL_MS) return null
    if (cityHint && parsed.city.toLowerCase() !== cityHint.trim().toLowerCase()) return null
    return parsed
  } catch {
    return null
  }
}

function writeCachedWeather(snap: WeatherSnapshot): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(snap))
  } catch {
    // ignore storage quota errors
  }
}

export function clearWeatherCache(): void {
  try {
    localStorage.removeItem(CACHE_KEY)
  } catch {
    // ignore
  }
}

async function fetchOpenMeteo(lat: number, lon: number, city: string): Promise<WeatherSnapshot> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}` +
    `&longitude=${encodeURIComponent(lon)}&current=temperature_2m,weather_code,is_day&timezone=auto`
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`open-meteo ${res.status}`)
  const data = (await res.json()) as {
    current?: { temperature_2m?: number; weather_code?: number; is_day?: number }
  }
  const code = Number(data.current?.weather_code ?? 0)
  const isDay = Number(data.current?.is_day ?? 1) === 1
  const tempC = Math.round(Number(data.current?.temperature_2m ?? 0))
  const mapped = mapWmoToEffect(code, isDay)
  const snap: WeatherSnapshot = {
    effect: mapped.effect,
    tempC,
    city,
    code,
    isDay,
    label: mapped.label,
    updatedAt: Date.now()
  }
  writeCachedWeather(snap)
  return snap
}

export async function fetchWeatherByCity(city: string): Promise<WeatherSnapshot> {
  const q = city.trim()
  if (!q) throw new Error('empty city')
  const cached = readCachedWeather(q)
  if (cached) return cached
  const geoRes = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=ru`,
    { signal: AbortSignal.timeout(8000) }
  )
  if (!geoRes.ok) throw new Error(`geocoding ${geoRes.status}`)
  const geo = (await geoRes.json()) as {
    results?: { latitude: number; longitude: number; name: string }[]
  }
  const first = geo.results?.[0]
  if (!first) throw new Error('city not found')
  return fetchOpenMeteo(first.latitude, first.longitude, first.name)
}

export async function fetchWeatherByIp(force = false): Promise<WeatherSnapshot> {
  if (!force) {
    const cached = readCachedWeather()
    if (cached) return cached
  }
  const res = await fetch('https://ipwho.is/?lang=ru', {
    signal: AbortSignal.timeout(8000)
  })
  if (!res.ok) throw new Error(`ipwho ${res.status}`)
  const geo = (await res.json()) as {
    success?: boolean
    latitude?: number
    longitude?: number
    city?: string
  }
  if (
    geo.success === false ||
    typeof geo.latitude !== 'number' ||
    typeof geo.longitude !== 'number'
  ) {
    throw new Error('ip geo failed')
  }
  return fetchOpenMeteo(geo.latitude, geo.longitude, geo.city || 'Ваш город')
}

export function isNewYearSeason(date = new Date()): boolean {
  const m = date.getMonth()
  const d = date.getDate()
  return (m === 11 && d >= 20) || (m === 0 && d <= 10)
}
