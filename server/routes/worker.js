const express     = require('express')
const router      = express.Router()
const workerAuth  = require('../middleware/workerAuth')
const watermarkQueue = require('../utils/watermarkQueue')
const path = require('path')
const cache = require('../utils/cache')
const { getOriginalsDir } = require('../utils/storage')

router.get('/next', workerAuth, async (req, res, next) => {
    const job = watermarkQueue.getNextAny()
    if (!job) return res.status(204).end()
    try {
        // la TUF no ve el SSD del server: primero baja el original al HDD
        await cache.flush(job.batchId, job.filename, path.join(getOriginalsDir(job.batchId), job.filename))
        res.json(job)
    } catch (err) {
        watermarkQueue.reportDone(job.batchId, { id: job.id, watermarkedFilename: null, error: err.message })
        next(err)
    }
})

router.post('/done', workerAuth, express.json(), (req, res) => {
    const { batchId, id, watermarkedFilename, error } = req.body
    watermarkQueue.reportDone(batchId, { id, watermarkedFilename: watermarkedFilename || null, error: error || null })
    res.json({ ok: true })
})

module.exports = router
