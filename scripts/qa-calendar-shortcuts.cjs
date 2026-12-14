const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// Load the real preload and SQLite stack with its own sample data.
process.env.DAYLINE_DATABASE_QA = '1'
process.env.DAYLINE_DATABASE_QA_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'Dayline shortcuts QA-'))
require('../electron/main.cjs')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function wait(check, label) {
  const end = Date.now() + 10000
  do {
    if (await check()) return
    await sleep(30)
  } while (Date.now() < end)
  throw new Error(`Timed out waiting for ${label}`)
}

const watchdog = setTimeout(() => { console.error('Calendar shortcuts QA timeout'); app.exit(1) }, 90000)
app.whenReady().then(async () => {
  const findMain = () => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().includes('mode=main'))
  await wait(findMain, 'main window')
  const main = findMain()
  main.webContents.setBackgroundThrottling(false)
  main.setContentSize(1050, 680)
  const run = (expression) => main.webContents.executeJavaScript(expression)
  const ready = () => wait(() => run("!!document.querySelector('.calendar-grid')"), 'calendar')
  await ready()
  const store = () => run('window.dayline.loadData()')
  const original = await store()
  assert.ok(original.tasks.length && original.taskTags.length)
  const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`
  const visible = (selector) => wait(() => run(`!!${query(selector)}`), selector)
  const click = async (selector) => {
    await visible(selector)
    await run(`${query(selector)}.click()`)
  }
  const key = async (key, options = {}) => {
    await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
      ${JSON.stringify({ key, bubbles: true, cancelable: true, ...options })}))`)
    await sleep(35)
  }
  const setValue = (selector, value) => run(`(() => {
    const field = ${query(selector)}
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, ${JSON.stringify(value)})
    field.dispatchEvent(new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })()`)
  const range = (start, end = start) => visible(`.calendar-grid[data-range-start="${start}"][data-range-end="${end}"]`)
  const screenshot = async (name) => {
    const output = path.join(__dirname, '..', 'qa')
    fs.mkdirSync(output, { recursive: true })
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    // A hidden window can return the previous frame on the first capture.
    await main.webContents.capturePage()
    await sleep(750)
    main.webContents.invalidate()
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    fs.writeFileSync(path.join(output, name), (await main.webContents.capturePage()).toPNG())
  }

  await key('m')
  await visible('.side-rail[hidden]')
  for (const [letter, name] of [['f', 'filters'], ['r', 'templates'], ['g', 'appearance'], ['t', 'tags']]) {
    await key(letter)
    await visible(`#rail-panel-${name}`)
    assert.equal(await run("document.querySelector('.side-rail').hidden"), false)
  }
  await run(`${query('[data-qa="new-tag-name"]')}.focus()`)
  await key('c')
  assert.equal(await run("!!document.querySelector('.task-editor')"), false)
  await setValue('[data-qa="new-tag-name"]', '우선순위')
  await click('.tag-create-row > button')
  const custom = (await store()).taskTags.find((tag) => tag.name === '우선순위')
  assert.ok(custom)
  await click('.toast [aria-label="알림 닫기"]')
  const handle = `.tag-manager-row[data-tag-id="${custom.id}"] .reorder-handle`
  await run(`${query(handle)}.focus()`)
  await key('ArrowUp', { altKey: true })
  assert.equal((await store()).taskTags.at(-2).id, custom.id)
  await key('Escape')
  await setValue('[aria-label="연도 선택"]', '2024')
  await setValue('[aria-label="월 선택"]', '0')
  await click('.calendar-cell[data-date="2024-01-31"]')
  await key('e')
  await range('2024-02-29')
  await key('E', { shiftKey: true })
  await range('2025-02-28')
  await key('Q', { shiftKey: true })
  await range('2024-02-28')
  await key('q')
  await range('2024-01-28')
  await key('s')
  await range('2024-02-04')
  await key('ArrowUp', { shiftKey: true })
  await range('2024-01-28', '2024-02-04')
  await key('d', { shiftKey: true })
  await range('2024-01-29', '2024-02-04')
  await key('c')
  await visible('.task-editor')
  await wait(() => run("document.activeElement.matches('.title-input')"), 'title focus')
  await setValue('.title-input', '월간 계획 검토')
  await key('a')
  await range('2024-01-29', '2024-02-04')
  assert.equal(await run(`${query('[aria-label="시작 날짜"]')}.value`), '2024-01-29')
  assert.equal(await run(`${query('[aria-label="마감 날짜"]')}.value`), '2024-02-04')
  await click('.task-editor .time-toggle')
  await click('.task-editor [data-schedule-type="monthly-last"]')
  await visible('.business-day-toggle')
  const chip = (id) => `.task-editor .tag-picker [data-tag-id="${id}"]`
  await click(chip('builtin-blue'))
  await run(`(() => {
    const dataTransfer = new DataTransfer()
    const from = ${query(chip(custom.id))}
    const to = ${query(chip(original.taskTags[0].id))}
    for (const type of ['dragstart', 'dragover', 'drop', 'dragend']) {
      const node = type === 'dragstart' || type === 'dragend' ? from : to
      node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
    }
  })()`)
  await wait(async () => (await store()).taskTags[0].id === custom.id, 'custom tag at the front')
  await run(`${query(chip(custom.id))}.focus()`)
  await key('ArrowRight', { altKey: true })
  assert.equal((await store()).taskTags[1].id, custom.id)
  await key('ArrowLeft', { altKey: true })
  assert.equal((await store()).taskTags[0].id, custom.id)
  assert.equal(await run("document.querySelector('.title-input').value"), '월간 계획 검토')
  await visible(chip('builtin-blue') + '.is-selected')
  await screenshot('calendar-shortcuts.png')
  const editorLayout = () => run(`(() => {
    const body = document.querySelector('.task-form-body')
    const rect = selector => document.querySelector('.task-editor ' + selector).getBoundingClientRect()
    const title = rect('.task-title-field')
    const children = rect('.subtask-editor')
    const memo = rect('.task-note-field')
    const dates = rect('.date-range-card')
    const tags = rect('.tag-picker')
    const picker = rect('.schedule-picker')
    const save = rect('button[type="submit"]')
    return {
      columns: title.right < dates.left && title.bottom < children.top && children.bottom < memo.top
        && dates.bottom < tags.top && rect('.time-toggle').bottom <= dates.bottom,
      bottom: picker.top > Math.max(tags.bottom, memo.bottom) && picker.bottom < save.top
        && picker.left <= title.left && picker.right >= dates.right && save.bottom <= innerHeight,
      overflow: [body, ...body.querySelectorAll('.task-form-column'), body.closest('.task-editor')]
        .some(el => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1),
      height: body.clientHeight,
    }
  })()`)
  const { height, ...placement } = await editorLayout()
  assert.deepEqual(placement, { columns: true, bottom: true, overflow: false })
  const layout = { height, ...placement }
  const input = '.task-editor .subtask-add-row input'
  await run(`${query(input)}.focus()`)
  for (let index = 1; index <= 24; index++) {
    await setValue(input, `진행 상황 확인 ${index}`)
    await key('Enter')
  }
  await visible('.subtask-edit-row:nth-child(24)')
  await screenshot('calendar-subtasks.png')
  assert.deepEqual(await editorLayout(), layout, 'Adding subtasks must not resize or scroll the editor')
  const listState = await run(`(() => {
    const list = document.querySelector('.subtask-edit-list')
    const max = list.scrollHeight - list.clientHeight
    const atEnd = Math.abs(list.scrollTop - max) <= 1
    list.scrollTop = 0
    return {
      scrollable: max > 0 && list.clientHeight >= 37 && getComputedStyle(list).overflowY === 'auto',
      atEnd, atStart: list.scrollTop === 0,
      inputVisible: list.getBoundingClientRect().bottom <= document.querySelector('.subtask-add-row').getBoundingClientRect().top,
    }
  })()`)
  assert.deepEqual(listState, { scrollable: true, atEnd: true, atStart: true, inputVisible: true })
  const setScale = async (fontScale) => {
    const next = await run(`window.dayline.applyStoreMutations([{ type: 'settings:patch', changes: { fontScale: ${fontScale} } }])`)
    main.webContents.send('dayline:data-changed', next)
    await wait(() => run(`parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--font-20')) === ${20 * fontScale}`), 'font scale')
  }
  await setScale(1.5)
  await screenshot('calendar-subtasks-large.png')
  const scaled = await editorLayout()
  assert.deepEqual(scaled, { ...placement, height: scaled.height })
  assert.ok(await run("document.querySelector('.subtask-edit-list').clientHeight >= 37"), 'At least one subtask stays visible at 150%')
  assert.ok(await run("document.querySelector('.task-editor .tag-picker-options').clientHeight >= 30"), 'Tag choices stay accessible at 150%')
  await setScale(original.settings.fontScale)
  await click('.task-editor [data-schedule-type="normal"]')
  await wait(() => run("!document.querySelector('.business-day-toggle')"), 'normal schedule')
  assert.deepEqual(await editorLayout(), layout)
  await click('.task-editor .secondary-button')
  const saved = await store()
  assert.deepEqual(saved.tasks, original.tasks)
  assert.deepEqual(saved.taskTemplates, original.taskTemplates)
  assert.deepEqual(saved.dailyNotes, original.dailyNotes)
  await new Promise((resolve) => {
    main.webContents.once('did-finish-load', resolve)
    main.webContents.reload()
  })
  await ready()
  await key('c')
  await visible(chip(custom.id) + '.is-selected')
  await key('Escape')
  await key('v')
  await visible('#day-tasks-dialog')
  await key('c')
  assert.equal(await run("!!document.querySelector('.task-editor')"), false)
  await key('Escape')
  await key('n')
  await wait(() => run("document.activeElement.matches('.daily-note-composer textarea')"), 'quick note focus')
  await key('m')
  assert.equal(await run("document.querySelector('.side-rail').hidden"), false)
  console.log('Calendar shortcuts, editor layout, subtask scrolling, tag order and SQLite persistence passed.')
  clearTimeout(watchdog)
  app.quit()
}).catch((error) => {
  console.error(error)
  clearTimeout(watchdog)
  app.exit(1)
})
