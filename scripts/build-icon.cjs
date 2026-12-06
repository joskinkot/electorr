// Собирает build/icon.png и build/icon.ico из исходников build/torrent*.png.
// Для каждого размера берётся родной файл; чего нет — уменьшается из большего.
// Запуск: npm run icon
const fs = require('node:fs')
const path = require('node:path')
const { encodePng, decodePng, resizeRgba, encodeIco } = require('./icon-lib.cjs')

const ROOT = path.resolve(__dirname, '..')
const BUILD = path.join(ROOT, 'build')
const SIZES = [16, 24, 32, 48, 64, 128, 256]

/**
 * Убирает впечатанную шахматку «прозрачности»: в исходниках серая сетка
 * (примерно #dedede) лежит поверх белой плашки. Серые нейтральные пиксели
 * этой яркости заменяются белым, цветные (магнит, фон) не трогаем.
 */
function cleanCheckerboard (rgba) {
  let changed = 0
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i]
    const g = rgba[i + 1]
    const b = rgba[i + 2]
    if (rgba[i + 3] !== 255) continue
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    if (max - min <= 3 && min >= 205 && max <= 238) {
      rgba[i] = 255
      rgba[i + 1] = 255
      rgba[i + 2] = 255
      changed++
    }
  }
  return changed
}

const sources = fs.readdirSync(BUILD)
  .filter(name => /^torrent.*\.png$/i.test(name))
  .map(name => {
    const { width, height, rgba } = decodePng(fs.readFileSync(path.join(BUILD, name)))
    if (width !== height) throw new Error(`${name}: не квадрат (${width}x${height})`)
    return { name, size: width, rgba }
  })
  .sort((a, b) => a.size - b.size)

if (sources.length === 0) {
  throw new Error('Нет исходников build/torrent*.png')
}

for (const source of sources) {
  const changed = cleanCheckerboard(source.rgba)
  console.log(`${source.name}: ${source.size}x${source.size}, убрано пикселей шахматки ${changed}`)
}

const largest = sources[sources.length - 1]

const frames = SIZES.map(size => {
  const exact = sources.find(source => source.size === size)
  if (exact) return { size, rgba: exact.rgba }

  const bigger = sources.find(source => source.size > size) || largest
  return { size, rgba: resizeRgba(bigger.rgba, bigger.size, size) }
})

const png = encodePng(largest.size, largest.rgba)
fs.writeFileSync(path.join(BUILD, 'icon.png'), png)

const ico = encodeIco(frames)
fs.writeFileSync(path.join(BUILD, 'icon.ico'), ico)

console.log(`build/icon.png — ${largest.size}x${largest.size}, ${(png.length / 1024).toFixed(1)} КБ`)
console.log(`build/icon.ico — ${SIZES.join(', ')}, ${(ico.length / 1024).toFixed(1)} КБ`)
