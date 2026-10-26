import type { Task, TaskOccurrencePatch, TaskOccurrenceState } from '../types'
import { addDaysKey, inclusiveDateKeys, isDateKey } from './date'
import { normalizeTaskScheduleType, taskOccurrenceRanges } from './taskSchedule'

export function isRecurringTask(task: Task): boolean {
  return normalizeTaskScheduleType(task.scheduleType) !== 'normal'
}

export function taskOccurrenceDueDate(task: Pick<Task, 'startDate' | 'dueDate' | 'occurrenceStart'>): string {
  return task.occurrenceStart
    ? addDaysKey(task.occurrenceStart, inclusiveDateKeys(task.startDate, task.dueDate).length - 1)
    : task.dueDate
}

export function normalizeOccurrenceStates(value: unknown): Record<string, TaskOccurrenceState> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const iso = (raw: unknown): string | null => typeof raw === 'string' && Number.isFinite(Date.parse(raw)) ? raw : null
  return Object.fromEntries(Object.entries(value).flatMap(([date, raw]) => {
    if (!isDateKey(date) || !raw || typeof raw !== 'object') return []
    const state = raw as Record<string, unknown>
    const children = state.subTasks && typeof state.subTasks === 'object' ? state.subTasks : {}
    return [[date, {
      completed: state.completed === true,
      completedAt: state.completed ? iso(state.completedAt) : null,
      deletedAt: iso(state.deletedAt),
      previousCompleted: typeof state.previousCompleted === 'boolean' ? state.previousCompleted : null,
      updatedAt: iso(state.updatedAt) ?? new Date(0).toISOString(),
      subTasks: Object.fromEntries(Object.entries(children).flatMap(([id, rawChild]) => {
        if (!rawChild || typeof rawChild !== 'object') return []
        const child = rawChild as Record<string, unknown>
        return [[id, { completed: child.completed === true, completedAt: child.completed ? iso(child.completedAt) : null }]]
      })),
    }]]
  }))
}

export function occurrenceStateFromTask(task: Task): TaskOccurrenceState {
  return {
    completed: task.completed,
    completedAt: task.completedAt,
    deletedAt: task.deletedAt,
    previousCompleted: task.previousCompleted,
    updatedAt: task.updatedAt,
    subTasks: Object.fromEntries(task.subTasks.map((child) => [child.id, {
      completed: child.completed, completedAt: child.completedAt,
    }])),
  }
}

export function taskOccurrenceStates(task: Task): Record<string, TaskOccurrenceState> {
  if (task.occurrenceStates) return task.occurrenceStates
  if (!isRecurringTask(task) || (!task.completed && !task.subTasks.some((child) => child.completed))) return {}
  // Old versions did not record which occurrence was checked. Preserve that
  // legacy state on the first occurrence, never propagate it to future months.
  const first = taskOccurrenceRanges(task, task.startDate, addDaysKey(task.startDate, 366))[0]
  return first ? { [first.startDate]: occurrenceStateFromTask(task) } : {}
}

export function taskForOccurrence(task: Task, startDate: string): Task {
  if (!isRecurringTask(task)) return task
  const state = taskOccurrenceStates(task)[startDate]
  const subTasks = task.subTasks.map((child) => ({
    ...child,
    completed: state?.subTasks[child.id]?.completed ?? false,
    completedAt: state?.subTasks[child.id]?.completedAt ?? null,
  }))
  const completed = subTasks.length > 0 ? subTasks.every((child) => child.completed) : state?.completed ?? false
  return {
    ...task,
    occurrenceStart: startDate,
    completed,
    completedAt: completed ? state?.completedAt ?? state?.updatedAt ?? null : null,
    deletedAt: task.deletedAt ?? state?.deletedAt ?? null,
    previousCompleted: state?.previousCompleted ?? null,
    updatedAt: state?.updatedAt ?? task.updatedAt,
    subTasks,
  }
}

export function tasksInRange(tasks: Task[], startDate: string, endDate = startDate): Task[] {
  return tasks.filter((task) => !task.deletedAt).flatMap((task) =>
    taskOccurrenceRanges(task, startDate, endDate)
      .map((range) => taskForOccurrence(task, range.startDate))
      .filter((occurrence) => !occurrence.deletedAt),
  )
}

export function changeTaskOccurrence(
  tasks: Task[], id: string, startDate: string | undefined, change: (task: Task) => Task,
): Task[] {
  return tasks.map((task) => {
    if (task.id !== id || task.deletedAt || !startDate || !isDateKey(startDate)) return task
    if (!taskOccurrenceRanges(task, startDate, startDate).some((range) => range.startDate === startDate)) return task
    const view = taskForOccurrence(task, startDate)
    // Reuse the ordinary completion transitions without re-entering this helper.
    const changed = change({ ...view, scheduleType: 'normal' })
    return {
      ...task,
      updatedAt: changed.updatedAt,
      occurrenceStates: { ...taskOccurrenceStates(task), [startDate]: occurrenceStateFromTask(changed) },
    }
  })
}

/** Merge one date/child patch against the current browser store, not a stale map. */
export function applyOccurrencePatch(task: Task, startDate: string, patch: TaskOccurrencePatch): Task {
  if (!isRecurringTask(task) || task.deletedAt || !isDateKey(startDate)) return task
  const current = taskForOccurrence(task, startDate)
  if (current.deletedAt && !Object.hasOwn(patch, 'deletedAt')) return task
  const timestamp = patch.updatedAt ?? task.updatedAt
  const subTasks = current.subTasks.map((child) => {
    const status = patch.subTasks?.[child.id]
    if (typeof patch.completed === 'boolean') return {
      ...child, completed: patch.completed, completedAt: patch.completed ? timestamp : null,
    }
    return status ? { ...child, ...status } : child
  })
  const completed = (patch.subTasks || typeof patch.completed === 'boolean') && subTasks.length > 0
    ? subTasks.every((child) => child.completed) : patch.completed ?? current.completed
  const changed: Task = {
    ...current, ...patch, subTasks, completed,
    completedAt: completed ? patch.completedAt ?? current.completedAt ?? timestamp : null,
    previousCompleted: !current.deletedAt && patch.deletedAt ? current.completed
      : Object.hasOwn(patch, 'previousCompleted') ? patch.previousCompleted ?? null : current.previousCompleted,
    updatedAt: timestamp,
  }
  return { ...task, updatedAt: timestamp, occurrenceStates: {
    ...taskOccurrenceStates(task), [startDate]: occurrenceStateFromTask(changed),
  } }
}
