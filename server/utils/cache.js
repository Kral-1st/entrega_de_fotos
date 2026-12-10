// Caché en SSD para videos. Sin VIDEO_CACHE_PATH, todo se queda en el HDD como antes.
const fs = require('fs')
const path = require('path')
require('dotenv').config()

const ROOT = process.env.VIDEO_CACHE_PATH || ''
const MIN_FREE = (parseFloat(process.env.VIDEO_CACHE_MIN_FREE_GB) || 10) * 1024 ** 3

function hasRoom(bytes = 0) {
  const s = fs.statfsSync(ROOT)
  return s.bavail * s.bsize - bytes > MIN_FREE
}

// rename no cruza discos (EXDEV): copia a .part, renombra y borra el origen
async function moveFile(src, dest) {
  await fs.promises.mkdir(path.dirname(dest), { recursive: true })
  try {
    await fs.promises.rename(src, dest)
  } catch (err) {
    if (err.code !== 'EXDEV') throw err
    await fs.promises.copyFile(src, `${dest}.part`)
    await fs.promises.rename(`${dest}.part`, dest)
    await fs.promises.unlink(src)
  }
}

const chunksDir = () => (ROOT ? path.join(ROOT, 'chunks') : null)
const stagedPath = (slug, filename) => (ROOT ? path.join(ROOT, 'staging', slug, filename) : null)

// Videos esperan su conversión en el SSD; lo demás va directo al HDD
async function storeOriginal(src, slug, filename, originalPath, isVideo) {
  const dest = ROOT && isVideo && hasRoom() ? stagedPath(slug, filename) : originalPath
  await moveFile(src, dest)
  return dest
}

// Manda el original en espera a su carpeta definitiva
async function flush(slug, filename, originalPath) {
  const staged = stagedPath(slug, filename)
  if (staged && fs.existsSync(staged)) await moveFile(staged, originalPath)
}

function removeStaged(slug, filename = '') {
  if (ROOT) fs.rmSync(path.join(ROOT, 'staging', slug, filename), { recursive: true, force: true })
}

function createWorkDir(bytesNeeded) {
  if (!ROOT || !hasRoom(bytesNeeded)) return null
  return fs.mkdtempSync(path.join(ROOT, 'work', 'v-'))
}

if (ROOT) {
  const work = path.join(ROOT, 'work')
  fs.mkdirSync(work, { recursive: true })
  // restos de procesos que murieron a media conversión
  for (const name of fs.readdirSync(work)) {
    const p = path.join(work, name)
    if (Date.now() - fs.statSync(p).mtimeMs > 6 * 3600 * 1000) fs.rmSync(p, { recursive: true, force: true })
  }
}

module.exports = { chunksDir, stagedPath, storeOriginal, flush, removeStaged, createWorkDir, moveFile }
