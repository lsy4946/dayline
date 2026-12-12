import { afterEach, expect, it, vi } from 'vitest'
import { reorderPositioned } from '../domain/tasks'
import type { DaylineStore } from '../types'
import { createBuiltInTaskTags, DEFAULT_APP_SETTINGS, saveStore } from './storage'

afterEach(() => vi.unstubAllGlobals())

it('writes only changed tag positions without replaying unrelated note ordering', () => {
  const now = new Date('2026-12-12T09:00:00Z')
  const stamp = now.toISOString()
  const tags = createBuiltInTaskTags(stamp)
  const initial: DaylineStore = {
    version: 1, revision: 1, migrationWarning: null,
    tasks: [], taskTemplates: [], taskTags: tags, settings: DEFAULT_APP_SETTINGS,
    dailyNotes: [{
      id: 'note', noteDate: '2026-12-12', content: '할 일', completed: false, completedAt: null,
      pinned: true, pinnedStartDate: '2026-12-12', pinnedEndDate: null, position: 0,
      viewPositions: { '2026-12-13': 2 }, createdAt: stamp, updatedAt: stamp,
    }],
  }
  const apply = vi.fn(() => initial)
  vi.stubGlobal('window', { dayline: { applyStoreMutations: apply } })
  const order = [tags[1], tags[0], ...tags.slice(2)].map((tag) => tag.id)
  saveStore(initial, { ...initial, taskTags: reorderPositioned(tags, order, now) })
  expect(apply).toHaveBeenCalledWith([
    { type: 'tag:patch', id: tags[1].id, changes: { position: 0 } },
    { type: 'tag:patch', id: tags[0].id, changes: { position: 1 } },
  ])
  saveStore(initial, { ...initial, dailyNotes: [{ ...initial.dailyNotes[0], viewPositions: {} }] })
  expect(apply).toHaveBeenLastCalledWith([{ type: 'daily-note:patch', id: 'note', changes: { viewPositions: {} } }])
})
