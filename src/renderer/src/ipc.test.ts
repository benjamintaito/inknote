import { describe, expect, it } from 'vitest'
import { cleanIpcMessage, errorMessage } from './ipc'

describe('cleanIpcMessage', () => {
  it('strips the prefix Electron adds to errors thrown by a handler', () => {
    expect(cleanIpcMessage("Error invoking remote method 'page:load': Error: El archivo está dañado"))
      .toBe('El archivo está dañado')
    expect(cleanIpcMessage("Error invoking remote method 'page:save-strokes': ValidationError: Invalid IPC argument: strokes"))
      .toBe('Invalid IPC argument: strokes')
  })

  it('leaves ordinary messages alone', () => {
    expect(cleanIpcMessage('No se pudo guardar')).toBe('No se pudo guardar')
    expect(cleanIpcMessage('Error de disco: lleno')).toBe('Error de disco: lleno')
  })
})

describe('errorMessage', () => {
  it('accepts anything that can be thrown', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom')
    expect(errorMessage('plain string')).toBe('plain string')
    expect(errorMessage(42)).toBe('42')
  })
})
