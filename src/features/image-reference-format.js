// Allowlist for the payload sent to image editing; independent of GIF output.
import { mimeOf } from '../chat/inbound.js'
import { findFfmpeg, findSharp, staticReferencePng } from '../core/img.js'

const FORMATS = { png: 'PNG', jpeg: 'JPEG', webp: 'WebP', gif: 'GIF' }
export const DEFAULT_REFERENCE_FORMATS = ['png', 'jpeg', 'webp']

export function normalizeReferenceFormats(value) {
  const formats = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，\s]+/) : []
  const recognized = [...new Set(formats.map((item) => {
    const type = String(item ?? '').trim().toLowerCase().replace(/^image\//, '')
    return type === 'jpg' ? 'jpeg' : type
  }).filter((type) => Object.hasOwn(FORMATS, type)))]
  return recognized.length ? recognized : [...DEFAULT_REFERENCE_FORMATS]
}

const error = (message) => Object.assign(new Error(message), { code: 'IMAGE_REFERENCE_FORMAT' })

export async function prepareImageReferences(refs, config, { ffmpegPath = '', convert } = {}) {
  if (!refs.length) return refs
  const formats = normalizeReferenceFormats(config.referenceFormats)
  const toPng = config.convertReferencesToPng === true
  if (toPng && !formats.includes('png')) throw error('已开启参考图转 PNG，但允许格式未包含 PNG；请勾选 PNG 或关闭转换')
  let decoder
  const result = []
  for (const [index, buf] of refs.entries()) {
    const type = mimeOf(buf).split('/')[1]
    if (!Object.hasOwn(FORMATS, type)) throw error(`参考图 ${index + 1} 不是可识别的 PNG、JPEG、WebP 或 GIF`)
    if (toPng && type !== 'png') {
      if (!convert) decoder ??= { sharp: await findSharp(), ffmpeg: findFfmpeg(ffmpegPath) }
      if (!convert && !decoder.sharp && !decoder.ffmpeg) {
        throw error('参考图转 PNG 需要运行 AuraBot 的电脑上有 Sharp 或 FFmpeg；也可以先手动转成 PNG')
      }
      const png = await (convert ? convert(buf) : staticReferencePng(buf, decoder))
      if (!Buffer.isBuffer(png) || mimeOf(png) !== 'image/png') throw error(`参考图 ${index + 1}（${FORMATS[type]}）无法转换为 PNG，或超出转换大小限制；请换一张静态 PNG`)
      result.push(png)
    } else if (formats.includes(type)) {
      result.push(buf)
    } else {
      throw error(`参考图 ${index + 1} 的格式 ${FORMATS[type]} 不在允许列表（${formats.map((x) => FORMATS[x]).join('、')}）；可以换图、调整允许格式或开启转 PNG`)
    }
  }
  return result
}
