import { useEffect, useRef, useState } from 'react'
import { lectureColour, two } from '../lecture.ts'
import { slideCache } from './slideCache.ts'

const cached = slideCache()
function load(course: string, lecture: number, slide: number): Promise<string | null> {
  return cached(`${course}/${lecture}/${slide}`, async () => {
    let png = null as string | null
    await window.lectern.run({ type: 'slide', course, lecture, slide }, (e) => {
      if (e.type === 'slide') png = e.png
    })
    return png ? `data:image/png;base64,${png}` : null
  })
}

export function SlideThumb({
  course,
  lecture,
  slide,
}: {
  course: string
  lecture: number
  slide: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [src, setSrc] = useState<string | null>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let live = true
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      observer.disconnect()
      void load(course, lecture, slide).then((url) => {
        if (live) setSrc(url)
      })
    })
    observer.observe(el)
    return () => {
      live = false
      observer.disconnect()
    }
  }, [course, lecture, slide])

  const label = `Slide ${slide} of lecture ${two(lecture)}`
  if (src)
    return (
      <div ref={ref} className="panel-thumb">
        <img src={src} alt={label} />
      </div>
    )
  const widths = [44, 30 + ((slide * 7) % 16), 28 + ((slide * 11) % 18)]
  return (
    <div
      ref={ref}
      role="img"
      aria-label={label}
      className="panel-thumb panel-thumb-drawn col"
      style={{ ['--thumb-colour' as string]: lectureColour(lecture) }}
    >
      <i style={{ width: 34 }} />
      {widths.map((w, i) => (
        <i key={i} style={{ width: w }} />
      ))}
      <span className="panel-thumb-number num">{slide}</span>
    </div>
  )
}
