import fs from 'node:fs'
import path from 'node:path'

/**
 * Имя общей корневой папки торрента внутри папки загрузки.
 *
 * WebTorrent хранит у файлов путь относительно `torrent.path`, поэтому для
 * многофайлового торрента `Series/Season 1/ep1.mkv` корень раздачи — `Series`,
 * а не `Series/Season 1`.
 *
 * @param {Array<{ path?: string }>} files
 * @returns {string|null} имя корневой папки или null, если файлы лежат в корне
 */
export function torrentRootDir (files) {
  if (!Array.isArray(files) || files.length === 0) return null

  let root = null
  for (const file of files) {
    const segments = String(file?.path ?? '').split(/[\\/]+/)
    if (segments.length < 2) return null
    const first = segments[0]
    if (!first || first === '.' || first === '..') return null
    if (root === null) root = first
    else if (root !== first) return null
  }
  return root
}

/**
 * Каталоги с файлами торрента относительно `torrent.path`, от верхнего к нижнему.
 * Сам `torrent.path` в список не попадает. Нужен для удаления опустевших папок.
 *
 * @param {Array<{ path?: string }>} files
 * @returns {string[]} относительные пути вида `Series/Season 1`
 */
export function fileDirs (files) {
  if (!Array.isArray(files)) return []
  const dirs = new Set()
  for (const file of files) {
    const segments = String(file?.path ?? '').split(/[\\/]+/).filter(Boolean)
    segments.pop()
    let current = ''
    for (const segment of segments) {
      if (segment === '.' || segment === '..') continue
      current = current ? `${current}/${segment}` : segment
      dirs.add(current)
    }
  }
  return [...dirs]
}

/**
 * Удаляет пустые каталоги, начиная с самых глубоких.
 * Никогда не выходит за пределы `base` и молча пропускает непустые папки.
 *
 * @param {string} base
 * @param {string[]} dirs относительные пути из {@link fileDirs}
 * @returns {number} сколько каталогов удалено
 */
export function removeEmptyDirs (base, dirs) {
  if (!base || !Array.isArray(dirs)) return 0
  const sorted = [...dirs].sort((a, b) => b.split('/').length - a.split('/').length)
  let removed = 0
  for (const dir of sorted) {
    const full = path.resolve(base, dir)
    const rel = path.relative(path.resolve(base), full)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
    try {
      fs.rmdirSync(full)
      removed++
    } catch {}
  }
  return removed
}
