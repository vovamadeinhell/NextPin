// Normalize exercise names only. Signs on weights and decimal separators
// belong to the set parser and must never be discarded here.
export function stationKey(value: string) {
  return value
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/(\p{L})\s*[-‐‑‒–—]\s*(?=\p{L})/gu, '$1 ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^(приседани|подтягивани|отжимани)е(?= |$)/u, '$1я')
    .replace(/ без (?:веса|отягощения)$/u, ' со своим весом')
    .replace(/(^| )(?:t|тэ|те|ти|т) *гриф/gu, '$1т гриф')
    .replace(/(^| )(?:еz|eз|ез|эз|изи|и зет|и зи)(?= штанг| гриф|$)/gu, '$1ez')
}

// These two short names used to mean a counterweight. Preserve old logs
// and positive unsigned load × reps. Reps alone, 0 or +kg mean free exercises.
export function preferredBodyweightStation(name: string, counterweight: boolean): string | undefined {
  const key = stationKey(name)
  if (key === 'подтягивания') return counterweight ? 'assisted' : 'pull-up'
  if (key === 'брусья') return counterweight ? 'dips' : 'parallel-dips'
}

export function preferredRepStation(name: string) {
  const key = stationKey(name)
  if (key === 'приседания' || key === 'присед') return 'air-squat'
  return preferredBodyweightStation(key, false)
}
