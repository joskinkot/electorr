import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import createTorrent from 'create-torrent'
import parseTorrent from 'parse-torrent'
import { TorrentManager } from '../src/main/torrent-manager.js'

function waitReady (torrent, timeout = 15000) {
  if (torrent.ready) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('торрент не стал ready')), timeout)
    torrent.once('ready', () => {
      clearTimeout(timer)
      resolve()
    })
  })
}

function makeTorrentFile (baseDir) {
  fs.mkdirSync(path.join(baseDir, 'Series'), { recursive: true })
  fs.writeFileSync(path.join(baseDir, 'Series', 'ep1.mkv'), 'x'.repeat(1024))
  fs.writeFileSync(path.join(baseDir, 'Series', 'ep2.mkv'), 'y'.repeat(2048))

  return new Promise((resolve, reject) => {
    createTorrent(path.join(baseDir, 'Series'), { name: 'Series' }, (err, buffer) => {
      if (err) reject(err)
      else resolve(buffer)
    })
  })
}

test('relocateTorrents: переносит папку, сохраняет выбор и новый путь', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'torring-relocate-'))
  const oldBase = path.join(root, 'old')
  const newBase = path.join(root, 'new')
  const metadataDir = path.join(root, 'metadata')
  fs.mkdirSync(oldBase, { recursive: true })

  const buffer = await makeTorrentFile(oldBase)
  const parsed = await parseTorrent(buffer)
  const torrentFile = path.join(root, 'series.torrent')
  fs.writeFileSync(torrentFile, buffer)

  const manager = new TorrentManager({ downloadPath: oldBase, metadataDir })
  await manager.init()

  try {
    await manager.add({
      filePath: torrentFile,
      path: oldBase,
      selected: [1]
    })
    await waitReady(await manager.client.get(parsed.infoHash))

    const result = await manager.relocateTorrents(newBase)

    assert.deepEqual(result.moved, ['Series'])
    assert.deepEqual(result.skipped, [])
    assert.equal(fs.existsSync(path.join(newBase, 'Series', 'ep1.mkv')), true)
    assert.equal(fs.existsSync(path.join(newBase, 'Series', 'ep2.mkv')), true)
    assert.equal(fs.existsSync(path.join(oldBase, 'Series')), false)
    assert.equal(manager.downloadPath, newBase)

    const restore = await manager.client.get(parsed.infoHash)
    await waitReady(restore)
    assert.equal(restore.path, newBase)
    assert.deepEqual([...manager.selectionFor(restore)].sort(), [1])
    assert.equal(restore.files[0].path, path.join('Series', 'ep1.mkv'))
  } finally {
    await manager.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('relocateTorrents: не переносит торрент без метаданных', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'torring-relocate-skip-'))
  const oldBase = path.join(root, 'old')
  const newBase = path.join(root, 'new')
  fs.mkdirSync(oldBase, { recursive: true })

  const manager = new TorrentManager({ downloadPath: oldBase, metadataDir: path.join(root, 'metadata') })
  await manager.init()

  try {
    // magnet без пиров: infoHash есть, метаданных нет.
    await manager.add({
      magnet: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567',
      path: oldBase,
      paused: true
    })

    const result = await manager.relocateTorrents(newBase)
    assert.deepEqual(result.moved, [])
    assert.equal(result.skipped.length, 1)
    assert.match(result.skipped[0].reason, /метаданные/i)
  } finally {
    await manager.destroy()
    fs.rmSync(root, { recursive: true, force: true })
  }
})
