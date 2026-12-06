import assert from 'node:assert/strict'
import test from 'node:test'
import { applySelection, isEverythingSelected, selectionFromList } from '../src/main/selection.js'

function fakeTorrent (count) {
  const files = Array.from({ length: count }, () => ({ selected: false, select () { this.selected = true }, deselect () { this.selected = false } }))
  return { files }
}

test('applySelection: снимает выбор со всех и выбирает только нужные', () => {
  const torrent = fakeTorrent(4)
  torrent.files.forEach(file => { file.selected = true })

  applySelection(torrent, new Set([1, 3]))

  assert.deepEqual(torrent.files.map(file => file.selected), [false, true, false, true])
})

test('applySelection: пустой набор выключает всё', () => {
  const torrent = fakeTorrent(3)
  torrent.files.forEach(file => { file.selected = true })

  applySelection(torrent, new Set())

  assert.deepEqual(torrent.files.map(file => file.selected), [false, false, false])
})

test('selectionFromList: отбрасывает невалидные индексы', () => {
  assert.deepEqual([...selectionFromList([0, 2, 2, -1, 9, 'x', 1.5], 3)], [0, 2])
  assert.equal(selectionFromList(null, 3), null)
  assert.equal(selectionFromList(undefined, 3), null)
})

test('isEverythingSelected: null считается «всё выбрано»', () => {
  assert.equal(isEverythingSelected(null, 5), true)
  assert.equal(isEverythingSelected(new Set([0, 1, 2]), 3), true)
  assert.equal(isEverythingSelected(new Set([0]), 3), false)
})
