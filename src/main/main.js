import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TorrentManager } from './torrent-manager.js'
import { loadSettings, saveSettings, defaultSettings } from './settings.js'
import { ensureWritableDir, migratePortableData, resolveMetadataFile } from './user-data.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..', '..')
const RENDERER_DIR = path.join(ROOT, 'src', 'renderer')
const PRELOAD = path.join(ROOT, 'src', 'preload', 'preload.cjs')

const APP_NAME = 'torring'
const LEGACY_APP_NAME = 'torr'

app.setName(APP_NAME)

// Portable-режим: профиль, настройки и кэш по умолчанию лежат в
// <папка приложения>\data. Если писать туда нельзя (Program Files, CD),
// откатываемся на стандартный %APPDATA%\torring. У portable-сборки exe
// распаковывается во временную папку, поэтому реальный каталог берём из
// PORTABLE_EXECUTABLE_DIR.
const APP_BASE = app.isPackaged
  ? (process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe')))
  : ROOT
const PORTABLE_ROOT = path.join(APP_BASE, 'data')
const portable = ensureWritableDir(PORTABLE_ROOT)

const STANDARD_USER_DATA = app.getPath('userData')
const USER_DATA_DIR = portable ? path.join(PORTABLE_ROOT, 'profile') : STANDARD_USER_DATA

if (portable) {
  fs.mkdirSync(USER_DATA_DIR, { recursive: true })
  app.setPath('userData', USER_DATA_DIR)
  try {
    const logsDir = path.join(PORTABLE_ROOT, 'logs')
    fs.mkdirSync(logsDir, { recursive: true })
    app.setAppLogsPath(logsDir)
  } catch {}
}

const SETTINGS_FILE = portable
  ? path.join(PORTABLE_ROOT, 'settings.json')
  : path.join(USER_DATA_DIR, 'settings.json')
const METADATA_DIR = portable
  ? path.join(PORTABLE_ROOT, 'torrents')
  : path.join(USER_DATA_DIR, 'torrents')
const DEFAULT_DOWNLOAD_DIR = path.join(app.getPath('downloads'), APP_NAME)

if (portable) {
  // Актуальные данные — в %APPDATA%\torring, у старых установок — в %APPDATA%\torr.
  const migrated = migratePortableData({
    settingsFile: SETTINGS_FILE,
    metadataDir: METADATA_DIR,
    sources: [STANDARD_USER_DATA, path.join(app.getPath('appData'), LEGACY_APP_NAME)]
  })
  if (migrated) console.log(`Данные перенесены в ${PORTABLE_ROOT}`)
}

const isDev = process.argv.includes('--dev')

let win = null
let manager = null
let quitting = false
let restored = false
let saveTimer = null
let pushTimer = null

const settings = defaultSettings(DEFAULT_DOWNLOAD_DIR)

function readSettings () {
  const { settings: loaded, recovered } = loadSettings(SETTINGS_FILE, DEFAULT_DOWNLOAD_DIR)
  Object.assign(settings, loaded)
  if (recovered) console.warn('settings.json повреждён, загружена резервная копия')
  try {
    fs.mkdirSync(settings.downloadPath, { recursive: true })
  } catch {}
}

function writeSettings () {
  try {
    saveSettings(SETTINGS_FILE, settings)
  } catch (err) {
    console.error('Не удалось сохранить настройки:', err.message)
  }
}

function persistSoon () {
  if (!manager || !restored || manager.migrating) return
  settings.torrents = manager.persisted()
  clearTimeout(saveTimer)
  saveTimer = setTimeout(writeSettings, 400)
}

function pushUpdate () {
  if (!win || win.isDestroyed()) return
  win.webContents.send('torrents:update', manager.snapshot())
}

function toast (message, kind = 'info') {
  if (!win || win.isDestroyed()) return
  win.webContents.send('app:toast', { message, kind })
}

function createWindow () {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 940,
    minHeight: 560,
    show: false,
    title: 'torring',
    backgroundColor: '#0b0e14',
    // В dev у exe нет своей иконки — берём из build; в сборке иконка вшита в exe.
    ...(app.isPackaged ? {} : { icon: path.join(ROOT, 'build', 'icon.png') }),
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  })

  win.loadFile(path.join(RENDERER_DIR, 'index.html'))
  win.once('ready-to-show', () => win.show())

  if (isDev) {
    win.webContents.on('console-message', event => {
      console.log(`[renderer:${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`)
    })
    win.webContents.on('did-fail-load', (_event, code, description, url) => {
      console.error(`[renderer] did-fail-load ${code} ${description} ${url}`)
    })
    win.webContents.openDevTools({ mode: 'detach' })
  }

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (input.key === 'F12') {
      win.webContents.toggleDevTools()
      event.preventDefault()
    }
    if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) {
      win.webContents.reload()
      event.preventDefault()
    }
  })

  // Внешние ссылки — в системный браузер, навигацию внутри окна запрещаем.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault()
  })

  win.on('closed', () => { win = null })
}

function registerIpc () {
  ipcMain.handle('app:state', () => ({
    downloadPath: settings.downloadPath,
    port: manager.port,
    version: app.getVersion()
  }))

  ipcMain.handle('torrents:snapshot', () => manager.snapshot())

  ipcMain.handle('torrents:add', async (_event, payload = {}) => {
    try {
      const result = await manager.add(payload)
      pushUpdate()
      persistSoon()
      return { ok: true, ...result }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('torrents:remove', async (_event, { infoHash, deleteFiles } = {}) => {
    try {
      const removed = await manager.remove(infoHash, deleteFiles)
      pushUpdate()
      persistSoon()
      return { ok: removed }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('torrents:pause', async (_event, { infoHash, paused } = {}) => {
    try {
      const done = await manager.setPaused(infoHash, !!paused)
      pushUpdate()
      persistSoon()
      return { ok: done }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('torrents:select-file', async (_event, { infoHash, index, selected } = {}) => {
    try {
      const done = await manager.setFileSelected(infoHash, index, !!selected)
      pushUpdate()
      persistSoon()
      return { ok: done }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('torrents:select-all', async (_event, { infoHash, selected } = {}) => {
    try {
      const done = await manager.setAllFilesSelected(infoHash, !!selected)
      pushUpdate()
      persistSoon()
      return { ok: done }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('torrents:open-folder', async (_event, { infoHash } = {}) => {
    try {
      const folder = await manager.folderFor(infoHash)
      if (!folder) return { ok: false, error: 'Торрент не найден' }
      fs.mkdirSync(folder, { recursive: true })
      const error = await shell.openPath(folder)
      return error ? { ok: false, error } : { ok: true }
    } catch (err) {
      return { ok: false, error: err.message }
    }
  })

  ipcMain.handle('dialog:pick-torrent', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Открыть .torrent',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Torrent', extensions: ['torrent'] }]
    })
    return { ok: !canceled, filePaths: canceled ? [] : filePaths }
  })

  ipcMain.handle('dialog:pick-download-dir', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Папка для загрузок',
      defaultPath: settings.downloadPath,
      properties: ['openDirectory', 'createDirectory']
    })
    if (canceled || !filePaths[0]) return { ok: false }
    const target = filePaths[0]

    // Если папка не изменилась — просто подтверждаем выбор.
    const sameDir = path.resolve(target) === path.resolve(settings.downloadPath) ||
      (process.platform === 'win32' &&
        path.resolve(target).toLowerCase() === path.resolve(settings.downloadPath).toLowerCase())
    if (sameDir) {
      return { ok: true, downloadPath: settings.downloadPath, move: null }
    }

    let move = null
    const hasTorrents = manager.snapshot().torrents.length > 0
    if (hasTorrents) {
      const answer = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'Смена папки загрузок',
        message: `Новая папка: ${target}`,
        detail: 'Перенести уже скачанные файлы? Торренты будут остановлены, их папки перемещены, затем торренты добавлены обратно с новым путём. «Только новые» оставит существующие данные на месте.',
        buttons: ['Только новые', 'Перенести файлы', 'Отмена'],
        defaultId: 1,
        cancelId: 2
      })
      if (answer.response === 2) return { ok: false }
      if (answer.response === 1) {
        try {
          move = await manager.relocateTorrents(target)
        } catch (err) {
          return { ok: false, error: `Не удалось перенести файлы: ${err.message}` }
        }
      }
    }

    settings.downloadPath = target
    manager.setDownloadPath(target)
    writeSettings()
    pushUpdate()
    return { ok: true, downloadPath: settings.downloadPath, move }
  })

  ipcMain.handle('app:open-external', async (_event, { url } = {}) => {
    if (!/^https?:\/\//i.test(String(url))) return { ok: false }
    await shell.openExternal(url)
    return { ok: true }
  })
}

async function restoreTorrents () {
  for (const item of settings.torrents) {
    const common = {
      paused: !!item.paused,
      path: item.path || settings.downloadPath,
      selected: item.selected,
      addedAt: item.addedAt
    }
    const magnet = item.magnetURI || item.torrentId
    const sources = []
    const metadataFile = resolveMetadataFile(METADATA_DIR, item.torrentFile)
    if (metadataFile && fs.existsSync(metadataFile)) sources.push({ filePath: metadataFile })
    if (magnet) sources.push({ magnet })

    let restoredOne = false
    for (const source of sources) {
      try {
        await manager.add({ ...common, ...source })
        restoredOne = true
        break
      } catch (err) {
        console.warn('Не удалось восстановить торрент:', err.message)
      }
    }
    if (!restoredOne) {
      console.warn('Торрент не восстановлен:', item.name || item.infoHash || item.torrentId)
    }
  }
  restored = true
}

const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    readSettings()

    manager = new TorrentManager({ downloadPath: settings.downloadPath, metadataDir: METADATA_DIR })
    manager.on('changed', () => {
      pushUpdate()
      persistSoon()
    })
    manager.on('torrent-error', ({ name, message }) => toast(`${name}: ${message}`, 'error'))
    manager.on('fatal', err => toast(`Критическая ошибка клиента: ${err.message}`, 'error'))

    try {
      await manager.init()
    } catch (err) {
      dialog.showErrorBox('torring', `Не удалось запустить торрент-клиент:\n${err.message}`)
      app.quit()
      return
    }

    registerIpc()
    createWindow()
    await restoreTorrents()

    pushTimer = setInterval(pushUpdate, 1000)
  })
}

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

app.on('window-all-closed', () => {
  app.quit()
})

app.on('before-quit', event => {
  if (quitting || !manager) return
  quitting = true
  event.preventDefault()
  clearInterval(pushTimer)
  clearTimeout(saveTimer)

  const finish = () => app.exit(0)
  // Не выходим посреди переноса файлов и не сохраняем неполный список торрентов.
  const deadline = setTimeout(finish, 30000)
  const idle = manager.migratePromise || Promise.resolve()
  idle.catch(() => {}).then(async () => {
    clearTimeout(deadline)
    if (restored) settings.torrents = manager.persisted()
    writeSettings()
    try {
      await manager.destroy()
    } catch {}
    finish()
  })
})
