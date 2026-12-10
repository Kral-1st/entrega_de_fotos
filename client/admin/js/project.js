let projectId = null
let projectData = null
let pollingInterval = null

document.addEventListener('DOMContentLoaded', async () => {
  if (!await requireAuth()) return

    const params = new URLSearchParams(window.location.search)
    projectId = params.get('id')
    if (!projectId) { window.location.href = 'dashboard.html'; return }

    await loadProject()
    setupUpload()
    setupModals()
    setupWatermarkToggles()
    document.getElementById('reprocessBtn').addEventListener('click', triggerReprocess)
})

// ─── Cargar proyecto ─────────────────────────────────────────────────────────
async function loadProject() {
  try {
    const res = await apiJSON(`/admin/projects/${projectId}`)
    const data = await res.json()
    if (!res.ok) { showToast(data.error, 'error'); return }

    projectData = data.project
    renderProjectHeader(data.project)
    renderPhotos(data.photos)

    // Si hay fotos pendientes/procesando al cargar, arrancar polling
    const hasPending = data.photos.some(
      p => p.watermark_status === 'pending' || p.watermark_status === 'processing'
    )
    if (hasPending) {
      showProcessingBanner(true)
      startPolling()
    }
  } catch {
    showToast('Error cargando proyecto', 'error')
  }
}

function renderProjectHeader(p) {
  document.title = `${p.name} — Entrega de Fotos`
  document.getElementById('breadcrumbName').textContent = p.name
  const codeEl = document.getElementById('projectCode')
  if (codeEl) codeEl.textContent = p.code || '——'
    const slugEl = document.getElementById('projectSlug')
    if (slugEl) slugEl.textContent = p.slug || '——'
      document.getElementById('projectName').textContent = p.name
      document.getElementById('projectClient').textContent = `Cliente: ${p.client_name}`
      document.getElementById('projectDesc').textContent = p.description || ''
      document.getElementById('projectDate').textContent = formatDate(p.created_at)
      document.getElementById('viewCountVal').textContent = p.view_count ?? 0
      document.getElementById('downloadCountVal').textContent = p.download_click_count ?? 0

      const statusBadge = document.getElementById('statusBadge')
      statusBadge.textContent = p.is_active ? 'Activo' : 'Inactivo'
      statusBadge.className = `badge ${p.is_active ? 'badge--active' : 'badge--inactive'}`

      const pinBadge = document.getElementById('pinBadge')
      pinBadge.style.display = p.pin ? '' : 'none'

      const clientLink = `${window.location.origin}/p/${p.slug}`
      document.getElementById('clientLink').textContent = clientLink
      document.getElementById('openLinkBtn').href = clientLink

      renderWatermarkToggles(p)
}

// ─── Toggles de watermark ─────────────────────────────────────────────────────
function renderWatermarkToggles(p) {
  const master  = document.getElementById('wmMasterToggle')
  const visible = document.getElementById('wmVisibleToggle')

  master.checked = !!p.watermark_enabled
  visible.checked = !!p.watermark_enabled && !!p.visible_watermark_enabled
  visible.disabled = !p.watermark_enabled
}

function setupWatermarkToggles() {
  const master  = document.getElementById('wmMasterToggle')
  const visible = document.getElementById('wmVisibleToggle')

  master.addEventListener('change', async () => {
    // Al apagar el maestro, la firma sobrepuesta se apaga y se bloquea de una vez,
    // sin esperar la respuesta del server.
    if (!master.checked) {
      visible.checked = false
      visible.disabled = true
    } else {
      visible.disabled = false
    }
    await saveWatermarkSettings(master.checked, visible.checked)
  })

  visible.addEventListener('change', async () => {
    await saveWatermarkSettings(master.checked, visible.checked)
  })
}

async function saveWatermarkSettings(watermarkEnabled, visibleWatermarkEnabled) {
  try {
    const res = await apiJSON(`/admin/projects/${projectId}`, {
      method: 'PUT',
      body: JSON.stringify({
        watermark_enabled: watermarkEnabled,
        visible_watermark_enabled: visibleWatermarkEnabled
      })
    })
    const data = await res.json()
    if (!res.ok) { showToast(data.error, 'error'); return }

    projectData = data.project
    renderWatermarkToggles(data.project)
    showToast('Config de watermark actualizada', 'success')
  } catch {
    showToast('Error actualizando watermark', 'error')
  }
}

function renderPhotos(photos) {
  const grid = document.getElementById('photosGrid')
  const countEl = document.getElementById('photosCount')
  const downloadBtn = document.getElementById('downloadZipBtn')
  const photoCountVal = document.getElementById('photoCountVal')

  const donePhotos = photos.filter(p => p.watermark_status === 'done')
  photoCountVal.textContent = donePhotos.length
  countEl.textContent = `(${donePhotos.length})`
  downloadBtn.style.display = donePhotos.length > 0 ? '' : 'none'

  if (photos.length === 0) {
    grid.innerHTML = `
    <div class="empty-state" style="grid-column:1/-1">
    <svg width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
    <circle cx="12" cy="13" r="4"/>
    </svg>
    <p>Sin fotos. Sube las primeras arriba.</p>
    </div>
    `
    return
  }

  const coverId = projectData.cover_photo_id || null

  grid.innerHTML = photos.map(ph => {
    if (ph.watermark_status === 'done') {
      return `
      <div class="photo-item" data-id="${ph.id}" data-filename="${escHtml(ph.filename)}">
      <img
      src="${API_BASE}/admin/thumb/${projectData.slug}/${ph.filename.replace(/\.[^.]+$/, '.jpg')}?token=${getToken()}"
      alt="${escHtml(ph.original_name)}"
      loading="lazy"
      onerror="this.style.opacity='.3'"
      >
      ${coverId === ph.id ? `<div class="cover-badge">★ Portada</div>` : ''}
      ${isVideoFile(ph.filename) ? '<div class="video-badge">▶</div>' : ''}
      <div class="photo-item-overlay">
      <button class="photo-cover-btn ${coverId === ph.id ? 'active' : ''}" title="${coverId === ph.id ? 'Quitar portada' : 'Usar como portada'}" onclick="setCover(${ph.id}, ${coverId === ph.id})">
      <svg width="15" height="15" fill="${coverId === ph.id ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>
      </svg>
      </button>
      <button class="photo-delete-btn" title="Eliminar" onclick="deletePhoto(${ph.id})">
      <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
      <polyline points="3 6 5 6 21 6"/>
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
      <path d="M10 11v6M14 11v6"/>
      </svg>
      </button>
      </div>
      </div>
      `
    }

    // Foto pendiente o en procesamiento
    const isPending = ph.watermark_status === 'pending' || ph.watermark_status === 'processing'
    const isError = ph.watermark_status === 'error'
    return `
    <div class="photo-item photo-item--pending" data-id="${ph.id}">
    <div class="photo-pending-overlay">
    ${isError
      ? `<span class="photo-pending-icon">⚠️</span><span class="photo-pending-label">Error</span>`
      : `<span class="photo-pending-icon">⏳</span><span class="photo-pending-label">${ph.watermark_status === 'processing' ? 'Procesando...' : 'En cola'}</span>`
    }
    </div>
    <div class="photo-item-overlay">
    <button class="photo-delete-btn" title="Eliminar" onclick="deletePhoto(${ph.id})">
    <svg width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
    <polyline points="3 6 5 6 21 6"/>
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
    <path d="M10 11v6M14 11v6"/>
    </svg>
    </button>
    </div>
    <p class="photo-pending-name">${escHtml(ph.original_name)}</p>
    </div>
    `
  }).join('')
}

function isVideoFile(name) {
  return /\.(mp4|mov|m4v|mkv|webm)$/i.test(name)
}

// ─── Upload ──────────────────────────────────────────────────────────────────
function setupUpload() {
  const zone = document.getElementById('uploadZone')
  const input = document.getElementById('fileInput')
  const progress = document.getElementById('uploadProgress')
  const progressText = document.getElementById('progressText')
  const queueList = document.getElementById('uploadQueue')
  const retryBtn = document.getElementById('retryFailedBtn')
  const closeBtn = document.getElementById('closeQueueBtn')
  const UPLOAD_CONCURRENCY = 3
  let items = []
  let running = false

  zone.addEventListener('click', () => input.click())

  zone.addEventListener('dragover', (e) => {
    e.preventDefault()
    zone.classList.add('drag-over')
  })
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'))
  zone.addEventListener('drop', (e) => {
    e.preventDefault()
    zone.classList.remove('drag-over')
    const files = Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/') || isVideoFile(f.name))
    if (files.length) uploadFiles(files)
  })

  input.addEventListener('change', () => {
    if (input.files.length) uploadFiles(Array.from(input.files))
      input.value = ''
  })

  // Descarga ZIP
  document.getElementById('downloadZipBtn').addEventListener('click', () => {
    window.location.href = `${API_BASE}/admin/projects/${projectId}/download?token=${getToken()}`
  })

  // ── Cola de subida: un XHR por foto, 3 simultáneas ──────────────────────────
  function fmtSize(b) {
    return b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`
  }

  function countState(s) { return items.filter(i => i.state === s).length }

  function setState(item, state, label) {
    item.state = state
    item.row.dataset.state = state
    item.status.textContent = label
    item.status.title = label
    const finished = items.filter(i => ['done', 'error', 'canceled'].includes(i.state)).length
    if (running) progressText.textContent = `Subiendo fotos — ${finished} de ${items.length}`
  }

  function addItems(files) {
    for (const file of files) {
      const row = document.createElement('div')
      row.className = 'uq-row'
      row.innerHTML = `
      <span class="uq-name"></span>
      <span class="uq-size">${fmtSize(file.size)}</span>
      <div class="progress-bar-wrap"><div class="progress-bar"></div></div>
      <span class="uq-status"></span>
      <button type="button" class="uq-cancel" title="Cancelar">✕</button>`
      const name = row.querySelector('.uq-name')
      name.textContent = file.name
      name.title = file.name

      const item = {
        file, row, xhr: null, state: 'queued',
        bar: row.querySelector('.progress-bar'),
        status: row.querySelector('.uq-status')
      }
      row.querySelector('.uq-cancel').addEventListener('click', () => cancelItem(item))
      queueList.appendChild(row)
      items.push(item)
      setState(item, 'queued', 'En cola')
    }
  }

  function cancelItem(item) {
    if (item.state === 'queued') setState(item, 'canceled', 'Cancelada')
      else if (item.state === 'uploading' && item.xhr) {
        item.cancelRequested = true // corta también entre pedazos
        item.xhr.abort()
      }
  }

  function uploadSingle(item) {
    return new Promise((resolve) => {
      const form = new FormData()
      form.append('photos', item.file)

        const xhr = new XMLHttpRequest()
        item.xhr = xhr
        xhr.open('POST', `${API_BASE}/admin/projects/${projectId}/photos`)
        xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`)

        xhr.upload.onprogress = (e) => {
          if (!e.lengthComputable) return
            const pct = Math.round((e.loaded / e.total) * 100)
            item.bar.style.width = `${pct}%`
            item.status.textContent = pct >= 100 ? 'Procesando...' : `${pct}%`
        }
        xhr.onload = () => {
          let data = {}
          try { data = JSON.parse(xhr.responseText) } catch {}
          if (xhr.status >= 200 && xhr.status < 300 && data.uploaded > 0) {
            item.bar.style.width = '100%'
            setState(item, 'done', 'Listo')
          } else {
            setState(item, 'error', data.errors?.[0]?.error || data.error || `Error ${xhr.status}`)
          }
          resolve()
        }
        xhr.onerror = () => { setState(item, 'error', 'Error de red'); resolve() }
        xhr.onabort = () => { setState(item, 'canceled', 'Cancelada'); resolve() }
        xhr.send(form)
    })
  }

  // ── Subida por partes: archivos > CHUNK_SIZE se mandan en pedazos ───────────
  const CHUNK_SIZE = 25 * 1024 * 1024 // muy por debajo del límite de 100MB por request de Cloudflare

  function uploadOne(item) {
    // Los videos siempre van por chunks: la ruta simple solo acepta imágenes
    return isVideoFile(item.file.name) || item.file.size > CHUNK_SIZE ? uploadChunked(item) : uploadSingle(item)
  }

  // Manda un pedazo (un XHR). Resuelve { status, data } | { network: true } | { aborted: true }
  function sendChunk(item, form, onProgress) {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest()
      item.xhr = xhr
      xhr.open('POST', `${API_BASE}/admin/projects/${projectId}/photos/chunk`)
      xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`)
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded) }
      xhr.onload = () => {
        let data = {}
        try { data = JSON.parse(xhr.responseText) } catch {}
        resolve({ status: xhr.status, data })
      }
      xhr.onerror = () => resolve({ network: true })
      xhr.onabort = () => resolve({ aborted: true })
      xhr.send(form)
    })
  }

  async function uploadChunked(item) {
    const file = item.file
    const total = Math.ceil(file.size / CHUNK_SIZE)
    const uploadId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
    let confirmados = 0 // bytes de pedazos ya recibidos por el server
    let r = null

    for (let i = 0; i < total; i++) {
      const blob = file.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE)

      for (let intento = 1; intento <= 3; intento++) {
        if (item.cancelRequested) { setState(item, 'canceled', 'Cancelada'); return }

        const form = new FormData()
        form.append('uploadId', uploadId)
          form.append('chunkIndex', i)
            form.append('totalChunks', total)
              form.append('filename', file.name)
                form.append('chunk', blob, 'chunk') // el archivo va al final

                  r = await sendChunk(item, form, (loaded) => {
                    const pct = Math.min(100, Math.round(((confirmados + loaded) / file.size) * 100))
                    item.bar.style.width = `${pct}%`
                    item.status.textContent = pct >= 100 ? 'Procesando...' : `${pct}%`
                  })

                  if (r.aborted) { setState(item, 'canceled', 'Cancelada'); return }
                  // Solo se reintenta por falla de red o 5xx; un 4xx no se arregla reintentando
                  if (!r.network && r.status < 500) break
                    if (intento < 3) await new Promise(res => setTimeout(res, 1000 * intento))
      }

      if (r.network || r.status < 200 || r.status >= 300) {
        setState(item, 'error', r.network ? 'Error de red' : (r.data.error || `Error ${r.status}`))
        return
      }
      confirmados += blob.size
    }

    if (r.data.uploaded > 0) {
      item.bar.style.width = '100%'
      setState(item, 'done', 'Listo')
    } else {
      setState(item, 'error', 'Respuesta inesperada del servidor')
    }
  }

  async function runQueue() {
    const pending = items.filter(i => i.state === 'queued')
    let next = 0
    const worker = async () => {
      while (next < pending.length) {
        const item = pending[next++]
        if (item.state !== 'queued') continue // cancelada mientras esperaba
          setState(item, 'uploading', '0%')
          await uploadOne(item)
      }
    }
    await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, pending.length) }, worker))
  }

  function closeQueue() {
    progress.classList.remove('active')
    zone.style.display = ''
    queueList.innerHTML = ''
    items = []
  }

  async function runAndFinish() {
    if (running) return
      running = true
      retryBtn.style.display = 'none'
      closeBtn.textContent = 'Cancelar todo'

      await runQueue()
      running = false

      const done = countState('done')
      const failed = countState('error')
      const canceled = countState('canceled')

      // Actualizar grid con las fotos recién subidas (en estado pending)
      if (done > 0) await loadProject()

        const parts = [`${done} subida${done !== 1 ? 's' : ''}`]
        if (failed) parts.push(`${failed} con error`)
          if (canceled) parts.push(`${canceled} cancelada${canceled !== 1 ? 's' : ''}`)
            const msg = parts.join(', ')

            if (failed > 0) {
              // Dejar la lista visible para poder ver qué falló y reintentar
              progressText.textContent = msg
              retryBtn.style.display = ''
              closeBtn.textContent = 'Cerrar'
            } else {
              closeQueue()
            }
            showToast(msg, failed > 0 ? 'error' : 'success')

            // Disparar procesamiento automático si hubo uploads exitosos
            if (done > 0) triggerProcessing()
  }

  retryBtn.addEventListener('click', () => {
    for (const item of items) {
      if (item.state !== 'error') continue
        item.bar.style.width = '0%'
        setState(item, 'queued', 'En cola')
    }
    runAndFinish()
  })

  closeBtn.addEventListener('click', () => {
    if (running) items.forEach(cancelItem)
      else closeQueue()
  })

  function uploadFiles(files) {
    if (running) return
      closeQueue()
      zone.style.display = 'none'
      progress.classList.add('active')
      addItems(files)
      runAndFinish()
  }
}

// ─── Procesamiento watermark ──────────────────────────────────────────────────
async function triggerProcessing() {
  try {
    const res = await apiJSON(`/admin/process/${projectData.slug}`, { method: 'POST' })
    const data = await res.json()

    if (data.started) {
      showProcessingBanner(true, `0 de ${data.count} fotos listas`)
      startPolling()
    }
  } catch (err) {
    console.error('Error iniciando procesamiento:', err)
  }
}

// Reprocesa TODAS las fotos del proyecto desde el original (misma banda de
// progreso y polling que el procesamiento normal después de subir fotos).
async function triggerReprocess() {
  if (!confirm('Esto vuelve a procesar TODAS las fotos del proyecto desde el original, con la config de watermark actual. ¿Continuar?')) return

    try {
      const res = await apiJSON(`/admin/process/${projectData.slug}/reprocess`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) { showToast(data.error, 'error'); return }

      if (data.started) {
        await loadProject()
        showProcessingBanner(true, `0 de ${data.count} fotos listas`)
        startPolling()
      } else {
        showToast(data.message || 'No hay fotos que reprocesar', 'error')
      }
    } catch {
      showToast('Error iniciando el reprocesamiento', 'error')
    }
}

function startPolling() {
  if (pollingInterval) return

    pollingInterval = setInterval(async () => {
      try {
        const res = await apiJSON(`/admin/process/status/${projectData.slug}`)
        const status = await res.json()

        // Actualizar contador en el banner
        updateProcessingBanner(`${status.done} de ${status.total} fotos listas`)

        // Terminar si ya no hay nada pendiente
        if (!status.isProcessing && status.pending === 0 && status.processing === 0) {
          clearInterval(pollingInterval)
          pollingInterval = null
          showProcessingBanner(false)
          await loadProject()

          if (status.error > 0) {
            showToast(`${status.done} fotos procesadas, ${status.error} con error`, 'error')
          } else {
            showToast(`${status.done} fotos listas`, 'success')
          }
        }
      } catch (err) {
        console.error('Error en polling:', err)
      }
    }, 2500)
}

function showProcessingBanner(visible, detail = 'Aplicando firma invisible y generando previews...') {
  let banner = document.getElementById('processingBanner')

  if (visible) {
    if (!banner) {
      banner = document.createElement('div')
      banner.id = 'processingBanner'
      banner.className = 'processing-banner'
      // Insertar antes del grid de fotos
      const grid = document.getElementById('photosGrid')
      grid.parentNode.insertBefore(banner, grid)
    }
    banner.innerHTML = `
    <div class="processing-banner__spinner"></div>
    <div class="processing-banner__text">
    <strong>Procesando fotos...</strong>
    <span id="processingBannerDetail">${detail}</span>
    </div>
    `
  } else if (banner) {
    banner.remove()
  }
}

function updateProcessingBanner(detail) {
  const el = document.getElementById('processingBannerDetail')
  if (el) el.textContent = detail
}

// ─── Modales ─────────────────────────────────────────────────────────────────
function setupModals() {
  // Copiar link (Compatible con HTTP, HTTPS y archivos locales)
  const copyBtn = document.getElementById('copyLinkBtn');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      const linkEl = document.getElementById('clientLink');
      const link = linkEl ? linkEl.textContent.trim() : '';

      if (link === '—' || link === '') {
        if (typeof showToast === 'function') showToast('El enlace aún no se ha generado', 'error');
        return;
      }

      // INTENTO 1: API Moderna (Navigator Clipboard)
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(link)
        .then(() => {
          if (typeof showToast === 'function') showToast('Link copiado', 'success');
        })
        .catch(err => fallbackCopy(link)); // Si falla la API moderna, intenta el plan B
      } else {
        // INTENTO 2: Plan B para entornos no seguros (HTTP / File)
        fallbackCopy(link);
      }
    });
  }

  // Función auxiliar de respaldo (Plan B)
  function fallbackCopy(text) {
    const textArea = document.createElement("textarea");
    textArea.value = text;
    // Aseguramos que sea invisible para el usuario
    textArea.style.position = "fixed";
    textArea.style.left = "-999999px";
    document.body.appendChild(textArea);
    textArea.select();

    try {
      document.execCommand('copy'); // Método antiguo pero infalible en HTTP
      if (typeof showToast === 'function') showToast('Link copiado', 'success');
    } catch (err) {
      console.error('Error total al copiar:', err);
      if (typeof showToast === 'function') showToast('No se pudo copiar el enlace', 'error');
    }

    document.body.removeChild(textArea);
  }

  // Copiar ID (slug)
  const copySlugBtn = document.getElementById('copySlugBtn');
  if (copySlugBtn) {
    copySlugBtn.addEventListener('click', () => {
      const slugEl = document.getElementById('projectSlug');
      const slug = slugEl ? slugEl.textContent.trim() : '';
      if (!slug) return;

      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(slug)
        .then(() => { if (typeof showToast === 'function') showToast('ID copiado', 'success'); })
        .catch(() => fallbackCopy(slug));
      } else {
        fallbackCopy(slug);
      }
    });
  }

  // Modal editar
  const editModal = document.getElementById('editModal')
  document.getElementById('editProjectBtn').addEventListener('click', () => {
    const p = projectData
    document.getElementById('editName').value = p.name
    document.getElementById('editClient').value = p.client_name
    document.getElementById('editDesc').value = p.description || ''
    document.getElementById('editPin').value = p.pin || ''
    document.getElementById('editActive').value = p.is_active ? '1' : '0'
    editModal.classList.add('open')
  })
  document.getElementById('cancelEditBtn').addEventListener('click', () => editModal.classList.remove('open'))
  editModal.addEventListener('click', (e) => { if (e.target === editModal) editModal.classList.remove('open') })

  document.getElementById('editForm').addEventListener('submit', async (e) => {
    e.preventDefault()
    try {
      const res = await apiJSON(`/admin/projects/${projectId}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: document.getElementById('editName').value.trim(),
                             client_name: document.getElementById('editClient').value.trim(),
                             description: document.getElementById('editDesc').value.trim() || null,
                             pin: document.getElementById('editPin').value.trim() || null,
                             is_active: document.getElementById('editActive').value === '1'
        })
      })
      const data = await res.json()
      if (!res.ok) { showToast(data.error, 'error'); return }

      projectData = data.project
      renderProjectHeader(data.project)
      editModal.classList.remove('open')
      showToast('Proyecto actualizado', 'success')
    } catch {
      showToast('Error actualizando', 'error')
    }
  })

  // Eliminar proyecto
  document.getElementById('deleteProjectBtn').addEventListener('click', async () => {
    if (!confirm(`¿Eliminar "${projectData.name}"? Esto borra todas las fotos. No hay vuelta atrás.`)) return

      try {
        const res = await apiJSON(`/admin/projects/${projectId}`, { method: 'DELETE' })
        if (res.ok) {
          showToast('Proyecto eliminado', 'success')
          setTimeout(() => window.location.href = 'dashboard.html', 800)
        } else {
          const data = await res.json()
          showToast(data.error, 'error')
        }
      } catch {
        showToast('Error eliminando', 'error')
      }
  })
  // Eliminar todas las fotos (conserva el proyecto)
  document.getElementById('deleteAllPhotosBtn').addEventListener('click', async () => {
    const nombre = projectData.name
    if (!confirm(`¿Borrar TODAS las fotos de "${nombre}"? El proyecto se conserva, pero esto no se puede deshacer.`)) return
      if (prompt(`Escribe el nombre del proyecto para confirmar:`) !== nombre) {
        showToast('Nombre no coincide, cancelado', 'error')
        return
      }

      try {
        const res = await apiJSON(`/admin/projects/${projectId}/photos`, { method: 'DELETE' })
        if (res.ok) {
          showToast('Fotos eliminadas', 'success')
          await loadProject()
        } else {
          const data = await res.json()
          showToast(data.error, 'error')
        }
      } catch {
        showToast('Error eliminando fotos', 'error')
      }
  })
}

// ─── Eliminar foto ────────────────────────────────────────────────────────────
async function deletePhoto(photoId) {
  if (!confirm('¿Eliminar esta foto?')) return

    try {
      const res = await apiJSON(`/admin/photos/${photoId}`, { method: 'DELETE' })
      if (res.ok) {
        showToast('Foto eliminada', 'success')
        await loadProject()
      } else {
        const data = await res.json()
        showToast(data.error, 'error')
      }
    } catch {
      showToast('Error eliminando foto', 'error')
    }
}

async function setCover(photoId, isAlreadyCover) {
  try {
    const res = await apiJSON(`/admin/projects/${projectId}/cover`, {
      method: 'PUT',
      body: JSON.stringify({ photo_id: isAlreadyCover ? null : photoId })
    })
    if (!res.ok) { showToast('Error actualizando portada', 'error'); return }
    projectData.cover_photo_id = isAlreadyCover ? null : photoId
    const photos = await apiJSON(`/admin/projects/${projectId}`)
    .then(r => r.json()).then(d => d.photos)
    renderPhotos(photos)
    showToast(isAlreadyCover ? 'Portada eliminada' : 'Portada actualizada', 'success')
  } catch {
    showToast('Error actualizando portada', 'error')
  }
}

function escHtml(str) {
  const d = document.createElement('div')
  d.textContent = str
  return d.innerHTML
}
