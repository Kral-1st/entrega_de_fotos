const { execFile } = require('child_process')
const { promisify } = require('util')
const fs = require('fs')
const path = require('path')
const config = require('../config')

const run = promisify(execFile)

const VIDEO_EXTS = ['.mp4', '.mov', '.m4v', '.mkv', '.webm']
const ENCODER = process.env.VIDEO_ENCODER || 'libx264' // libx264 | h264_qsv | h264_nvenc
const PIX_FMT = ENCODER === 'h264_qsv' ? 'nv12' : 'yuv420p'

const isVideo = (filename) => VIDEO_EXTS.includes(path.extname(filename).toLowerCase())

function encodeArgs(quality) {
  if (ENCODER === 'h264_nvenc') return ['-c:v', ENCODER, '-preset', 'p5', '-cq', String(quality), '-b:v', '0']
  if (ENCODER === 'h264_qsv') return ['-c:v', ENCODER, '-low_power', '1', '-q:v', String(quality)]
  return ['-c:v', 'libx264', '-preset', 'medium', '-crf', String(quality)]
}

async function ffmpeg(args) {
  // -hwaccel auto: decodifica en GPU si puede, si no cae a CPU
  await run('ffmpeg', ['-y', '-v', 'error', '-hwaccel', 'auto', ...args], { maxBuffer: 10 * 1024 * 1024 })
}

async function probe(filePath) {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', filePath
  ])
  const data = JSON.parse(stdout)
  const v = data.streams.find(s => s.codec_type === 'video')
  if (!v) throw new Error('Sin pista de video')
  const a = data.streams.find(s => s.codec_type === 'audio')

  // Los videos de celular vienen "acostados" con metadato de rotación
  const rotation = Math.abs(Number(v.side_data_list?.find(d => d.rotation !== undefined)?.rotation || 0))
  const rotated = rotation === 90 || rotation === 270

  return {
    width: rotated ? v.height : v.width,
    height: rotated ? v.width : v.height,
    duration: Number(data.format.duration) || 0,
    createdAt: data.format.tags?.creation_time || null,
    videoCodec: v.codec_name,
    pixFmt: v.pix_fmt,
    audioCodec: a?.codec_name || null
  }
}

async function getVideoMeta(filePath) {
  try {
    const info = await probe(filePath)
    const date = info.createdAt ? new Date(info.createdAt) : null
    return {
      width: info.width || null,
      height: info.height || null,
      capturedAt: date && !isNaN(date) ? date.toISOString() : null
    }
  } catch {
    return { width: null, height: null, capturedAt: null }
  }
}

// Misma lógica que pegar_firma_visible() de watermark.py: mide el brillo de la
// esquina inferior izquierda (en el frame de en medio) y elige firma negra o blanca
async function pickLogo(inputPath, info, logoWidth, margin) {
  const white = process.env.WM_FIRMA_BLANCA
  const black = process.env.WM_FIRMA_NEGRA
  if (!white || !black) return ''

  const cropH = Math.min(logoWidth, info.height - margin)
  const { stdout } = await run('ffmpeg', [
    '-v', 'error', '-ss', String(info.duration / 2), '-i', inputPath, '-frames:v', '1',
    '-vf', `crop=${logoWidth}:${cropH}:${margin}:${info.height - cropH - margin},format=gray,scale=1:1:flags=area`,
    '-f', 'rawvideo', 'pipe:1'
  ], { encoding: 'buffer' })

  const brightness = stdout.length ? stdout[0] : 128
  return brightness > 128 ? black : white
}

async function processVideo({ inputPath, outputPath, previewPath, thumbPath, visibleWatermark }) {
  for (const p of [outputPath, previewPath, thumbPath]) {
    await fs.promises.mkdir(path.dirname(p), { recursive: true })
  }

  const info = await probe(inputPath)
  const margin = Math.floor(info.width * 0.03)
  const logoWidth = Math.floor(info.width * parseFloat(process.env.WM_FIRMA_ANCHO_PCT || '0.18'))
  const logo = visibleWatermark ? await pickLogo(inputPath, info, logoWidth, margin) : ''
  const audio = info.audioCodec === 'aac' ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']
  const output = ['-movflags', '+faststart', outputPath]

  if (logo) {
    if (!fs.existsSync(logo)) throw new Error(`No existe el logo: ${logo}`)
    const opacity = parseFloat(process.env.WM_FIRMA_OPACIDAD || '0.5')
    const filter = [
      `[1:v]scale=${logoWidth}:-1,format=rgba,colorchannelmixer=aa=${opacity}[wm]`,
      '[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2[base]',
      `[base][wm]overlay=${margin}:H-h-${margin},format=${PIX_FMT}[v]`
    ].join(';')
    await ffmpeg(['-i', inputPath, '-i', logo, '-filter_complex', filter,
      '-map', '[v]', '-map', '0:a:0?', ...encodeArgs(18), ...audio, ...output])
  } else if (info.videoCodec === 'h264' && info.pixFmt?.endsWith('420p')) {
    await ffmpeg(['-i', inputPath, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', ...audio, ...output])
  } else {
    await ffmpeg(['-i', inputPath, '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', `scale=trunc(iw/2)*2:trunc(ih/2)*2,format=${PIX_FMT}`,
      ...encodeArgs(18), ...audio, ...output])
  }

  await ffmpeg(['-i', outputPath,
    '-vf', `scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=${PIX_FMT}`,
    ...encodeArgs(25), '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', previewPath])

  await ffmpeg(['-ss', String(Math.min(1, info.duration / 2)), '-i', outputPath,
    '-frames:v', '1', '-vf', `scale='min(${config.upload.thumbWidth},iw)':-2`, thumbPath])
}

module.exports = { isVideo, getVideoMeta, processVideo, VIDEO_EXTS }
