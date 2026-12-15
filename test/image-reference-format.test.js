import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { normalize, mergeFromPanel } from '../src/core/config.js'
import { findFfmpeg } from '../src/core/img.js'
import { createImageGen } from '../src/features/imagegen.js'
import { gifFrameCount } from '../src/features/image-format.js'

const GIF = Buffer.from('R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH5BAAKAAAALAAAAAACAAIAAAgGAAEIBBAQACH5BAEKAAEALAAAAAACAAIAgQAA/wAAAAAAAAAAAAgGAAEIBBAQADs=', 'base64')
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64')
const log = { info() {}, warn() {}, debug() {} }
const ffmpeg = findFfmpeg()
const validUrl = 'https://example.test/v1'
function fixture(extra = {}, deps = {}) {
  const calls = []
  const config = normalize({ bili: { ffmpegPath: ffmpeg }, imageGen: { enabled: true, provider: 'openai', model: 'gpt-image-2.6-flare', baseUrl: validUrl, ...extra } })
  const gen = createImageGen({
    getConfig: () => config, log,
    fetchImpl: async (url, init) => {
      calls.push({ url, body: init.body })
      return new Response(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
    },
    ...deps,
  })
  return { calls, gen }
}

test('旧配置默认 PNG/JPEG/WebP，面板可保存启用 GIF 和转换开关', () => {
  const old = normalize({})
  assert.deepEqual(old.imageGen.referenceFormats, ['png', 'jpeg', 'webp'])
  assert.equal(old.imageGen.convertReferencesToPng, false)
  const c = mergeFromPanel(old, { imageGen: { referenceFormats: ['PNG', 'image/GIF', 'JPG', 'gif', 'unknown'], convertReferencesToPng: true } })
  assert.deepEqual(c.imageGen.referenceFormats, ['png', 'gif', 'jpeg'])
  assert.equal(c.imageGen.convertReferencesToPng, true)
  assert.equal(c.imageGen.allowGif, false)
})

test('默认拦截指定 GIF 并标明序号，不调用主接口或备用接口', async () => {
  const { gen, calls } = fixture({ fallbackEnabled: true, fallbacks: [{ id: 'backup', baseUrl: 'https://backup.test/v1', model: 'backup' }] })
  await assert.rejects(gen.generate('改图', { images: [PNG, GIF] }), { code: 'IMAGE_REFERENCE_FORMAT', message: /参考图 2.*GIF.*PNG/ })
  assert.equal(calls.length, 0)
  await gen.generate('从文字画图')
  assert.equal(calls[0].url, validUrl + '/images/generations')
})

test('勾选 GIF 时原样上传，不表示生成结果也是 GIF', async () => {
  const { gen, calls } = fixture({ referenceFormats: ['png', 'gif'], convertReferencesToPng: true }, { convertReference: () => assert.fail('已允许的 GIF 不应转换') })
  await gen.generate('改图', { image: GIF })
  const { url, body } = calls[0]
  assert.equal(url, validUrl + '/images/edits')
  const image = body.get('image')
  assert.equal(image.type, 'image/gif')
  assert.equal(image.name, 'reference-1.gif')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), GIF)
  assert.equal(body.get('output_format'), null)
})

test('转换后校验 PNG，并保留多图顺序及原图', async () => {
  const seen = []
  const { gen, calls } = fixture({ referenceFormats: ['png'], convertReferencesToPng: true }, { convertReference: async (input) => { seen.push(input); return PNG } })
  await gen.generate('保留两张图的顺序', { images: [PNG, GIF] })
  const refs = calls[0].body.getAll('image[]')
  assert.deepEqual(refs.map((file) => [file.name, file.type]), [['reference-1.png', 'image/png'], ['reference-2.png', 'image/png']])
  assert.deepEqual(seen, [GIF])
  assert.deepEqual(Buffer.from(await refs[1].arrayBuffer()), PNG)
  assert.equal(gifFrameCount(GIF), 2)
})

test('转换器失败，或配置禁止 PNG 时，不上传原始 GIF', async () => {
  for (const [extra, converted, expected] of [
    [{}, null, /无法转换/],
    [{}, GIF, /无法转换/],
    [{ referenceFormats: ['jpeg'] }, PNG, /未包含 PNG/],
  ]) {
    const { gen, calls } = fixture({ convertReferencesToPng: true, ...extra }, { convertReference: async () => converted })
    await assert.rejects(gen.generate('改图', { image: GIF }), expected)
    assert.equal(calls.length, 0)
  }
})

test('MiniMax 接法仍拒绝直传 GIF，开启转换后收到 PNG', async () => {
  const base = { provider: 'minimax', minimax: { apiKey: 'dummy' }, referenceFormats: ['png', 'gif'] }
  const off = fixture(base)
  await assert.rejects(off.gen.generate('改图', { image: GIF }), /MiniMax.*不支持 GIF/)
  assert.equal(off.calls.length, 0)
  const pass = fixture({ ...base, convertReferencesToPng: true }, { convertReference: () => assert.fail('已允许的 GIF 不应转换') })
  await assert.rejects(pass.gen.generate('改图', { image: GIF }), /MiniMax.*不支持 GIF/)
  assert.equal(pass.calls.length, 0)
  const on = fixture({ ...base, referenceFormats: ['png'], convertReferencesToPng: true }, { convertReference: async () => PNG })
  await on.gen.generate('改图', { image: GIF })
  assert.match(JSON.parse(on.calls[0].body).images[0].image_url, /^data:image\/png;base64,/)
})

test('真实两帧 GIF 经过生成入口，以首帧 PNG 上传，输出请求仍为静态', { skip: !ffmpeg && 'FFmpeg 不可用' }, async () => {
  const { gen, calls } = fixture({ convertReferencesToPng: true })
  await gen.generate('改图', { image: GIF })
  const item = calls[0].body.get('image')
  assert.equal(item.type, 'image/png')
  const bytes = Buffer.from(await item.arrayBuffer())
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  const decoded = spawnSync(ffmpeg, ['-v', 'error', '-i', 'pipe:0', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { input: bytes, timeout: 5000 })
  assert.equal(decoded.status, 0, decoded.stderr?.toString())
  assert.deepEqual(decoded.stdout, Buffer.from([255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0]))
  assert.equal(calls[0].body.get('output_format'), null)
})

test('BMP、TIFF 选中时保留字节和 MIME，未选中时可转换为 PNG', { skip: !ffmpeg && 'FFmpeg 不可用' }, async () => {
  const source = (format) => {
    const made = spawnSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=16x16',
      '-frames:v', '1', '-c:v', format, '-threads', '1', '-f', 'image2pipe', 'pipe:1'],
    { timeout: 5000 })
    assert.equal(made.status, 0, made.stderr?.toString())
    return made.stdout
  }
  const bmp = source('bmp'), tiff = source('tiff')
  const allowed = fixture({ referenceFormats: ['png', 'bmp', 'tif'], convertReferencesToPng: true })
  await allowed.gen.generate('改图', { images: [bmp, tiff] })
  const raw = allowed.calls[0].body.getAll('image[]')
  assert.deepEqual(raw.map((x) => [x.name, x.type]), [
    ['reference-1.bmp', 'image/bmp'], ['reference-2.tiff', 'image/tiff'],
  ])
  assert.deepEqual(Buffer.from(await raw[0].arrayBuffer()), bmp)
  assert.deepEqual(Buffer.from(await raw[1].arrayBuffer()), tiff)
  const converted = fixture({ convertReferencesToPng: true })
  await converted.gen.generate('改图', { images: [bmp, tiff] })
  assert.deepEqual(converted.calls[0].body.getAll('image[]').map((x) => x.type), ['image/png', 'image/png'])
})
