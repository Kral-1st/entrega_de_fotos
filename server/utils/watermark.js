// server/utils/watermark.js
const { spawn } = require('child_process')
const path      = require('path')
const fs        = require('fs')
const storage   = require('./storage')
const config    = require('../config')
const watermarkQueue = require('./watermarkQueue')
const { isVideo, processVideo } = require('./video')
const cache = require('./cache')

const WATERMARK_DIR    = path.join(__dirname, '../../watermark')
const PYTHON_BIN       = path.join(WATERMARK_DIR, 'venv/bin/python3')
const WATERMARK_SCRIPT = path.join(WATERMARK_DIR, 'watermark.py')
const MAX_RETRIES      = 2

const CONCURRENCY = parseInt(process.env.WM_CONCURRENCY || '2', 10)

function applyWatermark(inputPath, outputPath, { visibleWatermark = true } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(PYTHON_BIN, ['-u', WATERMARK_SCRIPT, inputPath, outputPath], {
      env: {
        ...process.env,
        WM_FIRMA:     process.env.WM_FIRMA,
        WM_ALGORITMO: process.env.WM_ALGORITMO,
        // Si la firma sobrepuesta está apagada para este batch, se anulan las rutas
        // del logo aunque estén configuradas en el .env — watermark.py no pega nada sin ellas.
        WM_FIRMA_BLANCA: visibleWatermark ? (process.env.WM_FIRMA_BLANCA || '') : '',
        WM_FIRMA_NEGRA:  visibleWatermark ? (process.env.WM_FIRMA_NEGRA  || '') : '',
      }
    })
    let stdout = ''
    let stderr = ''

    proc.stdout.on('data', d => {
      const line = d.toString().trim()
      if (line) {
        stdout += line
        console.log(`[watermark.py] ${line}`)
      }
    })

    proc.stderr.on('data', d => {
      const line = d.toString().trim()
      if (line) {
        stderr += line
        if (line.startsWith('[WARN]') || line.startsWith('[INFO]')) {
          console.log(`[watermark.py] ${line}`)
        } else {
          console.error(`[watermark.py] ${line}`)
        }
      }
    })

    proc.on('close', code => {
      if (code === 0) {
        resolve({ ok: true, outputPath })
      } else if (code === 2) {
        resolve({ ok: false, outputPath, retryable: true })
      } else {
        reject(new Error(`watermark.py fallo (exit ${code}): ${stderr.trim()}`))
      }
    })

    proc.on('error', err => reject(new Error(`No se pudo iniciar Python: ${err.message}`)))
  })
}

async function generateThumb(srcPath, thumbPath) {
  const sharp = require('sharp')
  await fs.promises.mkdir(path.dirname(thumbPath), { recursive: true })
  await sharp(srcPath)
  .resize(config.upload.thumbWidth, null, { withoutEnlargement: true, fit: 'inside' })
  .jpeg({ quality: config.upload.thumbQuality })
  .toFile(thumbPath)
}

async function generatePreview(srcPath, previewPath) {
  const sharp = require('sharp')
  await fs.promises.mkdir(path.dirname(previewPath), { recursive: true })
  await sharp(srcPath)
  .resize(config.upload.previewWidth, null, { withoutEnlargement: true, fit: 'inside' })
  .jpeg({ quality: config.upload.previewQuality })
  .toFile(previewPath)
}

async function processPhoto({ slug, filename, watermarkEnabled = true, visibleWatermarkEnabled = true }) {
  const originalsDir   = storage.getOriginalsDir(slug)
  const watermarkedDir = storage.getWatermarkedDir(slug)
  const thumbsDir      = storage.getThumbsDir(slug)
  const previewsDir    = storage.getPreviewsDir(slug)

  const inputPath       = path.join(originalsDir, filename)
  const stem            = path.parse(filename).name
  const watermarkedName = stem + '.png'
  const watermarkedPath = path.join(watermarkedDir, watermarkedName)

  if (isVideo(filename)) {
    const videoName = stem + '.mp4'
    console.log(`[video] Procesando: ${filename}`)
    const staged = cache.stagedPath(slug, filename)
    const isStaged = !!staged && fs.existsSync(staged)
    let source = isStaged ? staged : inputPath
    const finals = {
      outputPath: path.join(watermarkedDir, videoName),
      previewPath: path.join(previewsDir, videoName),
      thumbPath: path.join(thumbsDir, stem + '.jpg')
    }
    const work = cache.createWorkDir(fs.statSync(source).size * 3)
    const targets = work
      ? {
          outputPath: path.join(work, 'out.mp4'),
          previewPath: path.join(work, 'preview.mp4'),
          thumbPath: path.join(work, 'thumb.jpg')
        }
      : finals
    try {
      if (work && !isStaged) {
        source = path.join(work, 'input' + path.extname(filename))
        await fs.promises.copyFile(inputPath, source)
      }
      await processVideo({
        inputPath: source,
        ...targets,
        visibleWatermark: watermarkEnabled && visibleWatermarkEnabled
      })
      if (work) {
        for (const key of Object.keys(finals)) await cache.moveFile(targets[key], finals[key])
      }
    } finally {
      if (work) fs.rmSync(work, { recursive: true, force: true })
      // el original llega al HDD aunque la conversión falle
      await cache.flush(slug, filename, inputPath)
    }
    console.log(`[video] Listo: ${filename} -> ${videoName}`)
    return { watermarkedFilename: videoName }
  }

  console.log(`[watermark] Procesando: ${filename} (watermark: ${watermarkEnabled ? (visibleWatermarkEnabled ? 'completo' : 'solo invisible') : 'apagado'})`)

  let result = { ok: true }

  if (watermarkEnabled) {
    let attempts = 0

    while (attempts < MAX_RETRIES) {
      attempts++

      if (attempts > 1 && fs.existsSync(watermarkedPath)) {
        fs.unlinkSync(watermarkedPath)
        console.log(`[watermark] Reintento ${attempts}/${MAX_RETRIES}: ${filename}`)
      }

      result = await applyWatermark(inputPath, watermarkedPath, { visibleWatermark: visibleWatermarkEnabled })

      if (result.ok) break

        if (!result.retryable || attempts >= MAX_RETRIES) {
          console.warn(`[watermark] Verificacion dudosa tras ${attempts} intento(s), se acepta: ${filename}`)
          break
        }
    }
  } else {
    // Watermark apagado por completo: copia limpia del original a watermarkedPath.
    // Se mantiene el mismo archivo/ruta que usan descarga, zip, thumb y preview,
    // así el resto del pipeline no necesita saber que no se firmó nada.
    const sharp = require('sharp')
    await fs.promises.mkdir(watermarkedDir, { recursive: true })
    await sharp(inputPath).rotate().png().toFile(watermarkedPath)
  }

  await generateThumb(watermarkedPath,   path.join(thumbsDir,   stem + '.jpg'))
  await generatePreview(watermarkedPath, path.join(previewsDir, stem + '.jpg'))

  console.log(`[watermark] Listo: ${filename} -> ${watermarkedName}${result.ok ? '' : ' (verificacion dudosa)'}`)

  return { watermarkedFilename: watermarkedName }
}

/**
 * Procesa un lote encolándolo en la cola compartida. La concurrencia real la
 * ponen los workers globales (ver ensureGlobalPullers), que viven una sola
 * vez por proceso — así WM_CONCURRENCY es un tope real del servidor, sin
 * importar cuántos proyectos se estén procesando/reprocesando a la vez.
 * onEach se llama en cuanto cada foto termina (orden de finalización,
 * no de inicio), igual que antes para que el polling siga funcionando.
 *
 * @param {string} slug
 * @param {Array<{id, filename}>} photos
 * @param {function} onEach — callback(result) llamado tras cada foto
 * @param {{watermarkEnabled?: boolean, visibleWatermarkEnabled?: boolean}} settings — config del proyecto, se aplica a todo el batch
 */
async function processBatch(slug, photos, onEach, settings = {}) {
  console.log(`[watermark] Iniciando batch: ${slug} (${photos.length} fotos, concurrencia global: ${CONCURRENCY})`)

  if (photos.length === 0) return []

    watermarkQueue.createBatch(slug, photos, settings)

    const results = []
    watermarkQueue.setOnEach(slug, (result) => {
      results.push(result)
      if (onEach) onEach(result)
    })

    const donePromise = watermarkQueue.whenDone(slug)

    ensureGlobalPullers() // no-op si ya están corriendo (batches previos o concurrentes)
    await donePromise // espera a que ESTE batch termine, aunque los workers sigan jalando de otros

    const ok   = results.filter(r => !r.error).length
    const fail = results.length - ok
    console.log(`[watermark] Batch terminado: ${slug} — ${ok} OK, ${fail} errores`)

    return results
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let globalPullersStarted = false

// Arranca el pool fijo de workers una sola vez por proceso Node. Cada uno
// vive para siempre, jalando de la cola compartida (todos los batches/
// proyectos activos) — por eso CONCURRENCY es un tope real del servidor,
// no por cada llamada a processBatch.
function ensureGlobalPullers() {
  if (globalPullersStarted) return
    globalPullersStarted = true
    for (let i = 0; i < CONCURRENCY; i++) {
      runLocalPuller()
    }
}

async function runLocalPuller() {
  while (true) {
    const job = watermarkQueue.getNextAny()
    if (!job) {
      await sleep(300) // sin trabajo por ahora: espera corta y vuelve a preguntar
      continue
    }
    const { batchId, id, filename, watermarkEnabled, visibleWatermarkEnabled } = job
    try {
      const { watermarkedFilename } = await processPhoto({ slug: batchId, filename, watermarkEnabled, visibleWatermarkEnabled })
      watermarkQueue.reportDone(batchId, { id, watermarkedFilename, error: null })
    } catch (err) {
      console.error(`[watermark] Error en ${filename}:`, err.message)
      watermarkQueue.reportDone(batchId, { id, watermarkedFilename: null, error: err.message })
    }
  }
}

module.exports = { processBatch, processPhoto, applyWatermark }
