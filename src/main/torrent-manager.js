import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import WebTorrent from 'webtorrent'
import { applySelection, selectionFromList, isEverythingSelected } from './selection.js'
import { fileDirs, removeEmptyDirs, torrentRootDir } from './paths.js'

const MEDIA_RE = /\.(mp4|m4v|webm|mkv|mov|ogv|ogm|mp3|flac|wav|m4a|aac|opus|oga|weba)$/i
const IMAGE_RE = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i

// Разбор magnet/файла в webtorrent асинхронный, поэтому infoHash появляется
// не сразу после client.add(). Ждём событие `infoHash`, иначе add() вернёт
// undefined и UI не сможет выбрать только что добавленный торрент.
const INFO_HASH_TIMEOUT = 15000

function waitForInfoHash (torrent) {
  if (torrent.infoHash) return Promise.resolve(torrent.infoHash)

  return new Promise((resolve, reject) => {
    let timer = null
    const cleanup = () => {
      clearTimeout(timer)
      torrent.removeListener('infoHash', onInfoHash)
      torrent.removeListener('error', onError)
      torrent.removeListener('close', onClose)
    }
    const onInfoHash = () => { cleanup(); resolve(torrent.infoHash) }
    const onError = err => { cleanup(); reject(err) }
    const onClose = () => { cleanup(); reject(new Error('Торрент закрыт до разбора ссылки')) }

    timer = setTimeout(() => {
      cleanup()
      reject(new Error('Таймаут разбора ссылки на торрент'))
    }, INFO_HASH_TIMEOUT)
    if (timer.unref) timer.unref()

    torrent.once('infoHash', onInfoHash)
    torrent.once('error', onError)
    torrent.once('close', onClose)
  })
}

/** Свободное место на разделе, где лежит `dir` (в байтах), либо null. */
function freeSpace (dir) {
  try {
    const stat = fs.statfsSync(dir)
    return stat.bavail * stat.bsize
  } catch {
    return null
  }
}

/**
 * Перемещает файл или папку. В пределах одного диска — rename, между дисками —
 * копирование с проверкой свободного места и последующим удалением исходника.
 *
 * @param {string} src
 * @param {string} dst
 * @param {number} expectedSize приблизительный размер для проверки места
 */
function movePath (src, dst, expectedSize = 0) {
  try {
    fs.renameSync(src, dst)
    return
  } catch (err) {
    if (err.code !== 'EXDEV') throw err
  }

  const free = freeSpace(path.dirname(dst))
  if (free !== null && expectedSize > 0 && free < expectedSize) {
    throw new Error('в новой папке недостаточно свободного места')
  }
  fs.cpSync(src, dst, { recursive: true, preserveTimestamps: true })
  fs.rmSync(src, { recursive: true, force: true })
}

/**
 * Обёртка над WebTorrent: жизненный цикл торрентов, стриминг-сервер,
 * выбор файлов и сериализация состояния для рендерера.
 */
export class TorrentManager extends EventEmitter {
  constructor ({ downloadPath, metadataDir = null }) {
    super()
    this.downloadPath = downloadPath
    this.port = null
    this.server = null
    // uTP отключён: utp-native роняет процесс Electron при выходе (0xC0000005).
    this.client = new WebTorrent({ maxConns: 100, utp: false })

    /** @type {Map<string, Set<number>>} выбранные файлы по infoHash */
    this.selections = new Map()
    /** Куда складывать .torrent-метаданные для восстановления без сети. */
    this.metadataDir = metadataDir
    /** infoHash, чьи метаданные уже лежат на диске. */
    this.cachedMetadata = new Set()
    /** Идёт перенос файлов в новую папку — настройки пока не сохраняем. */
    this.migrating = false
    /** @type {Promise<unknown>|null} текущий перенос (для ожидания при выходе) */
    this.migratePromise = null
  }

  async init () {
    this.client.on('error', err => this.emit('fatal', err))
    this.client.on('warning', err => this.emit('warning', err))

    // Локальный HTTP-сервер для стриминга файлов в плеер (Range-запросы поддержаны).
    this.server = this.client.createServer({ hostname: '127.0.0.1' })
    await new Promise((resolve, reject) => {
      this.server.server.once('error', reject)
      this.server.server.listen(0, '127.0.0.1', () => resolve(undefined))
    })
    const address = this.server.server.address()
    this.port = address && typeof address === 'object' ? address.port : null
  }

  setDownloadPath (dir) {
    this.downloadPath = dir
  }

  /**
   * Добавляет торрент. `path` — папка, в которую торрент пишет файлы
   * (у каждого торрента своя, чтобы смена глобальной папки не ломала старые).
   * `selected` — сохранённый список индексов файлов для восстановления.
   */
  async add ({ magnet = null, filePath = null, paused = false, path: targetPath = null, selected = null, addedAt = Date.now() }) {
    let torrentId
    if (filePath) {
      torrentId = fs.readFileSync(filePath)
    } else {
      torrentId = String(magnet || '').trim()
      if (!torrentId) throw new Error('Пустая ссылка')
    }

    const duplicate = await this.client.get(torrentId).catch(() => null)
    if (duplicate) throw new Error('Этот торрент уже добавлен')

    const dir = targetPath || this.downloadPath
    fs.mkdirSync(dir, { recursive: true })

    const torrent = this.client.add(torrentId, { path: dir, paused })
    torrent._addedAt = addedAt
    torrent._restoreSelection = Array.isArray(selected) ? selected : null

    let infoHash
    try {
      infoHash = await waitForInfoHash(torrent)
    } catch (err) {
      torrent.destroy()
      const message = String(err?.message || err)
      const duplicate = /duplicate torrent/i.test(message)
      if (!duplicate) console.warn('Не удалось добавить торрент:', message)
      throw new Error(
        duplicate ? 'Этот торрент уже добавлен' : 'Не удалось разобрать ссылку на торрент',
        { cause: err }
      )
    }

    // Для .torrent-файла сразу кэшируем метаданные: даже если торрент не успеет
    // стать ready, при следующем запуске не придётся искать пиров.
    if (filePath) this.cacheMetadata(infoHash, torrentId)

    torrent.on('error', err => {
      this.emit('torrent-error', {
        name: torrent.name || torrent.infoHash || 'торрент',
        message: err.message
      })
    })
    torrent.on('ready', () => {
      const saved = torrent._restoreSelection
      torrent._restoreSelection = null
      if (saved) {
        const set = selectionFromList(saved, torrent.files.length)
        this.selections.set(torrent.infoHash, set)
        applySelection(torrent, set)
      } else if (!this.selections.has(torrent.infoHash)) {
        this.selections.set(torrent.infoHash, new Set(torrent.files.map((_, i) => i)))
      }
      this.emit('changed')
    })
    torrent.on('done', () => this.emit('changed'))
    torrent.on('idle', () => this.emit('changed'))

    return { infoHash }
  }

  async remove (infoHash, deleteFiles = false) {
    const torrent = await this.client.get(infoHash)
    if (!torrent) return false
    const base = torrent.path || this.downloadPath
    const dirs = deleteFiles ? fileDirs(torrent.files) : []
    await new Promise(resolve => torrent.destroy({ destroyStore: !!deleteFiles }, () => resolve(undefined)))
    if (deleteFiles) removeEmptyDirs(base, dirs)
    this.selections.delete(infoHash)
    this.removeMetadata(infoHash)
    this.emit('changed')
    return true
  }

  /**
   * Переносит данные всех готовых торрентов в новую папку и добавляет их
   * обратно с новым путём. Папка каждого торрента определяется по общему
   * корню его файлов (`Series/...` → `Series`).
   *
   * Перенос идёт по одному торренту: остановка, перемещение, повторное
   * добавление с сохранением выбора файлов и состояния паузы. При ошибке
   * файлы возвращаются на место, торрент восстанавливается по старому пути.
   *
   * @param {string} newBase
   * @returns {Promise<{moved: string[], skipped: Array<{name: string, reason: string}>}>}
   */
  async relocateTorrents (newBase) {
    const result = { moved: [], skipped: [] }
    if (!newBase) throw new Error('Не указана новая папка загрузок')

    const run = async () => {
      this.migrating = true
      fs.mkdirSync(newBase, { recursive: true })

      const targets = this.client.torrents.filter(torrent => !torrent.destroyed && torrent.infoHash)
      for (const torrent of targets) {
        const name = torrent.name || torrent.infoHash.slice(0, 16)
        const rawRoot = torrent.ready
          ? (torrentRootDir(torrent.files) ||
            (torrent.files.length === 1 ? String(torrent.files[0].path) : null))
          : null
        // Имя должно быть одним сегментом: не даём торренту увести перенос за пределы папок.
        const root = rawRoot && !/[\\/]/.test(rawRoot) && rawRoot !== '.' && rawRoot !== '..'
          ? rawRoot
          : null

        if (!root) {
          result.skipped.push({ name, reason: 'метаданные ещё не получены' })
          continue
        }

        const base = torrent.path || this.downloadPath
        const sameDir = path.resolve(base) === path.resolve(newBase) ||
          (process.platform === 'win32' && path.resolve(base).toLowerCase() === path.resolve(newBase).toLowerCase())
        if (sameDir) continue

        const src = path.join(base, root)
        const dst = path.join(newBase, root)
        if (!fs.existsSync(src)) {
          result.skipped.push({ name, reason: 'файлы не найдены на диске' })
          continue
        }
        if (fs.existsSync(dst)) {
          result.skipped.push({ name, reason: `в новой папке уже есть «${root}»` })
          continue
        }

        // Метаданные кэшируем заранее, чтобы вернуть торрент без сети.
        if (torrent.metadata) this.cacheMetadata(torrent.infoHash, torrent.metadata)
        const torrentFile = this.cachedMetadataFile(torrent.infoHash)
        const magnet = torrent.magnetURI || torrent.infoHash
        const selected = this.selectionFor(torrent)
        const selectedList = selected ? [...selected].sort((a, b) => a - b) : null
        const wasPaused = !!torrent.paused
        const addedAt = torrent._addedAt
        const size = torrent.length || 0

        await new Promise(resolve => torrent.destroy(() => resolve(undefined)))

        const reAdd = targetPath => this.add({
          ...(torrentFile ? { filePath: torrentFile } : { magnet }),
          path: targetPath,
          paused: wasPaused,
          selected: selectedList,
          addedAt
        })

        try {
          movePath(src, dst, size)
        } catch (err) {
          result.skipped.push({ name, reason: err.message })
          try {
            await reAdd(base)
          } catch (readdErr) {
            console.warn('Не удалось вернуть торрент после ошибки переноса:', readdErr.message)
          }
          continue
        }

        try {
          await reAdd(newBase)
          result.moved.push(name)
        } catch (err) {
          // Возвращаем файлы и торрент на старое место, чтобы не потерять данные.
          try {
            movePath(dst, src, size)
            await reAdd(base)
          } catch (rollbackErr) {
            console.warn('Не удалось откатить перенос торрента:', rollbackErr.message)
          }
          result.skipped.push({ name, reason: `не удалось добавить торрент: ${err.message}` })
        }
      }

      this.downloadPath = newBase
    }

    this.migratePromise = run()
    try {
      await this.migratePromise
    } finally {
      this.migrating = false
      this.migratePromise = null
      this.emit('changed')
    }
    return result
  }

  async setPaused (infoHash, paused) {
    const torrent = await this.client.get(infoHash)
    if (!torrent) return false
    if (paused) torrent.pause()
    else torrent.resume()
    this.emit('changed')
    return true
  }

  async setFileSelected (infoHash, index, selected) {
    const torrent = await this.client.get(infoHash)
    if (!torrent) return false
    const file = torrent.files[index]
    if (!file) return false

    const set = new Set(this.selections.get(infoHash) || torrent.files.map((_, i) => i))
    if (selected) set.add(index)
    else set.delete(index)

    applySelection(torrent, set)
    this.selections.set(infoHash, set)
    this.emit('changed')
    return true
  }

  async setAllFilesSelected (infoHash, selected) {
    const torrent = await this.client.get(infoHash)
    if (!torrent) return false
    const set = selected ? new Set(torrent.files.map((_, i) => i)) : new Set()
    applySelection(torrent, set)
    this.selections.set(infoHash, set)
    this.emit('changed')
    return true
  }

  /** Каталог, в который торрент реально пишет файлы (у каждого свой path). */
  async folderFor (infoHash) {
    const torrent = await this.client.get(infoHash)
    if (!torrent) return null
    const base = torrent.path || this.downloadPath
    const root = torrentRootDir(torrent.files)
    return root ? path.join(base, root) : base
  }

  /** Сохранённый выбор файлов: из памяти или из ещё не применённого restore. */
  selectionFor (torrent) {
    const saved = this.selections.get(torrent.infoHash)
    if (saved) return saved
    if (Array.isArray(torrent._restoreSelection)) return new Set(torrent._restoreSelection)
    return null
  }

  /** Кладёт метаданные торрента на диск, чтобы восстановить его без сети. */
  cacheMetadata (infoHash, buffer) {
    if (!this.metadataDir || !infoHash || !buffer) return null
    const file = path.join(this.metadataDir, `${infoHash}.torrent`)
    if (this.cachedMetadata.has(infoHash)) return file
    try {
      if (!fs.existsSync(file)) {
        fs.mkdirSync(this.metadataDir, { recursive: true })
        fs.writeFileSync(file, buffer)
      }
      this.cachedMetadata.add(infoHash)
      return file
    } catch (err) {
      console.warn('Не удалось сохранить метаданные торрента:', err.message)
      return null
    }
  }

  removeMetadata (infoHash) {
    if (!this.metadataDir || !infoHash) return
    this.cachedMetadata.delete(infoHash)
    try {
      fs.rmSync(path.join(this.metadataDir, `${infoHash}.torrent`), { force: true })
    } catch {}
  }

  /** Путь к уже сохранённым метаданным торрента (или null). */
  cachedMetadataFile (infoHash) {
    if (!this.metadataDir || !infoHash || !this.cachedMetadata.has(infoHash)) return null
    return path.join(this.metadataDir, `${infoHash}.torrent`)
  }

  /** Записи для восстановления после перезапуска. */
  persisted () {
    return this.client.torrents
      .filter(torrent => !torrent.destroyed && torrent.infoHash)
      .map(torrent => {
        // Пока торрент не ready, выбор берём из отложенного _restoreSelection,
        // иначе пауза/выход до получения метаданных затрёт его на «все файлы».
        const set = this.selectionFor(torrent)
        const everything = !set || (torrent.files.length > 0 && isEverythingSelected(set, torrent.files.length))
        const metadataFile = (torrent.ready && this.cacheMetadata(torrent.infoHash, torrent.metadata)) ||
          this.cachedMetadataFile(torrent.infoHash)
        return {
          torrentId: torrent.magnetURI || torrent.infoHash,
          magnetURI: torrent.magnetURI || null,
          infoHash: torrent.infoHash,
          name: torrent.name || null,
          path: torrent.path || this.downloadPath,
          paused: !!torrent.paused,
          // Только имя файла: папка data может переехать вместе с приложением.
          torrentFile: metadataFile ? path.basename(metadataFile) : null,
          selected: everything ? null : [...set].sort((a, b) => a - b),
          addedAt: torrent._addedAt || Date.now()
        }
      })
  }

  snapshot () {
    return {
      port: this.port,
      downloadPath: this.downloadPath,
      stats: {
        downloadSpeed: this.client.downloadSpeed,
        uploadSpeed: this.client.uploadSpeed,
        progress: this.client.progress,
        ratio: this.client.ratio
      },
      torrents: this.client.torrents
        .filter(torrent => !torrent.destroyed && torrent.infoHash)
        .map(torrent => this.serialize(torrent))
    }
  }

  serialize (torrent) {
    const selected = this.selections.get(torrent.infoHash)
    const files = (torrent.files || []).map((file, index) => ({
      index,
      name: file.name,
      path: file.path,
      displayPath: String(file.path).replace(/\\/g, '/'),
      length: file.length,
      downloaded: file.downloaded || 0,
      progress: file.progress || 0,
      selected: selected ? selected.has(index) : true,
      media: MEDIA_RE.test(file.name),
      image: IMAGE_RE.test(file.name),
      streamUrl: this.streamUrlFor(file)
    }))

    return {
      infoHash: torrent.infoHash || null,
      name: torrent.name || (torrent.infoHash ? torrent.infoHash.slice(0, 16) : 'Получение метаданных…'),
      magnetURI: torrent.magnetURI || null,
      ready: !!torrent.ready,
      progress: torrent.progress || 0,
      downloaded: torrent.downloaded || 0,
      uploaded: torrent.uploaded || 0,
      downloadSpeed: torrent.downloadSpeed || 0,
      uploadSpeed: torrent.uploadSpeed || 0,
      numPeers: torrent.numPeers || 0,
      length: torrent.length || 0,
      ratio: torrent.ratio || 0,
      done: !!torrent.done,
      paused: !!torrent.paused,
      timeRemaining: torrent.timeRemaining ?? null,
      path: torrent.path || this.downloadPath,
      announce: torrent.announce || [],
      created: torrent.created ? new Date(torrent.created).toISOString() : null,
      comment: torrent.comment || null,
      files
    }
  }

  streamUrlFor (file) {
    try {
      return `http://127.0.0.1:${this.port}${file.streamURL}`
    } catch {
      return null
    }
  }

  async destroy () {
    if (this.server) {
      try { this.server.close() } catch {}
    }
    await new Promise(resolve => this.client.destroy(() => resolve(undefined)))
  }
}
