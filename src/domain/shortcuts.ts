export const PANEL_KEYS = { templates: 'R', filters: 'F', tags: 'T', appearance: 'G' } as const

const DAY_STEPS = new Map([
  ['W', -7], ['ArrowUp', -7], ['A', -1], ['ArrowLeft', -1],
  ['S', 7], ['ArrowDown', 7], ['D', 1], ['ArrowRight', 1],
])

type Shortcut =
  | { type: 'move'; days: number; extend: boolean }
  | { type: 'navigate'; months: number }
  | { type: 'panel'; panel: keyof typeof PANEL_KEYS }
  | { type: 'menu' | 'create' | 'note' | 'list' }

type ShortcutEvent = Pick<KeyboardEvent,
  'code' | 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey' | 'isComposing' | 'defaultPrevented' | 'repeat'>

export function calendarShortcut(event: ShortcutEvent): Shortcut | null {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return null
  // Physical letter keys also work when the Korean keyboard layout is active.
  const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3)
    : event.key.length === 1 ? event.key.toUpperCase() : event.key
  const days = DAY_STEPS.get(key)
  if (days !== undefined) return { type: 'move', days, extend: event.shiftKey }
  if (event.repeat) return null
  if (key === 'Q' || key === 'E') {
    return { type: 'navigate', months: (key === 'Q' ? -1 : 1) * (event.shiftKey ? 12 : 1) }
  }
  if (event.shiftKey) return null
  for (const panel of Object.keys(PANEL_KEYS) as Array<keyof typeof PANEL_KEYS>) {
    if (key === PANEL_KEYS[panel]) return { type: 'panel', panel }
  }
  switch (key) {
    case 'M': return { type: 'menu' }
    case 'C': return { type: 'create' }
    case 'N': return { type: 'note' }
    case 'V': return { type: 'list' }
    default: return null
  }
}
