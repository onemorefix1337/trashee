import { useEffect, useState, type JSX } from 'react'
import QRCode from 'qrcode'
import type { Pairing } from '../store/syncSettings'

const formatCountdown = (ms: number): string => {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** The code (and scannable QR) to pair the phone, with the time it is good for. */
export function PairingCode({
  pairing,
  onExpired
}: {
  pairing: Pairing
  onExpired: () => void
}): JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  const [qrUrl, setQrUrl] = useState<string | null>(null)

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [])

  const left = pairing.expiresAt - now
  useEffect(() => {
    if (left <= 0) onExpired()
  }, [left, onExpired])

  useEffect(() => {
    const payload =
      pairing.qrPayload ||
      (pairing.addresses[0] ? `trashee-sync://${pairing.addresses[0]}?code=${pairing.code}` : pairing.code)
    let cancelled = false
    void QRCode.toDataURL(payload, {
      width: 148,
      margin: 1,
      color: { dark: '#ffffff', light: '#00000000' }
    })
      .then((url) => {
        if (!cancelled) setQrUrl(url)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [pairing.code, pairing.qrPayload, pairing.addresses])

  return (
    <div className="pairing pairing-with-qr">
      {qrUrl && (
        <img src={qrUrl} alt="QR-код сопряжения" className="pairing-qr" width={132} height={132} />
      )}
      <div className="pairing-info">
        <div className="pairing-code" aria-label={`Код ${pairing.code.split('').join(' ')}`}>
          {pairing.code.slice(0, 3)} {pairing.code.slice(3)}
        </div>
        <div className="muted small">
          Отсканируй QR или введи код в trashee на телефоне: «Настройки → Синхронизация». Действует{' '}
          {formatCountdown(left)}.
        </div>
        {pairing.addresses.length > 0 && (
          <div className="muted small">
            Адрес: {pairing.addresses.join(' или ')}
          </div>
        )}
      </div>
    </div>
  )
}
