import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyInitData } from '../server/auth.ts'

const token = '123:unit'
const now = 1_800_000_000

function signedData(user: unknown = { id: 789 }, issued = now, more: Record<string, string> = {}) {
  const query = new URLSearchParams({
    user: JSON.stringify(user),
    auth_date: String(issued),
    query_id: 'q a+b=&',
    signature: 'sig',
    ...more,
  })
  const secret = createHmac('sha256', 'WebAppData').update(token).digest()
  const hash = createHmac('sha256', secret)
    .update(
      Array.from(query, ([k, v]) => k + '=' + v)
        .sort()
        .join('\n'),
    )
    .digest('hex')
  return 'hash=' + hash + '&' + query.toString()
}

describe('verifyInitData', () => {
  it('validates Telegram fields independently of order and decodes URL-encoded text', () => {
    expect(verifyInitData(signedData({ id: 2 ** 45, first_name: 'Анна' }), token, now)).toBe(2 ** 45)
  })
  it('rejects tampering, expired, duplicate, malformed, unsafe and ambiguous values with the same error', () => {
    for (const value of [
      signedData().replace('789', '321'),
      signedData() + '&user=%7B%22id%22%3A2%7D',
      signedData() + '&hash=xx',
      signedData().replace(/^hash=[a-f0-9]+/, 'hash=0'),
      signedData(undefined, now + 1),
      signedData(undefined, now - 21601),
      signedData({ id: 1.5 }),
      signedData({ id: '1' }),
      signedData({ id: -1 }),
      signedData({ id: 2 ** 54 }),
      signedData({ id: 1, name: 'a\nb' }),
      signedData(undefined, now, { query_id: 'a\nb' }),
      signedData() + '&test=%ff',
    ])
      expect(() => verifyInitData(value, token, now)).toThrow(/^Unauthorized$/)
    expect(() => verifyInitData(signedData(), 'other', now)).toThrow(/^Unauthorized$/)
  })
})
