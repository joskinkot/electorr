import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileDirs, removeEmptyDirs, torrentRootDir } from '../src/main/paths.js'

test('torrentRootDir: многофайловая раздача — общая корневая папка', () => {
  assert.equal(torrentRootDir([
    { path: 'Series/Season 1/ep1.mkv' },
    { path: 'Series/Season 2/ep2.mkv' }
  ]), 'Series')
})

test('torrentRootDir: один файл в корне папки загрузки', () => {
  assert.equal(torrentRootDir([{ path: 'movie.mkv' }]), null)
})

test('torrentRootDir: файлы в корне без общей папки', () => {
  assert.equal(torrentRootDir([{ path: 'a.mkv' }, { path: 'b.mkv' }]), null)
})

test('torrentRootDir: разные корневые папки', () => {
  assert.equal(torrentRootDir([{ path: 'A/a.mkv' }, { path: 'B/b.mkv' }]), null)
})

test('torrentRootDir: один файл внутри папки', () => {
  assert.equal(torrentRootDir([{ path: 'Folder/movie.mkv' }]), 'Folder')
})

test('torrentRootDir: пустой список и подозрительные пути', () => {
  assert.equal(torrentRootDir([]), null)
  assert.equal(torrentRootDir(null), null)
  assert.equal(torrentRootDir([{ path: '../escape/file.mkv' }]), null)
  assert.equal(torrentRootDir([{ path: '/abs/file.mkv' }]), null)
})

test('fileDirs: каталоги файлов без корня загрузки', () => {
  assert.deepEqual(fileDirs([
    { path: 'Series/Season 1/ep1.mkv' },
    { path: 'Series/Season 2/ep2.mkv' },
    { path: 'Series/cover.jpg' }
  ]).sort(), ['Series', 'Series/Season 1', 'Series/Season 2'])

  assert.deepEqual(fileDirs([{ path: 'movie.mkv' }]), [])
  assert.deepEqual(fileDirs(null), [])
})

test('removeEmptyDirs: удаляет опустевшие каталоги, не трогает непустые', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'torring-paths-'))
  try {
    fs.mkdirSync(path.join(base, 'Series', 'Season 1'), { recursive: true })
    fs.mkdirSync(path.join(base, 'Series', 'Season 2'), { recursive: true })
    fs.writeFileSync(path.join(base, 'Series', 'Season 2', 'keep.mkv'), 'x')

    const removed = removeEmptyDirs(base, ['Series', 'Series/Season 1', 'Series/Season 2'])

    assert.equal(removed, 1)
    assert.equal(fs.existsSync(path.join(base, 'Series', 'Season 1')), false)
    assert.equal(fs.existsSync(path.join(base, 'Series', 'Season 2', 'keep.mkv')), true)
    assert.equal(fs.existsSync(base), true)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})
