// dsh-go-skills-manager — dsh-go 技能管理面板（内置精简 skills-manager CLI）
// 数据读取走文件系统（零开销）；写操作由用户点按触发包内 CLI（单次进程，无守护）。
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

export const name = 'dsh-go-skills-manager'

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CLI_ENTRY = join(PKG_ROOT, 'cli', 'dist', 'cli.js')
const GC_SCRIPT = join(PKG_ROOT, 'cli', 'gc.sh')
const BUNDLED_CATALOG = join(PKG_ROOT, 'cli', 'dist', 'core', 'catalog', 'agent-catalog.json')

const HOME = process.env.DSH_HOME || '/root/.dsh'
const HUB = process.env.SKILL_HOME || join(process.env.HOME || '/root', '.skills-manager')
const GLOBAL_SKILLS = join(HOME, 'skills')
const WS_STORE = join(HOME, 'storages', 'workspace.json')
const AGENT = 'dsh-go'

// ---- 前置：把 dsh-go 注册为 catalog 分发目标（幂等，缺了才写） ----
function ensureCatalog() {
  try {
    const overridePath = join(HUB, '.skills', 'agent-catalog.json')
    let snap = null
    try { snap = JSON.parse(readFileSync(overridePath, 'utf8')) } catch { snap = null }
    if (!snap || !Array.isArray(snap.agents)) {
      snap = JSON.parse(readFileSync(BUNDLED_CATALOG, 'utf8'))
    }
    const hasVar = (snap.pathVariables ?? []).some((v) => v?.name === 'dshHome')
    if (!hasVar) (snap.pathVariables ??= []).push({ name: 'dshHome', envVar: 'DSH_HOME', default: '~/.dsh' })
    if (!snap.agents.some((a) => a?.id === AGENT)) {
      snap.agents.push({
        id: AGENT, label: 'DSH (dsh-go)',
        skillsDir: '.dsh/skills',
        globalSkillsDir: '$dshHome/skills',
        installProbe: { kind: 'path-exists', path: '$dshHome' },
        envProbe: { kind: 'never' },
      })
    }
    mkdirSync(dirname(overridePath), { recursive: true })
    writeFileSync(overridePath, JSON.stringify(snap, null, 2) + '\n')
    return true
  } catch {
    return false
  }
}

// ---- 小工具 ----
function readJson(p) { try { return JSON.parse(readFileSync(p, 'utf8')) } catch { return null } }
function isEntry(p) { try { lstatSync(p); return true } catch { return false } }

function workspaces() {
  const d = readJson(WS_STORE)
  const t = d?.tables?.workspaces ?? {}
  return Object.entries(t).map(([id, w]) => ({ id, title: w.title || '?', path: w.path || '', sessionIds: w.sessionIds ?? [] }))
}
function currentWorkspace(scope, wss) {
  const sid = scope?.sessionId
  if (!sid) return null
  return wss.find((w) => w.sessionIds.includes(sid)) ?? null
}

function runCli(args, timeoutMs = 30000) {
  return new Promise((resolve) => {
    if (!existsSync(CLI_ENTRY)) return resolve({ code: -1, out: '包内 CLI 缺失，请重装插件' })
    let out = ''
    let err = ''
    const p = spawn(process.execPath, [CLI_ENTRY, ...args], { timeout: timeoutMs })
    // stdout / stderr 分开收：JSON 读 stdout，诊断提示（如安全扫描）留在 stderr
    p.stdout?.on('data', (d) => { if (out.length < 4000) out += d })
    p.stderr?.on('data', (d) => { if (err.length < 2000) err += d })
    p.on('error', (e) => resolve({ code: -1, out: `启动失败：${e.message}` }))
    p.on('close', (code) => {
      // fire-and-forget 懒 GC（gc.sh 自带 24h 节流，保证日志/备份/缓存不无限增长）
      try { const g = spawn('sh', [GC_SCRIPT], { detached: true, stdio: 'ignore' }); g.unref() } catch { /* 忽略 */ }
      resolve({ code: code ?? -1, out: out.trim(), err: err.trim() })
    })
  })
}
async function cliJson(args, timeoutMs = 30000) {
  const r = await runCli(args, timeoutMs)
  try { return JSON.parse(r.out) } catch { return null }
}
function short(s, n) { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s }

// 体检结果：CLI 输出 JSON，这里转成中文可读摘要
function formatDoctor(r) {
  if (r.code !== 0) return `体检失败：${short(r.out || '无输出', 120)}`
  let d
  try { d = JSON.parse(r.out) } catch { return short(r.out || '体检无输出', 160) }
  const dist = d?.distribution ?? {}
  const parts = [
    `技能 ${d?.skillCount ?? 0} 个`,
    `已分发 ${dist?.managedEntries ?? 0} 项`,
    `过期 ${dist?.outdated ?? 0}`,
    `断链 ${Array.isArray(d?.brokenLinks) ? d.brokenLinks.length : 0}`,
  ]
  const tokens = d?.residentCost?.totalTokens
  if (typeof tokens === 'number') parts.push(`常驻约 ${tokens} tokens`)
  let text = `✓ ${parts.join(' · ')}`
  const warns = Array.isArray(d?.warnings) ? d.warnings : []
  if (warns.length) {
    const zh = warns.map((w) => {
      const s = String(w)
      let m = s.match(/^(\d+) unmanaged file/)
      if (m) return `${m[1]} 个未纳管文件（技能目录里的自有技能，不影响使用）`
      m = s.match(/catalog snapshot is (\d+) days old/)
      if (m) return `agent 目录快照已 ${m[1]} 天，可在终端运行 catalog refresh 更新`
      return short(s, 60)
    })
    text += `\n⚠ ${zh.slice(0, 3).join('；')}`
  }
  return short(text, 220)
}

// ---- 收集数据（只读） ----
function hubReady() {
  return existsSync(join(HUB, 'registry.yaml')) || existsSync(join(HUB, 'skills'))
}
// 全新安装时自动 bootstrap（幂等）：建 hub、装 manager skill、挂载 dsh-go
async function ensureHub() {
  ensureCatalog()
  if (hubReady()) return true
  const r = await runCli(['bootstrap', '-a', AGENT], 60000)
  return r.code === 0 && hubReady()
}
async function collect(scope) {
  const wss = workspaces()
  const cur = currentWorkspace(scope, wss)
  const rows = []
  const pinnedRows = []
  const unPinned = []
  let skills = await cliJson(['list']) ?? []
  if (!Array.isArray(skills)) skills = []
  for (const s of skills) {
    const nm = s?.name
    if (!nm) continue
    const pinned = wss.filter((w) => isEntry(join(w.path, '.dsh', 'skills', nm))).map((w) => w.title)
    const isGlobal = isEntry(join(GLOBAL_SKILLS, nm))
    const trailing = !isGlobal && pinned.length === 0 ? '已停用' : isGlobal ? (pinned.length ? `全局+${short(pinned[0], 6)}` : '全局') : `工作区:${short(pinned.join('、'), 8)}`
    rows.push({ title: nm, subtitle: short(s?.category || '', 16), trailing, action: { id: 'toggle', args: { name: nm } } })
    if (cur) {
      if (isEntry(join(cur.path, '.dsh', 'skills', nm))) {
        pinnedRows.push({ title: nm, trailing: '点按移除', action: { id: 'unpin', args: { name: nm, path: cur.path } } })
      } else {
        unPinned.push({ label: nm, value: nm })
      }
    }
  }
  return { rows, pinnedRows, unPinned, wsTitle: cur?.title ?? '', wsPath: cur?.path ?? '', wsCount: wss.length }
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    ctx.dshGo.panel('manager', {
      view: (scope, caps) => ({
        type: 'stack',
        title: { $: 'data.wsTitle' },
        children: [
          { type: 'text', text: { $: 'data.wsHint' }, tone: 'muted' },
          { type: 'callout', text: { $: 'data.doctorOut' }, tone: 'info' },
          { type: 'list', items: { $: 'data.rows' } },
          {
            type: 'actions',
            items: [
              { label: '刷新', action: 'refresh', style: 'plain' },
              { label: '体检', action: 'doctor', style: 'plain' },
              { label: '全部更新', action: 'update-all', style: 'primary' },
            ],
          },
          { type: 'text', text: { $: 'data.wsSec' }, tone: 'muted' },
          { type: 'list', items: { $: 'data.pinnedRows' } },
          { type: 'options', id: 'pin-add', options: { $: 'data.unPinned' }, multi: true },
        ],
      }),
      data: (scope, emit, caps) => {
        ensureHub().then((ok) => collect(scope).then((d) => emit({
          ...d,
          wsHint: d.wsPath ? `当前工作区：${d.wsTitle}（${d.wsPath}）` : `未识别当前会话的工作区；共有 ${d.wsCount} 个工作区`,
          wsSec: d.wsPath ? '固定到当前工作区' : '工作区固定（在会话里打开）',
          doctorOut: ok
            ? '点技能行全局开/关；点「体检」检查分发健康；安装技能可对我说「装个技能」。'
            : '初始化未完成（bootstrap 失败），请点「体检」查看原因，或在对话里说「初始化技能管理器」。',
        })))
        return () => {}
      },
      actions: {
        refresh: () => ({ refresh: true }),
        toggle: async (scope, event) => {
          const nm = event.value?.name
          if (!nm) return { toast: '缺少技能名' }
          const on = isEntry(join(GLOBAL_SKILLS, nm))
          const r = on
            ? await runCli(['undistribute', '--to', 'user', '-a', AGENT, '-s', nm])
            : await runCli(['distribute', '--to', 'user', '-a', AGENT, '-s', nm])
          return r.code === 0 ? { toast: on ? `已停用 ${nm}` : `已启用 ${nm}`, refresh: true } : { toast: short(r.out || '操作失败', 40) }
        },
        unpin: async (scope, event) => {
          const { name: nm, path } = event.value ?? {}
          if (!nm || !path) return { toast: '缺少参数' }
          const r = await runCli(['undistribute', '--to', 'project', '--project', path, '-a', AGENT, '-s', nm])
          return r.code === 0 ? { toast: `已从工作区移除 ${nm}`, refresh: true } : { toast: short(r.out || '操作失败', 40) }
        },
        'pin-add': async (scope, event) => {
          const cur = currentWorkspace(scope, workspaces())
          if (!cur?.path) return { toast: '未识别当前工作区' }
          const names = event.value?.value
          const list = Array.isArray(names) ? names : names ? [names] : []
          if (!list.length) return { toast: '没有勾选技能', refresh: true }
          let ok = 0
          for (const nm of list) {
            const r = await runCli(['distribute', '--to', 'project', '--project', cur.path, '-a', AGENT, '-s', nm])
            if (r.code === 0) ok++
          }
          return { toast: `已固定 ${ok}/${list.length} 个到当前工作区`, refresh: true }
        },
        doctor: async () => {
          const r = await runCli(['doctor'], 60000)
          return { patch: { doctorOut: formatDoctor(r) } }
        },
        'update-all': (scope, event) => ({
          pending: { label: '正在更新技能', timeoutMs: 120000 },
          result: async (signal) => {
            // CLI 的 `update` 不带参数只打印计划，必须显式指定技能才会真正更新
            const listed = await cliJson(['list'])
            const names = Array.isArray(listed) ? listed.map((s) => s?.name).filter(Boolean) : []
            if (!names.length) return { toast: '没有可更新的技能', refresh: true }
            const r = await runCli(['update', '-s', ...names], 110000)
            if (signal?.aborted) return {}
            if (r.code !== 0) return { toast: short(r.out || '更新失败', 40) }
            let updated = []
            try { updated = JSON.parse(r.out)?.updated ?? [] } catch { /* 非 JSON 输出 */ }
            return {
              toast: updated.length ? `已更新 ${updated.length} 个：${short(updated.join('、'), 24)}` : '全部已是最新',
              refresh: true,
            }
          },
        }),
      },
    })
  })
}
