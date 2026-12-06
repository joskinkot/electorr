import fs from 'node:fs'
import path from 'node:path'

/**
 * Проверяет, что в каталог можно писать (и создаёт его при необходимости).
 * Нужна для portable-режима: рядом с приложением папка может быть доступна
 * только для чтения (Program Files, компакт-диск, сетевой ресурс).
 *
 * @param {string} dir
 * @returns {boolean}
 */
export function ensureWritableDir (dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const probe = path.join(dir, `.write-test-${process.pid}`)
    fs.writeFileSync(probe, 'ok')
    fs.rmSync(probe, { force: true })
    return true
  } catch {
    return false
  }
}

/**
 * Переносит настройки и кэш метаданных из старых папок приложения в `data`.
 * Настройки копируются только если их ещё нет; `torrentFile` переводится
 * в относительное имя файла, чтобы папка приложения оставалась переносимой.
 *
 * @param {{ settingsFile: string, metadataDir: string, sources: string[] }} options
 * @returns {boolean} true, если что-то было скопировано
 */
export function migratePortableData ({ settingsFile, metadataDir, sources = [] }) {
  if (!settingsFile || !metadataDir) return false
  if (fs.existsSync(settingsFile)) return false

  let copied = false
  let settingsCopied = false

  for (const source of sources) {
    if (!source) continue
    if (!settingsCopied) {
      settingsCopied = copySettings(path.join(source, 'settings.json'), settingsFile)
    }
    if (copyMetadata(path.join(source, 'torrents'), metadataDir)) copied = true
  }

  return settingsCopied || copied
}

/**
 * Путь к `.torrent`-кэшу: в настройках он хранится как имя файла, но старые
 * версии писали абсолютный путь — поддерживаем оба варианта.
 *
 * @param {string} metadataDir
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
export function resolveMetadataFile (metadataDir, value) {
  if (!metadataDir || !value) return null
  return path.isAbsolute(value) ? value : path.join(metadataDir, value)
}

function copySettings (from, to) {
  if (!fs.existsSync(from)) return false
  try {
    const text = fs.readFileSync(from, 'utf8')
    let raw = null
    try {
      raw = JSON.parse(text)
    } catch {}

    fs.mkdirSync(path.dirname(to), { recursive: true })
    if (raw && Array.isArray(raw.torrents)) {
      for (const item of raw.torrents) {
        if (item && typeof item.torrentFile === 'string' && item.torrentFile) {
          item.torrentFile = path.basename(item.torrentFile)
        }
      }
      fs.writeFileSync(to, `${JSON.stringify(raw, null, 2)}\n`)
    } else {
      // Битый файл копируем как есть: loadSettings попробует .bak.
      fs.writeFileSync(to, text)
    }

    const backup = `${from}.bak`
    if (fs.existsSync(backup)) {
      try {
        fs.copyFileSync(backup, `${to}.bak`)
      } catch {}
    }
    return true
  } catch (err) {
    console.warn('Не удалось перенести settings.json:', err.message)
    return false
  }
}

function copyMetadata (from, to) {
  if (!fs.existsSync(from)) return false
  let copied = false
  try {
    fs.mkdirSync(to, { recursive: true })
  } catch {
    return false
  }

  for (const name of fs.readdirSync(from)) {
    if (!name.endsWith('.torrent')) continue
    const target = path.join(to, name)
    if (fs.existsSync(target)) continue
    try {
      fs.copyFileSync(path.join(from, name), target)
      copied = true
    } catch {}
  }
  return copied
}
