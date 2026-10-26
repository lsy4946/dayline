const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// Exercise the actual preload/IPC/SQLite stack, never the installed user's DB.
const qaDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'Dayline recurring QA-'))
fs.writeFileSync(path.join(qaDirectory, 'dayline-data.json'), JSON.stringify({
  version: 1, tasks: [], dailyNotes: [], taskTags: [], taskTemplates: [],
}))
process.env.DAYLINE_DATABASE_QA = '1'
process.env.DAYLINE_DATABASE_QA_USER_DATA = qaDirectory
require(process.env.DAYLINE_QA_APP_ARCHIVE
  ? path.join(path.resolve(process.env.DAYLINE_QA_APP_ARCHIVE), 'electron', 'main.cjs')
  : '../electron/main.cjs')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const run = (window, expression) => window.webContents.executeJavaScript(expression)
async function wait(check, label) {
  const deadline = Date.now() + 9000
  while (Date.now() < deadline) {
    try { if (await check()) return } catch { /* Wait for React/preload/reload. */ }
    await sleep(30)
  }
  throw new Error(`Timed out: ${label}`)
}
const stamp = new Date().toISOString()
function task(id, type, start, businessDay = false) {
  return {
    id, title: `회차 검증 ${id}`, note: '', startDate: start, dueDate: start, dueTime: null,
    color: 'blue', tagId: 'builtin-blue', position: 0, scheduleType: type, businessDay,
    completed: false, completedAt: null, deletedAt: null, previousCompleted: null,
    createdAt: stamp, updatedAt: stamp,
    subTasks: ['a', 'b'].map((suffix) => ({ id: `${id}-${suffix}`, title: `작업 ${suffix}`,
      completed: false, completedAt: null, createdAt: stamp, updatedAt: stamp })),
  }
}
async function click(window, selector) {
  await wait(() => run(window, `Boolean(document.querySelector(${JSON.stringify(selector)}))`), selector)
  await run(window, `document.querySelector(${JSON.stringify(selector)}).click()`)
}
async function context(window, selector) {
  await run(window, `document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`)
}
async function setValue(window, selector, value) {
  await run(window, `(() => {
    const element = document.querySelector(${JSON.stringify(selector)})
    const previous = element.value
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, ${JSON.stringify(value)})
    element._valueTracker?.setValue(previous)
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })()`)
}
async function selectDate(window, date) {
  await setValue(window, '[aria-label="연도 선택"]', date.slice(0, 4))
  await setValue(window, '[aria-label="월 선택"]', String(Number(date.slice(5, 7)) - 1))
  await click(window, `.calendar-cell[data-date="${date}"]`)
  await wait(() => run(window, `document.querySelector('.calendar-grid')?.dataset.rangeStart === '${date}'`), `selected ${date}`)
}
async function inspectTask(window, id) {
  return run(window, `window.dayline.loadData().then(store => store.tasks.find(task => task.id === ${JSON.stringify(id)}))`)
}
async function reload(window) {
  await new Promise((resolve) => {
    window.webContents.once('did-finish-load', resolve)
    window.webContents.reload()
  })
  await wait(() => run(window, `Boolean(document.querySelector('.calendar-grid'))`), 'renderer reload')
}
async function createFixture(window, source) {
  const store = await run(window, `window.dayline.applyStoreMutations(${JSON.stringify([{ type: 'task:create', task: source }])})`)
  // Direct fixture IPC bypasses React's save callback; deliver its canonical
  // result through the same event used for updates from the other window.
  window.webContents.send('dayline:data-changed', store)
}
async function capture(window, filename) {
  await run(window, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  await sleep(100)
  const output = path.join(__dirname, '..', 'qa')
  fs.mkdirSync(output, { recursive: true })
  fs.writeFileSync(path.join(output, filename), (await window.webContents.capturePage()).toPNG())
}
const watchdog = setTimeout(() => { console.error('Recurring QA timeout', qaDirectory); app.exit(1) }, 90000)

app.whenReady().then(async () => {
  await wait(() => BrowserWindow.getAllWindows().some((window) => window.webContents.getURL().includes('mode=main')), 'main window')
  const main = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes('mode=main'))
  await wait(() => run(main, `Boolean(window.dayline && document.querySelector('.calendar-grid'))`), 'calendar loaded')
  const cases = [
    ['date', 'monthly-date', '2026-08-11', '2026-08-11', '2026-09-11', false, '2026-10-11'],
    ['weekday', 'monthly-weekday', '2026-08-11', '2026-08-11', '2026-09-08', false, '2026-10-13'],
    ['first', 'monthly-first', '2026-08-01', '2026-08-01', '2026-09-01', false, '2026-10-01'],
    ['last', 'monthly-last', '2026-08-01', '2026-08-31', '2026-09-30', false, '2026-10-31'],
    ['business-first', 'monthly-first', '2026-08-01', '2026-08-03', '2026-09-01', true, '2026-10-01'],
    ['business-last', 'monthly-last', '2026-08-01', '2026-08-31', '2026-09-30', true, '2026-10-30'],
  ]
  for (const [id, type, anchor, first, second, businessDay, third] of cases) {
    await createFixture(main, task(id, type, anchor, businessDay))
    const row = `[data-qa="schedule-section"] .task-row[data-task-id="${id}"]`
    await selectDate(main, first)
    await wait(() => run(main, `document.querySelector('${row}')?.dataset.occurrenceStart === '${first}'`), `${id} first occurrence`)
    await context(main, id === 'date'
      ? `.calendar-task-segment[data-task-id="${id}"][data-occurrence-start="${first}"] .calendar-task-main`
      : `${row} .task-row-main`)
    await wait(async () => (await inspectTask(main, id)).occurrenceStates?.[first]?.completed, `${id} parent complete saved`)
    await selectDate(main, second)
    await wait(() => run(main, `Boolean(document.querySelector('${row}')) && !document.querySelector('${row}').classList.contains('is-completed')`), `${id} next month remains active`)
    assert.equal(await run(main, `document.querySelectorAll('${row} .sidebar-subtask.is-completed').length`), 0)
    if (id === 'date') await capture(main, 'recurring-next-month.png')
    await selectDate(main, first)
    for (const suffix of ['a', 'b']) await click(main, `${row} [data-subtask-id="${id}-${suffix}"] .subtask-toggle`)
    for (const suffix of ['a', 'b']) await context(main, `${row} [data-subtask-id="${id}-${suffix}"]`)
    await wait(() => run(main, `document.querySelector('${row}')?.classList.contains('is-completed')`), `${id} all children complete`)
    await sleep(750)
    await context(main, `${row} .task-row-main`)
    await wait(() => run(main, `!document.querySelector('${row}')`), `${id} only first occurrence deleted`)
    await selectDate(main, second)
    await wait(() => run(main, `Boolean(document.querySelector('${row}')) && !document.querySelector('${row}').classList.contains('is-completed')`), `${id} next month survives deletion`)
    await click(main, `${row} .task-row-main`)
    await click(main, '[aria-label="활성 상태 선택"] button:nth-child(2)')
    await click(main, '.task-modal button[type="submit"]')
    await wait(() => run(main, `!document.querySelector('.task-modal') && document.querySelector('${row}')?.classList.contains('is-completed')`), `${id} editor affects selected occurrence`)
    assert.equal(await run(main, `document.querySelector('[aria-label="월 선택"]').value`), '8', 'Saving must not jump to anchor month')
    await click(main, '[data-rail-action="recovery"]')
    await click(main, `.recovery-item[data-task-id="${id}"][data-occurrence-start="${first}"] .restore-button`)
    await click(main, '#recovery-panel header .icon-button')
    const persisted = await inspectTask(main, id)
    assert.equal(persisted.deletedAt, null)
    assert.equal(persisted.completed, false)
    assert.equal(persisted.occurrenceStates[first].completed, true)
    assert.equal(persisted.occurrenceStates[first].deletedAt, null)
    assert.equal(persisted.occurrenceStates[second].completed, true)
    assert.ok(persisted.subTasks.every((child) => !child.completed), 'Series checklist definition must remain untouched')
    await reload(main)
    await selectDate(main, second)
    await wait(() => run(main, `document.querySelector('${row}')?.classList.contains('is-completed')`), `${id} persisted completion after reload`)

    // New list surfaces must use the same per-occurrence state as the calendar.
    const monthRow = `.unfinished-task-list .task-row[data-task-id="${id}"]`
    const popupRow = `#day-tasks-dialog .task-row[data-task-id="${id}"]`
    await click(main, '#unfinished-view-tab')
    await wait(() => run(main, `!document.querySelector('${monthRow}')`), `${id} completed second month excluded`)
    await setValue(main, '[aria-label="월 선택"]', '9')
    await wait(() => run(main, `document.querySelector('${monthRow}')?.dataset.occurrenceStart === '${third}'`), `${id} next unfinished month uses actual occurrence`)
    await context(main, `${monthRow} .task-row-main`)
    await wait(() => run(main, `!document.querySelector('${monthRow}')`), `${id} completed from monthly list`)
    assert.equal((await inspectTask(main, id)).occurrenceStates[third].completed, true)
    await click(main, '#calendar-view-tab')
    await selectDate(main, third)
    await click(main, `.calendar-cell[data-date="${third}"] .cell-expand`)
    await wait(() => run(main, `document.querySelector('${popupRow}')?.classList.contains('is-completed')`), `${id} date popup reflects same occurrence`)
    await click(main, `${popupRow} .task-row-main`)
    await click(main, '[aria-label="활성 상태 선택"] button:nth-child(1)')
    await click(main, '.task-modal button[type="submit"]')
    await wait(() => run(main, `Boolean(document.querySelector('${popupRow}')) && !document.querySelector('${popupRow}').classList.contains('is-completed')`), `${id} editor returns to current popup`)
    assert.equal(await run(main, `document.querySelector('[aria-label="월 선택"]').value`), '9')
    await context(main, `${popupRow} .task-row-main`)
    await wait(async () => (await inspectTask(main, id)).occurrenceStates[third].completed, `${id} popup completion persisted`)
    await sleep(750)
    await context(main, `${popupRow} .task-row-main`)
    await wait(() => run(main, `!document.querySelector('${popupRow}')`), `${id} popup deletion affects only this occurrence`)
    await click(main, '#day-tasks-dialog [aria-label="전체 일정 닫기"]')
    await click(main, '#unfinished-view-tab')
    await setValue(main, '[aria-label="월 선택"]', '10')
    await wait(() => run(main, `Boolean(document.querySelector('${monthRow}'))`), `${id} following month survives popup deletion`)
    const listState = await inspectTask(main, id)
    assert.equal(listState.occurrenceStates[first].completed, true)
    assert.equal(listState.occurrenceStates[second].completed, true)
    await click(main, '#calendar-view-tab')
    console.log(`Recurring UI + SQLite passed: ${id}`)
  }

  await createFixture(main, task('converted', 'normal', '2026-08-15'))
  await selectDate(main, '2026-08-15')
  const convertedRow = '[data-qa="schedule-section"] .task-row[data-task-id="converted"]'
  await click(main, `${convertedRow} .task-row-main`)
  await click(main, '.task-modal [data-schedule-type="monthly-date"]')
  await click(main, '[aria-label="활성 상태 선택"] button:nth-child(2)')
  await click(main, '.task-modal button[type="submit"]')
  await wait(() => run(main, `document.querySelector('${convertedRow}')?.classList.contains('is-completed')`), 'normal-to-recurring completion')
  await selectDate(main, '2026-09-15')
  await wait(() => run(main, `Boolean(document.querySelector('${convertedRow}')) && !document.querySelector('${convertedRow}').classList.contains('is-completed')`), 'converted next month remains active')
  console.log('Recurring UI + SQLite passed: normal-to-recurring conversion')

  const today = await run(main, `(() => { const d = new Date(); return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-') })()`)
  await createFixture(main, task('widget-series', 'monthly-date', today))
  await run(main, 'window.dayline.openWidget()')
  await wait(() => BrowserWindow.getAllWindows().some((window) => window.webContents.getURL().includes('mode=widget')), 'widget')
  const widget = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes('mode=widget'))
  const widgetRow = '.widget-task-list [data-task-id="widget-series"]'
  await wait(() => run(widget, `Boolean(document.querySelector('${widgetRow}'))`), 'widget recurring task')
  await context(widget, `${widgetRow} .task-row-main`)
  await wait(async () => (await inspectTask(main, 'widget-series')).occurrenceStates?.[today]?.completed, 'widget completion shared to main')
  const next = new Date(`${today}T12:00:00`)
  const day = next.getDate()
  do {
    next.setDate(1)
    next.setMonth(next.getMonth() + 1)
  } while (new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate() < day)
  next.setDate(day)
  const nextKey = [next.getFullYear(), String(next.getMonth()+1).padStart(2,'0'), String(next.getDate()).padStart(2,'0')].join('-')
  await selectDate(main, nextKey)
  await wait(() => run(main, `Boolean(document.querySelector('[data-qa="schedule-section"] [data-task-id="widget-series"]:not(.is-completed)'))`), 'widget completion leaves next month active')
  await capture(main, 'recurring-widget-next-month.png')
  console.log(`Recurring QA passed with real SQLite, six schedule variants, recovery, reload, and widget. Isolated data: ${qaDirectory}`)
  clearTimeout(watchdog)
  app.quit()
}).catch((error) => {
  clearTimeout(watchdog)
  console.error(error)
  console.error(`Isolated recurring QA data: ${qaDirectory}`)
  app.exit(1)
})
