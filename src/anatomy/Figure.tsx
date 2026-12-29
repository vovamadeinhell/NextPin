import { useId } from 'react'
import { muscleNames } from '../domain/catalog.ts'
import type { Muscle } from '../model.ts'
import { geometry, preferredSide, type Region, type Side } from './geometry.ts'

type FigureProps = {
  primary: Muscle
  secondary?: Muscle[]
  side?: Side
  color?: (muscle: Muscle) => string
  onSelect?: (muscle: Muscle) => void
  crop?: 'upper'
}

const silhouette =
  'M0 6Q30 3 26 39Q32 35 29 50L24 54L20 65L23 76L65 101C89 100 101 115 100 154Q110 174 122 219Q141 259 150 304L132 311L105 255L95 222L78 197L73 156L50 214L51 245L64 291L67 338Q80 379 62 442L61 467Q79 514 68 549L60 616L39 617L27 551Q15 525 25 479L22 447Q15 427 16 399L2 346L0 317Z'
const detail = {
  front:
    'M3 108Q26 104 40 103M6 131Q47 142 68 135M14 146Q46 148 62 141M81 156Q83 177 99 208M46 315Q61 354 43 411M22 408L27 431M55 493Q63 533 54 575M125 243L138 283',
  back: 'M30 100L5 127M43 107L9 141M62 162L21 205M64 170L23 216M62 285Q47 287 19 315M61 300Q49 299 20 332M57 351L61 410M29 484L35 542M55 492L60 536M125 243L138 283',
}
const neutral = { structure: '#55596f', tendon: '#35394e' }

function isMuscle(region: Region): region is Muscle {
  return region !== 'structure' && region !== 'tendon'
}

/** The SVG complements the keyboard-operable group selector. */
export function Figure({ primary, secondary = [], side = preferredSide[primary], color, onSelect, crop }: FigureProps) {
  const id = useId()
  const pigment = (region: Region) => {
    if (!isMuscle(region)) return neutral[region]
    if (color) return color(region)
    if (region === primary) return '#af8aff'
    return secondary.includes(region) ? '#8067d1' : '#666b84'
  }

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={crop === 'upper' ? '-126 70 252 180' : '-186 0 372 676'}
      aria-hidden={onSelect ? undefined : true}
      role={onSelect ? 'img' : undefined}
      aria-label={
        onSelect
          ? `Вид ${side === 'front' ? 'спереди' : 'сзади'}. Выбрано «${muscleNames[primary]}». Все группы доступны в списке.`
          : undefined
      }
      className="np-figure"
      focusable="false"
    >
      <defs>
        <radialGradient id={id + 'depth'} cx=".42" cy=".3" r=".76">
          <stop stopColor="white" stopOpacity=".19" />
          <stop offset=".42" stopColor="#fff" stopOpacity="0" />
          <stop offset=".78" stopColor="#08081e" stopOpacity=".29" />
          <stop offset="1" stopColor="#08081e" stopOpacity=".67" />
        </radialGradient>
        <linearGradient id={id + 'edge'} x1=".75" x2=".88" y1="0" y2=".95">
          <stop stopColor="white" stopOpacity=".6" />
          <stop offset=".42" stopColor="white" stopOpacity=".08" />
          <stop offset="1" stopColor="#030617" stopOpacity=".5" />
        </linearGradient>
      </defs>
      {[1, -1].map((direction) => (
        <g key={direction} transform={`scale(${direction} 1)`} strokeLinejoin="round">
          <path d={silhouette} fill="#191927" stroke="#c2c8f8" strokeOpacity=".4" strokeWidth="2" />
          {geometry[side].map(([region, path], i) => {
            const selected = region === primary
            const interactive = onSelect && isMuscle(region)
            return (
              <g
                key={i}
                data-muscle={interactive ? region : undefined}
                data-selected={interactive && selected ? '' : undefined}
                onClick={onSelect && isMuscle(region) ? () => onSelect(region) : undefined}
              >
                {interactive && <title>{muscleNames[region]}</title>}
                <path d={path} fill={pigment(region)} stroke="#0f1020" strokeWidth="2.1" />
                <path
                  d={path}
                  fill={`url(#${id}depth)`}
                  pointerEvents="none"
                  stroke={selected && color ? '#fff' : `url(#${id}edge)`}
                  vectorEffect={selected && color ? 'non-scaling-stroke' : undefined}
                  strokeWidth={selected && color ? 1.6 : 0.95}
                />
              </g>
            )
          })}
          <path d={detail[side]} fill="none" stroke="#f3f4ff" opacity=".14" strokeWidth="1.1" pointerEvents="none" />
        </g>
      ))}
      <path d="M0 5C24 5 30 20 26 42L21 62L8 76Q0 80 -8 76L-21 62L-26 42Q-31 5 0 5" fill="#525872" />
      <path
        d="M0 5C24 5 30 20 26 42L21 62L8 76Q0 80 -8 76L-21 62L-26 42Q-31 5 0 5"
        fill={`url(#${id}depth)`}
        stroke={`url(#${id}edge)`}
      />
      {side === 'front' && (
        <path d="M-25 36L-9 64L-19 59L-7 75L-22 62ZM25 36L9 64L19 59L7 75L22 62Z" fill="#1a1f38" opacity=".42" />
      )}
    </svg>
  )
}
