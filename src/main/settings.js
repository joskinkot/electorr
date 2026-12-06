import fs from 'node:fs'
import path from 'node:path'

export const SETTINGS_VERSION = 2

export function defaultSettings (downloadPath) {
  return { version: SETTINGS_VERSION, downloadPath, torrents: [] }
}

/**
 * Приводит содержимое settings.json к актуальному виду и терпит старые версии
 * (v1 хранил только `{ downloadPath, torrents: [{ torrentId, paused }] }`).
 */
export function normalizeSettings (raw, fallbackDownloadPath) {
  const result = defaultSettings(fallbackDownloadPath)
  if (!raw || typeof raw !== 'object') return result

  if (typeof raw.downloadPath === 'string' && raw.downloadPath) {
    result.downloadPath = raw.downloadPath
  }

  if (Array.isArray(raw.torrents)) {
    result.torrents = raw.torrents.map(normalizeEntry).filter(Boolean)
  }

  return result
}

function normalizeEntry (item) {
  if (!item || typeof item !== 'object') return null

  const torrentId = typeof item.torrentId === 'string' && item.torrentId ? item.torrentId : null
  const magnetURI = typeof item.magnetURI === 'string' && item.magnetURI ? item.magnetURI : null
  const torrentFile = typeof item.torrentFile === 'string' && item.torrentFile ? item.torrentFile : null
  if (!torrentId && !magnetURI && !torrentFile) return null

  return {
    torrentId: torrentId || magnetURI,
    magnetURI: magnetURI || torrentId,
    infoHash: typeof item.infoHash === 'string' ? item.infoHash : null,
    name: typeof item.name === 'string' ? item.name : null,
    path: typeof item.path === 'string' && item.path ? item.path : null,
    torrentFile,
    paused: !!item.paused,
    selected: Array.isArray(item.selected)
      ? item.selected.filter(index => Number.isInteger(index) && index >= 0)
      : null,
    addedAt: Number.isFinite(item.addedAt) ? item.addedAt : Date.now()
  }
}

/**
 * Читает настройки, при повреждении основного файла пробует резервную копию.
 */
export function loadSettings (file, fallbackDownloadPath) {
  const candidates = [file, `${file}.bak`]

  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(candidate, 'utf8'))
      return {
        settings: normalizeSettings(raw, fallbackDownloadPath),
        recovered: candidate !== file
      }
    } catch {}
  }

  return { settings: defaultSettings(fallbackDownloadPath), recovered: false }
}

/**
 * Атомарная запись: временный файл → fsync → rename. Предыдущая версия
 * сохраняется как `settings.json.bak`.
 */
export function saveSettings (file, settings) {
  const data = `${JSON.stringify({ ...settings, version: SETTINGS_VERSION }, null, 2)}\n`
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })

  const tmp = `${file}.tmp`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, data, 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }

  try {
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`)
  } catch {}

  fs.renameSync(tmp, file)
}
