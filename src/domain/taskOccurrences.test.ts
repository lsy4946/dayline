import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaylineStore, Task, TaskScheduleType } from '../types'
import { applyOccurrencePatch, normalizeOccurrenceStates, taskForOccurrence, taskOccurrenceDueDate, tasksInRange } from './taskOccurrences'
import { advanceTaskState, copyTaskToDate, deletedTasks, restoreTask, setTaskCompleted, toggleSubTask } from './tasks'
import { layoutCalendarTaskSegments } from './calendarLayout'
import { createBuiltInTaskTags, DEFAULT_APP_SETTINGS, saveStore } from '../lib/storage'

const now = new Date('2026-09-09T03:00:00.000Z')
const timestamp = now.toISOString()
const task = (scheduleType: TaskScheduleType = 'monthly-date'): Task => ({
  id: 'series', title: '고정 일정', note: '', startDate: '2026-08-01', dueDate: '2026-08-01',
  dueTime: null, color: 'coral', tagId: null, scheduleType, position: 0, completed: false,
  completedAt: null, deletedAt: null, previousCompleted: null, createdAt: timestamp, updatedAt: timestamp,
  subTasks: ['a', 'b'].map((id) => ({ id, title: id, completed: false, completedAt: null, createdAt: timestamp, updatedAt: timestamp })),
})
const cases: [TaskScheduleType, string, string][] = [
  ['monthly-date', '2026-08-01', '2026-09-01'],
  ['monthly-weekday', '2026-08-01', '2026-09-05'],
  ['monthly-first', '2026-08-01', '2026-09-01'],
  ['monthly-last', '2026-08-31', '2026-09-30'],
]

afterEach(() => vi.unstubAllGlobals())

describe('independent recurring occurrence state', () => {
  it('uses actual occurrence deadlines for monthly lists, including cross-month ranges', () => {
    const source = { ...task(), startDate: '2026-08-30', dueDate: '2026-09-02' }
    const occurrences = tasksInRange([source], '2026-09-01', '2026-09-30')
    expect(occurrences.map((item) => [item.occurrenceStart, taskOccurrenceDueDate(item)]))
      .toEqual([['2026-08-30', '2026-09-02'], ['2026-09-30', '2026-10-03']])
    expect(taskOccurrenceDueDate(source)).toBe('2026-09-02')
  })

  it('keeps tasks without a checklist independent, including delete and restore', () => {
    const source = { ...task(), subTasks: [] }
    const completed = setTaskCompleted([source], source.id, true, now, '2026-08-01')
    expect(tasksInRange(completed, '2026-08-01')[0].completed).toBe(true)
    expect(tasksInRange(completed, '2026-09-01')[0].completed).toBe(false)
    const deleted = advanceTaskState(completed, source.id, now, '2026-08-01').tasks
    expect(tasksInRange(deleted, '2026-08-01')).toHaveLength(0)
    expect(tasksInRange(deleted, '2026-09-01')).toHaveLength(1)
    const restored = restoreTask(deleted, source.id, now, '2026-08-01')
    expect(tasksInRange(restored, '2026-08-01')[0].completed).toBe(true)
  })

  it.each(cases)('%s isolates parent/child completion, deletion and recovery', (type, first, second) => {
    let tasks = [task(type)]
    tasks = toggleSubTask(tasks, 'series', 'a', now, first)
    expect(taskForOccurrence(tasks[0], first).completed).toBe(false)
    tasks = toggleSubTask(tasks, 'series', 'b', now, first)
    expect(taskForOccurrence(tasks[0], first).completed).toBe(true)
    expect(taskForOccurrence(tasks[0], second).subTasks.every((child) => !child.completed)).toBe(true)
    expect(tasks[0].subTasks.every((child) => !child.completed)).toBe(true)
    tasks = advanceTaskState(tasks, 'series', now, first).tasks
    expect(tasksInRange(tasks, first)).toHaveLength(0)
    expect(tasksInRange(tasks, second)).toHaveLength(1)
    expect(tasksInRange(tasks, second)[0].completed).toBe(false)
    expect(deletedTasks(tasks, now.getTime()).map((item) => item.occurrenceStart)).toEqual([first])
    tasks = restoreTask(tasks, 'series', now, first)
    expect(tasksInRange(tasks, first)[0].completed).toBe(true)
    tasks = setTaskCompleted(tasks, 'series', false, now, first)
    tasks = setTaskCompleted(tasks, 'series', true, now, second)
    expect(tasksInRange(tasks, first)[0].completed).toBe(false)
    expect(tasksInRange(tasks, second)[0].completed).toBe(true)
    expect(tasks).toHaveLength(1)
  })

  it('shares state within one multi-day occurrence, not with the following month', () => {
    const source = { ...task(), startDate: '2026-08-30', dueDate: '2026-09-02' }
    const tasks = setTaskCompleted([source], source.id, true, now, '2026-08-30')
    expect(tasksInRange(tasks, '2026-09-01')[0].completed).toBe(true)
    expect(tasksInRange(tasks, '2026-10-01')[0].completed).toBe(false)
  })

  it.each(['monthly-first', 'monthly-last'] as const)('isolates business-day %s across a year boundary', (type) => {
    const source = { ...task(type), startDate: '2026-12-01', dueDate: '2026-12-01', businessDay: true }
    const first = tasksInRange([source], '2026-12-01', '2026-12-31')[0]
    const next = tasksInRange([source], '2027-01-01', '2027-01-31')[0]
    const changed = setTaskCompleted([source], source.id, true, now, first.occurrenceStart)
    expect(taskForOccurrence(changed[0], next.occurrenceStart!).completed).toBe(false)
  })

  it('does not regenerate a deleted occurrence after recovery expires, or remove future occurrences', () => {
    let tasks = setTaskCompleted([task()], 'series', true, now, '2026-08-01')
    tasks = advanceTaskState(tasks, 'series', now, '2026-08-01').tasks
    expect(deletedTasks(tasks, now.getTime() + 31 * 86400000)).toHaveLength(0)
    expect(tasksInRange(tasks, '2026-08-01')).toHaveLength(0)
    expect(tasksInRange(tasks, '2027-08-01')).toHaveLength(1)
    const layout = layoutCalendarTaskSegments(tasks, '2026-08-01', 42)
    expect(layout.dayCounts['2026-08-01'].total).toBe(0)
    expect(layout.segments.some((segment) => segment.occurrenceStart === '2026-09-01')).toBe(true)
  })

  it('preserves legacy global progress only on the first occurrence and resets copied series', () => {
    const legacy = { ...task(), completed: true, completedAt: timestamp,
      subTasks: task().subTasks.map((child) => ({ ...child, completed: true, completedAt: timestamp })) }
    expect(tasksInRange([legacy], '2026-08-01')[0].completed).toBe(true)
    expect(tasksInRange([legacy], '2026-09-01')[0].completed).toBe(false)
    const changed = setTaskCompleted([legacy], legacy.id, true, now, '2026-09-01')[0]
    expect(Object.keys(changed.occurrenceStates!)).toEqual(['2026-08-01', '2026-09-01'])
    const copy = copyTaskToDate(changed, '2026-10-01', 1, now)!
    expect(tasksInRange([copy], '2026-10-01')[0].completed).toBe(false)
  })

  it('rejects invalid state keys and ignores stale checks on a deleted occurrence', () => {
    expect(normalizeOccurrenceStates({ '2026-02-30': {}, invalid: {} })).toEqual({})
    const source = applyOccurrencePatch(task(), '2026-08-01', { deletedAt: timestamp, updatedAt: timestamp })
    expect(applyOccurrencePatch(source, '2026-08-01', { completed: true })).toEqual(source)
  })

  it('merges stale browser saves by occurrence and child instead of replacing the series map', () => {
    const base: DaylineStore = { version: 1, revision: 1, tasks: [task()], dailyNotes: [], taskTemplates: [],
      taskTags: createBuiltInTaskTags(timestamp), settings: DEFAULT_APP_SETTINGS, migrationWarning: null }
    const storage = new Map<string, string>([['dayline-browser-store-v1', JSON.stringify(base)]])
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) })
    vi.stubGlobal('window', { dispatchEvent: () => true })
    const first = toggleSubTask(base.tasks, 'series', 'a', now, '2026-08-01')
    saveStore(base, { ...base, tasks: first })
    const staleOtherChild = toggleSubTask(base.tasks, 'series', 'b', now, '2026-08-01')
    const merged = saveStore(base, { ...base, tasks: staleOtherChild })
    expect(tasksInRange(merged.tasks, '2026-08-01')[0].completed).toBe(true)
    const staleNextMonth = setTaskCompleted(base.tasks, 'series', true, now, '2026-09-01')
    const both = saveStore(base, { ...base, tasks: staleNextMonth })
    expect(tasksInRange(both.tasks, '2026-08-01')[0].completed).toBe(true)
    expect(tasksInRange(both.tasks, '2026-09-01')[0].completed).toBe(true)
  })
})
