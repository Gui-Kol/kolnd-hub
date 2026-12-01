/*
 * Gera os icones do Kolnd Hub a partir das artes-mestras do autor:
 * resources/icon-source.png (app) e resources/tray-source.png (bandeja),
 * ambos PNG RGBA 8-bit, 500x500. Node builtins apenas.
 *
 * Saida em resources/:
 *   - icon.ico         (app/instalador; entradas PNG 16,24,32,48,64,128,256)
 *   - icon.png         (app; 256x256, arte completa recortada no bbox)
 *   - tray-icon.png    (bandeja; 32x32, recorte pequeno do K)
 *   - tray-icon@2x.png (bandeja HiDPI; 64x64, recorte pequeno do K)
 *
 * Tamanhos pequenos (16/24 do ICO e a bandeja) usam um recorte proprio da arte
 * simplificada (o K, sem o aro prateado) preenchendo 96% do quadrado: em
 * 16-32 px a arte completa com engrenagens e margem transparente fica
 * ilegivel. De 32 px para cima o ICO usa a arte completa recortada no bbox
 * alpha (sem margem). O consumidor (src/main/index.ts) continua lendo apenas
 * os arquivos da bandeja via nativeImage.createFromPath.
 *
 * Reamostragem por area (box/area average) com alpha premultiplicado,
 * aplicada de forma separavel nos eixos X e Y.
 * Rodar: node scripts/generate-icons.cjs
 */
'use strict'

const { deflateSync, inflateSync } = require('node:zlib')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { basename, join } = require('node:path')

const ROOT = join(__dirname, '..')
const OUT_DIR = join(ROOT, 'resources')
const SOURCE = join(OUT_DIR, 'icon-source.png')
const TRAY_SOURCE = join(OUT_DIR, 'tray-source.png')

// Ordem das entradas do ICO: ascendente, igual ao artefato anterior do Hub.
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

// ---------------------------------------------------------------------------
// Decoder PNG minimo: RGBA 8 bits (tipo de cor 6), sem interlace, filtros 0-4.
// ---------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function paeth(left, up, upLeft) {
  const p = left + up - upLeft
  const pa = Math.abs(p - left)
  const pb = Math.abs(p - up)
  const pc = Math.abs(p - upLeft)
  if (pa <= pb && pa <= pc) return left
  return pb <= pc ? up : upLeft
}

function decodePng(buf, sourceName) {
  if (buf.length < PNG_SIGNATURE.length || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('[generate-icons] arquivo nao e um PNG valido: ' + sourceName)
  }

  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let sawIhdr = false
  let sawIend = false
  const idatChunks = []

  let offset = 8
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset)
    if (offset + 12 + len > buf.length) {
      throw new Error('[generate-icons] PNG truncado em ' + sourceName)
    }
    const type = buf.toString('ascii', offset + 4, offset + 8)
    const data = buf.subarray(offset + 8, offset + 8 + len)

    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
      sawIhdr = true
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      sawIend = true
      break
    }

    offset += 12 + len
  }

  if (!sawIhdr || !sawIend) {
    throw new Error('[generate-icons] PNG invalido: faltam chunks IHDR/IDAT/IEND')
  }
  if (bitDepth !== 8 || colorType !== 6) {
    throw new Error(
      '[generate-icons] PNG nao suportado em ' +
        sourceName +
        ': bit depth ' +
        bitDepth +
        ', color type ' +
        colorType +
        '. Esperado RGBA 8-bit (color type 6).'
    )
  }
  if (interlace !== 0) {
    throw new Error(
      '[generate-icons] PNG entrelacado nao suportado em ' + sourceName + '; salve sem interlace'
    )
  }
  if (idatChunks.length === 0) {
    throw new Error('[generate-icons] PNG sem dados IDAT')
  }
  if (width <= 0 || height <= 0) {
    throw new Error('[generate-icons] dimensoes invalidas no PNG: ' + width + 'x' + height)
  }

  const stride = width * 4
  const expected = (stride + 1) * height
  const raw = inflateSync(Buffer.concat(idatChunks))
  if (raw.length < expected) {
    throw new Error(
      '[generate-icons] dados PNG incompletos: esperado ' + expected + ' bytes, veio ' + raw.length
    )
  }

  const pixels = Buffer.alloc(stride * height)
  const bpp = 4
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1)
    const outStart = y * stride
    const filter = raw[rowStart]
    for (let x = 0; x < stride; x += 1) {
      const value = raw[rowStart + 1 + x]
      const left = x >= bpp ? pixels[outStart + x - bpp] : 0
      const up = y > 0 ? pixels[outStart - stride + x] : 0
      const upLeft = y > 0 && x >= bpp ? pixels[outStart - stride + x - bpp] : 0

      let predictor
      switch (filter) {
        case 0:
          predictor = 0
          break
        case 1:
          predictor = left
          break
        case 2:
          predictor = up
          break
        case 3:
          predictor = (left + up) >> 1
          break
        case 4:
          predictor = paeth(left, up, upLeft)
          break
        default:
          throw new Error('[generate-icons] filtro PNG nao suportado: ' + filter)
      }

      pixels[outStart + x] = (value + predictor) & 0xff
    }
  }

  return { width, height, data: pixels }
}

// ---------------------------------------------------------------------------
// Reamostragem por area, separavel por eixo, alpha premultiplicado.
// ---------------------------------------------------------------------------

function clampByte(value) {
  if (value < 0) return 0
  if (value > 255) return 255
  return Math.round(value)
}

function resample(source, dstWidth, dstHeight) {
  const { width: srcWidth, height: srcHeight, data: src } = source

  // Passo horizontal: srcWidth x srcHeight -> dstWidth x srcHeight.
  const tmp = new Float64Array(dstWidth * srcHeight * 4)
  const scaleX = srcWidth / dstWidth
  for (let y = 0; y < srcHeight; y += 1) {
    for (let dx = 0; dx < dstWidth; dx += 1) {
      const x0 = dx * scaleX
      const x1 = x0 + scaleX
      const sx0 = Math.max(0, Math.floor(x0))
      const sx1 = Math.min(srcWidth, Math.ceil(x1))

      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let total = 0

      for (let sx = sx0; sx < sx1; sx += 1) {
        const weight = Math.min(x1, sx + 1) - Math.max(x0, sx)
        if (weight <= 0) continue
        const i = (y * srcWidth + sx) * 4
        const alpha = src[i + 3] / 255
        r += src[i] * alpha * weight
        g += src[i + 1] * alpha * weight
        b += src[i + 2] * alpha * weight
        a += alpha * weight
        total += weight
      }

      if (total > 0) {
        const o = (y * dstWidth + dx) * 4
        tmp[o] = r / total
        tmp[o + 1] = g / total
        tmp[o + 2] = b / total
        tmp[o + 3] = a / total
      }
    }
  }

  // Passo vertical: dstWidth x srcHeight -> dstWidth x dstHeight.
  const out = Buffer.alloc(dstWidth * dstHeight * 4)
  const scaleY = srcHeight / dstHeight
  for (let dy = 0; dy < dstHeight; dy += 1) {
    const y0 = dy * scaleY
    const y1 = y0 + scaleY
    const sy0 = Math.max(0, Math.floor(y0))
    const sy1 = Math.min(srcHeight, Math.ceil(y1))

    for (let x = 0; x < dstWidth; x += 1) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let total = 0

      for (let sy = sy0; sy < sy1; sy += 1) {
        const weight = Math.min(y1, sy + 1) - Math.max(y0, sy)
        if (weight <= 0) continue
        const i = (sy * dstWidth + x) * 4
        r += tmp[i] * weight
        g += tmp[i + 1] * weight
        b += tmp[i + 2] * weight
        a += tmp[i + 3] * weight
        total += weight
      }

      const o = (dy * dstWidth + x) * 4
      if (total > 0 && a > 0) {
        const alpha = a / total
        out[o] = clampByte(r / a)
        out[o + 1] = clampByte(g / a)
        out[o + 2] = clampByte(b / a)
        out[o + 3] = clampByte(alpha * 255)
        if (out[o + 3] === 0) {
          out[o] = 0
          out[o + 1] = 0
          out[o + 2] = 0
        }
      }
    }
  }

  return out
}

// ---------------------------------------------------------------------------
// Recorte e composicao das variantes pequenas.
// ---------------------------------------------------------------------------

// Recorte do K em tray-source.png: remove o aro prateado que some no tamanho
// real da bandeja. Fracoes do quadrado, viram 55,55,390,390 em 500x500.
const SMALL_CROP = { x: 0.11, y: 0.11, w: 0.78, h: 0.78 }

// Retangulo dos pixels visiveis. Tira a margem transparente da arte completa
// antes de reduzir, para o desenho ocupar mais pixels no icone final.
function alphaBBox(source) {
  const { width, height, data } = source
  const threshold = 8
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] > threshold) {
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    throw new Error('[generate-icons] arte sem pixels visiveis para recortar')
  }
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
}

function cropSource(source, rect) {
  const { width, data } = source
  const out = Buffer.alloc(rect.w * rect.h * 4)
  for (let y = 0; y < rect.h; y += 1) {
    const start = ((rect.y + y) * width + rect.x) * 4
    data.copy(out, y * rect.w * 4, start, start + rect.w * 4)
  }
  return { width: rect.w, height: rect.h, data: out }
}

function cropByFraction(source, fraction) {
  return cropSource(source, {
    x: Math.round(source.width * fraction.x),
    y: Math.round(source.height * fraction.y),
    w: Math.round(source.width * fraction.w),
    h: Math.round(source.height * fraction.h)
  })
}

// Escala a arte preservando a proporcao ate o maior lado ocupar `fill` do
// quadrado e centraliza sobre fundo transparente. O preenchimento alto e o que
// mantem o desenho legivel nos tamanhos pequenos.
function fitSquare(source, size, fill = 0.96) {
  const target = Math.max(1, Math.round(size * fill))
  const scale = target / Math.max(source.width, source.height)
  const dstWidth = Math.max(1, Math.round(source.width * scale))
  const dstHeight = Math.max(1, Math.round(source.height * scale))
  const scaled = resample(source, dstWidth, dstHeight)
  const out = Buffer.alloc(size * size * 4)
  const offsetX = Math.floor((size - dstWidth) / 2)
  const offsetY = Math.floor((size - dstHeight) / 2)
  for (let y = 0; y < dstHeight; y += 1) {
    scaled.copy(
      out,
      ((offsetY + y) * size + offsetX) * 4,
      y * dstWidth * 4,
      (y + 1) * dstWidth * 4
    )
  }
  return out
}

// ---------------------------------------------------------------------------
// PNG minimo (RGBA 8 bits, filtro 0). CRC32 + chunks com Node zlib.
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crc])
}

function encodePng(width, height, rgba) {
  const signature = PNG_SIGNATURE
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // profundidade de bits
  ihdr[9] = 6 // tipo de cor RGBA
  ihdr[10] = 0 // compressao
  ihdr[11] = 0 // filtro
  ihdr[12] = 0 // interlace
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0 // filtro: nenhum
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const idat = deflateSync(raw, { level: 9 })
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

// ---------------------------------------------------------------------------
// ICO (ICONDIR + entradas PNG). Sem dependencias.
// ---------------------------------------------------------------------------

function buildIco(images) {
  const count = images.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0) // reservado
  header.writeUInt16LE(1, 2) // tipo: icone
  header.writeUInt16LE(count, 4)

  const entries = []
  let offset = 6 + count * 16
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16)
    entry[0] = size >= 256 ? 0 : size // largura (0 = 256)
    entry[1] = size >= 256 ? 0 : size // altura
    entry[2] = 0 // contagem de cores
    entry[3] = 0 // reservado
    entry.writeUInt16LE(1, 4) // planos
    entry.writeUInt16LE(32, 6) // bits por pixel
    entry.writeUInt32LE(png.length, 8) // bytes do recurso
    entry.writeUInt32LE(offset, 12) // deslocamento
    entries.push(entry)
    offset += png.length
  }

  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)])
}

// ---------------------------------------------------------------------------

function loadSource(file, label) {
  const sourceName = 'resources/' + basename(file)
  let buf
  try {
    buf = readFileSync(file)
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw new Error('[generate-icons] arte-mestra do ' + label + ' ausente: ' + sourceName)
    }
    throw error
  }
  return decodePng(buf, sourceName)
}

function main() {
  mkdirSync(OUT_DIR, { recursive: true })

  const source = loadSource(SOURCE, 'app')
  const traySource = loadSource(TRAY_SOURCE, 'bandeja')

  process.stdout.write('[generate-icons] fonte app: ' + source.width + 'x' + source.height + '\n')
  process.stdout.write(
    '[generate-icons] fonte bandeja: ' + traySource.width + 'x' + traySource.height + '\n'
  )

  // Arte completa sem margem transparente: usada de 32 px para cima, onde o
  // detalhe das engrenagens ainda e visivel.
  const fullArt = cropSource(source, alphaBBox(source))
  // Recorte pequeno do K: 16/24 do ICO e a bandeja, onde a arte completa vira
  // borrao.
  const smallArt = cropByFraction(traySource, SMALL_CROP)

  const ico = buildIco(
    ICO_SIZES.map((size) => ({
      size,
      png: encodePng(size, size, fitSquare(size <= 24 ? smallArt : fullArt, size))
    }))
  )
  writeFileSync(join(OUT_DIR, 'icon.ico'), ico)

  writeFileSync(join(OUT_DIR, 'icon.png'), encodePng(256, 256, fitSquare(fullArt, 256)))

  // A bandeja usa o recorte pequeno: e o tamanho real do tray (16-32 px).
  writeFileSync(join(OUT_DIR, 'tray-icon.png'), encodePng(32, 32, fitSquare(smallArt, 32)))
  writeFileSync(join(OUT_DIR, 'tray-icon@2x.png'), encodePng(64, 64, fitSquare(smallArt, 64)))

  process.stdout.write(
    '[generate-icons] icon.ico entradas: ' +
      ICO_SIZES.join(',') +
      ' (16/24 recorte pequeno, 32+ arte completa)\n'
  )
  process.stdout.write('[generate-icons] icon.png 256x256 (arte completa recortada no bbox)\n')
  process.stdout.write('[generate-icons] tray-icon.png 32x32 (recorte pequeno, 96%)\n')
  process.stdout.write('[generate-icons] tray-icon@2x.png 64x64 (recorte pequeno, 96%)\n')
  process.stdout.write('[generate-icons] saida: ' + OUT_DIR + '\n')
}

main()
