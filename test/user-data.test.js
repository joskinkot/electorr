import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ensureWritableDir, migratePortableData, resolveMetadataFile } from '../src/main/user-data.js'

function tempRoot () {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'torring-user-data-'))
}

test('ensureWritableDir: создаёт каталог и проверяет запись', () => {
  const root = tempRoot()
  try {
    assert.equal(ensureWritableDir(path.join(root, 'data', 'profile')), true)
    assert.equal(fs.existsSync(path.join(root, 'data', 'profile')), true)

    const file = path.join(root, 'file.txt')
    fs.writeFileSync(file, 'x')
    assert.equal(ensureWritableDir(path.join(file, 'data')), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('migratePortableData: копирует настройки и кэш, делает torrentFile относительным', () => {
  const root = tempRoot()
  const legacy = path.join(root, 'appdata', 'torring')
  const data = path.join(root, 'data')
  fs.mkdirSync(path.join(legacy, 'torrents'), { recursive: true })
  fs.writeFileSync(path.join(legacy, 'torrents', 'abc.torrent'), 'meta')
  fs.writeFileSync(path.join(legacy, 'settings.json'), JSON.stringify({
    version: 2,
    downloadPath: 'C:\\Downloads\\torring',
    torrents: [{
      torrentId: 'magnet:?xt=urn:btih:abc',
      infoHash: 'abc',
      torrentFile: path.join(legacy, 'torrents', 'abc.torrent'),
      path: 'C:\\Downloads\\torring'
    }]
  }))
  fs.writeFileSync(path.join(legacy, 'settings.json.bak'), '{"version":2}')

  const settingsFile = path.join(data, 'settings.json')
  const metadataDir = path.join(data, 'torrents')

  try {
    assert.equal(migratePortableData({ settingsFile, metadataDir, sources: [legacy] }), true)

    const migrated = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    assert.equal(migrated.torrents[0].torrentFile, 'abc.torrent')
    assert.equal(fs.readFileSync(path.join(metadataDir, 'abc.torrent'), 'utf8'), 'meta')
    assert.equal(fs.existsSync(`${settingsFile}.bak`), true)
    // Старые данные остаются на месте.
    assert.equal(fs.existsSync(path.join(legacy, 'settings.json')), true)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('migratePortableData: берёт первый источник с настройками', () => {
  const root = tempRoot()
  const current = path.join(root, 'appdata', 'torring')
  const legacy = path.join(root, 'appdata', 'torr')
  const data = path.join(root, 'data')
  fs.mkdirSync(current, { recursive: true })
  fs.mkdirSync(legacy, { recursive: true })
  fs.writeFileSync(path.join(current, 'settings.json'), '{"version":2,"marker":"current"}')
  fs.writeFileSync(path.join(legacy, 'settings.json'), '{"version":2,"marker":"legacy"}')

  const settingsFile = path.join(data, 'settings.json')
  try {
    assert.equal(migratePortableData({
      settingsFile,
      metadataDir: path.join(data, 'torrents'),
      sources: [path.join(root, 'missing'), current, legacy]
    }), true)
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).marker, 'current')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('migratePortableData: не перезаписывает существующие настройки', () => {
  const root = tempRoot()
  const legacy = path.join(root, 'legacy')
  const data = path.join(root, 'data')
  fs.mkdirSync(legacy)
  fs.mkdirSync(data)
  fs.writeFileSync(path.join(legacy, 'settings.json'), '{"version":2,"marker":"legacy"}')
  fs.writeFileSync(path.join(data, 'settings.json'), '{"version":2,"marker":"current"}')

  try {
    assert.equal(migratePortableData({
      settingsFile: path.join(data, 'settings.json'),
      metadataDir: path.join(data, 'torrents'),
      sources: [legacy]
    }), false)
    assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')).marker, 'current')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('resolveMetadataFile: относительное имя, абсолютный путь и пустое значение', () => {
  const metadataDir = path.join('C:', 'app', 'data', 'torrents')
  assert.equal(resolveMetadataFile(metadataDir, 'abc.torrent'), path.join(metadataDir, 'abc.torrent'))
  assert.equal(resolveMetadataFile(metadataDir, 'C:\\old\\abc.torrent'), 'C:\\old\\abc.torrent')
  assert.equal(resolveMetadataFile(metadataDir, null), null)
  assert.equal(resolveMetadataFile(metadataDir, ''), null)
  assert.equal(resolveMetadataFile(null, 'abc.torrent'), null)
})
