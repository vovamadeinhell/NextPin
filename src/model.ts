import { z } from 'zod'

export const id = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,80}$/)
  .refine((v) => !(v in Object.prototype))
const title = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\x00-\x1F\x7F]+$/)
export const time = z.number().int().min(1).max(8640000000000000)
const kg = z.number().min(0).max(1500)
const body = z.number().min(20).max(450)
const position = z.number().int().min(1).max(20)
export const muscleSchema = z.enum([
  'chest',
  'lats',
  'upperBack',
  'frontDelt',
  'sideDelt',
  'rearDelt',
  'biceps',
  'triceps',
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'core',
  'adductors',
])
export const typeSchema = z.enum([
  'stack',
  'plate_loaded',
  'barbell',
  'smith',
  'dumbbell',
  'cable',
  'bodyweight_assisted',
  'bodyweight_plus',
])
export const effortSchema = z.enum(['easy', 'work', 'failure', 'pain'])
export const aiModelSchema = z.enum(['auto', 'gigachat', 'qwen'])
export type AiModel = z.infer<typeof aiModelSchema>
export const coachSchema = z.strictObject({
  goal: z.enum(['strength', 'growth', 'fitness']),
  days: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  minutes: z.union([z.literal(30), z.literal(45), z.literal(60), z.literal(90)]),
  focus: muscleSchema.optional(),
  avoid: z.array(id).max(500),
})
export type CoachProfile = z.infer<typeof coachSchema>
export const monthKey = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)
const mark = kg.positive().refine((n) => Math.round(n * 100) / 100 === n)
export const matrixKind = z.enum(['matrix240', 'matrix200', 'matrix265', 'matrix400'])
export const stackProfileSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: matrixKind }),
  z
    .strictObject({
      kind: z.literal('metric'),
      startKg: mark,
      stepKg: mark.min(0.1),
      maxKg: mark,
      microKg: mark.optional(),
    })
    .refine(({ startKg, stepKg, maxKg, microKg }) => {
      const distance = Math.round((maxKg - startKg) * 100)
      const step = Math.round(stepKg * 100)
      return distance > 0 && distance % step === 0 && distance / step <= 500 && (!microKg || microKg < stepKg)
    }),
  z.strictObject({
    kind: z.literal('labels'),
    labels: z
      .array(mark)
      .min(2)
      .max(100)
      .refine((marks) => marks.every((v, i) => !i || v > marks[i - 1])),
  }),
])
export type StackProfile = z.infer<typeof stackProfileSchema>
export const setupSchema = z.object({
  seat: position.optional(),
  back: position.optional(),
  pad: position.optional(),
  angle: position.optional(),
  pulley: position.optional(),
  handle: title.optional(),
})
export const stationSchema = z.object({
  id,
  templateId: id.optional(),
  name: title,
  equipmentType: typeSchema,
  primary: muscleSchema,
  secondary: z.array(muscleSchema).max(6),
  movement: id,
  aliases: z.array(title).max(10),
  baseWeightKg: kg.optional(),
  stepKg: kg.positive().optional(),
  maxKg: kg.positive().optional(),
  microKg: kg.positive().optional(),
  paired: z.boolean().optional(),
  plates: z.array(kg.positive()).min(1).max(20).optional(),
  defaultKg: kg,
  rest: z.number().int().min(30).max(600),
})
export const setSchema = z.object({
  id,
  stationId: id,
  kg,
  reps: z.number().int().min(1).max(100),
  effort: effortSchema,
  warmup: z.boolean().optional(),
  manualWeight: z.boolean().optional(),
  stackProfile: stackProfileSchema.optional(),
  at: time,
  bodyKg: body.or(z.literal(0)),
})
export const goalSchema = z
  .object({
    sets: z.number().int().min(1).max(20),
    minReps: z.number().int().min(1).max(100),
    maxReps: z.number().int().min(1).max(100),
    rest: z.number().int().min(30).max(600),
  })
  .refine((goal) => goal.minReps <= goal.maxReps)
export const programSchema = z
  .object({
    id,
    name: title,
    exercises: z
      .array(goalSchema.safeExtend({ stationId: id }))
      .min(1)
      .max(120),
  })
  .refine(
    ({ exercises }) =>
      new Set(exercises.map((x) => x.stationId)).size === exercises.length &&
      exercises.reduce((count, x) => count + x.sets, 0) <= 1000,
  )
export const sessionSchema = z.object({
  id,
  gymId: id.optional(),
  deload: z.boolean().optional(),
  name: title,
  startedAt: time,
  endedAt: time.optional(),
  stationIds: z.array(id).max(120),
  goals: z.record(id, goalSchema).optional(),
  sets: z.array(setSchema).max(1000),
  restUntil: time.or(z.literal(0)).optional(),
})
export const measurementSchema = z.object({
  at: time,
  bodyKg: body,
  muscleKg: kg.positive().optional(),
  fatPct: z.number().min(0).max(100).optional(),
})
export const gymSchema = z.object({ id, name: title.max(40) })
export const photoSchema = z
  .string()
  .max(50000)
  .regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/)
const gymSettings = z.object({
  setups: z.record(id, setupSchema),
  stackProfiles: z.record(id, stackProfileSchema).optional(),
  hidden: z.array(id).max(500),
  favorites: z.array(id).max(500).optional(),
  photos: z.record(id, photoSchema).optional(),
})
export const diarySchema = gymSettings.extend({
  sessions: z.array(sessionSchema).max(20000),
  programs: z.array(programSchema).max(100).optional(),
  measurements: z.array(measurementSchema).max(10000),
  gym: gymSchema.optional(),
  otherGyms: z.array(gymSchema.extend(gymSettings.shape)).max(9).optional(),
  custom: z.array(stationSchema).max(200),
  coach: coachSchema.optional(),
  deloadUntil: time.optional(),
  monthGoals: z.record(monthKey, z.number().int().min(1).max(100)).optional(),
  weeklyReport: z.boolean().optional(),
  aiConsent: z.boolean(),
  aiModel: aiModelSchema.optional(),
  restNotifications: z.boolean().optional(),
})
export type Station = z.infer<typeof stationSchema> & { stackProfile?: StackProfile }
export type Muscle = z.infer<typeof muscleSchema>
export type EquipmentType = z.infer<typeof typeSchema>
export type Effort = z.infer<typeof effortSchema>
export type Setup = z.infer<typeof setupSchema>
export type WorkoutSet = z.infer<typeof setSchema>
export type Goal = z.infer<typeof goalSchema>
export type Program = z.infer<typeof programSchema>
export type Session = z.infer<typeof sessionSchema>
export type Measurement = z.infer<typeof measurementSchema>
export type Diary = z.infer<typeof diarySchema>
export type Snapshot = { revision: number; diary: Diary }
