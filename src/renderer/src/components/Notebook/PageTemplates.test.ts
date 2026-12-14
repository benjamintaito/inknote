import { describe, expect, it } from 'vitest'
import { renderTemplate, renderTemplatePreview } from './PageTemplates'

/** Minimal 2D context that records what was drawn. */
function recorder() {
  const calls: { op: string; args: number[]; fillStyle: string; strokeStyle: string }[] = []
  const ctx = { fillStyle: '', strokeStyle: '', lineWidth: 1 } as Record<string, unknown>
  for (const op of ['clearRect', 'fillRect', 'save', 'restore', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'arc', 'fill']) {
    ctx[op] = (...args: number[]) => {
      calls.push({ op, args, fillStyle: String(ctx.fillStyle), strokeStyle: String(ctx.strokeStyle) })
    }
  }
  const of = (op: string) => calls.filter((c) => c.op === op)
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, of }
}

const W = 2480
const H = 3508

describe('renderTemplate', () => {
  it('blank: white page and nothing else', () => {
    const r = recorder()
    renderTemplate(r.ctx, 'blank', W, H)
    expect(r.of('clearRect')[0].args).toEqual([0, 0, W, H])
    expect(r.of('fillRect')).toEqual([expect.objectContaining({ args: [0, 0, W, H], fillStyle: '#ffffff' })])
    expect(r.of('stroke')).toHaveLength(0)
    expect(r.of('arc')).toHaveLength(0)
  })

  it('pdf: clears but stays transparent so the PDF canvas shows through', () => {
    const r = recorder()
    renderTemplate(r.ctx, 'pdf', W, H)
    expect(r.of('clearRect')).toHaveLength(1)
    expect(r.of('fillRect')).toHaveLength(0)
    expect(r.of('stroke')).toHaveLength(0)
  })

  it('lined: full-width rules every 64 px below the header, plus the margin line', () => {
    const r = recorder()
    renderTemplate(r.ctx, 'lined', W, H)
    const horizontals = r.of('lineTo').filter((c) => c.args[0] === W)
    const ys = horizontals.map((c) => c.args[1])
    expect(ys[0]).toBe(120)
    expect(ys[1] - ys[0]).toBe(64)
    expect(ys).toHaveLength(Math.ceil((H - 120) / 64))
    expect(Math.max(...ys)).toBeLessThan(H)

    const verticals = r.of('lineTo').filter((c) => c.args[1] === H)
    expect(verticals).toHaveLength(1)
    expect(verticals[0].args[0]).toBe(160)
    // the margin line is the only one stroked in the margin colour
    expect(r.of('stroke').filter((c) => c.strokeStyle === '#E8A0A0')).toHaveLength(1)
  })

  it('grid: lines every 60 px in both directions, none on the page edge', () => {
    const r = recorder()
    renderTemplate(r.ctx, 'grid', W, H)
    const vertical = r.of('lineTo').filter((c) => c.args[1] === H).map((c) => c.args[0])
    const horizontal = r.of('lineTo').filter((c) => c.args[0] === W).map((c) => c.args[1])
    expect(vertical).toHaveLength(Math.ceil(W / 60) - 1)
    expect(horizontal).toHaveLength(Math.ceil(H / 60) - 1)
    expect(vertical[0]).toBe(60)
    expect(horizontal.every((y) => y % 60 === 0 && y > 0 && y < H)).toBe(true)
  })

  it('dotted: one dot per grid intersection', () => {
    const r = recorder()
    renderTemplate(r.ctx, 'dotted', W, H)
    const dots = r.of('arc')
    expect(dots).toHaveLength((Math.ceil(W / 60) - 1) * (Math.ceil(H / 60) - 1))
    expect(dots[0].args.slice(0, 3)).toEqual([60, 60, 3])
    expect(r.of('fill')).toHaveLength(dots.length)
  })

  it('balances save/restore so the caller state is not leaked', () => {
    for (const t of ['blank', 'lined', 'grid', 'dotted', 'pdf'] as const) {
      const r = recorder()
      renderTemplate(r.ctx, t, W, H)
      expect(r.of('save').length).toBe(r.of('restore').length)
    }
  })

  it('scales with the page size', () => {
    const r = recorder()
    renderTemplate(r.ctx, 'grid', 600, 300)
    expect(r.of('lineTo').filter((c) => c.args[1] === 300)).toHaveLength(9)
    expect(r.of('lineTo').filter((c) => c.args[0] === 600)).toHaveLength(4)
  })
})

describe('renderTemplatePreview', () => {
  it('keeps the pattern visible on a small canvas (spacing never below 4 px)', () => {
    const r = recorder()
    renderTemplatePreview(r.ctx, 'grid', 80, 113)
    const xs = r.of('lineTo').filter((c) => c.args[1] === 113).map((c) => c.args[0])
    expect(xs.length).toBeGreaterThan(5)
    expect(xs[1] - xs[0]).toBeGreaterThanOrEqual(4)
  })

  it('always paints a white background, also for pdf', () => {
    const r = recorder()
    renderTemplatePreview(r.ctx, 'pdf', 80, 113)
    expect(r.of('fillRect')).toHaveLength(1)
    expect(r.of('stroke')).toHaveLength(0)
  })
})
