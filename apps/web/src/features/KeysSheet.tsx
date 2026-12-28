'use client'
import { useEffect, useState } from 'react'
import { ApiError } from '../data/api'
import { keyStatus, removeKeys, saveKeys, type KeyStatus, type Source } from '../data/portfolio'
import { Button, Field, inputClass, Sheet, showToast } from '../ui/kit'

const NAME: Record<Source, string> = { kite: 'Zerodha Kite', binance: 'Binance' }

/** Connect your own account. What you paste goes to the server once and is not kept on this device. */
export default function KeysSheet({ source, onClose }: { source: Source; onClose: () => void }) {
  const [status, setStatus] = useState<KeyStatus | null>(null)
  const [key, setKey] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const problem = (e: unknown) => setError(e instanceof ApiError ? e.message : 'That did not work.')
  useEffect(() => { void keyStatus().then(setStatus).catch(problem) }, [])
  const mine = status?.[source]

  const run = async (job: () => Promise<unknown>, done: string) => {
    setBusy(true)
    setError('')
    try {
      await job()
      showToast({ text: done })
      onClose()
    } catch (e) {
      problem(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet title={`Connect ${NAME[source]}`} onClose={onClose}>
      {source === 'binance' ? (
        <p className="text-sm text-dim">In Binance, open API Management, create a key and tick only “Enable Reading”. A key that can trade or withdraw is refused.</p>
      ) : (
        <div className="space-y-2 text-sm text-dim">
          <p>At developers.kite.trade, create your own app with your Zerodha ID (the free Personal type). Set its redirect URL to:</p>
          {status && <p className="select-all break-all rounded-xl bg-soft px-3 py-2 text-xs text-ink">{status.callback}</p>}
          {status?.callback.includes('//127.0.0.1') && <p>That address works only on the computer running the server.</p>}
        </div>
      )}
      {mine?.source === 'app' && <p className="text-sm">Connected with your key ending {mine.hint}. Paste a new pair to replace it.</p>}
      {mine?.source === 'server' && <p className="text-sm">Connected with the keys in the server’s .env file. Keys saved here are used instead.</p>}
      {status && !status.can_store ? <p className="text-sm">! The server needs KEYS_SECRET in its settings before it can store keys.</p> : (
        <form className="space-y-3" onSubmit={e => { e.preventDefault(); void run(() => saveKeys(source, key.trim(), secret.trim()), `${NAME[source]} keys saved`) }}>
          <Field label="API key"><input className={inputClass} required autoComplete="off" spellCheck={false} maxLength={128} value={key} onChange={e => setKey(e.target.value)} /></Field>
          <Field label="API secret"><input type="password" className={inputClass} required autoComplete="new-password" maxLength={128} value={secret} onChange={e => setSecret(e.target.value)} /></Field>
          <p className="text-xs text-dim">Stored encrypted on the server. Whoever runs the server could still read them, so use read-only keys.</p>
          {error && <p role="alert" className="text-sm">! {error}</p>}
          <Button type="submit" kind="primary" className="w-full" disabled={busy}>{busy ? 'Checking…' : 'Save keys'}</Button>
        </form>
      )}
      {mine?.source === 'app' && <Button className="w-full" disabled={busy} onClick={() => void run(() => removeKeys(source), `${NAME[source]} disconnected`)}>Remove my keys</Button>}
    </Sheet>
  )
}
