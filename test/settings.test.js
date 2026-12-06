import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { defaultSettings, loadSettings, normalizeSettings, saveSettings, SETTINGS_VERSION } from '../src/main/settings.js'

function tempFile () {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'torring-settings-'))
  return path.join(dir, 'settings.json')
}

test('normalizeSettings: пустой вход даёт значения по умолчанию', () => {
  assert.deepEqual(normalizeSettings(null, 'D:\\dl'), defaultSettings('D:\\dl'))
  assert.equal(defaultSettings('D:\\dl').version, SETTINGS_VERSION)
})

test('normalizeSettings: чистит мусор в записях торрентов', () => {
  const result = normalizeSettings({
    downloadPath: 'D:\\dl',
    torrents: [
      { torrentId: 'magnet:?xt=urn:btih:abc', paused: 1, selected: [0, 2, -1, 'x', 1.5], torrentFile: 'C:\\meta\\abc.torrent' },
      { magnetURI: 'magnet:?xt=urn:btih:def' },
      { name: 'без ссылки' },
      null,
      'строка'
    ]
  }, 'C:\\default')

  assert.equal(result.downloadPath, 'D:\\dl')
  assert.equal(result.torrents.length, 2)
  assert.equal(result.torrents[0].torrentId, 'magnet:?xt=urn:btih:abc')
  assert.equal(result.torrents[0].paused, true)
  assert.deepEqual(result.torrents[0].selected, [0, 2])
  assert.equal(result.torrents[0].torrentFile, 'C:\\meta\\abc.torrent')
  assert.equal(result.torrents[1].torrentId, 'magnet:?xt=urn:btih:def')
  assert.equal(result.torrents[1].selected, null)
})

test('saveSettings/loadSettings: круговой рейс с сохранением полей', () => {
  const file = tempFile()
  const settings = {
    version: SETTINGS_VERSION,
    downloadPath: 'D:\\dl',
    torrents: [{
      torrentId: 'magnet:?xt=urn:btih:abc',
      magnetURI: 'magnet:?xt=urn:btih:abc',
      infoHash: 'abc',
      name: 'Sintel',
      path: 'D:\\dl\\Sintel',
      paused: true,
      selected: [0, 1, 3],
      addedAt: 1700000000000
    }]
  }

  saveSettings(file, settings)
  const { settings: loaded, recovered } = loadSettings(file, 'C:\\default')

  assert.equal(recovered, false)
  assert.equal(loaded.downloadPath, 'D:\\dl')
  assert.deepEqual(loaded.torrents[0].selected, [0, 1, 3])
  assert.equal(loaded.torrents[0].path, 'D:\\dl\\Sintel')
  assert.equal(loaded.torrents[0].addedAt, 1700000000000)
})

test('loadSettings: битый основной файл восстанавливается из .bak', () => {
  const file = tempFile()
  saveSettings(file, { version: SETTINGS_VERSION, downloadPath: 'D:\\first', torrents: [] })
  saveSettings(file, { version: SETTINGS_VERSION, downloadPath: 'D:\\second', torrents: [] })
  fs.writeFileSync(file, '{ битый json', 'utf8')

  const { settings, recovered } = loadSettings(file, 'C:\\default')

  assert.equal(recovered, true)
  assert.equal(settings.downloadPath, 'D:\\first')
})

test('loadSettings: нет файлов — значения по умолчанию', () => {
  const { settings, recovered } = loadSettings(tempFile(), 'C:\\default')

  assert.equal(recovered, false)
  assert.equal(settings.downloadPath, 'C:\\default')
  assert.deepEqual(settings.torrents, [])
})

test('normalizeSettings: запись только с torrentFile не теряется', () => {
  const result = normalizeSettings({
    torrents: [{ torrentFile: 'C:\\meta\\abc.torrent', infoHash: 'abc', addedAt: 1 }]
  }, 'C:\\default')

  assert.equal(result.torrents.length, 1)
  assert.equal(result.torrents[0].torrentFile, 'C:\\meta\\abc.torrent')
  assert.equal(result.torrents[0].torrentId, null)
  assert.equal(result.torrents[0].magnetURI, null)
})
