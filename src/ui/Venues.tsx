import { useState } from 'react'
import { Camera, MapPin, Star, Pencil, Plus } from 'lucide-react'
import { uid } from '@/client'
import { active, allGyms, currentGym } from '@/state'
import type { Diary, Station } from '@/model'
import { Picker } from './Dropdown'
import { change, report } from './common'

export function Venues({ diary, only, toggle }: { diary: Diary; only: boolean; toggle: () => void }) {
  const gym = currentGym(diary)
  const [form, setForm] = useState<'rename' | 'create'>()
  const [name, setName] = useState('')
  const locked = !!active(diary)
  function edit(next: 'rename' | 'create') {
    setName(next === 'rename' ? gym.name : '')
    setForm(next)
  }
  return (
    <div className="venue">
      <div className="venue-tools">
        <MapPin size={18} aria-hidden />
        {!locked && diary.otherGyms?.length ? (
          <Picker
            label="Текущий зал"
            value={gym.id}
            options={allGyms(diary).map((g) => ({ value: g.id, label: g.name }))}
            onChange={(gymId) => {
              if (gymId !== gym.id) change({ type: 'switchGym', gymId })
            }}
          />
        ) : (
          <strong>{gym.name}</strong>
        )}
        <button aria-label="Переименовать зал" onClick={() => edit('rename')}>
          <Pencil size={17} />
        </button>
        {!locked && (diary.otherGyms?.length ?? 0) < 9 && (
          <button aria-label="Добавить зал" onClick={() => edit('create')}>
            <Plus size={20} />
          </button>
        )}
        <button aria-label="Избранные упражнения" aria-pressed={only} onClick={toggle}>
          <Star size={19} fill={only ? 'currentColor' : 'none'} />
        </button>
      </div>
      {locked && !!diary.otherGyms?.length && <small>Сменить зал можно после окончания тренировки.</small>}
      {form && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim())
              change(
                form === 'rename'
                  ? { type: 'renameGym', name: name.trim() }
                  : { type: 'createGym', gym: { id: uid(), name: name.trim() } },
                () => setForm(undefined),
              )
          }}
        >
          <label className="field">
            Название зала
            <input required maxLength={40} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {form === 'create' && (
            <small>
              Откроется новый зал со стандартным оборудованием. У каждого зала свои веса, посадка, избранное и фото.
              Дневник и программы общие.
            </small>
          )}
          <div className="row between">
            <button type="button" className="text-btn" onClick={() => setForm(undefined)}>
              Отмена
            </button>
            <button type="submit" className="text-btn" disabled={!name.trim()}>
              {form === 'create' ? 'Создать зал' : 'Сохранить название'}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

// Decode, resize and re-encode locally. Never store the source image or its camera metadata.
async function thumbnail(file: File) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) || file.size > 20 * 1024 * 1024)
    throw new Error('Выберите фотографию до 20 МБ.')
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Не удалось открыть фото.')
    for (const side of [480, 360, 240, 160]) {
      const factor = Math.min(1, side / Math.max(image.naturalWidth, image.naturalHeight))
      canvas.width = Math.max(1, Math.round(image.naturalWidth * factor))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * factor))
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      const data = canvas.toDataURL('image/jpeg', 0.74)
      if (data.length <= 50000) return data
    }
    throw new Error('Не удалось уменьшить фото.')
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function StationPhoto({ station, diary }: { station: Station; diary: Diary }) {
  const [pending, setPending] = useState(false)
  const stationId = station.id
  const photo = diary.photos?.[stationId]
  const gymId = currentGym(diary).id
  async function load(file: File) {
    setPending(true)
    try {
      const value = await thumbnail(file)
      change({ type: 'photo', value, stationId, gymId })
    } catch (e) {
      report(e instanceof DOMException ? new Error('Не удалось открыть фото. Попробуйте JPEG.') : e)
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="station-photo">
      {photo && <img src={photo} alt={station.name} />}
      <label className="row text-btn">
        <Camera size={17} />
        {pending ? 'Обработка…' : photo ? 'Заменить фото' : 'Добавить фото'}
        <input
          type="file"
          disabled={pending}
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          aria-label={'Фото · ' + station.name}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void load(file)
          }}
        />
      </label>
      {photo && (
        <button className="text-btn danger" onClick={() => change({ type: 'photo', value: null, stationId, gymId })}>
          Убрать фото
        </button>
      )}
      <small>Миниатюра сохранится в дневнике и его копиях. Выберите снимок без людей.</small>
    </div>
  )
}
