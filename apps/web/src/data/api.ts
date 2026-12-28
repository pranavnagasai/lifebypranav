import { apiBase, getToken } from '../platform'
import { db } from './db'

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}
/** Generous timeout: a sleeping free server takes about a minute to wake. */
export async function api<T>(path: string, body: unknown, timeout = 90_000): Promise<T> {
  const token = await getToken()
  const form = body instanceof FormData
  let res: Response
  try {
    res = await fetch(`${apiBase()}/api${path}`, {
      method: 'POST', signal: AbortSignal.timeout(timeout), credentials: 'same-origin',
      headers: { ...(form ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: form ? body : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'offline', 'Cannot reach the server.')
  }
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    // An ended session closes the app until the passcode is entered again. Unsent changes stay on the device.
    if (res.status === 401 && path !== '/auth/login') await db.meta.put({ key: 'locked', value: true })
    const d = data?.detail
    throw new ApiError(res.status, d?.code ?? 'error', typeof d === 'string' ? d : (d?.message ?? 'The server had a problem.'))
  }
  return data as T
}
