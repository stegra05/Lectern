import { describe, expect, it } from 'vitest'
import { bandPath, fan, fitTrack, labelWidth, layoutTrack } from './track.ts'

describe('layoutTrack & bandPath', () => {
  it('draws alternating rows and short/long courses accurately', () => {
    const t11 = layoutTrack(11)
    expect(t11.perRow).toBe(4)
    expect(t11.stops.map((s) => [s.x, s.y])).toEqual([
      [160, 190],
      [420, 190],
      [680, 190],
      [940, 190],
      [940, 350],
      [680, 350],
      [420, 350],
      [160, 350],
      [160, 510],
      [420, 510],
      [680, 510],
    ])
    expect([t11.stops[0]!.dir, t11.stops[4]!.dir, t11.stops[8]!.dir]).toEqual([1, -1, 1])
    expect(t11.flag).toMatchObject({ x: 940, y: 510, row: 2, dir: 1 })
    expect(t11.band).toBe('M160,190 H940 A80 80 0 0 1 940,350 H160 A80 80 0 0 0 160,510 H940')
    expect(bandPath(t11, (p) => ({ x: p.x / 2, y: p.y / 2 }), 0.5)).toBe(
      'M80,95 H470 A40 40 0 0 1 470,175 H80 A40 40 0 0 0 80,255 H470',
    )

    expect(layoutTrack(5).band).toBe('M160,190 H940 A80 80 0 0 1 940,350 H680')
    expect(layoutTrack(2).band).toBe('M160,190 H680')
    expect(layoutTrack(16).perRow).toBe(4)
    const t17 = layoutTrack(17)
    expect(t17).toMatchObject({ perRow: 5, step: 195 })
    expect(t17.stops[5]).toMatchObject({ x: 940, y: 350, dir: -1 })
    expect(t17.flag).toMatchObject({ x: 550, y: 670, row: 3 })
    expect(t17.band.match(/A/g)).toHaveLength(3)
  })
})

describe('fitTrack, fan & labels', () => {
  const window = { left: 0, top: 38, right: 1100, bottom: 652 }
  const panel = { ...window, right: 1100 - 356 }

  it('fits reference, panel-open, extreme counts, and respects maxK', () => {
    const f11 = fitTrack(layoutTrack(11), window, 1)
    expect(f11.k).toBe(1)
    expect(f11.centre.x + f11.k * (160 - f11.origin.x)).toBe(160)
    expect(f11.centre.y + f11.k * (190 - f11.origin.y)).toBe(190)

    const fPanel = fitTrack(layoutTrack(11), panel, 1)
    expect(fPanel.k).toBeCloseTo(0.7, 2)
    expect(fPanel.centre.x).toBe(372)
    expect(fPanel.centre.x + fPanel.k * (160 - fPanel.origin.x)).toBeCloseTo(100, 0)

    for (const n of [1, 30]) {
      const f = fitTrack(layoutTrack(n), window, 1)
      expect(f.k).toBeGreaterThanOrEqual(0.2)
      expect(Number.isFinite(f.k)).toBe(true)
    }
    expect(fitTrack(layoutTrack(3), window, 1).k).toBe(1)
  })

  it('computes fan dot geometry and keeps stop labels non-overlapping', () => {
    const dots3 = fan([10, 20, 10])
    expect(dots3[1]!.dot).toEqual({ x: 0, y: -37 })
    expect(dots3[0]!.dot.x).toBeCloseTo(-18.5, 1)
    expect(dots3[0]!.from.y).toBeCloseTo(-20.8, 1)
    expect(dots3[1]!.r).toBeGreaterThan(dots3[0]!.r)
    const dots4 = fan([5, 5, 5, 5])
    expect((Math.atan2(dots4[3]!.dot.x, -dots4[3]!.dot.y) * 180) / Math.PI).toBeCloseTo(39, 0)
    expect(fan([])).toEqual([])

    for (const lectures of [3, 11, 16, 17, 24]) {
      const track = layoutTrack(lectures)
      const fit = fitTrack(track, panel, 1)
      const w = labelWidth(fit.k, track.step)
      for (const p of [...track.stops, track.flag]) {
        const x = fit.centre.x + fit.k * (p.x - fit.origin.x)
        expect(x - w / 2).toBeGreaterThanOrEqual(0)
        expect(x + w / 2).toBeLessThanOrEqual(panel.right)
      }
    }
    for (const k of [0.5, 0.7, 1, 1.3]) {
      expect(labelWidth(k, 260)).toBeLessThan(k * 260)
      expect(labelWidth(k, 195)).toBeLessThan(k * 195)
    }
    expect(fitTrack(layoutTrack(11), panel, 1).k * 160).toBeGreaterThanOrEqual(59 + 46)
  })
})
