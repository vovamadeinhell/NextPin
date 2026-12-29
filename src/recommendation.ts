import { trainingAdvice } from './domain/trainingTrend.ts'
import { bodyKg } from './state.ts'
import type { Diary, Session, Station } from './model.ts'

export function recommendation(d: Diary, session: Session | undefined, s: Station) {
  return trainingAdvice(d, session, s, bodyKg(d))
}
