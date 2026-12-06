// Кодирование/декодирование PNG и сборка .ico без внешних зависимостей.
const zlib = require('node:zlib')

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32 (buffer) {
  let c = 0xffffffff
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk (type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const name = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0)
  return Buffer.concat([length, name, data, crc])
}

/** PNG из RGBA (8 бит на канал). */
function encodePng (size, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6

  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

/** PNG → RGBA. Поддерживает 8-битные RGB и RGBA без интерлейса. */
function decodePng (buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (!buffer.subarray(0, 8).equals(signature)) throw new Error('не PNG')

  let width = 0
  let height = 0
  let channels = 0
  const idat = []

  let offset = 8
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    offset += 12 + length

    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      const depth = data[8]
      const colorType = data[9]
      const interlace = data[12]
      if (depth !== 8) throw new Error(`глубина ${depth} не поддерживается`)
      if (interlace !== 0) throw new Error('interlace не поддерживается')
      if (colorType === 6) channels = 4
      else if (colorType === 2) channels = 3
      else throw new Error(`colorType ${colorType} не поддерживается`)
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
  }

  const raw = zlib.inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const pixels = Buffer.alloc(stride * height)
  const bpp = channels

  let pos = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++]
    const row = y * stride
    for (let x = 0; x < stride; x++) {
      const value = raw[pos++]
      const left = x >= bpp ? pixels[row + x - bpp] : 0
      const up = y > 0 ? pixels[row - stride + x] : 0
      const upLeft = y > 0 && x >= bpp ? pixels[row - stride + x - bpp] : 0
      let result
      switch (filter) {
        case 0: result = value; break
        case 1: result = value + left; break
        case 2: result = value + up; break
        case 3: result = value + ((left + up) >> 1); break
        case 4: result = value + paeth(left, up, upLeft); break
        default: throw new Error(`фильтр ${filter} не поддерживается`)
      }
      pixels[row + x] = result & 0xff
    }
  }

  if (channels === 4) return { width, height, rgba: pixels }

  const rgba = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = pixels[i * 3]
    rgba[i * 4 + 1] = pixels[i * 3 + 1]
    rgba[i * 4 + 2] = pixels[i * 3 + 2]
    rgba[i * 4 + 3] = 255
  }
  return { width, height, rgba }
}

function paeth (a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

/** Уменьшает RGBA-квадрат усреднением (box filter). */
function resizeRgba (rgba, from, to) {
  if (from === to) return rgba
  const out = Buffer.alloc(to * to * 4)
  const ratio = from / to
  for (let y = 0; y < to; y++) {
    const y0 = Math.floor(y * ratio)
    const y1 = Math.min(from, Math.floor((y + 1) * ratio))
    for (let x = 0; x < to; x++) {
      const x0 = Math.floor(x * ratio)
      const x1 = Math.min(from, Math.floor((x + 1) * ratio))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let count = 0
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const at = (sy * from + sx) * 4
          const alpha = rgba[at + 3]
          r += rgba[at] * alpha
          g += rgba[at + 1] * alpha
          b += rgba[at + 2] * alpha
          a += alpha
          count++
        }
      }
      const at = (y * to + x) * 4
      if (a === 0) continue
      out[at] = Math.round(r / a)
      out[at + 1] = Math.round(g / a)
      out[at + 2] = Math.round(b / a)
      out[at + 3] = Math.round(a / count)
    }
  }
  return out
}

// Классический BMP-кадр внутри ICO: 32-bit BGRA снизу вверх + AND-маска.
function bmpFrame (size, rgba) {
  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0)
  header.writeInt32LE(size, 4)
  header.writeInt32LE(size * 2, 8)
  header.writeUInt16LE(1, 12)
  header.writeUInt16LE(32, 14)
  header.writeUInt32LE(size * size * 4, 20)

  const xor = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y
    for (let x = 0; x < size; x++) {
      const from = (srcRow * size + x) * 4
      const to = (y * size + x) * 4
      xor[to] = rgba[from + 2]
      xor[to + 1] = rgba[from + 1]
      xor[to + 2] = rgba[from]
      xor[to + 3] = rgba[from + 3]
    }
  }

  const maskStride = Math.ceil(size / 32) * 4
  const mask = Buffer.alloc(maskStride * size)
  for (let y = 0; y < size; y++) {
    const srcRow = size - 1 - y
    for (let x = 0; x < size; x++) {
      if (rgba[(srcRow * size + x) * 4 + 3] < 128) {
        mask[y * maskStride + (x >> 3)] |= 0x80 >> (x & 7)
      }
    }
  }

  return Buffer.concat([header, xor, mask])
}

/** @param {{ size: number, rgba: Buffer }[]} frames */
function encodeIco (frames) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(frames.length, 4)

  const dir = Buffer.alloc(16 * frames.length)
  const payloads = []
  let offset = header.length + dir.length

  frames.forEach(({ size, rgba }, i) => {
    const data = bmpFrame(size, rgba)
    const at = i * 16
    dir.writeUInt8(size >= 256 ? 0 : size, at)
    dir.writeUInt8(size >= 256 ? 0 : size, at + 1)
    dir.writeUInt16LE(1, at + 4)
    dir.writeUInt16LE(32, at + 6)
    dir.writeUInt32LE(data.length, at + 8)
    dir.writeUInt32LE(offset, at + 12)
    offset += data.length
    payloads.push(data)
  })

  return Buffer.concat([header, dir, ...payloads])
}

module.exports = { encodePng, decodePng, resizeRgba, encodeIco }
