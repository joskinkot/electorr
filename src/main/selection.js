/**
 * Пересобирает выбор файлов торрента.
 *
 * Куски (pieces) на границах файлов общие, поэтому простой `file.deselect()`
 * у соседнего файла отрезает куски, которые нужны выбранным. Надёжный способ —
 * снять выбор целиком и заново выбрать нужные файлы.
 */
export function applySelection (torrent, set) {
  torrent.files.forEach(file => file.deselect())
  torrent.files.forEach((file, index) => {
    if (set.has(index)) file.select()
  })
}

/** Превращает сохранённый список индексов в Set, отбрасывая мусор. */
export function selectionFromList (list, fileCount) {
  if (!Array.isArray(list)) return null
  const set = new Set()
  for (const index of list) {
    if (Number.isInteger(index) && index >= 0 && index < fileCount) set.add(index)
  }
  return set
}

/** Все файлы выбраны? */
export function isEverythingSelected (set, fileCount) {
  return !set || set.size === fileCount
}
