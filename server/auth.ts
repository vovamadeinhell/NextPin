import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

const controls = /[\u0000-\u001f\u007f-\u009f]/u
const userSchema = z.object({ id: z.number().int().positive() })

function reject(): never {
  throw new Error('Unauthorized')
}

// Reject ambiguous input before constructing the newline-delimited check string.
function parseFields(raw: string) {
  if (!raw || raw.length > 16384 || controls.test(raw)) reject()
  const fields = new Map<string, string>()
  for (const pair of raw.split('&')) {
    const at = pair.indexOf('=')
    const key = pair.slice(0, at)
    const value = decodeURIComponent(pair.slice(at + 1).replaceAll('+', ' '))
    if (at < 1 || !/^[a-z][a-z0-9_]{0,63}$/.test(key) || fields.has(key) || controls.test(value)) reject()
    fields.set(key, value)
  }
  return fields
}

export function verifyInitData(
  raw: string,
  token: string,
  now = Math.floor(Date.now() / 1000),
  maxAge = 6 * 3600,
): number {
  try {
    const fields = parseFields(raw)
    const hash = fields.get('hash')
    if (!token || !hash || !/^[a-f0-9]{64}$/.test(hash)) reject()
    fields.delete('hash')
    const checkString = [...fields.keys()]
      .sort()
      .map((key) => `${key}=${fields.get(key)}`)
      .join('\n')
    const key = createHmac('sha256', 'WebAppData').update(token).digest()
    const expected = createHmac('sha256', key).update(checkString).digest()
    if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) reject()

    const issued = fields.get('auth_date')
    if (!issued || !/^[1-9]\d{0,11}$/.test(issued) || +issued > now || now - +issued > maxAge) reject()
    const user: unknown = JSON.parse(fields.get('user') ?? '', (k: string, v: unknown) => {
      if (controls.test(k) || (typeof v === 'string' && controls.test(v))) reject()
      return v
    })
    return userSchema.parse(user).id
  } catch {
    reject()
  }
}
