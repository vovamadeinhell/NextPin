// iOS can only unlock audio during a user gesture. Reuse the same context
// for the workout and keep the visual cue when sound is unavailable.
let context: AudioContext | undefined
export function enableRestSound() {
  if (!window.AudioContext) return
  try {
    context ??= new AudioContext()
    if (context.state === 'suspended') void context.resume().catch(() => {})
  } catch {
    /* Audio output is optional in embedded webviews. */
  }
}
export function signalRest() {
  if (!context || context.state !== 'running' || document.hidden) return
  const start = context.currentTime
  const tone = context.createOscillator()
  const volume = context.createGain()
  tone.frequency.value = 830
  volume.gain.setValueAtTime(0, start)
  volume.gain.linearRampToValueAtTime(0.09, start + 0.01)
  volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.32)
  tone.connect(volume).connect(context.destination)
  tone.start(start)
  tone.stop(start + 0.33)
}
