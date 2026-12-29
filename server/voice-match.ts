import type { Station } from '../src/model.ts'
import { withModel, type Completion } from './local-model.ts'

// Character pairs keep short Russian word endings and transcription errors
// from discarding the right exercise. Only names enter model inference.
const letters = (s: string) =>
  s
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[^а-яa-z]/gu, '')
function pairs(text: string) {
  const word = letters(text)
  return new Set(Array.from({ length: word.length - 1 }, (_, i) => word.slice(i, i + 2)))
}
function similarity(a: Set<string>, b: Set<string>) {
  let shared = 0
  for (const item of a) if (b.has(item)) shared++
  return shared ? (2 * shared) / (a.size + b.size) : 0
}
export function candidates(name: string, equipment: Station[]) {
  const query = pairs(name)
  if (query.size < 2 || name.length > 90) return []
  const results = equipment
    .map((station) => {
      const labels = [station.name, ...station.aliases]
      const score = Math.max(...labels.map((label) => similarity(query, pairs(label))))
      return { station, score }
    })
    .filter((item) => item.score >= 0.34)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
  // When one alias is much closer than all others, avoid suggesting a
  // different movement solely because it shares a word such as "тяга".
  return results.filter((item) => item.score >= results[0].score - 0.24)
}

export async function matchName(name: string, choices: string[], complete: Completion) {
  const keys = 'ABCD'.slice(0, choices.length)
  const safe = (s: string) =>
    s
      .replace(/[^а-яёa-z -]/giu, ' ')
      .trim()
      .slice(0, 90)
  const prompt = [
    '<|im_start|>system',
    'Исправь опечатку в названии упражнения. Ответь буквой наиболее похожего варианта.<|im_end|>',
    '<|im_start|>user',
    'Название: ' + safe(name),
    ...choices.map((s, i) => keys[i] + '. ' + safe(s)),
    'X. Нет совпадения<|im_end|>',
    '<|im_start|>assistant',
    '<think>',
    '',
    '</think>',
    '',
    'Ответ:',
  ].join('\n')
  const choice = await withModel('qwen', () => complete(prompt, 'root ::= [' + keys + 'X]'))
  return choice.length === 1 ? keys.indexOf(choice) : -1
}
