const api = window.torring

const els = {
  form: document.getElementById('add-form'),
  input: document.getElementById('magnet-input'),
  addButton: document.querySelector('#add-form button[type="submit"]'),
  pickFile: document.getElementById('pick-file'),
  globalDown: document.getElementById('global-down'),
  globalUp: document.getElementById('global-up'),
  count: document.getElementById('torrent-count'),
  list: document.getElementById('torrent-list'),
  details: document.getElementById('details'),
  downloadPath: document.getElementById('download-path'),
  changeDir: document.getElementById('change-dir'),
  toasts: document.getElementById('toasts'),
  dropZone: document.getElementById('drop-zone'),
  player: document.getElementById('player'),
  playerBox: document.querySelector('.player-box'),
  playerTitle: document.getElementById('player-title'),
  playerClose: document.getElementById('player-close'),
  video: document.getElementById('player-video'),
  audio: document.getElementById('player-audio'),
  image: document.getElementById('player-image'),
  playerError: document.getElementById('player-error'),
  removeDialog: document.getElementById('remove-dialog'),
  removeName: document.getElementById('remove-name'),
  removeFiles: document.getElementById('remove-files'),
  removeConfirm: document.getElementById('remove-confirm'),
  removeCancel: document.getElementById('remove-cancel')
}

const state = {
  snapshot: { torrents: [], stats: {}, downloadPath: '' },
  selectedHash: null,
  removeTarget: null,
  // Ключи выполняющихся действий: 'add', 'pause', 'remove', 'file:3', ...
  busy: new Set(),
  // Инкрементальный рендер: узлы списка и ключ текущей карточки.
  listNodes: new Map(),
  listEmpty: false,
  detailsKey: null,
  detailRefs: null
}

/* ---------------- форматирование ---------------- */

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

function fmtBytes (bytes) {
  let value = Number(bytes) || 0
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  const digits = value >= 100 || unit === 0 ? 0 : 1
  return `${value.toFixed(digits)} ${UNITS[unit]}`
}

function fmtSpeed (bytes) {
  return `${fmtBytes(bytes)}/s`
}

function fmtPercent (value) {
  return `${Math.min(100, Math.max(0, (Number(value) || 0) * 100)).toFixed(1)}%`
}

function fmtEta (ms) {
  if (!ms || !Number.isFinite(ms) || ms < 0) return '—'
  let seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds} с`
  const minutes = Math.floor(seconds / 60)
  seconds %= 60
  if (minutes < 60) return `${minutes} мин ${seconds} с`
  const hours = Math.floor(minutes / 60)
  return `${hours} ч ${minutes % 60} мин`
}

function plural (count, one, few, many) {
  const n = Math.abs(count) % 100
  const n1 = n % 10
  if (n > 10 && n < 20) return many
  if (n1 === 1) return one
  if (n1 >= 2 && n1 <= 4) return few
  return many
}

function escapeHtml (value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/* ---------------- уведомления ---------------- */

function toast (message, kind = 'info') {
  const node = document.createElement('div')
  node.className = `toast ${kind}`
  node.textContent = message
  els.toasts.append(node)
  setTimeout(() => {
    node.style.opacity = '0'
    node.style.transition = 'opacity .25s'
    setTimeout(() => node.remove(), 260)
  }, 4200)
}

/* ---------------- состояние ---------------- */

function selectedTorrent () {
  if (!state.selectedHash) return null
  return state.snapshot.torrents.find(torrent => torrent.infoHash === state.selectedHash) || null
}

function statusOf (torrent) {
  if (!torrent.ready) return { label: 'Получение метаданных…', kind: 'wait' }
  if (torrent.paused) return { label: 'Пауза', kind: 'paused' }
  if (torrent.done) return { label: 'Раздача', kind: 'done' }
  return { label: 'Загрузка', kind: 'down' }
}

/* ---------------- блокировка повторных действий ---------------- */

function setBusy (key, value) {
  if (value) state.busy.add(key)
  else state.busy.delete(key)
  syncBusy()
}

async function runBusy (key, task) {
  if (state.busy.has(key)) return undefined
  setBusy(key, true)
  try {
    return await task()
  } finally {
    setBusy(key, false)
  }
}

function syncBusy () {
  const refs = state.detailRefs
  if (refs) {
    refs.pause.disabled = state.busy.has('pause')
    refs.folder.disabled = state.busy.has('folder')
    refs.copy.disabled = state.busy.has('copy')
    refs.remove.disabled = state.busy.has('remove')
    if (refs.all) refs.all.disabled = state.busy.has('all')
    for (const [index, fileRefs] of refs.files) {
      fileRefs.checkbox.disabled = state.busy.has(`file:${index}`)
    }
  }
  els.changeDir.disabled = state.busy.has('dir')
  els.pickFile.disabled = state.busy.has('pick')
  els.addButton.disabled = state.busy.has('add')
  els.removeConfirm.disabled = state.busy.has('remove')
}

/* ---------------- рендер списка ---------------- */

function createListItem () {
  const el = document.createElement('li')
  el.className = 'torrent-item'
  el.innerHTML = `
    <div class="row">
      <span class="title"></span>
      <span class="pct"></span>
    </div>
    <div class="bar"><span></span></div>
    <div class="sub">
      <span class="status"></span>
      <span class="down"></span>
      <span class="peers"></span>
    </div>`
  return {
    el,
    title: el.querySelector('.title'),
    pct: el.querySelector('.pct'),
    bar: el.querySelector('.bar'),
    fill: el.querySelector('.bar span'),
    status: el.querySelector('.status'),
    down: el.querySelector('.down'),
    peers: el.querySelector('.peers')
  }
}

function updateListItem (node, torrent) {
  node.el.dataset.hash = torrent.infoHash
  node.el.classList.toggle('active', torrent.infoHash === state.selectedHash)
  node.title.textContent = torrent.name
  node.pct.textContent = fmtPercent(torrent.progress)
  node.bar.className = `bar${torrent.done ? ' done' : (torrent.paused ? ' paused' : '')}`
  node.fill.style.width = `${(torrent.progress * 100).toFixed(1)}%`
  node.status.textContent = statusOf(torrent).label
  node.down.textContent = `↓ ${fmtSpeed(torrent.downloadSpeed)}`
  node.peers.textContent = `${torrent.numPeers} пир.`
}

function renderList () {
  const torrents = state.snapshot.torrents
  els.count.textContent = String(torrents.length)

  if (!torrents.length) {
    if (state.listEmpty) return
    els.list.innerHTML = '<li class="torrent-item" style="cursor:default;color:#8b96ad;font-size:13px;padding:14px">' +
      'Список пуст. Добавьте magnet-ссылку или .torrent файл.</li>'
    state.listEmpty = true
    state.listNodes.clear()
    return
  }
  if (state.listEmpty) {
    els.list.innerHTML = ''
    state.listEmpty = false
  }

  const seen = new Set()
  let prev = null
  for (const torrent of torrents) {
    seen.add(torrent.infoHash)
    let node = state.listNodes.get(torrent.infoHash)
    if (!node) {
      node = createListItem()
      state.listNodes.set(torrent.infoHash, node)
    }
    updateListItem(node, torrent)

    // Держим порядок узлов без пересборки всего списка.
    const next = prev ? prev.nextSibling : els.list.firstChild
    if (next !== node.el) els.list.insertBefore(node.el, next || null)
    prev = node.el
  }

  for (const [hash, node] of state.listNodes) {
    if (seen.has(hash)) continue
    node.el.remove()
    state.listNodes.delete(hash)
  }
}

/* ---------------- рендер деталей ---------------- */

function detailsSignature (torrent) {
  const first = torrent.files[0]
  const last = torrent.files[torrent.files.length - 1]
  return `${torrent.infoHash}|${torrent.ready}|${torrent.files.length}|${first?.path || ''}|${last?.path || ''}`
}

function renderDetails () {
  const torrent = selectedTorrent()
  if (!torrent) {
    if (state.detailsKey === 'empty') return
    els.details.innerHTML = `
      <div class="empty">
        <div class="big">↓</div>
        <div>Выберите торрент слева или добавьте новый</div>
        <div>Поддерживаются <code>magnet:</code> ссылки, <code>.torrent</code> файлы и drag &amp; drop</div>
      </div>`
    state.detailsKey = 'empty'
    state.detailRefs = null
    return
  }

  const key = detailsSignature(torrent)
  if (key !== state.detailsKey) {
    els.details.innerHTML = detailsHtml(torrent)
    state.detailRefs = collectDetailRefs()
    state.detailsKey = key
  }
  updateDetails(torrent)
}

function detailsHtml (torrent) {
  const status = statusOf(torrent)
  const selectedCount = torrent.files.filter(file => file.selected).length
  const allSelected = torrent.files.length > 0 && selectedCount === torrent.files.length
  const filesRows = torrent.files.map(file => `
    <tr>
      <td class="col-check">
        <input type="checkbox" data-file-index="${file.index}" ${file.selected ? 'checked' : ''}>
      </td>
      <td>
        <div class="file-name">
          ${file.media || file.image
            ? `<button class="play-btn" data-play="${file.index}" title="Открыть в плеере">▶</button>`
            : '<span style="width:26px;flex-shrink:0"></span>'}
          <span class="txt${file.selected ? '' : ' dim'}" title="${escapeHtml(file.displayPath || file.path)}">${escapeHtml(file.displayPath || file.path)}</span>
        </div>
      </td>
      <td class="num">${fmtBytes(file.length)}</td>
      <td class="num" data-ref="file-progress">${fmtPercent(file.progress)}</td>
    </tr>`).join('')

  const filesBlock = torrent.files.length
    ? `<table class="file-table">
         <thead>
           <tr>
             <th class="col-check"><input type="checkbox" id="files-all" title="Выбрать все" ${allSelected ? 'checked' : ''}></th>
             <th>Файл</th>
             <th style="text-align:right">Размер</th>
             <th style="text-align:right">Готово</th>
           </tr>
         </thead>
         <tbody>${filesRows}</tbody>
       </table>`
    : '<div style="color:#8b96ad;font-size:13px">Метаданные ещё не получены — список файлов появится после обмена с пирами.</div>'

  return `
    <div class="detail-head">
      <div style="min-width:0">
        <div class="detail-title">${escapeHtml(torrent.name)}</div>
        <div class="detail-sub">
          <span data-ref="status">${status.label}</span>
          ${torrent.infoHash ? `<span><code>${escapeHtml(torrent.infoHash)}</code></span>` : ''}
          <span>${torrent.files.length} ${plural(torrent.files.length, 'файл', 'файла', 'файлов')}</span>
          ${torrent.comment ? `<span>${escapeHtml(torrent.comment)}</span>` : ''}
        </div>
        <div class="detail-path" data-ref="path" title=""></div>
      </div>
      <div class="detail-actions">
        <button class="btn small" data-action="pause">${torrent.paused ? 'Продолжить' : 'Пауза'}</button>
        <button class="btn small" data-action="folder">Папка</button>
        <button class="btn small" data-action="copy">Magnet</button>
        <button class="btn small danger" data-action="remove">Удалить</button>
      </div>
    </div>

    <div class="progress-row">
      <div class="bar${torrent.done ? ' done' : ''}" data-ref="progress-bar"><span data-ref="progress-fill" style="width:${(torrent.progress * 100).toFixed(1)}%"></span></div>
      <div class="pct" data-ref="progress-pct">${fmtPercent(torrent.progress)}</div>
    </div>

    <div class="meta-grid">
      ${metaCard('Размер', fmtBytes(torrent.length), 'size')}
      ${metaCard('Скачано', fmtBytes(torrent.downloaded), 'downloaded')}
      ${metaCard('Загрузка', fmtSpeed(torrent.downloadSpeed), 'down-speed')}
      ${metaCard('Отдача', fmtSpeed(torrent.uploadSpeed), 'up-speed')}
      ${metaCard('Пиры', String(torrent.numPeers), 'peers')}
      ${metaCard('Осталось', torrent.done ? '—' : fmtEta(torrent.timeRemaining), 'eta')}
    </div>

    <div class="section-title">
      <span>Файлы</span>
      <span data-ref="selected-count">${selectedCount} из ${torrent.files.length} выбрано</span>
    </div>
    ${filesBlock}
  `
}

function collectDetailRefs () {
  const query = selector => els.details.querySelector(selector)
  const refs = {
    status: query('[data-ref="status"]'),
    path: query('[data-ref="path"]'),
    pause: query('[data-action="pause"]'),
    folder: query('[data-action="folder"]'),
    copy: query('[data-action="copy"]'),
    remove: query('[data-action="remove"]'),
    progressBar: query('[data-ref="progress-bar"]'),
    progressFill: query('[data-ref="progress-fill"]'),
    progressPct: query('[data-ref="progress-pct"]'),
    size: query('[data-ref="size"]'),
    downloaded: query('[data-ref="downloaded"]'),
    downSpeed: query('[data-ref="down-speed"]'),
    upSpeed: query('[data-ref="up-speed"]'),
    peers: query('[data-ref="peers"]'),
    eta: query('[data-ref="eta"]'),
    selectedCount: query('[data-ref="selected-count"]'),
    all: query('#files-all'),
    files: new Map()
  }

  for (const checkbox of els.details.querySelectorAll('input[data-file-index]')) {
    const index = Number(checkbox.dataset.fileIndex)
    const row = checkbox.closest('tr')
    refs.files.set(index, {
      checkbox,
      name: row.querySelector('.txt'),
      progress: row.querySelector('[data-ref="file-progress"]')
    })
  }
  return refs
}

function updateDetails (torrent) {
  const refs = state.detailRefs
  if (!refs) return

  refs.status.textContent = statusOf(torrent).label
  refs.pause.textContent = torrent.paused ? 'Продолжить' : 'Пауза'
  refs.progressBar.className = `bar${torrent.done ? ' done' : ''}`
  refs.progressFill.style.width = `${(torrent.progress * 100).toFixed(1)}%`
  refs.progressPct.textContent = fmtPercent(torrent.progress)
  refs.path.textContent = torrent.path || '—'
  refs.path.title = torrent.path || ''

  refs.size.textContent = fmtBytes(torrent.length)
  refs.downloaded.textContent = fmtBytes(torrent.downloaded)
  refs.downSpeed.textContent = fmtSpeed(torrent.downloadSpeed)
  refs.upSpeed.textContent = fmtSpeed(torrent.uploadSpeed)
  refs.peers.textContent = String(torrent.numPeers)
  refs.eta.textContent = torrent.done ? '—' : fmtEta(torrent.timeRemaining)

  const selectedCount = torrent.files.filter(file => file.selected).length
  refs.selectedCount.textContent = `${selectedCount} из ${torrent.files.length} выбрано`
  if (refs.all && !state.busy.has('all')) {
    refs.all.checked = torrent.files.length > 0 && selectedCount === torrent.files.length
    refs.all.indeterminate = selectedCount > 0 && selectedCount < torrent.files.length
  }

  for (const [index, fileRefs] of refs.files) {
    const file = torrent.files[index]
    if (!file) continue
    if (!state.busy.has(`file:${index}`)) fileRefs.checkbox.checked = file.selected
    fileRefs.name.classList.toggle('dim', !file.selected)
    const progress = fmtPercent(file.progress)
    if (fileRefs.progress.textContent !== progress) fileRefs.progress.textContent = progress
  }

  syncBusy()
}

function metaCard (key, value, ref = '') {
  return `<div class="meta-card"><div class="k">${key}</div><div class="v"${ref ? ` data-ref="${ref}"` : ''}>${value}</div></div>`
}

/* ---------------- общий рендер ---------------- */

function render () {
  const scrollDetails = els.details.scrollTop
  const scrollList = els.list.scrollTop

  if (state.selectedHash && !state.snapshot.torrents.some(t => t.infoHash === state.selectedHash)) {
    state.selectedHash = null
  }
  if (!state.selectedHash && state.snapshot.torrents.length) {
    state.selectedHash = state.snapshot.torrents[0].infoHash
  }

  els.globalDown.textContent = fmtSpeed(state.snapshot.stats.downloadSpeed)
  els.globalUp.textContent = fmtSpeed(state.snapshot.stats.uploadSpeed)
  els.downloadPath.textContent = state.snapshot.downloadPath || '—'
  els.downloadPath.title = state.snapshot.downloadPath || ''

  renderList()
  renderDetails()

  els.details.scrollTop = scrollDetails
  els.list.scrollTop = scrollList
}

/* ---------------- действия ---------------- */

async function addTorrent (payload) {
  return runBusy('add', async () => {
    const result = await api.add(payload)
    if (!result.ok) {
      toast(result.error || 'Не удалось добавить торрент', 'error')
      return
    }
    toast('Торрент добавлен', 'success')
    if (result.infoHash) state.selectedHash = result.infoHash
    await refresh()
  })
}

async function refresh () {
  state.snapshot = await api.snapshot()
  render()
}

async function addFromInput () {
  const value = els.input.value.trim()
  if (!value || state.busy.has('add')) return
  els.input.value = ''

  if (/\.torrent$/i.test(value) && !value.startsWith('magnet:')) {
    await addTorrent({ filePath: value })
    return
  }
  await addTorrent({ magnet: value })
}

/* ---------------- события ---------------- */

els.form.addEventListener('submit', event => {
  event.preventDefault()
  addFromInput()
})

els.pickFile.addEventListener('click', () => runBusy('pick', async () => {
  const result = await api.pickTorrentFile()
  if (!result.ok) return
  for (const filePath of result.filePaths) {
    await addTorrent({ filePath })
  }
}))

els.changeDir.addEventListener('click', () => runBusy('dir', async () => {
  const result = await api.pickDownloadDir()
  if (!result.ok) {
    if (result.error) toast(result.error, 'error')
    return
  }
  if (result.move) {
    const { moved, skipped } = result.move
    if (moved.length) toast(`Перенесено торрентов: ${moved.length}`, 'success')
    if (skipped.length) {
      const first = skipped[0]
      toast(`Не перенесено: ${skipped.length} — ${first.name}: ${first.reason}`, 'error')
    }
    if (!moved.length && !skipped.length) {
      toast(`Новые торренты будут качаться в ${result.downloadPath}`, 'success')
    }
  } else {
    toast(`Новые торренты будут качаться в ${result.downloadPath}`, 'success')
  }
  await refresh()
}))

els.list.addEventListener('click', event => {
  const item = event.target.closest('.torrent-item[data-hash]')
  if (!item) return
  state.selectedHash = item.dataset.hash || null
  render()
})

els.details.addEventListener('click', async event => {
  const torrent = selectedTorrent()
  if (!torrent) return

  const playButton = event.target.closest('[data-play]')
  if (playButton) {
    const file = torrent.files[Number(playButton.dataset.play)]
    if (file) openPlayer(file, torrent)
    return
  }

  const actionButton = event.target.closest('[data-action]')
  if (!actionButton || actionButton.disabled) return

  const action = actionButton.dataset.action

  if (action === 'pause') {
    await runBusy('pause', async () => {
      const result = await api.setPaused({ infoHash: torrent.infoHash, paused: !torrent.paused })
      if (!result.ok) toast(result.error || 'Не удалось изменить состояние', 'error')
      await refresh()
    })
  }

  if (action === 'folder') {
    await runBusy('folder', async () => {
      const result = await api.openFolder(torrent.infoHash)
      if (!result.ok) toast(result.error || 'Не удалось открыть папку', 'error')
    })
  }

  if (action === 'copy') {
    if (!torrent.magnetURI) {
      toast('Magnet-ссылка ещё не готова', 'error')
      return
    }
    await runBusy('copy', async () => {
      try {
        await navigator.clipboard.writeText(torrent.magnetURI)
        toast('Magnet-ссылка скопирована', 'success')
      } catch {
        toast('Не удалось скопировать ссылку', 'error')
      }
    })
  }

  if (action === 'remove') {
    state.removeTarget = torrent
    els.removeName.textContent = torrent.name
    els.removeFiles.checked = false
    els.removeDialog.showModal()
  }
})

els.details.addEventListener('change', async event => {
  const torrent = selectedTorrent()
  if (!torrent) return

  if (event.target.id === 'files-all') {
    await runBusy('all', async () => {
      const result = await api.setAllFilesSelected({ infoHash: torrent.infoHash, selected: event.target.checked })
      if (!result.ok) toast(result.error || 'Не удалось изменить выбор файлов', 'error')
      await refresh()
    })
    return
  }

  const checkbox = event.target.closest('input[data-file-index]')
  if (!checkbox) return
  const index = Number(checkbox.dataset.fileIndex)
  await runBusy(`file:${index}`, async () => {
    const result = await api.setFileSelected({ infoHash: torrent.infoHash, index, selected: checkbox.checked })
    if (!result.ok) toast(result.error || 'Не удалось изменить выбор файла', 'error')
    await refresh()
  })
})

els.removeCancel.addEventListener('click', () => {
  els.removeDialog.close()
  state.removeTarget = null
})

els.removeConfirm.addEventListener('click', () => runBusy('remove', async () => {
  const target = state.removeTarget
  const deleteFiles = els.removeFiles.checked
  els.removeDialog.close()
  state.removeTarget = null
  if (!target) return
  const result = await api.remove({ infoHash: target.infoHash, deleteFiles })
  if (!result.ok) {
    toast(result.error || 'Не удалось удалить торрент', 'error')
    return
  }
  toast(deleteFiles ? 'Торрент и файлы удалены' : 'Торрент удалён из списка', 'success')
  await refresh()
}))

/* ---------------- плеер ---------------- */

const PLAYER_ERRORS = {
  1: 'загрузка прервана',
  2: 'ошибка сети — поток недоступен',
  3: 'поток повреждён или формат не поддерживается',
  4: 'формат файла не поддерживается'
}

function showPlayerError (message) {
  els.playerError.textContent = message
  els.playerError.classList.remove('hidden')
}

function hidePlayerError () {
  els.playerError.textContent = ''
  els.playerError.classList.add('hidden')
}

function onMediaError (media, reason) {
  // При закрытии плеера src снимается и тоже может прийти error — игнорируем.
  if (els.player.classList.contains('hidden') || !media.getAttribute('src')) return
  const detail = reason || 'не удалось загрузить поток'
  showPlayerError(
    `Не удалось воспроизвести файл: ${detail}. ` +
    'Возможно, файл ещё не скачан или кодек не поддерживается. ' +
    'Дождитесь загрузки или откройте файл в системном плеере через «Папка».'
  )
}

function openPlayer (file, torrent) {
  els.playerTitle.textContent = `${torrent.name} — ${file.name}`
  els.video.classList.add('hidden')
  els.audio.classList.add('hidden')
  els.image.classList.add('hidden')
  hidePlayerError()

  const target = file.media && /\.(mp3|flac|wav|m4a|aac|opus|oga|weba)$/i.test(file.name)
    ? els.audio
    : (file.image ? els.image : els.video)

  target.classList.remove('hidden')
  target.src = file.streamUrl
  els.player.classList.remove('hidden')
}

function closePlayer () {
  els.player.classList.add('hidden')
  hidePlayerError()
  for (const media of [els.video, els.audio, els.image]) {
    media.pause?.()
    media.removeAttribute('src')
    media.load?.()
  }
}

els.video.addEventListener('error', () => {
  onMediaError(els.video, els.video.error ? PLAYER_ERRORS[els.video.error.code] : null)
})
els.audio.addEventListener('error', () => {
  onMediaError(els.audio, els.audio.error ? PLAYER_ERRORS[els.audio.error.code] : null)
})
els.image.addEventListener('error', () => {
  onMediaError(els.image, 'файл ещё не скачан или поток недоступен')
})

els.playerClose.addEventListener('click', closePlayer)
els.player.addEventListener('click', event => {
  if (!els.playerBox.contains(event.target)) closePlayer()
})
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !els.player.classList.contains('hidden')) closePlayer()
})

/* ---------------- drag & drop ---------------- */

let dragDepth = 0

window.addEventListener('dragenter', event => {
  event.preventDefault()
  dragDepth++
  els.dropZone.classList.remove('hidden')
})

window.addEventListener('dragover', event => {
  event.preventDefault()
})

window.addEventListener('dragleave', event => {
  event.preventDefault()
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) els.dropZone.classList.add('hidden')
})

window.addEventListener('drop', async event => {
  event.preventDefault()
  dragDepth = 0
  els.dropZone.classList.add('hidden')

  const files = [...(event.dataTransfer?.files || [])]
  if (!files.length) return

  for (const file of files) {
    const filePath = api.pathForFile(file)
    if (!filePath) continue
    if (!/\.torrent$/i.test(filePath)) {
      toast(`Пропущен ${file.name}: поддерживаются только .torrent`, 'error')
      continue
    }
    await addTorrent({ filePath })
  }
})

/* ---------------- подписки ---------------- */

api.onUpdate(snapshot => {
  state.snapshot = snapshot
  render()
})

api.onToast(({ message, kind }) => toast(message, kind))

/* ---------------- старт ---------------- */

;(async () => {
  const info = await api.getState()
  state.snapshot.downloadPath = info.downloadPath
  await refresh()
})()
