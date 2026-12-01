/**
 * 每日喝水记录 —— 纯静态、零依赖、单文件逻辑层。
 *
 * 设计要点：
 * 1) 逻辑层全是纯函数，Node 里能直接 import 测试（不依赖 DOM、不依赖浏览器）。
 * 2) 存储按「日期分桶」：{ goal, days: { "2026-12-01": [{id, ml, at}] } }。
 *    UI 只显示今天，但数据结构天然支持以后加历史/统计，不需要迁移。
 * 3) DOM 只做接线：读元素 → 调纯函数 → 重画。所有用户输入都用 textContent 写入，不拼 innerHTML（防 XSS）。
 * 4) 浏览器里 import 本文件即自动初始化（type="module" 是 defer，DOM 已就绪）。
 */

export const DEFAULT_GOAL_ML = 2000
export const QUICK_ML = [200, 250, 500]
export const MAX_ML = 5000
export const STORAGE_KEY = 'water-tracker/v1'

/** 本地日期键（不用 toISOString：那是 UTC，晚上 8 点后会算到第二天）。 */
export function todayKey(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
}

/** 校验用户输入的水量，返回 {ok, ml} 或 {ok:false, error}。 */
export function parseAmount(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return { ok: false, error: '请先输入饮水量' }
  if (!/^\d+(\.\d+)?$/.test(s)) return { ok: false, error: '只能填数字（单位 ml）' }
  const n = Number(s)
  if (!Number.isFinite(n)) return { ok: false, error: '只能填数字（单位 ml）' }
  if (n <= 0) return { ok: false, error: '水量必须大于 0' }
  if (n > MAX_ML) return { ok: false, error: `一次最多 ${MAX_ML}ml` }
  return { ok: true, ml: Math.round(n) }
}

export function emptyState(goal = DEFAULT_GOAL_ML) {
  return { goal, days: {} }
}

/** 从存储读状态；坏数据一律当作空状态，不让一个脏 JSON 把页面卡死。 */
export function readState(storage) {
  try {
    const raw = storage?.getItem(STORAGE_KEY)
    if (!raw) return emptyState()
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || typeof parsed.days !== 'object' || parsed.days === null) {
      return emptyState()
    }
    const goal = Number(parsed.goal)
    const days = {}
    for (const [k, list] of Object.entries(parsed.days)) {
      if (!Array.isArray(list)) continue
      days[k] = list.filter((r) => r && Number.isFinite(Number(r.ml)) && Number(r.ml) > 0).map((r) => ({
        id: String(r.id ?? `${k}-${Math.random().toString(36).slice(2, 8)}`),
        ml: Math.round(Number(r.ml)),
        at: String(r.at ?? ''),
      }))
    }
    return { goal: goal > 0 ? Math.round(goal) : DEFAULT_GOAL_ML, days }
  } catch {
    return emptyState()
  }
}

export function writeState(storage, state) {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(state))
    return true
  } catch {
    return false // 隐私模式/配额满：内存里继续用，下一次写入再试
  }
}

let seq = 0
function nextId(now) {
  seq += 1
  return `${now.getTime().toString(36)}-${seq.toString(36)}`
}

/** 加一条今天的记录（返回新状态，不改入参）。 */
export function addRecord(state, ml, now = new Date()) {
  const day = todayKey(now)
  const rec = { id: nextId(now), ml, at: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}` }
  return { ...state, days: { ...state.days, [day]: [...(state.days[day] ?? []), rec] } }
}

/** 按 id 删除（跨日期兜底删，防 id 撞车残留）。 */
export function removeRecord(state, id) {
  const days = {}
  for (const [k, list] of Object.entries(state.days)) days[k] = list.filter((r) => r.id !== id)
  return { ...state, days }
}

/** 页面要显示的一切都在这里算好，DOM 层不再做业务判断。 */
export function viewModel(state, now = new Date()) {
  const records = state.days[todayKey(now)] ?? []
  const total = records.reduce((a, r) => a + r.ml, 0)
  const goal = state.goal > 0 ? state.goal : DEFAULT_GOAL_ML
  return {
    goal,
    total,
    percent: Math.min(100, Math.round((total / goal) * 100)),
    remain: Math.max(0, goal - total),
    reached: total >= goal,
    records,
  }
}

/** 把状态画到页面上；缺元素就静默跳过（方便测试用最小 DOM）。 */
export function render(doc, state, now = new Date()) {
  const vm = viewModel(state, now)
  const q = (id) => doc.getElementById(id)
  const todayEl = q('today')
  if (todayEl) todayEl.textContent = `${now.getMonth() + 1}月${now.getDate()}日 周${'日一二三四五六'[now.getDay()]}`
  const totalEl = q('total')
  if (totalEl) totalEl.textContent = String(vm.total)
  const goalEl = q('goal')
  if (goalEl) goalEl.textContent = String(vm.goal)
  const pctEl = q('percent')
  if (pctEl) pctEl.textContent = `${vm.percent}%`
  const remainEl = q('remain')
  if (remainEl) remainEl.textContent = vm.reached ? '今天达标了 🎉' : `还差 ${vm.remain}ml`
  const fill = q('bar-fill')
  if (fill) {
    fill.style.width = `${vm.percent}%`
    fill.setAttribute('aria-valuenow', String(vm.percent))
  }
  const list = q('list')
  if (list) {
    list.textContent = ''
    if (vm.records.length === 0) {
      const empty = doc.createElement('li')
      empty.className = 'empty'
      empty.textContent = '今天还没喝水记录，点上面的按钮开始'
      list.appendChild(empty)
    }
    for (const r of vm.records) {
      const li = doc.createElement('li')
      li.className = 'record'
      const time = doc.createElement('span')
      time.className = 'time'
      time.textContent = r.at || '—'
      const ml = doc.createElement('span')
      ml.className = 'ml'
      ml.textContent = `${r.ml}ml`
      const del = doc.createElement('button')
      del.className = 'del'
      del.type = 'button'
      del.dataset.id = r.id
      del.setAttribute('aria-label', `删除 ${r.ml}ml 记录`)
      del.textContent = '删除'
      li.append(time, ml, del)
      list.appendChild(li)
    }
  }
  return vm
}

/** 接线：事件 → 改状态 → 存 → 重画。 */
export function initApp(doc, storage, now = () => new Date()) {
  let state = readState(storage)
  const errEl = doc.getElementById('error')

  const showError = (msg) => {
    if (!errEl) return
    errEl.textContent = msg ?? ''
    errEl.hidden = !msg
  }

  const commit = () => {
    writeState(storage, state)
    render(doc, state, now())
  }

  const add = (ml) => {
    state = addRecord(state, ml, now())
    showError('')
    commit()
  }

  for (const btn of Array.from(doc.querySelectorAll('[data-ml]'))) {
    btn.addEventListener('click', () => {
      const parsed = parseAmount(btn.dataset.ml)
      if (!parsed.ok) return showError(parsed.error)
      add(parsed.ml)
    })
  }

  const form = doc.getElementById('form')
  const input = doc.getElementById('input')
  if (form) {
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      const parsed = parseAmount(input?.value)
      if (!parsed.ok) return showError(parsed.error)
      if (input) input.value = ''
      add(parsed.ml)
    })
  }

  const list = doc.getElementById('list')
  if (list) {
    list.addEventListener('click', (e) => {
      const btn = e.target?.closest?.('.del')
      if (!btn) return
      state = removeRecord(state, btn.dataset.id)
      commit()
    })
  }

  render(doc, state, now())
  return { getState: () => state, renderOnce: () => commit() }
}

// 浏览器里直接 import 就自动跑起来；Node 里 import 不会触发（没有 document）。
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  window.__water = initApp(document, window.localStorage ?? null)
}
