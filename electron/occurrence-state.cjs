// Sparse per-occurrence state. Updates merge inside the SQLite transaction so
// two windows cannot overwrite each other's dates or individual child checks.
function normalizeOccurrenceStates(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const iso = (raw) => typeof raw === 'string' && Number.isFinite(Date.parse(raw)) ? raw : null
  return Object.fromEntries(Object.entries(value).flatMap(([date, state]) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
      || new Date(date).toISOString().slice(0, 10) !== date || !state || typeof state !== 'object') return []
    return [[date, {
      completed: state.completed === true,
      completedAt: state.completed ? iso(state.completedAt) : null,
      deletedAt: iso(state.deletedAt),
      previousCompleted: typeof state.previousCompleted === 'boolean' ? state.previousCompleted : null,
      updatedAt: iso(state.updatedAt) || new Date(0).toISOString(),
      subTasks: Object.fromEntries(Object.entries(state.subTasks || {}).flatMap(([id, child]) =>
        child && typeof child === 'object'
          ? [[id, { completed: child.completed === true, completedAt: child.completed ? iso(child.completedAt) : null }]] : [])),
    }]]
  }))
}

function patchOccurrence(states, date, patch, childIds, timestamp) {
  const current = states[date] || {
    completed: false, completedAt: null, deletedAt: null, previousCompleted: null,
    subTasks: {}, updatedAt: timestamp,
  }
  if (current.deletedAt && !Object.hasOwn(patch, 'deletedAt')) return states
  const childStates = Object.fromEntries(childIds.map((id) => {
    const existing = current.subTasks[id] || { completed: false, completedAt: null }
    const changed = patch.subTasks && Object.hasOwn(patch.subTasks, id) ? patch.subTasks[id] : undefined
    const completed = typeof patch.completed === 'boolean' ? patch.completed : changed?.completed ?? existing.completed
    return [id, { completed: completed === true, completedAt: completed
      ? (typeof patch.completed === 'boolean' ? timestamp : changed?.completedAt ?? existing.completedAt ?? timestamp) : null }]
  }))
  const completed = childIds.length > 0
    ? childIds.every((id) => childStates[id].completed) : patch.completed ?? current.completed
  const state = normalizeOccurrenceStates({ [date]: {
    ...current, ...patch,
    completed,
    completedAt: completed ? patch.completedAt ?? current.completedAt ?? timestamp : null,
    previousCompleted: !current.deletedAt && patch.deletedAt ? current.completed
      : Object.hasOwn(patch, 'previousCompleted') ? patch.previousCompleted : current.previousCompleted,
    subTasks: childStates,
    updatedAt: timestamp,
  } })[date]
  return { ...states, [date]: state }
}

module.exports = { normalizeOccurrenceStates, patchOccurrence }
