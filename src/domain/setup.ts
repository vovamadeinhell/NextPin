import type { Setup, Station } from '../model.ts'

type Fields = readonly (keyof Setup)[]

// Older custom stations only retained their mechanism and movement.
// New ones also keep the template where two variants have different controls.
export function setupFields(station: Station): Fields {
  const { equipmentType: type, movement } = station
  const template = station.templateId ?? station.id
  if (type === 'cable') return ['pulley', 'handle']
  // The exercise determines whether a bench, seat or roller is present.
  // Custom copies keep their template even when renamed.
  switch (template) {
    case 'db-overhead-standing':
    case 'db-single-row':
    case 't-bar':
    case 'pendulum':
    case 'bridge-floor':
      return []
    case 'bar-decline':
    case 'bar-overhead-seated':
    case 'smith-overhead':
    case 'incline-curl':
    case 'bench-crunch':
      return ['angle']
    case 'preacher-curl':
    case 'machine-dip':
    case 'machine-pullover':
    case 'seated-row':
      return ['seat']
    case 'standing-leg-curl':
      return ['pad']
    case 'leg-press-calf':
      return ['back', 'angle']
  }
  if (type === 'dumbbell' && ['press', 'fly', 'row', 'overhead'].includes(movement)) return ['angle']
  if (type === 'smith' && movement === 'press') return ['angle']
  if (type === 'barbell' && template === 'bar-incline') return ['angle']
  if (type === 'bodyweight_plus' && movement === 'hip-extension') return ['pad']
  if (type !== 'stack' && type !== 'plate_loaded') return []

  switch (movement) {
    case 'press':
    case 'overhead':
      return ['seat', 'back']
    case 'fly':
    case 'rear-fly':
    case 'adduction':
    case 'abduction':
    case 'rotation':
      return ['seat', 'angle']
    case 'pull':
      return type === 'stack' ? ['seat', 'pad', 'handle'] : ['seat', 'pad']
    case 'row':
      return type === 'stack' ? ['handle'] : ['seat', 'angle']
    case 'lateral':
    case 'curl':
    case 'pushdown':
    case 'flexion':
      return ['seat', 'pad']
    case 'leg-press':
      if (template === 'hack') return []
      return type === 'stack' ? ['seat', 'back'] : ['back', 'angle']
    case 'knee-extension':
    case 'knee-flexion':
      return template === 'lying-curl' ? ['pad'] : ['seat', 'back', 'pad']
    case 'plantar-flexion':
      return ['pad']
    case 'hip-extension':
      return type === 'stack' ? ['pad'] : []
    default:
      return []
  }
}
