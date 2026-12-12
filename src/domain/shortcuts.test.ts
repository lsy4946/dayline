import { describe, expect, it } from 'vitest'
import { calendarShortcut } from './shortcuts'

function press(key: string, modifiers: Partial<KeyboardEvent> = {}) {
  return calendarShortcut({
    key, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    isComposing: false, defaultPrevented: false, repeat: false, ...modifiers,
  })
}

describe('calendar shortcuts', () => {
  it.each([
    ['w', 'ArrowUp', -7], ['a', 'ArrowLeft', -1],
    ['s', 'ArrowDown', 7], ['d', 'ArrowRight', 1],
  ] as const)('maps %s and %s to the same step and supports repeated range selection', (letter, arrow, days) => {
    for (const key of [letter, arrow]) {
      expect(press(key)).toEqual({ type: 'move', days, extend: false })
      expect(press(key, { shiftKey: true, repeat: true })).toEqual({ type: 'move', days, extend: true })
    }
  })

  it('uses physical letters in Korean input mode outside editors', () => {
    expect(press('ㅈ', { code: 'KeyW' })).toEqual({ type: 'move', days: -7, extend: false })
    expect(press('ㅊ', { code: 'KeyC' })).toEqual({ type: 'create' })
  })

  it('distinguishes month and year navigation', () => {
    expect(press('q')).toEqual({ type: 'navigate', months: -1 })
    expect(press('e')).toEqual({ type: 'navigate', months: 1 })
    expect(press('Q', { shiftKey: true })).toEqual({ type: 'navigate', months: -12 })
    expect(press('E', { shiftKey: true })).toEqual({ type: 'navigate', months: 12 })
  })

  it('leaves composing, modified and previously handled keys alone', () => {
    for (const flag of ['ctrlKey', 'altKey', 'metaKey', 'defaultPrevented', 'isComposing']) {
      expect(press('ArrowLeft', { [flag]: true })).toBeNull()
      expect(press('c', { [flag]: true })).toBeNull()
    }
    expect(press('Shift')).toBeNull()
    expect(press('m', { repeat: true })).toBeNull()
    expect(press('N', { shiftKey: true })).toBeNull()
  })
})
