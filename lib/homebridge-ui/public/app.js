// The settings page's script (homebridge-ui/public/index.html loads it). The same page is used by the plugin's own web page
// (lib/web.js), where window.homebridge is a stand-in that talks to /api/hb.
;(() => {
  const $ = s => document.querySelector(s)
  const $$ = s => [
    ...document.querySelectorAll(s),
  ]
  const esc = v =>
    String(v ?? '').replace(
      /[&<>"']/g,
      c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        '\'': '&#39;',
      })[c],
    )
  const W = w => (w == null
    ? '–'
    : Math.abs(w) >= 1000
      ? `${(w / 1000).toFixed(2)} kW`
      : `${Math.round(w)} W`)
  const kWh = k => (k >= 100
    ? `${Math.round(k).toLocaleString()} kWh`
    : k >= 10
      ? `${k.toFixed(1)} kWh`
      : `${k.toFixed(2)} kWh`)
  // the plugin's sums against the meter's own count (V.health.check)
  const within = c =>
    Math.abs(c.pct) < 0.5
      ? 'within 0.5% of'
      : `${Math.abs(c.pct).toFixed(1)}% ${c.pct > 0
        ? 'above'
        : 'below'}`
  const ago = (t) => {
    if (!t) {
      return '–'
    }
    const s = (Date.now() - t) / 1000
    return s < 90
      ? 'just now'
      : s < 5400
        ? `${Math.round(s / 60)} min ago`
        : s < 129600
          ? `${Math.round(s / 3600)} h ago`
          : `${Math.round(s / 86400)} days ago`
  }
  const cycleName = c => (c.sure
    ? c.name
    : `probably ${c.name}`)
  const dur = s =>
    s == null
      ? ''
      : s >= 3600
        ? `${(s / 3600).toFixed(1)} h`
        : `${Math.max(1, Math.round(s / 60))} min`
  const listOf = a => a.length < 2
    ? a.join('')
    : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`
  const plural = (n, w, ws) => `${n} ${n === 1
    ? w
    : ws || `${w}s`}`
  const SRC = { set: 'your figure', learned: 'learned', default: 'default' }
  const TILE = {
    none: 'None',
    faucet: 'Faucet (time left)',
    switch: 'Switch',
    outlet: 'Outlet',
    light: 'Light',
    fan: 'Fan',
    purifier: 'Air purifier',
    humidifier: 'Humidifier',
    dehumidifier: 'Dehumidifier',
    heater: 'Heater',
    cooler: 'Air conditioner',
    occupancy: 'Occupancy sensor',
    contact: 'Contact sensor',
    motion: 'Motion sensor',
  }
  const HB = window.homebridge
  let sumBy = 'appl' // Where it went: by appliance or by room
  let FOUND = null
  let finding = false // Find Shellys: the last result, kept while the page is open
  let V = null
  let busy = false
  let roomsEditing = false
  let otherDraft = null
  let editing = null
  let naming = null
  let sumDays = 1
  let planDraft = null
  let S1 = null
  let allTips = false

  // which headings are open is remembered on this browser (Today open the first time)
  const OPEN_KEY = 'home-energy-open'
  try {
    const o = JSON.parse(localStorage.getItem(OPEN_KEY) || 'null')
    if (o) {
      for (const d of $$('details.sec')) d.open = !!o[d.id]
    }
  } catch {}
  $$('details.sec').forEach(d =>
    d.addEventListener('toggle', () => {
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(Object.fromEntries($$('details.sec').map(x => [x.id, x.open]))))
      } catch {}
      if (d.id === 'sec-today' && d.open) {
        renderSummary()
      }
      if (d.id === 'sec-set' && d.open && V) {
        renderSettings()
        renderBills(true)
      }
    }))
  // Appliances → + Add a device: the find and add forms, shown or hidden
  function addDev(show = $('#addDev').style.display === 'none') {
    $('#addDev').style.display = show ? '' : 'none'
    $('#addDevBtn').setAttribute('aria-expanded', String(show))
  }
  // the device list in Settings, showing only the ones not connected
  function showProblems() {
    if (isFolded('hw')) {
      toggleFold('hw')
    }
    F.dshow = 'problem'
    $('#dshow').value = 'problem'
    saveF()
    renderDev()
    openSec('sec-set')
    $('#card-hw').scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }
  const openCard = (id) => {
    const card = $(`#${id}`)
    openSec('sec-set')
    if (isFolded(card.dataset.foldwrap)) {
      toggleFold(card.dataset.foldwrap)
    }
    card.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }
  const openSec = (id) => {
    const d = $(`#${id}`)
    if (!d.open) {
      d.open = true
    }
    d.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }

  // ---------- talking to the plugin ----------
  async function call(action, args = {}, quiet = false) {
    const r = await HB.request('/call', { action, args })
    if (r.notRunning) {
      showNotRunning(r.error)
    }
    if (!r.ok) {
      if (!quiet) {
        HB.toast.error(r.error, 'Shelly Home Energy')
      }
      throw Object.assign(new Error(r.error), { shown: true })
    }
    return r.result
  }
  async function act(action, args, okMsg) {
    try {
      const r = await call(action, args)
      if (okMsg) {
        HB.toast.success(okMsg, 'Shelly Home Energy')
      }
      await refresh(true)
      return r
    } catch (e) {
      if (!e.shown) {
        HB.toast.error(e.message, 'Shelly Home Energy')
      }
      return undefined
    }
  }
  // help, on the plugin's wiki. The whole pages, as the numbered headings in them can change
  const HELP = 'https://github.com/homebridge-plugins/homebridge-shelly-energy'
  const helpLink = (path, text) => `<a href="${HELP}/${path}" target="_blank" rel="noopener">${text}</a>`
  const GUIDE = helpLink('wiki/User-Guide', 'User guide')
  const ERRORS = helpLink('wiki/Common-Errors', 'Common errors')
  // the plugin isn't running. On a fresh install that's because config.json has no block for it yet (Homebridge only starts a
  // platform plugin that has one, and only then offers Child Bridge Config): offer to add it here
  async function showNotRunning(msg) {
    const n = $('#notRunning')
    n.style.display = ''
    windowSave(true)
    let blocks = null
    if (!HB.web) {
      try {
        blocks = await HB.getPluginConfig()
      } catch {}
    }
    const steps = '<ol style="margin:.4rem 0 0 1.1rem;padding:0"><li>Restart Homebridge, then reload this page.</li><li>In the Home app choose <b>+ → Add Accessory</b> and add this plugin\'s bridge twice, with the two pairing codes Homebridge shows for it: the <b>Matter</b> one for the outlets with watts, and the <b>HomeKit</b> one for the taps with the time left and alerts.</li></ol><div class="muted" style="margin-top:.3rem">It gets its own bridge, with Matter and HomeKit on. To change that later: Plugins → <b>⋮</b> → Child Bridge Config.</div>'
    if (setupDone) {
      put('#notRunning', `<b>Set up.</b> Now:${steps}<div style="margin-top:.4rem">New here? ${GUIDE}</div>`)
    } else if (Array.isArray(blocks) && !blocks.length) {
      put(
        '#notRunning',
        `<b>Welcome! One step before this page can work.</b> Homebridge only starts this plugin once it has its settings in config.json.
      <div class="gap" style="margin:.5rem 0"><button class="btn btn-primary btn-sm" id="firstSetup">Set up the plugin</button></div><span class="muted">Then:</span>${steps}<div style="margin-top:.4rem">New here? ${GUIDE}</div>`,
      )
    } else {
      put(
        '#notRunning',
        `${esc(msg)}${HB.web
          ? ''
          : '<div class="muted" style="margin-top:.3rem">If this is a new install: check that it has a child bridge (Plugins → <b>⋮</b> → Child Bridge Config) and that the child bridge is running, then reload this page.</div>'}<div style="margin-top:.3rem">Help: ${GUIDE} · ${ERRORS}</div>`,
      )
    }
  }
  // the Homebridge UI's own Save, under this page: each card here saves itself, and that one would only ask for a restart (and lose
  // what's typed). It's needed only to add the plugin to config.json
  let canSave = true
  function windowSave(on) {
    if (on !== canSave) {
      canSave = on
      if (on) {
        HB.enableSaveButton?.()
      } else {
        HB.disableSaveButton?.()
      }
    }
  }
  let setupDone = false
  // its own child bridge with Matter on, and HomeKit, which is on unless switched off: outlets come over one, the taps and alerts over
  // the other. Homebridge picks the ports. The id is a new one of the locally administered kind, as Homebridge makes them
  function newBridge() {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(5)), x => x.toString(16).padStart(2, '0').toUpperCase())
    return {
      username: ['0E', ...id].join(':'),
      name: 'Shelly Home Energy',
      matter: {},
    }
  }
  async function firstSetup() {
    try {
      await saveConfig([
        {
          platform: 'ShellyHomeEnergy',
          name: 'Shelly Home Energy',
          _bridge: newBridge(),
        },
      ])
      setupDone = true
      HB.toast.success(
        typeof HB.savePluginConfig === 'function'
          ? 'Set up, with Matter and HomeKit on. Now restart Homebridge.'
          : 'Press Save below to add it to config.json, then restart Homebridge.',
        'Shelly Home Energy',
      )
      showNotRunning('')
    } catch (e) {
      HB.toast.error(e.message, 'Shelly Home Energy')
    }
  }
  async function refresh(force = false) {
    if (busy && !force) {
      return
    }
    busy = true
    try {
      V = await call('view', ICONP
        ? {}
        : { icons: true }, true)
      if (V.plugin.icons) {
        ICONP = V.plugin.icons
        ICON_NAMES = V.plugin.iconLabels || {}
      }
      $('#notRunning').style.display = 'none'
      render()
    } catch (e) {
      if (!V) {
        $('#status').innerHTML = '<span class="dot"></span>Not connected to the plugin.'
      }
    } finally {
      busy = false
    }
  }
  // only redraw a part when its content changed and nothing in it is being typed in
  // parts of Today that can be folded away (Ways to save, Where it went): just their heading, remembered in this browser
  const FOLD_KEY = 'home-energy-folded'
  const SETUP_KEY = 'home-energy-setup-open'
  const FOLDABLE = {
    summary: 'Energy',
  }
  // the Settings cards start closed (each shows a short summary); what was opened or closed is remembered
  const CLOSED = new Set([
    'meter',
    'mtr',
    'notify',
    'plan',
    'sunplan',
    'bill',
    'weather',
    'solar',
    'clean',
    'hw',
    'web',
    'data',
  ])
  const isFolded = id => folded[id] ?? CLOSED.has(id)
  let folded = {}
  try {
    folded = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}
  } catch {}
  function foldable(id, html) {
    const m = html.match(/^\s*<h6 class="sub2">([\s\S]*?)<\/h6>/)
    if (!m) {
      return html
    }
    const shut = isFolded(id)
    return `<h6 class="sub2 foldh" data-fold="${id}" role="button" tabindex="0" aria-expanded="${!shut}" title="${shut ? 'Show' : 'Hide'} ${FOLDABLE[id]}"><span class="caret">${shut ? '▸' : '▾'}</span>${shut
      ? `${FOLDABLE[id]} <span class="muted" style="font-weight:400;font-size:var(--f1)">· hidden, tap to show</span>`
      : m[1]}</h6>${shut
      ? ''
      : html.slice(m[0].length)}`
  }
  function toggleFold(id) {
    folded[id] = !isFolded(id)
    if (folded[id] === CLOSED.has(id)) {
      delete folded[id]
    }
    try {
      localStorage.setItem(FOLD_KEY, JSON.stringify(folded))
    } catch {}
    const box = $(`[data-foldwrap="${id}"]`)
    if (box) {
      box.classList.toggle('folded', isFolded(id))
      box.querySelector('.foldh')?.setAttribute('aria-expanded', String(!isFolded(id)))
      return
    }
    const el = $(`#${id}`)
    el._html = null
    el._raw = null
    renderSummary()
    renderWeek() // part of the Energy card: redrawn at the right width once it shows
  }
  // the folds that are part of the page itself: as they were left
  setTimeout(() => applyFolds())
  function applyFolds() {
    for (const b of $$('[data-foldwrap]')) {
      const f = isFolded(b.dataset.foldwrap)
      b.classList.toggle('folded', f)
      b.querySelector('.foldh')?.setAttribute('aria-expanded', String(!f))
    }
  }
  // force: redraw even with a box in it selected (after the user changed something there themselves)
  function put(el, html, force = false) {
    if (typeof el === 'string') {
      el = $(el)
    }
    if (!el) {
      return
    }
    if (FOLDABLE[el.id]) {
      html = foldable(el.id, html)
    }
    if (el._html === html) {
      return
    }
    if (!force && el.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) {
      return
    }
    if (!force && el.closest('[data-savecard].dirty')) {
      return
    } // a Settings card with changes not saved yet keeps them
    // a "More about this" that was opened stays open when its card is drawn again
    const was = [
      ...el.querySelectorAll('details.more'),
    ].map(d => d.open)
    el.innerHTML = html
    el._html = html
    if (was.includes(true)) {
      const now = el.querySelectorAll('details.more')
      if (now.length === was.length) {
        now.forEach((d, i) => (d.open = was[i]))
      }
    }
  }
  // an appliance's icon: a Google Material Symbol, drawn from the paths the plugin sends once (lib/icons.js). None chosen = bolt,
  // "No icon" ('none') = nothing (the space is kept in lists so names line up)
  let ICONP = null
  const icon = name =>
    name === 'none' || !ICONP
      ? ''
      : `<svg viewBox="0 0 24 24" aria-hidden="true" data-i="${esc(ICONP[name] ? name : 'bolt')}"><path d="${esc(ICONP[name] || ICONP.bolt)}"/></svg>`
  let ICON_NAMES = {} // plain names for the icons (lib/icons.js ICON_LABELS), sent with them
  const iconLabel = k => ICON_NAMES[k] || k.replace(/_/g, ' ')
  const ico = name => `<span class="ico">${icon(name)}</span>`
  // auto: what Automatic draws until the name changes. nameBox: the id of the box the name is typed in
  const iconSelect = (id, cur, nameBox, auto = '') =>
    `<div class="gap" style="flex-wrap:nowrap"><span class="ico" data-icoprev>${icon(cur || auto)}</span><select class="form-control" id="${id}" data-iconsel="${esc(nameBox)}"><option value=""${!cur
      ? ' selected'
      : ''}>Automatic</option><option value="none"${cur === 'none'
      ? ' selected'
      : ''}>No icon</option>${Object.keys(
      ICONP || {},
    )
      .filter(k => ![
        'help',
        'settings',
        'today',
        'home',
        'warning',
      ].includes(k))
      .sort((a, b) => iconLabel(a).localeCompare(iconLabel(b)))
      .map(k => `<option value="${k}"${k === cur
        ? ' selected'
        : ''}>${esc(iconLabel(k))}</option>`)
      .join('')}</select></div>`
  // rooms in the order set with Edit rooms (Your appliances) (A–Z until it's been set); "No room" always last
  const roomSort = (a, b) => {
    const R = V.settings.rooms
    const o = V.settings.roomsOrdered
    if (!a || !b) {
      return !a - !b
    }
    const i = o
      ? R.indexOf(a)
      : -1
    const j = o
      ? R.indexOf(b)
      : -1
    return (i < 0) - (j < 0) || (i >= 0 && j >= 0
      ? i - j
      : a.localeCompare(b))
  }
  // the room picker: No room, your rooms, and "+ New room…" which opens a box to type the new one's name
  const roomPicker = (id, cur) => {
    const rooms = [
      ...new Set([
        ...V.settings.rooms,
        ...(cur
          ? [cur]
          : []),
      ]),
    ].sort(roomSort)
    return `<div data-roompick="${esc(id)}"><select class="form-control" data-roomsel><option value=""${!cur
      ? ' selected'
      : ''}>No room</option>${rooms.map(r => `<option value="${esc(r)}"${r === cur
      ? ' selected'
      : ''}>${esc(r)}</option>`).join('')}<option value="__new">+ New room…</option></select>
      <input class="form-control" data-roomnew maxlength="40" placeholder="New room's name, e.g. Laundry" style="display:none;margin-top:.35rem" autocomplete="off"></div>`
  }
  // what a picker holds: the chosen room, or the new one typed (null if "New room" was chosen and left empty)
  const roomOf = (id) => {
    const w = $(`[data-roompick="${CSS.escape(id)}"]`)
    if (!w) {
      return undefined
    }
    const v = w.querySelector('[data-roomsel]').value
    return v === '__new'
      ? w.querySelector('[data-roomnew]').value.trim() || null
      : v
  }
  // times of day the way the plan's hours are written: 07:00, 13:45
  const clock = t => new Date(t).toTimeString().slice(0, 5)
  const money = v => (V?.settings.currency || '$') + (v >= 100
    ? Math.round(v).toLocaleString()
    : v.toFixed(2))

  // ---------- questions on the page (the browser's own are blocked in the Homebridge UI) ----------
  let asking = null
  function ask(anchor, text, { input = null, placeholder = '', ok = 'OK', danger = false } = {}) {
    asking?.done(null)
    return new Promise((resolve) => {
      const box = document.createElement('div')
      box.className = 'ask'
      box.innerHTML = `<p>${esc(text)}</p>${input !== null
        ? `<input class="form-control" data-askin value="${esc(input)}" placeholder="${esc(placeholder)}" autocomplete="off" style="margin-bottom:.5rem">`
        : ''}
        <div class="gap"><button class="btn ${danger ? 'btn-danger' : 'btn-primary'} btn-sm" data-askok>${esc(ok)}</button><button class="btn btn-secondary btn-sm" data-askno>Cancel</button></div>`
      const row = anchor?.closest('tr')
      let holder = box
      if (row) {
        holder = document.createElement('tr')
        const td = document.createElement('td')
        td.colSpan = 20
        td.appendChild(box)
        holder.appendChild(td)
        row.after(holder)
      } else {
        ;(anchor?.closest('.gap, p, .row2, div') || $('#he')).after(holder)
      }
      const field = box.querySelector('[data-askin]')
      const done = (v) => {
        if (asking?.box !== box) {
          return
        }

        asking = null
        holder.remove()
        resolve(v)
      }
      asking = { box, done }
      box.querySelector('[data-askok]').onclick = () => done(field
        ? field.value.trim()
        : true)
      box.querySelector('[data-askno]').onclick = () => done(null)
      if (field) {
        field.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            done(field.value.trim())
          }

          if (e.key === 'Escape') {
            done(null)
          }
        })
      }
      (field || box.querySelector('[data-askok]')).focus()
      holder.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
    })
  }

  // ---------- drawing ----------
  // set up but not answering; still connecting, or looking up its name, isn't a fault yet
  const meterDown = () => !!V.settings.em.host && !V.em.ok && !V.em.waiting
  // is this plugin's bridge in Apple Home? From Homebridge's own record of who has added it (lib/apple-home.js)
  function appleState() {
    const { matterOn, hapOn, apple } = V.tiles
    const matter = matterOn && ['apple', 'paired'].includes(apple?.matter)
    const homekit = hapOn && apple?.homekit === true
    const hub = ' This can\'t tell if your home hub is switched off.'
    if (matter || homekit) {
      const only = matter && !homekit && hapOn && apple.homekit === false
        ? ' (Matter only)'
        : homekit && !matter && matterOn
          ? ' (HomeKit only)'
          : ''
      return {
        ok: matter,
        dot: only === ' (HomeKit only)'
          ? 'wait'
          : 'ok',
        say: `connected${only}`,
        why: (only === ' (Matter only)'
          ? 'Appliances and the meter are in Apple Home. Running and alert tiles come over HomeKit, which hasn\'t been added.'
          : only
            ? 'Running and alert tiles are in Apple Home. Appliances and the meter come over Matter, which hasn\'t been added.'
            : 'Apple Home has added this plugin\'s bridge.') + hub,
      }
    }
    if (apple?.matter == null && apple?.homekit == null) {
      return {
        ok: false,
        dot: 'wait',
        say: 'can\'t tell',
        why: 'Homebridge has no record yet of who has added this plugin\'s bridge.',
      }
    }
    return {
      ok: false,
      dot: '',
      say: 'not added yet',
      why: `${apple.matter === 'other'
        ? 'Another app has added this plugin\'s bridge, but not Apple Home. '
        : ''}Add it in the Home app with the code shown for this plugin's bridge in Homebridge.`,
    }
  }
  // keep the screen on while the page is open. Not every browser can, and some only after a tap, so it's asked for again then
  let onLock = null
  let wantOn = false
  const askOn = async () => {
    if (!wantOn || onLock || document.hidden || !navigator.wakeLock) {
      return
    }
    try {
      onLock = await navigator.wakeLock.request('screen')
      onLock.addEventListener('release', () => (onLock = null))
    } catch {}
  }
  function stayOn(on) {
    wantOn = !!on
    if (!wantOn) {
      onLock?.release()
      onLock = null
    }
    askOn()
  }
  document.addEventListener('visibilitychange', askOn)
  document.addEventListener('pointerdown', askOn)
  function render() {
    windowSave(false)
    if (asking) {
      return
    } // never redraw with a question open
    put(
      '#status',
      `<span><span class="dot ${V.em.ok
        ? 'ok'
        : V.em.waiting
          ? 'wait'
          : ''}"></span>Shelly: ${esc(V.em.msg)}</span>
      <span><span class="dot ${V.tiles.matterOn ? 'ok' : ''}"></span>Matter: ${V.tiles.matterOn
    ? `on, ${plural(V.tiles.outlets, 'outlet')}`
    : V.tiles.matterFailed
      ? 'didn\'t start'
      : 'off for this bridge'}</span>
      <span id="stApple" title="${esc(appleState().why)}"><span class="dot ${appleState().dot}"></span>Apple Home: ${appleState().say}</span>${HB.web && V.web?.readOnly && !V.web.today
    ? '<span class="muted">· View only</span>'
    : ''}`,
    )
    $('#he').classList.toggle('ro', !!(HB.web && V.web?.readOnly))
    // the web page set to Today and Energy only, for a screen on the wall
    const wall = !!(HB.web && V.web?.today)
    $('#he').classList.toggle('wall', wall)
    if (wall) {
      $('#sec-today').open = true
      $('#sec-appl').open = $('#sec-set').open = false
    }
    stayOn(wall && V.web.awake)
    const F = V.settings.features
    $('#he').classList.toggle('nocosts', !F.costs)
    // Solar or a price was just changed: today's cost is worked out again now, not at the next refresh
    const prices = JSON.stringify([F.solar, V.settings.solar, V.settings.tariff])
    if (render.prices && render.prices !== prices) {
      renderSummary()
    }
    render.prices = prices
    if (render.clean !== undefined && render.clean !== F.clean) {
      renderSummary()
    }
    render.clean = F.clean
    $('#he').classList.toggle('noalerts', !F.alerts)
    $('#he').classList.toggle('noadv', !F.advanced)
    $('#he').classList.toggle('nosolar', !F.solar)
    $('#he').classList.toggle('noclean', !F.clean)
    $('#he').classList.toggle('nosunwx', !(F.solar && V.settings.solar?.gen)) // the weather card is for solar too
    for (const el of $$('[data-feature]')) el.checked = !!F[el.dataset.feature]
    // the web page can't switch itself off
    $('#fAdvRow').style.display = HB.web ? 'none' : ''
    for (const el of $$('[data-secico]')) {
      if (!el.innerHTML && ICONP) {
        el.innerHTML = icon(el.dataset.secico)
      }
    }
    renderToday()
    renderHouse()
    renderWeek()
    renderTeach()
    if (!naming) {
      renderPat()
    }
    if (!editing) {
      renderAppl()
    }
    renderSettings()
    renderFound()
    put('#foot', `${esc(V.plugin.name)} ${esc(V.plugin.version)} · your readings stay on your home network<br>${GUIDE} · ${ERRORS} · ${helpLink('issues/new/choose', 'Get help')}`)
  }
  const notAnswering = () =>
    V.shelly.filter(s => s.ok === false).length
    + V.matter.filter(m => ['failed', 'offline'].includes(m.status)).length
  // why switches of a device that doesn't measure couldn't be used to learn its watts, most common first
  const SKIP_WHY = {
    busy: 'something else changed at the same moment',
    noisy: 'the house reading was too jumpy',
    readings: 'no meter readings around it',
    late: 'the switch was reported late',
    wrongway: 'the house reading went the other way',
  }
  function skipWhy(e) {
    const w = Object.entries(e.why || {})
      .filter(([k, n]) => SKIP_WHY[k] && n > 0)
      .sort((a, b) => b[1] - a[1])
    if (!w.length) {
      return ''
    }
    const tip
      = w[0][0] === 'busy'
        ? 'Switch it a few times while little else is running.'
        : w[0][0] === 'noisy'
          ? 'Switch it when the heat pump, spa or other big loads are off.'
          : w[0][0] === 'readings'
            ? 'Check the whole-house meter is answering.'
            : ''
    return `${w.map(([k, n]) => `${n}: ${SKIP_WHY[k]}`).join('; ')}. ${tip}`
  }

  // ---------- the house on Today ----------
  // The house right now: power moving from the panels, a battery and the power company (lib/live-flow.js). Redrawn only when
  // something comes or goes; the figures are changed in place, so the dots keep moving smoothly.
  function renderHouse() {
    const L = V.live
    $('#nowBox').style.display = V.now ? '' : 'none'
    const solar = L ? L.solar : V.settings.features.solar
    const bat = L?.bat != null
    const on = {
      sun: L?.sun > 0,
      bat: bat && L.bat !== 0,
      grid: !!L?.grid,
    }
    const flow = (k, d, out) => (on[k]
      ? `<g class="hf hf-${k}${out ? ' out' : ''}"><path class="hft" d="${d}"/><path class="hfd" d="${d}"/></g>`
      : '')
    const sky = {
      sun: `<g class="spsun" transform="translate(56 48)"><circle r="20"/>${Array.from({ length: 8 }, (_, i) => `<line y1="-27" y2="-34" transform="rotate(${i * 45})"/>`).join('')}</g>`,
      cloud: '<path class="hcloud" d="M36 66a14 14 0 0 1 2-28a20 20 0 0 1 38-2a15 15 0 0 1 4 30Z"/>',
      moon: '<path class="hcloud" d="M58 22a25 25 0 1 0 23 35a21 21 0 0 1-23-35Z"/>',
    }
    const left = solar || bat
      ? 0
      : 116
    const top = solar ? 0 : 66 // nothing in the sky
    const name = V.settings.provider?.name || 'Power company'
    // with Clean power on: a leaf on the pole in one of the grid's cleaner hours, and a word on when they end or start
    const C = V.clean
    const hours = C?.today?.hours
    const leaf = !!hours?.[C.hour]
    const end = leaf
      ? hours.findIndex((ok, h) => h > C.hour && !ok)
      : -1
    const green = leaf
      ? `Cleaner power until ${end < 0
        ? 'midnight'
        : hourText(end)}.`
      : hours && C.today.best?.from > C.hour
        ? `Cleaner power from ${hourText(C.today.best.from)}.`
        : ''
    put('#house', `<svg viewBox="${left} ${top} ${460 - left} ${256 - top}" role="img">${sky[L?.sky] || ''}
      ${solar && L && !(L.sun == null)
    ? '<text class="hn" data-h="sun" x="104" y="44"></text><text class="hl" x="104" y="59">from your panels</text>'
    : ''}
      <path class="spground" d="M${left + 8} 232H452"/>
      <path class="spwall" d="M150 232V142L230 82L310 142V232Z"/><path class="sproof" d="M134 154L230 80L326 154"/>
      ${solar
    ? `<g class="sppanel" transform="translate(141 140) rotate(-37.6)">${[0, 1, 2, 3].map(i => `<rect x="${i * 25}" y="-5" width="23" height="10" rx="1"/>`).join('')}</g>`
    : ''}
      <rect class="spwin" x="166" y="204" width="22" height="20" rx="2"/><path class="spline" d="M177 204V224M166 214H188"/>
      <rect class="spdoor" x="268" y="200" width="21" height="32" rx="2"/>
      ${flow('sun', 'M211 108L221 150')}
      <text class="hn hbig" data-h="use" x="230" y="179" text-anchor="middle"></text><text class="hl" x="230" y="194" text-anchor="middle">${L?.least ? 'your home, at least' : 'your home now'}</text>
      ${bat
    ? `<g class="spbat"><rect x="36" y="172" width="38" height="58" rx="5"/><rect x="48" y="166" width="14" height="8" rx="2"/></g><path fill="#fff" d="M58 182L46 204H54L51 220L64 197H56Z"/>
      <text class="hn" data-h="bat" x="28" y="144"></text><text class="hl" x="28" y="158">${L.bat < 0
    ? 'charging'
    : 'from the battery'}</text>${flow('bat', L.bat < 0
    ? 'M148 212H84'
    : 'M84 212H148')}`
    : ''}
      <path class="sppole" d="M418 232V104M398 118H438M403 133H433"/>
      ${leaf ? '<g class="hleaf" transform="translate(405 74)"><path d="M2 22C-4 6 8 0 26 0C27 17 18 27 6 23Z"/><path class="vein" d="M1 27C6 17 12 11 19 7"/></g>' : ''}
      ${flow('grid', L?.grid < 0
    ? 'M318 212H406'
    : 'M406 212H318', L?.grid < 0)}
      ${on.grid
    ? `<text class="hn" data-h="grid" x="360" y="178" text-anchor="middle"></text><text class="hl" x="360" y="193" text-anchor="middle">${L.grid < 0
      ? 'sent back'
      : 'bought'}</text>`
    : ''}
      <text class="hl" x="452" y="249" text-anchor="end">${esc(name.length > 26
    ? `${name.slice(0, 25)}…`
    : name)}</text></svg>`)
    const figure = (k, w) => {
      const el = $(`#house [data-h="${k}"]`)
      if (el) {
        el.textContent = w == null
          ? '–'
          : W(Math.abs(w))
      }
      const wide = 4 + Math.min(1, Math.abs(w || 0) / 6000) * 9 // more power, a thicker line
      $(`#house .hf-${k} .hft`)?.setAttribute('stroke-width', (wide + 5).toFixed(1))
      $(`#house .hf-${k} .hfd`)?.setAttribute('stroke-width', wide.toFixed(1))
    }
    for (const k of ['use', 'sun', 'bat', 'grid']) figure(k, L?.[k])
    const said = L
      ? L.say.filter(Boolean).join(' ')
      : 'No reading from the meter just now.'
    $('#house svg').setAttribute('aria-label', `Your home now: ${L?.use == null
      ? 'not known'
      : W(L.use)}${on.grid
      ? `, ${W(Math.abs(L.grid))} ${L.grid < 0
        ? 'sent back'
        : 'bought'}`
      : ''}. ${said}`)
    put('#houseSay', `${L
      ? `${L.say[0]
        ? `<b>${esc(L.say[0])}</b> `
        : ''}${esc(L.say[1])}`
      : said}${green
      ? `<div data-cleaner class="${leaf ? 'now' : ''}"><span class="linky" data-tohours role="button" tabindex="0" title="See the hours">${green}</span></div>`
      : ''}${solarLines()}${V.peak
      ? `<div class="muted" style="font-size:var(--f1)">Today's peak: ${W(V.peak.w)} at ${clock(V.peak.t)}</div>`
      : ''}`)
  }
  // Last 7 days by hour: one row a day, one cell an hour, shaded in the graph's colour by how much the house used then (or, with
  // a plan, what it cost). With a plan, a mark under each hour shows which rate it was on that day, cheapest in light blue.
  const WK_KEY = 'home-energy-week-mode'
  let wkMode = (() => {
    try {
      const m = localStorage.getItem(WK_KEY)
      return m === 'cost' || m === 'solar'
        ? m
        : 'kwh'
    } catch {
      return 'kwh'
    }
  })()
  let grid = { days: 0, rows: [] } // the period shown in Overview, from renderSummary()
  function renderWeek() {
    const D = (grid.rows || []).filter(d => d.h)
    // on the first day the Energy card above already says it is collecting data
    if (!V.haveDays || !D.some(d => d.h.some(v => v > 0))) {
      return put('#week', '')
    }
    // a phone: two hours a cell, so the cells stay big enough to read and tap
    const step = ($('#week')?.clientWidth || 800) < 520
      ? 2
      : 1
    const N = 24 / step
    const sum2 = (a, j) => {
      let v = null
      for (let k = j * step; k < (j + 1) * step; k++) {
        if (a[k] != null) {
          v = (v || 0) + a[k]
        }
      }
      return v
    }
    const plan = D.some(d => d.p)
    const cost = plan && wkMode === 'cost'
    // with a solar clamp: a third view, what the panels made
    const hasSun = !!V.solar?.clamp
    const sun = hasSun && wkMode === 'solar'
    const val = (d, j) => {
      if (sun) {
        return d.g
          ? sum2(d.g, j)
          : null
      }
      if (!cost) {
        return sum2(d.h, j)
      }
      let v = null
      for (let k = j * step; k < (j + 1) * step; k++) {
        if (d.h[k] != null) {
          v = (v || 0) + (d.c
            ? d.c[k]
            : d.h[k] * (d.p?.[k] || 0))
        }
      }
      return v
    }
    const all = D.flatMap(d => Array.from({ length: N }, (_, j) => val(d, j))).filter(v => v != null)
    const max = Math.max(...all, 1e-6)
    // a day, or the average day of a month
    const monthly = !!D[0].month
    const name = d => (monthly
      ? localDay(`${d.month}-01`, { month: 'short' })
      : localDay(d.day, { weekday: 'short', day: 'numeric' }))
    const amount = v => (cost
      ? money(v)
      : v < 1
        ? `${Math.round(v * 1000)} Wh`
        : kWh(v))
    const rateText = pr => (V.settings.currency || '$') + String(+pr.toFixed(4)) // a rate as the plan has it: $0.1795, $0.265
    const hh = j => String(j * step).padStart(2, '0')
    // the plan's rates, cheapest first, each named from the plan (Day, Night, Weekend…), in blues apart from the cells' own
    const T = V.settings.tariff
    const tf = T.taxIncl === false
      ? 1 + (T.tax || 0) / 100
      : 1
    const nameOf = new Map()
    if (plan) {
      for (const p of T.periods || []) nameOf.set(Math.round(p.rate * tf * 1e5) / 1e5, p.name)
      const base = Math.round((T.rate || 0) * tf * 1e5) / 1e5
      if (!nameOf.has(base)) {
        nameOf.set(base, T.mode === 'tou'
          ? 'Day'
          : 'Rate')
      }
    }
    const prices = plan
      ? [
          ...new Set(D.flatMap(d => d.p || [])),
        ].sort((a, b) => a - b)
      : []
    const tint = pr =>
      prices.length < 2
        ? 'transparent'
        : pr === prices[0]
          ? 'var(--ok)'
          : pr === prices.at(-1)
            ? 'var(--bad)'
            : 'var(--warn)'
    // the rates shown once, as a strip over the hours (today's); a day whose rates differ (a weekend rate) gets its own marks
    const ref = D.at(-1).p
    const rateAt = (p, j) => p?.[j * step]
    const same = p => !p || !ref || p.every((x, k) => x === ref[k])
    const strip
      = !sun && prices.length > 1
        ? `<div></div>${Array.from({ length: N }, (_, j) => `<div class="r" style="background:${tint(rateAt(ref, j))}" title="${esc(`${hh(j)}:00 · ${nameOf.get(rateAt(ref, j)) || 'rate'} ${rateText(rateAt(ref, j))}/kWh`)}"></div>`).join('')}<div></div>`
        : ''
    const cell = (d, j) => {
      const v = val(d, j)
      const pr = rateAt(d.p, j)
      const mark = !sun && prices.length > 1 && !same(d.p)
        ? `;box-shadow:inset 0 -3px 0 ${tint(pr)}`
        : ''
      const label = `${name(d)} ${hh(j)}:00–${String((j + 1) * step).padStart(2, '0')}:00${!sun && pr != null && prices.length > 1
        ? ` · ${nameOf.get(pr) || 'rate'} ${rateText(pr)}/kWh`
        : ''}`
      return v == null
        ? `<div class="c" style="border:1px dashed var(--line)${mark}" title="${esc(label)}"></div>`
        : `<div class="c" style="background:color-mix(in srgb, ${sun ? '#f2a100' : 'var(--accent)'} ${Math.round(8 + 92 * Math.sqrt(v / max))}%, transparent)${mark}" title="${esc(label)} · ${esc(amount(v))}"></div>`
    }
    const head = `<div></div>${Array.from({ length: N }, (_, j) => `<div class="h">${(j * step) % (step === 2
      ? 6
      : 3)
      ? ''
      : hh(j)}</div>`).join('')}<div class="t">${cost ? 'cost' : 'kWh'}</div>`
    const rows = D.map(
      d =>
        `<div class="d">${esc(name(d))}</div>${Array.from({ length: N }, (_, j) => cell(d, j)).join('')}<div class="t">${cost
          ? money(d.h.reduce((a, v, j) => a + (d.c
              ? d.c[j] || 0
              : (v || 0) * (d.p?.[j] || 0)), 0))
          : sun
            ? d.g
              ? d.g.reduce((a, v) => a + (v || 0), 0).toFixed(1)
              : '–'
            : d.h.reduce((a, v) => a + (v || 0), 0).toFixed(1)}</div>`,
    ).join('')
    const legend
      = !sun && prices.length > 1
        ? `${prices
          .map(
            pr =>
              `<span style="white-space:nowrap"><span style="display:inline-block;width:1.2em;height:4px;border-radius:2px;vertical-align:middle;background:${tint(pr)}"></span> ${esc(nameOf.get(pr) || 'Rate')} ${esc(rateText(pr))}</span>`,
          )
          .join(' · ')} per kWh`
        : ''
    put(
      '#week',
      `<p class="lmhead"><b>By hour</b>${monthly ? ' <span class="muted">· the average day in each month</span>' : ''}</p>
      ${
  plan || hasSun
    ? `<div class="gap" style="margin-bottom:.5rem"><div class="seg">${[
      ['kwh', 'Energy'],
      ...(plan
        ? [
            ['cost', 'Cost'],
          ]
        : []),
      ...(hasSun
        ? [
            ['solar', 'Solar'],
          ]
        : []),
    ]
      .map(([k, l]) => `<button class="btn btn-sm ${k === (sun
        ? 'solar'
        : cost ? 'cost' : 'kwh')
        ? 'btn-primary'
        : 'btn-outline-secondary'}" data-wkmode="${k}">${l}</button>`)
      .join('')}</div>
        <span class="muted" style="font-size:var(--f1)">${sun ? 'Made by your panels' : legend}</span></div>`
    : ''
  }
      <div class="wk" style="grid-template-columns:4.2em repeat(${N}, minmax(0, 1fr)) 4.5em">${head}${strip}${rows}</div>
      ${cost ? '<div class="muted" style="font-size:var(--f1);margin-top:.4rem">Daily charges aren\'t included.</div>' : ''}`,
    )
  }
  // dismissed to-do items: key → when, kept in this browser for a day
  const TODO_KEY = 'home-energy-todo-dismissed'
  const todoGone = () => {
    try {
      const o = JSON.parse(localStorage.getItem(TODO_KEY) || '{}') || {}
      for (const k in o) {
        if (Date.now() - o[k] > 86400e3) {
          delete o[k]
        }
      }
      return o
    } catch {
      return {}
    }
  }
  // the HomeKit tile that suits an appliance (lib/phases.js, tileFor): a tap with the time left is added by itself for a washing
  // machine or dishwasher, unless unticked here; others are offered
  const tapWanted = ids => $(`[data-tapfor="${ids}"] input`)?.checked
  const tileWord = t => t.type === 'faucet'
    ? 'a tap with the time left'
    : `the "${TILE[t.type]}" tile`
  function tileNote(s, t) {
    return !t
      ? ''
      : V.tiles.hapOn
        ? `<div class="help">Suits it: ${tileWord(t)}. <button type="button" class="btn btn-link btn-sm" style="padding:0;vertical-align:baseline" data-usetile="${t.type}">Use it</button></div>`
        : `<div class="help">${tileWord(t).replace(/^./, c => c.toUpperCase())} would suit it, but HomeKit is off for this plugin's bridge.</div>`
  }
  const tileAsked = new Map()
  async function tileOf(name, icon) {
    const k = `${name}|${icon || ''}`
    if (!tileAsked.has(k)) {
      tileAsked.set(k, call('tileFor', { name, icon: icon || null }, true).catch(() => null))
    }
    return tileAsked.get(k)
  }
  // while a name is typed or an icon picked
  async function showTile(el) {
    const box = [
      ...document.querySelectorAll('[data-tapfor]'),
    ].find(x => x.dataset.tapfor.split(' ').includes(el.id))
    if (box) {
      const [n, i] = box.dataset.tapfor.split(' ').map(id => $(`#${id}`).value)
      const t = await tileOf(n, i)
      const have = !!box.firstElementChild
      if (!t?.auto) {
        box.innerHTML = ''
      } else if (!have) {
        box.innerHTML = V.tiles.hapOn
          ? '<label class="pchk" style="margin-top:.5rem"><input type="checkbox" checked> <span><b>Add a tap with the time left</b> <span class="muted">· a HomeKit tile beside its outlet in Apple Home</span></span></label>'
          : '<div class="help">Turn on HomeKit for this plugin\'s bridge to have a tap with the time left in Apple Home too.</div>'
      }
      return
    }
    const form = el.closest('[data-form]')
    const s = form && V.sigs.find(x => x.id === form.dataset.form)
    if (!s || !(el.dataset.f === 'name' || el.id === `ic-${s.id}`)) {
      return
    }
    const sel = form.querySelector('[data-f="status"]')
    if (sel.value !== 'none' || sel.dataset.chosen) {
      return
    }
    const t = await tileOf(form.querySelector('[data-f="name"]').value, $(`#ic-${s.id}`).value)
    const added = t?.auto && s.tileAuto && V.tiles.hapOn
    if (added) {
      sel.value = t.type
    }
    form.querySelector('[data-tilehint]').innerHTML = added
      ? '<div class="help">A tap with the time left suits it, so it\'s chosen for you. Choose None if you don\'t want it.</div>'
      : tileNote(s, t)
  }
  // an appliance just set up from a button: say it has a tap too
  function tapToo(id) {
    if (V.sigs.find(s => s.id === id)?.statusType === 'faucet') {
      HB.toast.success('It has a tap with the time left in Apple Home too. Edit it to change that.', 'Shelly Home Energy')
    }
  }
  // Automatic draws the icon that goes with the name (lib/name-icon.js), as it's typed
  const iconAsked = new Map()
  async function showIcon(sel) {
    const name = $(`#${CSS.escape(sel.dataset.iconsel)}`)?.value.trim() || ''
    const draw = k => (sel.previousElementSibling.innerHTML = icon(k))
    if (sel.value) {
      return draw(sel.value)
    }
    if (!iconAsked.has(name)) {
      iconAsked.set(name, name
        ? call('iconFor', { name }, true).catch(() => null)
        : null)
    }
    const k = await iconAsked.get(name)
    // still Automatic, and the same name
    if (!sel.value && ($(`#${CSS.escape(sel.dataset.iconsel)}`)?.value.trim() || '') === name) {
      draw(k || '')
    }
  }
  document.addEventListener('input', (ev) => {
    showTile(ev.target)
    const sel = ev.target.id && document.querySelector(`[data-iconsel="${CSS.escape(ev.target.id)}"]`)
    if (sel) {
      showIcon(sel)
    }
  })
  document.addEventListener('change', (ev) => {
    if (ev.target.dataset?.f === 'status') {
      ev.target.dataset.chosen = '1'
      const hint = ev.target.closest('[data-form]').querySelector('[data-tilehint]')
      hint.innerHTML = ''
    } else {
      showTile(ev.target)
    }
  })
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest?.('[data-usetile]')
    if (b) {
      const sel = b.closest('[data-form]').querySelector('[data-f="status"]')
      sel.value = b.dataset.usetile
      sel.dispatchEvent(new Event('change', { bubbles: true }))
    }
  })
  function renderToday() {
    const todo = []
    if (!V.settings.em.host) {
      todo.push([
        'card-meter',
        'Add the Shelly EM\'s address',
        'Settings → Whole-house meter',
        'meter-host',
      ])
    } else if (meterDown()) {
      todo.push([
        'card-meter',
        `The meter isn't connected: ${V.em.msg}`,
        'Settings → Whole-house meter',
        'meter-down',
      ])
    }
    if (!V.tiles.matterOn) {
      todo.push([
        '',
        V.tiles.matterFailed
          ? 'Matter didn\'t start for this plugin\'s bridge: look for its error in the Homebridge log, then restart'
          : 'Turn on Matter for this plugin\'s bridge (the main bridge in Settings, or Plugins → ⋮ → Child Bridge Config for a child bridge) and restart',
        '',
        'matter-off',
      ])
    }
    if (V.patterns.length) {
      todo.push([
        'sec-appl',
        `${plural(V.patterns.length, 'repeating step')} to name`,
        'Appliances',
        `steps:${V.patterns.length}`,
      ])
    }
    for (const x of V.sigs.filter(x => x.longRun)) {
      todo.push([
        'sec-appl',
        `${withRoom(x.name, x.room)} has been running ${dur(x.longRun.el)}; it usually takes about ${dur(x.longRun.usual)}`,
        'worth a look',
        `long:${x.id}:${Math.round((Date.now() - x.longRun.el * 1000) / 600e3)}`,
      ])
    }
    const na = notAnswering()
    if (na) {
      todo.push([
        'devprob',
        `${plural(na, 'device')} not connected`,
        'Settings → Shellys and Matter devices',
        `na:${na}`,
      ])
    }
    const nf = foundReadings().filter(d => !d.hidden).length
    if (nf) {
      todo.push([
        'sec-appl',
        `${plural(nf, 'device')} found, not set up yet`,
        'Appliances',
        `found:${nf}`,
      ])
    }
    if (V.tiles.hapOn) {
      for (const s of V.sigs.filter(s => s.tileHint?.auto)) {
        todo.push([
          '',
          `Add a tap with the time left for ${withRoom(s.name, s.room)}`,
          '',
          `tap:${s.id}`,
          s.id,
        ])
      }
    }
    const relink = V.sigs.filter(s => s.relink).length
    if (relink) {
      todo.push([
        'sec-appl',
        `${plural(relink, 'appliance')} measured through another Homebridge plugin before: link each to its device, or keep it on steps`,
        'Appliances → the ones marked "needs a look" → Edit',
        `relink:${relink}`,
      ])
    }
    // one card above the figures: problems (orange) and next steps (blue), with getting started inside it until setup is done
    let cl = ''
    try {
      cl = localStorage.getItem('home-energy-setup-done') === '1'
        ? 'done'
        : ''
    } catch {}
    const days = V.haveDays || 0
    // [done, what, where the link goes (none: it just takes time), what it's waiting for]
    const steps = [
      [!!V.settings.em.host && V.em.ok, 'Connect the whole-house meter', 'card-meter'],
      [V.shelly.length + V.matter.length > 0, 'Add your Shellys and Matter devices', 'adddev'],
      [
        !!(V.settings.tariff.rate > 0 || V.settings.tariff.periods?.some(p => p.rate > 0)),
        'Add your electricity plan',
        'card-plan',
      ],
      [V.sigs.length > 0, 'Name or track your first appliance', 'sec-appl'],
      V.settings.features.costs && [
        days >= 3,
        'Ways to save',
        '',
        `${days} of 3 days of readings`,
      ],
      V.settings.features.costs && [
        days >= 14,
        'Week-ahead forecast',
        '',
        `${days} of 14 days of readings`,
      ],
      // with Solar on: its rate, and with a clamp on the inverter, the weather for tomorrow's solar
      V.settings.features.solar && [V.settings.solar.rate > 0, 'Add your solar buy-back rate', 'card-solar'],
      V.settings.features.clean && [!!(V.settings.clean.zone && V.settings.clean.hasKey), 'Add your region and key for the cleaner hours', 'card-clean'],
      !!V.solar?.clamp && [V.settings.weather.on, 'Turn on the weather for tomorrow\'s solar', 'card-weather'],
      !!V.solar?.clamp && V.settings.weather.on && [
        V.solar.forecast?.kwh != null,
        'Tomorrow\'s solar forecast',
        '',
        `${V.solar.forecast?.have || 0} of ${V.solar.forecast?.need || 7} days of readings`,
      ],
    ].filter(Boolean)
    const showSetup = cl !== 'done' && steps.some(x => !x[0])
    if (showSetup) {
      todo.splice(0, todo.length, ...todo.filter(x => !x[1].startsWith('Add the Shelly EM')))
    }
    // ✕ on an item: hidden for a day, or until it changes (its key: a count, or which run)
    const gone = todoGone()
    todo.splice(0, todo.length, ...todo.filter(x => !gone[x[3]]))
    const PROBLEM = /^(?:meter-down|matter-off|na:|long:)/
    const problems = todo.filter(x => PROBLEM.test(x[3] || ''))
    const next = todo.filter(x => !PROBLEM.test(x[3] || ''))
    const li = ([sec, t, where, key, tap]) =>
      `<li>${tap
        ? `<span class="linky" data-addtap="${esc(tap)}">${esc(t)}</span>`
        : sec
          ? `<span class="linky" data-goto="${sec}">${esc(t)}</span>`
          : esc(t)}${where
        ? ` <span class="muted">(${esc(where)})</span>`
        : ''} <button class="btn btn-link btn-sm" data-todogone="${esc(key)}" title="Dismiss">✕</button></li>`
    // one line above the figures, open at first: on a new install there are no figures to push down yet
    let setupOpen = !V.haveDays
    try {
      setupOpen = (localStorage.getItem(SETUP_KEY) ?? (setupOpen ? '1' : '0')) === '1'
    } catch {}
    const setupHtml = showSetup
      ? `<div class="note setup"><button class="setuph" data-setuptoggle aria-expanded="${setupOpen}"><b>Getting started</b> <span class="muted">· ${steps.filter(x => x[0]).length} of ${steps.length} done ·</span> <span class="linky">${setupOpen ? 'Hide' : 'Show'}</span></button>
      <button class="btn btn-link btn-sm" data-setupdone title="Don't show this again">✕</button>${setupOpen
    ? `<ul class="checklist">${steps.map(([ok, t, go, wait]) => `<li class="${ok ? 'done' : ''}">${ok ? '✓' : '○'} ${ok || !go
      ? esc(t)
      : go === 'adddev'
        ? `<span class="linky" data-adddev>${esc(t)}</span>`
        : `<span class="linky" data-goto="${go}">${esc(t)}</span>`}${!ok && wait
      ? ` <span class="muted">· ${wait}</span>`
      : ''}</li>`).join('')}</ul>`
    : ''}</div>`
      : ''
    put(
      '#todo',
      `${problems.length || next.length
        ? `<div class="note${problems.length ? ' warn' : ''}" id="attention">
      ${problems.length
    ? `<b><span class="ico" style="width:auto;margin-right:.3em">${icon('warning')}</span>Needs attention</b><ul class="todo-list">${problems.map(li).join('')}</ul><div class="help" id="fixhelp">Help: ${GUIDE} · ${ERRORS}</div>`
    : ''}
      ${next.length
    ? `<b${problems.length ? ' style="display:block;margin-top:.5rem"' : ''}>Next steps</b><ul class="todo-list">${next.map(li).join('')}</ul>`
    : ''}</div>`
        : ''}${setupHtml}`,
    )
    const run = V.sigs.filter(s => s.running).sort((a, b) => b.nowW - a.nowW)
    const t = S1
    const other = V.now?.other
    const fresh = !V.haveDays && !(t?.total.kwh >= 0.5) // the first day: nothing worth a figure yet
    put(
      '#today',
      `<div class="kpis${V.solar ? ' five' : ''}">
        ${fresh
    ? '<div><div class="k">–</div><div class="t">today · collecting data</div></div>'
    : `<div title="${t?.plan ? 'Energy so far today, with the daily charge' : 'Energy so far today'}">${t?.plan
      ? `<div class="k">${signed(t.net ?? t.total.cost + t.fixed)}</div><div class="t">today${t.net != null
        ? ', after solar credit'
        : ''}</div><div class="k2">${kWh(t.total.kwh)}</div>`
      : `<div class="k">${t
        ? kWh(t.total.kwh)
        : '–'}</div><div class="t">today</div>`}</div>`}
        ${fresh
    ? ''
    : monthKpi()}
        ${solarKpi()}
        <div title="The lowest the house goes in a day"><div class="k">${t?.base != null
    ? `${t.base} W`
    : '–'}</div><div class="t">always on</div>${t?.baseYearKwh
    ? `<div class="k2">about ${Math.round(t.baseYearKwh).toLocaleString()} kWh a year</div>`
    : ''}</div>
        <div title="What your named appliances don't explain"><div class="k">${other != null
    ? W(other)
    : '–'}</div><div class="t">${esc(otherName())} now</div></div></div>`,
    )
    put(
      '#running',
      `<div class="muted" style="font-size:var(--f1)">${run.length ? 'Running now' : 'Nothing running that it knows about.'}</div>
      ${run.length
    ? `<div class="running">${run.map(s => `<span class="pill on">${ico(s.pic)}${esc(withRoom(s.name, s.room))}${s.nowW
      ? ` · ${W(s.nowW)}`
      : ''}${s.phase
      ? ` · ${esc(s.phase)}`
      : ''}${s.cycle
      ? ` · ${esc(cycleName(s.cycle))}`
      : ''}${s.remaining != null
      ? ` · ${dur(s.remaining)} left`
      : ''}</span>`).join('')}</div>`
    : ''}`,
    )
    renderTips()
    renderRecent()
    put('#solarNote', V.solar?.clamp ? '· with a solar clamp' : '· main clamp only')
    renderClean()
  }
  // "Was this right?": the newest switches, each with a one-tap answer
  let wrongFor = null
  let allRecent = false
  let recentOpen = false // opened from its button above the appliances
  function renderRecent() {
    const R = V.recent || []
    const mine = V.sigs
      .filter(s => !s.metered)
    const any = !!(R.length && mine.length)
    $('#recentBtn').style.display = any ? '' : 'none'
    $('#recentBtn').setAttribute('aria-expanded', String(any && recentOpen))
    if (!any || !recentOpen) {
      return put('#recent', '', true)
    }

    const nameOf = (id) => {
      const s = V.sigs.find(x => x.id === id)
      return s
        ? withRoom(s.name, s.room)
        : null
    }
    const row = e => `<tr><td class="muted">${clock(e.t)}</td><td class="num">${e.d > 0
      ? '+'
      : '−'}${W(Math.abs(e.d))}</td><td>${e.sig
      ? esc(nameOf(e.sig))
      : '<span class="muted">not recognised</span>'} <span class="muted">· switched ${e.dir === 'on'
      ? 'on'
      : 'off'}</span></td>
      <td class="actions">${
  wrongFor === e.id
    ? `<select class="form-control" data-answer="${e.id}" style="min-width:10rem"><option value="?">What was it?</option>${mine
      .filter(s => s.id !== e.sig)
      .map(s => `<option value="${s.id}">${esc(withRoom(s.name, s.room))}</option>`)
      .join('')}<option value="">None of these</option></select>`
    : e.ok
      ? '<span class="muted" data-answered>✓ answered</span>'
      : `${e.sig
        ? `<button class="btn btn-link btn-sm" data-right="${e.id}" data-sig="${e.sig}">Right</button>`
        : ''}<button class="btn btn-link btn-sm" data-wrong="${e.id}">${e.sig ? 'Wrong' : 'Say what it was'}</button>`
  }</td></tr>`
    put('#recent', `<div class="card2"><h6>Refine its guesses <button class="btn btn-link btn-sm" id="recentClose" style="float:right" title="Close">✕</button></h6><div class="help" style="margin-bottom:.4rem">Was each one right? Your answers help it tell them apart.</div><div class="scroll"><table class="recent"><tbody>${(allRecent
      ? R
      : R.slice(0, 4)).map(row).join('')}</tbody></table></div>${R.length > 4
      ? `<button class="btn btn-link btn-sm" data-recentmore>${allRecent
        ? 'Show fewer'
        : `Show all ${R.length}`}</button>`
      : ''}</div>`, true)
  }
  // with Solar on: what the panels made today, or without a clamp on the inverter, what went back
  function solarKpi() {
    const S = V.solar
    if (!S) {
      return ''
    }
    const T = S.today
    const [kwh, what, more] = S.clamp
      ? [
          T.gen,
          'solar made today',
          T.gen > 0.05
            ? `you used ${Math.round((T.self / T.gen) * 100)}% of it`
            : '',
        ]
      : [
          T.exp,
          'solar sent back today',
          V.month?.plan && S.rate
            ? `${money(T.credit)} credit`
            : '',
        ]
    return `<div data-solarkpi title="More in the Energy card, on Overview"><div class="k">${kWh(kwh)}</div><div class="t">${what}</div>${more
      ? `<div class="k2">${more}</div>`
      : ''}</div>`
  }
  // this month: so far, and where it's heading (with a budget: whether that's over it)
  // "Other": the name given to it on the Everything else row (Your appliances), used everywhere it appears
  const otherName = () => V?.settings.other?.name || 'Other'
  function monthKpi() {
    const M = V.month
    if (!M || !M.days) {
      return ''
    }
    // calendar months: "November so far"; a bill from another day: "This bill so far (15 Nov – 14 Dec)"
    const dm = (k) => {
      const [y, m, d] = k.split('-').map(Number)
      return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
    }
    const name
      = (M.billDay || 1) > 1 && M.from
        ? `This bill (${dm(M.from)} – ${dm(M.to)})`
        : new Date().toLocaleString(undefined, { month: 'long' })
    const C = V.health?.check
    const chk = C
      ? `<div class="k2 muted" title="Over the last ${C.days} days, compared with the meter's own running count">${within(C)} the meter</div>`
      : ''
    if (!M.plan) {
      return `<div><div class="k">${kWh(M.kwh)}</div><div class="t">${esc(name)} so far</div>${M.forecastKwh != null
        ? `<div class="k2">heading for ${kWh(M.forecastKwh)}</div>`
        : ''}${chk}</div>`
    }
    return `<div><div class="k"${M.over ? ' style="color:var(--bad)"' : ''}>${signed(M.cost)}</div><div class="t">${esc(name)} so far</div>${M.forecastCost != null || M.budget
      ? `<div class="k2">${M.forecastCost != null
        ? `heading for ${signed(M.forecastCost)}`
        : ''}${M.budget
        ? `${M.forecastCost != null
          ? ' · '
          : ''}budget ${money(M.budget)}${M.over ? ' <b style="color:var(--bad)">(over)</b>' : ''}`
        : ''}</div>`
      : ''}${chk}</div>`
  }
  // "Did it work?": what changed since a tip was acted on
  let outcomes = null
  async function renderOutcomes() {
    if (!V) {
      return
    }
    const list = V.settings.tipsDone || []
    if (!V.settings.features.costs || !list.length) {
      outcomes = null
      return put('#outcomes', '')
    }
    try {
      outcomes = await call('outcomes', {}, true)
    } catch {
      return
    }
    const day = k => localDay(k, { day: 'numeric', month: 'short' })
    const said = (o) => {
      if (o.state === 'wait') {
        return `<span class="muted">Too soon to say: ${o.days} of ${o.need} days so far.</span>`
      }
      if (o.state === 'no-before') {
        return '<span class="muted">There weren\'t two weeks of readings before it, so there\'s nothing to compare with.</span>'
      }
      const amount = v => (o.plan
        ? money(v)
        : kWh(v))
      const a = Math.abs(o.change)
      const weather = o.weather
        ? 'The weather is allowed for.'
        : 'The weather isn\'t allowed for.'
      const text = o.state === 'unclear'
        ? 'No clear change yet: the difference is within its usual ups and downs.'
        : o.state === 'less'
          ? `<b style="color:var(--ok)">Yes: about ${amount(a * 7)} a week less</b>, or ${amount(a * 365)} a year if it stays like this.`
          : `<b style="color:var(--warn)">No: about ${amount(a * 7)} a week more</b> than before.`
      return `${o.whole
        ? text.replace(' yet:', ':')
        : text} <span class="muted">From ${o.days} days since, against the weeks before. ${weather}</span>`
    }
    put('#outcomes', outcomes.list.length
      ? `<h6 class="sub2">Did it work?</h6>${outcomes.list.map(o => `<div class="tip"><div class="tt">${esc(o.title)}<button class="btn btn-link btn-sm" data-tipundone="${esc(o.key)}" title="Stop watching this">✕</button></div>
        <div class="tx"><span class="muted">Done ${esc(day(o.at))}.</span> ${said(o)}</div></div>`).join('')}`
      : '')
  }
  // Ways to save: from this home's own readings only; savings shown per week, month and year
  function renderTips() {
    const I = V.insights
    const shown = I.tips.filter(t => !t.hidden && !t.done)
    const hidden = I.tips.filter(t => t.hidden && !t.done).length
    if (!I.tips.length) {
      return put(
        '#tips',
        I.needDays
          ? `<h6 class="sub2">Ways to save</h6><p class="muted" style="font-size:var(--f2)">Tips appear after ${I.needDays} full days of readings (${I.days} so far), from your own appliances.</p>`
          : '',
      )
    }
    const per = t =>
      t.costYear != null
        ? `≈ ${money(t.costYear / 52)} a week · ${money(t.costYear / 12)} a month · ${money(t.costYear)} a year`
        : t.kwhYear != null
          ? `≈ ${(t.kwhYear / 52).toFixed(1)} kWh a week · ${Math.round(t.kwhYear / 12)} kWh a month · ${Math.round(t.kwhYear)} kWh a year`
          : t.co2Year != null
            ? `≈ ${t.co2Year} kg less CO₂ a year`
            : ''
    const list = allTips
      ? shown
      : shown.slice(0, 3)
    const total = shown.filter(t => !t.info && !t.part).reduce((a, t) => a + (t.costYear ?? 0), 0)
    put(
      '#tips',
      `<h6 class="sub2">Ways to save${I.plan && total >= 1
        ? ` <span class="muted" style="font-weight:400">· up to ${money(total / 12)} a month in all</span>`
        : ''}</h6>
      ${
  list
    .map(
      t => `<div class="tip${t.info ? ' info' : ''}"><div class="tt">${esc(t.title)}<button class="btn btn-link btn-sm" data-tipno="${esc(t.key)}" title="Hide this tip">✕</button></div>
        <div class="tx">${esc(t.text)}</div>${per(t)
    ? `<div class="sv">${per(t)}</div>`
    : ''}${t.canDo
    ? `<button class="btn btn-link btn-sm" data-tipdone="${esc(t.key)}" style="padding-left:0" title="The plugin then watches what changes">I've done this</button>`
    : ''}</div>`,
    )
    .join('') || '<p class="muted" style="font-size:var(--f2)">Nothing to suggest right now.</p>'
  }
      <div class="gap" style="font-size:var(--f2)">${shown.length > 3
    ? `<button class="btn btn-link btn-sm" data-tipsmore>${allTips
      ? 'Show fewer'
      : `Show all ${shown.length}`}</button>`
    : ''}
        ${hidden
    ? `<button class="btn btn-link btn-sm" data-tipsall>${hidden} hidden · show again</button>`
    : ''}
        <span class="help" style="margin:0">Based on the last ${I.days} days.${I.plan ? '' : ' Add your electricity plan (Settings) to see savings in money.'}</span></div>`,
    )
  }
  // appliances' energy added up per room (its own rows, no icons), largest first; "No room" for the rest
  function byRoom(rows) {
    const m = new Map()
    for (const r of rows) {
      const k = r.room || 'No room'
      const x = m.get(k) || { name: k, kwh: 0, cost: 0, n: 0 }
      x.kwh += r.kwh
      x.cost += r.cost
      x.n++
      m.set(k, x)
    }
    return [
      ...m.values(),
    ]
      .map(x => ({ ...x, key: `room:${x.name}`, name: `${x.name} (${plural(x.n, 'appliance')})` }))
      .sort((a, b) => b.kwh - a.kwh)
  }
  // Energy flow: provider, whole house, rooms, appliances. A band's width is its energy. On a narrow screen, or with no rooms
  // set, appliances hang straight off the house. Appliances off the mains aren't part of the house's figure, so aren't drawn.
  function flowChart(s, provider, space) {
    let leaves = s.rows.filter(r => !r.offMains && r.kwh > 0)
    if (leaves.length > 11) {
      const small = new Map()
      for (const r of leaves.slice(10)) {
        const x = small.get(r.room) || {
          room: r.room,
          kwh: 0,
          cost: 0,
          n: 0,
          measured: true,
        }
        x.kwh += r.kwh
        x.cost += r.cost
        x.n++
        x.measured &&= r.measured
        small.set(r.room, x)
      }
      leaves = [
        ...leaves.slice(0, 10),
        ...[
          ...small.values(),
        ].map(x => ({ ...x, name: `${x.n} smaller` })),
      ]
    }
    const other = {
      name: otherName(),
      kwh: s.other.kwh,
      cost: s.other.cost,
      measured: true,
      other: true,
    }
    if (!leaves.length && !(other.kwh > 0)) {
      return '<p class="muted">Nothing to draw yet.</p>'
    }
    const width = Math.max(300, Math.round(space))
    const narrow = width < 520
    const useRooms = !narrow && leaves.some(r => r.room)
    const groups = []
    if (useRooms) {
      const m = new Map()
      for (const r of leaves) {
        const k = r.room || 'No room'
        const g = m.get(k) || { name: k, kwh: 0, cost: 0, items: [] }
        g.kwh += r.kwh
        g.cost += r.cost
        g.items.push(r)
        m.set(k, g)
      }
      groups.push(...[
        ...m.values(),
      ].sort((a, b) => (a.name === 'No room') - (b.name === 'No room') || b.kwh - a.kwh))
    } else {
      groups.push(...leaves.map(r => ({
        items: [r],
        kwh: r.kwh,
      })))
    }
    if (other.kwh > 0) {
      groups.push({
        ...other,
        items: [other],
      })
    }
    const sum = groups.reduce((t, g) => t + g.kwh, 0)
    // with Solar: the grid and the panels as two sources, and what was sent back as somewhere the power went
    const exp = s.sun?.exp > 0.005
      ? s.sun.exp
      : 0
    const self = Math.max(0, (s.sun?.gen || 0) - exp)
    const solar = exp > 0 || self > 0.005
    const count = groups.reduce((t, g) => t + g.items.length, 0)
    const scale = Math.max(200, count * 26) / Math.max(sum, exp)
    const gap = 16
    let y = 40
    for (const g of groups) {
      for (const r of g.items) {
        r.h = Math.max(1, r.kwh * scale)
        r.y = y
        y += r.h + gap
      }
      const first = g.items[0]
      const last = g.items.at(-1)
      g.h = g.items.reduce((t, r) => t + r.h, 0)
      g.y = (first.y + last.y + last.h - g.h) / 2
    }
    const bottom = y - gap
    const total = groups.reduce((t, g) => t + g.h, 0)
    const top = Math.max(40, (40 + bottom - total) / 2)
    const gridH = solar && s.sun.imp + self > 0
      ? total * s.sun.imp / (s.sun.imp + self)
      : total
    const selfH = total - gridH
    const expH = exp
      ? Math.max(1, exp * scale)
      : 0
    const sunY = top + gridH + 34
    const expY = Math.max(bottom, top + total + 36) + gap
    const height = Math.round(Math.max(bottom, top + total + 36, solar
      ? sunY + selfH + expH + 20
      : 0, exp
      ? expY + expH
      : 0) + 6)
    const xHouse = provider || solar
      ? Math.round(width * (narrow ? 0.14 : 0.13))
      : 0
    const xLeaf = width - (narrow ? 186 : 190)
    const xRoom = Math.round((xHouse + xLeaf) / 2) + 20
    const cost = x => (s.plan
      ? `, ${money(x.cost)}`
      : '')
    const cut = (t, n) => (t.length > n
      ? `${t.slice(0, n - 1)}…`
      : t)
    const NODE = 10
    const shapes = []
    const labels = []
    const tip = t => `data-flow="${esc(t)}"><title>${esc(t)}</title>`
    const ribbon = (cls, x1, y1, x2, y2, h, text) => {
      const mx = (x1 + x2) / 2
      return `<path class="band${cls}" d="M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}L${x2} ${y2 + h}C${mx} ${y2 + h} ${mx} ${y1 + h} ${x1} ${y1 + h}Z" ${tip(text)}</path>`
    }
    const band = (x1, y1, x2, y2, h, grey, text) => shapes.push(ribbon(grey ? ' grey' : '', x1, y1, x2, y2, h, text))
    const sunBand = (x1, y1, x2, y2, h, text) => ribbon(' sun', x1, y1, x2, y2, h, text)
    const node = (x, y0, h, grey, text) =>
      shapes.push(`<rect class="node${grey ? ' grey' : ''}" x="${x}" y="${y0}" width="${NODE}" height="${h}" ${tip(text)}</rect>`)
    const label = (x, y0, text, anchor = 'start', soft = false) =>
      labels.push(`<text x="${x}" y="${y0}" text-anchor="${anchor}"${soft ? ' class="soft"' : ''}>${esc(text)}</text>`)
    const house = `Whole house: ${kWh(s.total.kwh)}${s.plan
      ? `, ${money(s.total.cost)}`
      : ''}`
    if (solar) {
      const grid = provider || 'Grid'
      const bought = `${grid}: ${kWh(s.sun.imp)} from the grid`
      node(0, top, gridH, false, bought)
      band(NODE, top, xHouse, top, gridH, false, bought)
      label(0, top - 8, cut(grid, narrow ? 28 : 40))
      const made = self + exp
      const sunText = s.sun.gen > 0.005
        ? `Solar: ${kWh(made)} made, ${kWh(self)} used here`
        : `Solar: ${kWh(exp)} sent back`
      shapes.push(`<rect class="node sun" x="0" y="${sunY}" width="${NODE}" height="${selfH + expH}" ${tip(sunText)}</rect>`)
      if (selfH > 0.5) {
        shapes.push(sunBand(NODE, sunY, xHouse, top + gridH, selfH, sunText))
      }
      label(0, sunY - 6, 'Solar')
      if (exp) {
        const sent = `Sent to the grid: ${kWh(exp)}`
        shapes.push(sunBand(NODE, sunY + selfH, xLeaf, expY, expH, sent))
        shapes.push(`<rect class="node sun" x="${xLeaf}" y="${expY}" width="${NODE}" height="${expH}" ${tip(sent)}</rect>`)
        label(xLeaf + NODE + 6, expY + expH / 2 + 4, `Sent back ${kWh(exp)}`)
      }
    } else if (provider) {
      node(0, top, total, false, `${provider}: ${house}`)
      band(NODE, top, xHouse, top, total, false, `${provider}: ${house}`)
      label(0, top - 8, cut(provider, narrow ? 28 : 40))
    }
    node(xHouse, top, total, false, house)
    label(xHouse, top + total + 16, 'Whole house')
    label(xHouse, top + total + 31, kWh(s.total.kwh), 'start', true)
    let out = top
    for (const g of groups) {
      const grey = !!g.other
      let from = out
      out += g.h
      if (useRooms) {
        const text = `${g.name}: ${kWh(g.kwh)}${cost(g)}`
        band(xHouse + NODE, from, xRoom, g.y, g.h, grey, text)
        node(xRoom, g.y, g.h, grey, text)
        if (!grey) {
          label(xRoom - 6, g.y + g.h / 2 + 4, cut(g.name, 18), 'end')
        }
        from = g.y
      }
      for (const r of g.items) {
        const about = !r.measured
        const text = `${r.name}: ${about ? 'about ' : ''}${kWh(r.kwh)}${cost(r)}`
        band(useRooms
          ? xRoom + NODE
          : xHouse + NODE, from, xLeaf, r.y, r.h, grey, text)
        node(xLeaf, r.y, r.h, grey, text)
        label(xLeaf + NODE + 6, r.y + r.h / 2 + 4, `${cut(r.name, narrow ? 16 : 18)} ${about ? '≈' : ''}${kWh(r.kwh)}`)
        from += r.h
      }
    }
    const over = sum > s.total.kwh * 1.02 + 0.05
    return `<svg class="eflow" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${esc(`Energy flow. ${house}. ${solar
      ? `${kWh(s.sun.imp)} from the grid, ${kWh(self)} from solar, ${kWh(exp)} sent back. `
      : ''}${groups.map(g => `${g.name || g.items[0].name} ${kWh(g.kwh)}`).join(', ')}.`)}">${shapes.join('')}${labels.join('')}</svg>
      <div class="help" id="flowPick" aria-live="polite"></div>
      ${more(`Tap a band for its energy${s.plan ? ' and cost' : ''}. ≈ is an estimate worked out from the whole-house meter. The others are read by a device.${over
    ? ' The appliances add up to more than the whole house, because of those estimates.'
    : ''}`)}`
  }
  // the Energy card: the same periods as Apple Home's Energy view, with where it went underneath
  const PERIODS = [
    [
      1,
      'Day',
      'vs yesterday',
      'yesterday by this time',
      ['Yesterday', 'Today'],
    ],
    [
      7,
      'Week',
      'vs last week',
      'the 7 days before',
      ['7 days before', 'Last 7 days'],
    ],
    [
      30,
      'Month',
      'vs last month',
      'last month by this day',
      ['Last month', 'This month'],
    ],
    [
      182,
      '6 months',
      'vs before',
      'the 6 months before',
      ['6 months before', 'Last 6 months'],
    ],
    [
      365,
      'Year',
      'vs before',
      'the 12 months before',
      ['Year before', 'This year'],
    ],
  ]
  const date = (t, o) => new Date(t).toLocaleDateString([], o)
  const localDay = (key, o) => date(`${key}T12:00:00`, o) // 'YYYY-MM-DD' as this device writes it
  // hand a file to the browser to download
  function saveFile(name, data, type) {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([data], { type }))
    a.download = name
    document.body.appendChild(a)
    a.click()
    setTimeout(() => {
      URL.revokeObjectURL(a.href)
      a.remove()
    }, 1000)
  }
  const barName = (t, days) => (days === 1
    ? clock(t)
    : days > 30
      ? date(t, { month: 'short', year: 'numeric' })
      : date(t, { day: 'numeric', month: 'short' }))
  const barTick = (t, days) => (days > 30
    ? date(t, { month: 'short' })
    : barName(t, days))
  // the week ahead, and how last week's forecast went. Asked for at most every 10 minutes unless something changed.
  // Week and longer: where the power came from and went
  function solarTotals(t) {
    const used = Math.max(0, t.gen - t.exp)
    return `<div class="suntotals" style="font-size:var(--f1);margin-bottom:.2rem">${t.gen > 0.05
      ? `<b>${kWh(t.gen)}</b> made, <b>${kWh(used)}</b> used here · `
      : ''}<b>${kWh(t.exp)}</b> sent back · <b>${kWh(t.imp)}</b> from the grid</div>`
  }
  // under the week ahead: what solar looks like saving each day, in the same bars
  function solarBars(S) {
    if (!S) {
      return ''
    }
    const head = '<p style="margin:.9rem 0 .3rem"><b>What solar could save you</b></p>'
    if (!S.weather) {
      return `${head}<div class="help">Turn on the weather under Settings → Weather to see this.</div>`
    }
    if (!S.days?.length) {
      return `${head}<div class="help">Learning your panels first: ${S.have} of ${S.need} days.</div>`
    }
    const plan = S.days[0].saved != null
    const of = d => (plan ? d.saved : d.kwh)
    const show = v => (plan
      ? money(v)
      : kWh(v))
    const top = Math.max(0.0001, ...S.days.map(of))
    const sum = k => S.days.reduce((s, d) => s + (d[k] || 0), 0)
    return `${head}<div class="etotal">${plan
      ? `${money(sum('saved'))} · `
      : ''}${kWh(sum('kwh'))} of solar</div>
      <div class="fbars sunbars">${S.days.map((d, i) => `<div title="${esc(`${localDay(d.key, { weekday: 'long', day: 'numeric', month: 'long' })}: ${kWh(d.kwh)} made${plan
    ? `, about ${money(d.saved)} saved`
    : ''}`)}"><span class="ftrack"><i style="height:${Math.max(3, Math.round((of(d) / top) * 100))}%"></i></span><b>${i
    ? esc(localDay(d.key, { weekday: 'short' }))
    : 'Today'}</b><span>${show(of(d))}</span></div>`).join('')}</div>`
  }
  async function renderForecast(force = false) {
    if (!V?.settings.features.costs) {
      renderForecast.at = 0
      return
    }
    if (!$('#sec-today').open || (!force && Date.now() - (renderForecast.at || 0) < 10 * 60e3)) {
      return
    }
    renderForecast.at = Date.now()
    let f
    try {
      f = await call('forecast', {}, true)
    } catch {
      renderForecast.at = 0
      return
    }
    const show = x => (f.plan
      ? money(x.cost)
      : kWh(x.kwh))
    let body
    if (!f.days.length) {
      body = `<p class="muted">Needs ${f.need} days of readings first. There ${f.have === 1
        ? 'is 1'
        : `are ${f.have}`} so far.</p>`
    } else {
      const total = k => f.days.reduce((s, d) => s + (d[k] || 0), 0)
      const top = Math.max(0.0001, ...f.days.map(d => d.kwh))
      body = `<div class="etotal">${f.plan
        ? `${money(total('cost'))} · `
        : ''}${kWh(total('kwh'))}${f.gPerKwh != null
        ? ` <span class="muted" style="font-size:var(--f1);font-weight:400">about ${co2(total('kwh') * f.gPerKwh)} CO₂${V.settings.features.solar ? ' before solar' : ''}</span>`
        : ''}</div>
        <div class="fbars">${f.days.map((d, i) => `<div title="${esc(`${localDay(d.key, { weekday: 'long', day: 'numeric', month: 'long' })}: ${kWh(d.kwh)}${f.plan
    ? `, ${money(d.cost)}`
    : ''}${d.temp != null
    ? `, ${Math.round(d.temp)} °C`
    : ''}`)}"><span class="ftrack"><i style="height:${Math.max(3, Math.round((d.kwh / top) * 100))}%"></i></span><b>${i
    ? esc(localDay(d.key, { weekday: 'short', day: 'numeric' }))
    : 'Today'}</b><span>${show(d)}</span>${d.temp != null
    ? `<span class="muted">${Math.round(d.temp)}°</span>`
    : ''}</div>`).join('')}</div>`
    }
    let past = ''
    if (f.last.length) {
      const sum = k => f.last.reduce((s, d) => s + (d[k] || 0), 0)
      const fc = sum('forecast')
      const used = sum('used')
      const off = Math.round(((used - fc) / Math.max(0.01, fc)) * 100)
      const cell = (kwh, cost) => `<td class="num">${kWh(kwh)}${f.plan && cost != null
        ? ` <span class="muted">${money(cost)}</span>`
        : ''}</td>`
      past = `<h6 class="sub2" style="margin-top:1.2rem">How close was the last forecast?</h6>
        <p style="margin:0 0 .3rem">The ${f.last.length === 7
    ? '7 days'
    : plural(f.last.length, 'day')} just gone: ${Math.abs(off) < 3
    ? 'used about what was forecast'
    : `used ${Math.abs(off)}% ${off > 0
      ? 'more'
      : 'less'} than forecast`}.</p>
        <div class="scroll"><table class="fclast"><thead><tr><th>Day</th><th class="num">Was forecast</th><th class="num">Used</th></tr></thead><tbody>
        ${f.last.map(d => `<tr><td style="white-space:nowrap">${esc(localDay(d.key, { weekday: 'short', day: 'numeric' }))}${d.after ? ' *' : ''}</td>${cell(d.forecast, d.forecastCost)}${cell(d.used, d.usedCost)}</tr>`).join('')}
        <tr><td><b>Total</b></td>${cell(fc, sum('forecastCost'))}${cell(used, sum('usedCost'))}</tr></tbody></table></div>
`
    }
    const w = f.weather
    put(
      '#forecast',
      `<h6 class="sub2">Week ahead${f.days.length
        ? ` <span class="muted" style="font-weight:400">· ${esc(localDay(f.days[0].key, { day: 'numeric', month: 'short' }))} to ${esc(localDay(f.days.at(-1).key, { day: 'numeric', month: 'short' }))}</span>`
        : ''}</h6>${body}${solarBars(f.solar)}${past}
      ${w.on && w.error
    ? `<div class="help">The weather couldn't be fetched (${esc(w.error)}), so it isn't all allowed for.</div>`
    : ''}${moreBy([
    w.on && !w.error
      ? `Allows for the weather in ${esc(w.place)}.`
      : 'Estimated usage forecast.',
    V.settings.features.solar
      ? 'The usage figures are before solar.'
      : '',
    (f.last || []).some(d => d.after)
      ? '* Worked out afterwards, from only the days before that week: no forecast had been kept yet.'
      : '',
  ].filter(Boolean).join(' '), w.on
    ? '<a href="https://open-meteo.com/" target="_blank" rel="noopener">Weather data by Open-Meteo.com</a>'
    : '')}`,
    )
  }
  /**
   * A period as a picture: it against the one before, its bars with the biggest named, and
   * which appliances went up or down. both: [{ label, size, now }]; bars: [{ v (kWh, null: no readings), name }];
   * changes: [{ name, icon, d }]; show: writes a size (money or kWh); before: the period before, in words.
   */
  function periodPicture({ both, before, each, bars, axis, changes, show }) {
    const [was, now] = both.length > 1
      ? both
      : [null, both[0]]
    const most = Math.max(0.01, ...both.map(x => x.size))
    const diff = was
      ? now.size - was.size
      : 0
    const said = !was
      ? 'Nothing earlier to compare with yet.'
      : Math.abs(diff) < Math.abs(was.size) * 0.01
        ? `About the same as ${before}.`
        : `<b style="color:var(--${diff > 0
          ? 'warn'
          : 'ok'})">${show(Math.abs(diff))} ${diff > 0
          ? 'more'
          : 'less'}</b> than ${before}.`
    const top = Math.max(...bars.map(b => b.v || 0))
    const peak = top > 0
      ? bars.findIndex(b => b.v === top)
      : -1
    const list = [...changes].sort((a, b) => Math.abs(b.d) - Math.abs(a.d))
    const far = Math.max(0.0001, ...list.map(x => Math.abs(x.d)))
    return `<div data-said>${said}</div>
      <div class="lmrows">${both.map(x => `<span>${esc(x.label)}</span><span class="lmtrack"><i class="${x === now
    ? ''
    : 'was'}" style="width:${Math.max(0, Math.round((x.size / most) * 100))}%"></i></span><b>${show(x.size)}</b>`).join('')}</div>
      <p class="lmhead"><b>${each}</b>${peak < 0 || bars.length < 2
    ? ''
    : ` <span class="muted">· most ${esc(bars[peak].on)}, ${kWh(top)}</span>`}</p>
      <div class="ebars" role="img" aria-label="Energy used: ${each.toLowerCase()}, ${bars.length} bars">${bars.map((b, i) => `<i class="${i === peak
    ? 'peak'
    : ''}" style="height:${b.v > 0
    ? Math.max(1, Math.round((b.v / top) * 100))
    : 0}%" title="${esc(b.name)}: ${b.v == null
    ? 'no readings'
    : kWh(b.v)}"></i>`).join('')}</div>
      <div class="eaxis">${axis.map(x => `<span>${esc(x)}</span>`).join('')}</div>
      ${list.length
    ? `<p class="lmhead"><b>What changed</b> <span class="muted">· against ${before}</span></p>
      <div class="lmrows lmdiff">${list.map(x => `<span>${ico(x.icon)}${esc(x.name)}</span><span class="lmtrack"><i class="${x.d > 0
    ? 'up'
    : 'down'}" style="width:${Math.max(1, Math.round((Math.abs(x.d) / far) * 50))}%"></i></span><b>${x.d > 0
    ? '+'
    : '−'}${show(Math.abs(x.d))}</b>`).join('')}</div>`
    : ''}`
  }
  // the Energy card's tabs: one part of it at a time, the last one used kept in this browser
  const ETABS = [
    ['over', 'Overview'],
    ['appl', 'Appliances'],
    ['clean', 'Cleaner hours'],
    ['ahead', 'Week ahead'],
    ['save', 'Ways to save'],
  ]
  const ETAB_KEY = 'home-energy-tab'
  let etab = 'over'
  try {
    const t = localStorage.getItem(ETAB_KEY)
    if (ETABS.some(x => x[0] === t)) {
      etab = t
    }
  } catch {}
  // these come with Costs
  const COST_TABS = ['ahead', 'save']
  const shownTab = k => !(COST_TABS.includes(k) && !V?.settings.features.costs) && !(k === 'clean' && !V?.settings.features.clean)
  const tabNow = () => (shownTab(etab)
    ? etab
    : 'over')
  function showTab() {
    const now = tabNow()
    $('#energyBox').dataset.tab = now
    for (const b of $$('#summary [data-etab]')) {
      const on = b.dataset.etab === now
      b.setAttribute('aria-pressed', String(on))
      b.classList.toggle('btn-primary', on)
      b.classList.toggle('btn-outline-secondary', !on)
    }
  }
  async function renderSummary() {
    if (!$('#sec-today').open) {
      return
    }

    showTab()
    renderSummary.at = Date.now()
    renderForecast()
    renderOutcomes()
    const days = sumDays
    let s, today
    try {
      ;[s, today] = await Promise.all([
        call('report', { days }, true),
        call('summary', { days: 1 }, true),
      ])
    } catch {
      return
    }
    S1 = today
    if (V) {
      renderToday()
    }

    if (days !== sumDays) {
      return
    }
    // another period was picked while this one was on its way
    const [, , vsHead, beforeName, short] = PERIODS.find(p => p[0] === days)
    const c = s.plan
    const provider = V?.settings.provider?.name || ''
    const lines = sumBy === 'room'
      ? byRoom(s.rows)
      : s.rows
    const cur = new Map([
      ...lines.map(r => [r.id || r.key, r.kwh]),
      ['__other', s.other.kwh],
      ['__total', s.total.kwh],
    ])
    const prev = s.prev
    const was = new Map()
    if (prev) {
      for (const r of sumBy === 'room'
        ? byRoom(prev.rows)
        : prev.rows) was.set(r.id || r.key, r.kwh)
      was.set('__other', prev.other.kwh)
      was.set('__total', prev.total.kwh)
    }
    const vs = (key) => {
      if (!prev) {
        return ''
      }
      const p = was.get(key)
      const k = cur.get(key) ?? 0
      const cell = t => `<td class="num" style="font-size:var(--f1)">${t}</td>`
      if (!(p > 0.01)) {
        return cell(k > 0.01
          ? '<span class="muted">new</span>'
          : '')
      }
      const d = Math.round(((k - p) / p) * 100)
      return cell(
        Math.abs(d) < 3
          ? '<span class="muted">same</span>'
          : `<span style="color:${d > 0
            ? 'var(--warn)'
            : 'var(--ok)'}">${d > 0
            ? '+'
            : '−'}${Math.abs(d)}%</span>`,
      )
    }
    const when = days === 1
      ? 'Today so far'
      : days === 7
        ? 'Last 7 days'
        : days === 30
          ? `Since ${date(s.from, { day: 'numeric', month: 'long' })}`
          : `Since ${date(s.from, { month: 'long', year: 'numeric' })}`
    // in money when both periods can be priced alike, otherwise in kWh
    const inMoney = !!s.change
    const of = x => (inMoney ? x.cost : x.kwh) || 0
    const all = x => (inMoney
      ? x.total.cost + x.fixed
      : x.total.kwh)
    const byId = new Map(prev
      ? [
          ...prev.rows,
          { id: '__other', ...prev.other },
        ].map(r => [r.id, r])
      : [])
    const nowRows = [
      ...s.rows,
      { id: '__other', ...s.other },
    ]
    const least = days === 1
      ? 0.1
      : 0.5 // kWh: smaller changes than this say nothing
    const changes = prev
      ? [
          ...nowRows,
          ...[
            ...byId.values(),
          ].filter(r => !nowRows.some(x => x.id === r.id)).map(r => ({ ...r, kwh: 0, cost: 0 })),
        ]
          .map((r) => {
            const b = byId.get(r.id) || { kwh: 0, cost: 0 }
            return {
              name: r.id === '__other'
                ? otherName()
                : withRoom(r.name, r.room),
              icon: r.id === '__other'
                ? 'help'
                : r.icon,
              kwh: r.kwh - b.kwh,
              d: of(r) - of(b),
            }
          })
          .filter(x => Math.abs(x.kwh) >= least)
          .sort((a, b) => Math.abs(b.kwh) - Math.abs(a.kwh))
          .slice(0, 5)
      : []
    const mid = s.bars[Math.floor((s.bars.length - 1) / 2)]
    const picture = periodPicture({
      both: [
        ...(prev && prev.total.kwh > 0.01
          ? [
              {
                label: short[0],
                size: all(prev),
              },
            ]
          : []),
        {
          label: short[1],
          size: inMoney || (c && !prev)
            ? s.total.cost + s.fixed
            : s.total.kwh,
        },
      ],
      before: beforeName,
      each: days === 1
        ? 'Each hour'
        : days > 30
          ? 'Each month'
          : 'Each day',
      bars: s.bars.map(b => ({
        v: b.kwh,
        name: barName(b.t, days),
        on: `${days === 1
          ? 'at'
          : days > 30
            ? 'in'
            : 'on'} ${days === 7 || days === 30
          ? date(b.t, { weekday: 'short', day: 'numeric', month: 'short' })
          : barName(b.t, days)}`,
      })),
      axis: [
        s.bars[0],
        ...(s.bars.length > 2
          ? [mid]
          : []),
        ...(s.bars.length > 1
          ? [
              s.bars.at(-1),
            ]
          : []),
      ].map(b => barTick(b.t, days)),
      changes,
      show: inMoney || (c && !prev)
        ? money
        : kWh,
    })
    const max = Math.max(0.0001, ...lines.map(r => r.kwh), s.other.kwh)
    const row = (name, ic, k, cost, key) =>
      `<tr><td${ic ? ' class="nm"' : ''}>${ic}${esc(name)}</td><td class="barcol" style="width:30%"><div class="bar" style="width:${Math.round((k / max) * 100)}%"></div></td><td class="num">${kWh(k)}</td>${c
        ? `<td class="num">${money(cost)}</td>`
        : ''}<td class="num muted sharecol">${s.total.kwh
        ? `${Math.round((k / s.total.kwh) * 100)}%`
        : ''}</td>${vs(key)}</tr>`
    grid = { days, rows: s.hours }
    renderWeek()
    // the first day: a word instead of an empty chart and rows of zeros
    if (!V.haveDays && s.total.kwh < 0.5) {
      put('#summary', '<h6 class="sub2">Energy</h6><p class="muted">Collecting data. Your use shows here once there\'s enough to draw.</p>')
      $('#energyBox').dataset.tab = 'clean' // no tabs yet, and the cleaner hours don't wait for readings
      return
    }
    put(
      '#summary',
      `<h6 class="sub2">Energy</h6>
      <div class="seg etabs" role="group" aria-label="Parts of the Energy card">${ETABS.filter(([k]) => shownTab(k)).map(([k, l]) =>
    `<button class="btn btn-sm ${k === tabNow()
      ? 'btn-primary'
      : 'btn-outline-secondary'}" data-etab="${k}" aria-pressed="${k === tabNow()}">${l}</button>`).join('')}</div>
      <div class="eperiod"><div class="gap" style="margin-bottom:.6rem"><div class="seg">${PERIODS.map(([d, l]) =>
    `<button class="btn btn-sm ${d === sumDays
      ? 'btn-primary'
      : 'btn-outline-secondary'}" data-days="${d}">${l}</button>`).join('')}</div></div>
      <div class="muted" style="font-size:var(--f1)">${esc(when)}${provider
    ? ` · ${esc(provider)}`
    : ''}</div></div>
      <div class="eover"><div class="etotal">${kWh(s.total.kwh)}${c
    ? ` · ${money(s.total.cost + s.fixed)}`
    : ''}${s.sun ? ' <span class="muted" style="font-size:var(--f1);font-weight:400">at grid prices, before solar</span>' : ''}</div>
      ${s.sun
    ? solarTotals(s.sun)
    : ''}
      ${picture}
      ${s.co2 && s.co2.kwh > 0.01
    ? `<div class="help" style="margin-top:.6rem"><b>${co2(s.co2.g)} CO₂</b> from your grid power${s.co2.kwh < s.co2.of * 0.95
      ? ` (for ${Math.round((s.co2.kwh / s.co2.of) * 100)}% of it: the rest is from before clean power was on)`
      : ''}.</div>`
    : ''}
      ${s.base != null && s.prevBase != null && Math.abs(s.base - s.prevBase) >= 10
    ? `<div class="help">Always on went ${s.base > s.prevBase
      ? 'up'
      : 'down'} from ${s.prevBase} W to ${s.base} W.</div>`
    : ''}
      <div class="help">${c
    ? `At today's prices, with daily charges${s.sun ? ', before solar' : ''}.`
    : 'Add your electricity plan (Settings) to see costs.'}</div>
      ${s.daysWithData < s.ofDays && days > 1
    ? `<div class="help">Readings for ${s.daysWithData} of these ${s.ofDays} days.</div>`
    : ''}</div>
      <div class="eappl"><div class="gap" style="margin:.6rem 0 .4rem"><b>Where it went</b><div class="seg" style="margin-left:auto">${[
    ['appl', 'Appliances'],
    ['room', 'Rooms'],
    ['flow', 'Flow'],
  ]
    .map(([k, l]) => `<button class="btn btn-sm ${k === sumBy
      ? 'btn-primary'
      : 'btn-outline-secondary'}" data-sumby="${k}">${l}</button>`)
    .join('')}</div></div>
      ${sumBy === 'flow'
    ? flowChart(s, provider, $('#summary').clientWidth || 640)
    : `<div class="scroll"><table><thead><tr><th>${sumBy === 'room'
      ? 'Room'
      : 'Appliance'}</th><th class="barcol"></th><th class="num">Energy</th>${c ? '<th class="num">Cost</th>' : ''}<th class="num sharecol">Share</th>${prev
      ? `<th class="num">${vsHead}</th>`
      : ''}</tr></thead><tbody>
      ${lines.map(r => row(sumBy === 'room'
    ? r.name
    : withRoom(r.name, r.room), r.room !== undefined
    ? ico(r.icon)
    : '', r.kwh, r.cost, r.id || r.key)).join('')}${row(otherName(), ico('help'), s.other.kwh, s.other.cost, '__other')}
      <tr><td><b>Whole house</b></td><td class="barcol"></td><td class="num"><b>${kWh(s.total.kwh)}</b></td>${c
    ? `<td class="num"><b>${money(s.total.cost)}</b></td>`
    : ''}<td class="sharecol"></td>${vs('__total')}</tr>
      ${c && s.fixed
    ? `<tr><td class="muted">Daily charges</td><td class="barcol"></td><td></td><td class="num muted">${money(s.fixed)}</td><td class="sharecol"></td>${prev ? '<td></td>' : ''}</tr>`
    : ''}</tbody></table></div>`}
      ${s.offMains ? '<div class="help">This includes appliances off the mains, which the meter in Apple Home doesn\'t count.</div>' : ''}
      ${s.standby.length
    ? `<p>Using power while idle: ${s.standby.map(x => `${esc(x.name)} <b>${W(x.w)}</b>`).join(', ')}.</p>`
    : ''}</div>`,
    )
    showTab()
  }

  // ----- Appliances: steps to name first (only when there are some), then the list by room -----
  // ----- Appliances: "Found, not set up yet" (repeating steps to name, and device readings not tracked yet) -----
  let allFound = false
  let showHidden = false
  const foundReadings = () =>
    V.devices.filter(d => !d.sensor && !d.tracked && (typeof d.watts === 'number' || typeof d.on === 'boolean'))
  const learnedText = (d) => {
    const e = d.est
    if (typeof d.watts === 'number') {
      return '<span class="muted">measures itself</span>'
    }
    if (!e) {
      return '<span class="muted">Learning its watts: switch it on and off a few times</span>'
    }
    if (e.w == null) {
      return e.small
        ? '<span class="muted">Too small for the meter to see</span>'
        : `<span class="muted">Learning its watts: ${e.n
          ? `${plural(e.n, 'clean switch', 'clean switches')} so far, needs a few more`
          : 'needs a few clean on/off switches'}</span>${e.skip
          ? `<details class="more"><summary>Why ${plural(e.skip, 'switch', 'switches')} couldn't be used</summary><div>${skipWhy(e)}</div></details>`
          : ''}`
    }
    return `about <b>${W(e.w)}</b> <span class="muted">from ${plural(e.used, 'switch', 'switches')}${e.spread > 0.15
      ? ', varies'
      : ''}</span> <button class="btn btn-link btn-sm" data-estreset="${esc(d.id)}" title="Forget these readings">reset</button>`
  }
  const where = d =>
    d.protocol === 'matter'
      ? V.matter.find(m => m.id === d.source)?.name || 'Matter'
      : V.shelly.find(x => x.host === d.host)?.name || d.model || 'Shelly'
  // one label on an appliance that wants attention, with every reason in its tooltip (Edit says more)
  function needsLook(s) {
    const why = [
      s.relink
        ? 'It was measured through another Homebridge plugin before: link it to its device in Edit, or keep it on steps.'
        : '',
      s.varHint
        ? 'Its runs often end without a matching step, like a heat pump or an EV charger: tick "Varies while it runs" in Edit.'
        : '',
      s.sure?.level === 'unsure' && !s.sure.wait
        ? `Not sure yet: ${s.sure.why}`
        : '',
    ].filter(Boolean)
    return why.length
      ? ` <span class="pill warn" data-needslook title="${esc(why.join('\n'))}">needs a look</span>`
      : ''
  }
  // a longer explanation, folded away behind "More about this"
  const more = t => `<details class="more"><summary>More about this</summary><div>${t}</div></details>`
  // the same with a few words that stay in sight beside it, such as a credit
  const moreBy = (t, by) => `<div class="morerow">${more(t)}<span class="muted">${by}</span></div>`
  // the same, as a small ⓘ at the end of a line of text (its text opens below the line)
  const info = t =>
    `<details class="more inl"><summary title="More about this" aria-label="More about this"></summary><div>${t}</div></details>`
  // a Settings section: small heading, one line of description (with its ⓘ), then the rest
  const sec = (head, desc, why, body) =>
    `<div class="psec"><div class="ph">${head}</div><div class="help pdesc">${desc}${why
      ? ` ${info(why)}`
      : ''}</div>${body}</div>`
  // a name shared by appliances in different rooms, with its room: "Downlights · Hall"
  const withRoom = (name, room) =>
    V && V.sigs.filter(x => x.name.trim().toLowerCase() === String(name).trim().toLowerCase()).length > 1
      ? `${name} · ${room || 'No room'}`
      : name
  // " · Hall" after a suggested appliance's name when another appliance has the same name
  const sigRoomTag = (id) => {
    const s = id && V.sigs.find(x => x.id === id)
    return s && V.sigs.some(x => x !== s && x.name.trim().toLowerCase() === s.name.trim().toLowerCase())
      ? ` · ${esc(s.room || 'No room')}`
      : ''
  }
  // "Learn an appliance": a name, then you switch it (or run a whole cycle) while the plugin watches
  let teachOpen = false
  function renderTeach() {
    const T = V.teach
    $('#teachBtn').setAttribute('aria-expanded', String(!!(T.active || teachOpen)))
    if (T.active) {
      const cycle = T.mode === 'cycle'
      return put('#teach', `<div class="card2"><h6>Learning "${esc(T.name)}"</h6>
        <p class="help" style="margin-top:0">${cycle
    ? 'Start the cycle now and let it finish, then press Done. Try not to switch other big things (kettle, oven) while it runs.'
    : 'Switch it on, wait about 15 seconds, switch it off and wait again. Do this 3 times, then press Done. Try not to switch anything else meanwhile.'}</p>
        <div>${T.steps.length
    ? T.steps.map(s => `<div class="help">${new Date(s.t).toLocaleTimeString()} · ${s.d > 0
        ? 'on'
        : 'off'} ${W(Math.abs(s.d))}</div>`).join('')
    : '<div class="help">No power steps seen yet.</div>'}</div>
        <div style="margin-top:.4rem">${cycle
    ? `${plural(T.pairs, 'burst')} seen`
    : T.watts
      ? `Something of about <b>${W(T.watts)}</b> seen on and off ${T.pairs === 1
        ? 'once'
        : `${T.pairs} times`}`
      : 'Nothing seen on and off yet'}${T.ready
    ? ''
    : ` · needs ${cycle ? 'at least 3' : 'at least 2'}`} <span class="muted">· stops by itself in ${T.minutesLeft} min</span></div>
        <div class="gap" style="margin-top:.6rem"><button class="btn btn-primary btn-sm" data-teach="done"${T.ready ? '' : ' disabled'}>Done</button><button class="btn btn-secondary btn-sm" data-teach="cancel">Cancel</button></div></div>`)
    }
    put('#teach', teachOpen
      ? `<div class="card2"><h6>Learn an appliance</h6>
        <p class="help" style="margin-top:0">Give it a name, then show the plugin what it looks like on the meter. Both ways use only your own readings.</p>
        <div class="row2"><div><label class="l" for="tName">Name</label><input class="form-control" id="tName" maxlength="60" placeholder="Kettle" autocomplete="off"></div><div><label class="l">Icon</label>${iconSelect('tIcon', '', 'tName')}</div><div><label class="l">Room</label>${roomPicker('tr', '')}</div></div><div data-tapfor="tName tIcon"></div>
        <div class="gap" style="margin-top:.6rem"><button class="btn btn-primary btn-sm" data-teach="switch">Switch it on and off</button><button class="btn btn-outline-primary btn-sm" data-teach="cycle">Record one whole cycle</button><button class="btn btn-secondary btn-sm" data-teach="close">Close</button></div>
        ${more('<b>Switch it on and off</b> suits a kettle, heater or anything you can switch yourself. <b>Record one whole cycle</b> suits a washing machine or dishwasher: it is then recognised by the pattern of the whole cycle, so you hear it has finished a few minutes after it stops. It has no live watts and no Apple Home outlet; turn on its "Finished" tile under Settings, Notifications.')}</div>`
      : '')
  }
  async function teachClick(what) {
    if (what === 'close') {
      teachOpen = false
      return render()
    }
    if (what === 'cancel') {
      return act('teachCancel', {})
    }
    if (what === 'done') {
      const r = await act('teachFinish', {})
      if (r) {
        teachOpen = false
        HB.toast.success(`Learned "${r.name}"`, 'Shelly Home Energy')
        if (r.warning) {
          HB.toast.success(r.warning, r.name)
        }
        render()
      }
      return
    }
    const room = roomOf('tr')
    if (room === null) {
      return HB.toast.error('Type the new room\'s name', 'Shelly Home Energy')
    }
    await act('teachStart', {
      name: $('#tName').value,
      icon: $('#tIcon').value || null,
      room,
      mode: what,
      tap: tapWanted('tName tIcon'),
    })
  }
  function renderPat() {
    const P = V.patterns
    const R = foundReadings()
    const shownR = R.filter(d => showHidden || !d.hidden)
    const hidden = R.length - R.filter(d => !d.hidden).length
    const n = P.length + R.filter(d => !d.hidden).length
    put('#sum-appl', n
      ? `${n} to set up`
      : '')
    if (!P.length && !shownR.length && !hidden) {
      return put('#pat', '')
    }
    // one card each: what it is, and the decision (Yes / Name it / ✕, or Track / Hide)
    const steps = P.map(
      p => `<div class="found-card"><span class="fw">${W(p.mean)}</span>
        <span class="fm">${p.kind
    ? `${p.kind === 'r'
      ? 'heater-like'
      : 'motor-like'} · `
    : ''}${p.ch
    ? `${esc(p.ch === 'multi'
      ? 'on more than one circuit'
      : (V.em.channels || []).find(c => c.key === p.ch)?.label || p.ch)} · `
    : ''}seen ${p.n}× · last ${ago(p.last)}</span>
        <span class="fact">${p.suggestion
    ? `<span title="${esc(p.suggestion.why)}"><button class="chip" data-yes="${p.key}">${ico(p.suggestion.icon)}${esc(p.suggestion.name)}${sigRoomTag(p.suggestion.sig)}${p.suggestion.part
      ? ' (part of it)'
      : p.suggestion.stage ? ' (stage)' : ''}? <b>Yes</b></button><button class="btn btn-link btn-sm" data-no="${p.key}" title="Not this">✕</button></span>`
    : ''}
          <button class="btn btn-link btn-sm" data-name="${p.key}">Name it</button></span></div>
      ${
  naming === p.key
    ? `<div class="edit"><div class="row2"><div><label class="l">Name</label><input class="form-control" id="nmName" list="sigNames" maxlength="60" placeholder="Kettle"></div><div><label class="l">Icon</label>${iconSelect('nmIcon', p.suggestion?.icon || '', 'nmName')}</div><div><label class="l">Room</label>${roomPicker('nm', '')}</div></div><div data-tapfor="nmName nmIcon"></div>
        <div class="help">The name and room of an appliance you have adds these steps to it.</div>
        <div class="gap" style="margin-top:.6rem"><button class="btn btn-primary btn-sm" data-doname="${p.key}">Name</button><button class="btn btn-secondary btn-sm" data-cancel>Cancel</button></div></div>`
    : ''
  }`,
    ).join('')
    const list = allFound
      ? shownR
      : shownR.slice(0, 8)
    const reads = list
      .map(
        d => `<div class="found-card"${d.hidden ? ' style="opacity:.6"' : ''}><span style="min-width:10rem"><b>${esc(d.name)}</b><div class="fm">${esc(where(d))}${d.protocol === 'matter'
          ? ' · Matter'
          : ' · Shelly'} · ${!d.reachable
          ? '<span class="err">not connected</span>'
          : typeof d.watts === 'number'
            ? W(d.watts)
            : d.on === true
              ? 'on'
              : d.on === false
                ? 'off'
                : '–'}</div></span>
        <span style="flex:1;min-width:12rem;font-size:var(--f2)">${learnedText(d)}</span>
        <span class="fact"><span class="roomcell" title="Its room. When you track it, the appliance goes in this room.">${roomPicker(`dv-${d.id}`, d.room)}</span>
          <button class="btn btn-link btn-sm" data-track="${esc(d.id)}">Track</button>${d.hidden
    ? `<button class="btn btn-link btn-sm" data-unhide="${esc(d.id)}">Show</button>`
    : `<button class="btn btn-link btn-sm" data-hide="${esc(d.id)}" title="Not an appliance: hide it from this list">Hide</button>`}</span></div>`,
      )
      .join('')
    put(
      '#pat',
      `<div class="note${folded.found ? ' folded' : ''}" data-foldwrap="found" style="margin-top:.2rem"><b class="foldh" data-fold="found" role="button" tabindex="0" title="Show or hide"><span class="caret"></span>Found, not set up yet</b> <span class="muted foldbody">· not counted until you say what it is.</span><span class="muted foldnote">· ${n} to set up, hidden</span><div class="foldbody">
      ${P.length
    ? `<div style="margin-top:.5rem"><b style="font-size:var(--f2)">${plural(P.length, 'repeating power step')}</b> <span class="muted" style="font-size:var(--f2)">· a suggestion is only a guess</span></div>${steps}`
    : ''}
      ${shownR.length
    ? `<div style="margin-top:.7rem"><b style="font-size:var(--f2)">${plural(R.length - hidden, 'device')}</b> <span class="muted" style="font-size:var(--f2)">· track one for its own figures</span></div>${reads}`
    : ''}
      <div class="gap" style="font-size:var(--f2)">${shownR.length > 8
    ? `<button class="btn btn-link btn-sm" data-allfound>${allFound
      ? 'Show fewer'
      : `Show all ${shownR.length}`}</button>`
    : ''}
        ${hidden
    ? `<button class="btn btn-link btn-sm" data-showhidden>${showHidden
      ? 'Hide the hidden ones again'
      : `${hidden} hidden · show`}</button>`
    : ''}</div></div></div>
      <datalist id="sigNames">${V.sigs
    .filter(s => !s.metered)
    .map(s => `<option value="${esc(s.name)}">`)
    .join('')}</datalist>`,
    )
  }
  // ----- filters for the two long lists (remembered on this browser) -----
  const FKEY = 'home-energy-filters'
  const F = (() => {
    try {
      return JSON.parse(localStorage.getItem(FKEY) || '{}') || {}
    } catch {
      return {}
    }
  })()
  const saveF = () => {
    try {
      localStorage.setItem(FKEY, JSON.stringify(F))
    } catch {}
  }
  for (const id of ['aq', 'aroom', 'ashow', 'dq', 'dshow']) {
    const el = $(`#${id}`)
    if (F[id] != null && el.tagName !== 'SELECT') {
      el.value = F[id]
    }
  }
  const words = q =>
    String(q || '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
  const hasAll = (text, q) => words(q).every(w => text.toLowerCase().includes(w))
  const applMatch = (s) => {
    if (F.aroom === '__none'
      ? s.room
      : F.aroom && s.room !== F.aroom) {
      return false
    }
    const show = F.ashow || ''
    if (show === 'running' && !s.running) {
      return false
    }
    if (show === 'measured' && !s.metered) {
      return false
    }
    if (show === 'steps' && s.metered) {
      return false
    }
    if ((show === 'look' || show === 'relink') && !(s.relink || s.varHint || (s.sure?.level === 'unsure' && !s.sure.wait))) {
      return false
    }
    if (show === 'problem' && s.devOk !== false) {
      return false
    }
    if (show === 'tiles' && !(s.exposed || s.statusType !== 'none')) {
      return false
    }
    if (show === 'notiles' && (s.exposed || s.statusType !== 'none')) {
      return false
    }
    return hasAll(`${s.name} ${s.room} ${s.devName || ''}`, F.aq)
  }
  function renderApplFilters() {
    const rooms = [
      ...new Set(V.sigs.map(s => s.room).filter(Boolean)),
    ].sort(roomSort)
    put(
      '#aroom',
      `<option value="">All rooms</option>${rooms.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('')}${V.sigs.some(s => !s.room)
        ? '<option value="__none">No room</option>'
        : ''}`,
    )
    if (F.aroom && ![
      ...$('#aroom').options,
    ].some(o => o.value === F.aroom)) {
      F.aroom = ''
    }
    $('#aroom').value = F.aroom || ''
    $('#ashow').value = F.ashow || ''
  }
  // "Other": what the appliances don't explain, so the outlets add up to the whole house; its outlet is set here (Edit)
  function otherRow(top) {
    const S = V.settings
    const oName = (otherDraft?.name ?? S.other.name) || 'Other appliances'
    const oOn = otherDraft?.on ?? S.other.on
    const oW = V.now?.other || 0
    return F.aq || F.aroom || F.ashow
      ? ''
      : `<div class="agrp"><div class="agrp-h"><span>Everything else</span></div><div class="arow other${oW > 5
        ? ' on'
        : ''}">
        <div class="aname">${ico('help')}<div style="min-width:0"><div class="n">${esc(S.other.name)}</div><div class="muted via">what your appliances don't explain${S.other.on ? ' · an outlet in Apple Home' : ''}</div></div></div>
        <div class="anow">${oW > 5
    ? `<span class="pill on">${W(oW)}</span>`
    : '–'}</div>
        <div class="atoday" title="Today">${kWh(V.otherToday || 0)}<div class="ubar"><div style="width:${Math.min(100, Math.round(((V.otherToday || 0) / top) * 100))}%"></div></div></div>
        <div class="aact"><button class="btn btn-link btn-sm" data-edit="__other__">Edit</button></div></div>
      ${
  editing === '__other__'
    ? `<div class="edit" data-otherform>
        <label class="pchk"><input type="checkbox" id="tOther"${oOn ? ' checked' : ''}> <span><b>An outlet in Apple Home</b> <span class="muted">· so the outlets add up to the whole house</span></span></label>
        <div class="pr"><label class="l" for="tOtherName">Its name</label><div class="pc"><input class="form-control" id="tOtherName" value="${esc(oName)}" maxlength="32" style="max-width:16rem"></div></div>
        <div class="gap" style="margin-top:.6rem"><button class="btn btn-primary btn-sm" id="saveTiles">Save</button><button class="btn btn-secondary btn-sm" data-edit="__other__">Cancel</button>${S.other.on && V.tiles.matterOn
    ? `<button class="btn btn-outline-secondary btn-sm" data-mrefresh="__other__" data-mname="${esc(S.other.name)}" title="If Apple Home doesn't show its watts">Refresh in Apple Home</button>`
    : ''}</div>
        ${more('If Apple Home doesn\'t show an outlet\'s watts (iPhone and home hub on version 27 or later), <b>Refresh in Apple Home</b> publishes it again as a new outlet so Apple Home reads it afresh; its room, name and automations then need setting up again. Outlets come over Matter; running tiles, alert tiles and Cheap Power Now over HomeKit, so this plugin\'s bridge needs both on. Each appliance\'s own outlet and tiles are set in its Edit panel.')}</div>`
    : ''
  }</div>`
  }
  function renderAppl() {
    renderApplFilters()
    const all = V.sigs
    const L = all.filter(s => applMatch(s) || s.id === editing)
    const filtered = L.length !== all.length
    const nRun = all.filter(x => x.running).length
    put('#applNote', all.length
      ? `· ${plural(all.length, 'appliance')}${nRun
        ? `, ${nRun} running`
        : ''}`
      : '')
    put('#acount', all.length
      ? (filtered
          ? `${L.length} of ${all.length}`
          : plural(all.length, 'appliance'))
      : '')
    $('#applFilters').style.display = all.length > 5 || F.aq || F.aroom || F.ashow
      ? ''
      : 'none' // never a hidden filter still applying
    if (all.length && !L.length) {
      return put(
        '#appl',
        '<p class="muted">No appliance matches. <span class="linky" data-clearf="a">Show all</span></p>',
      )
    }
    if (!L.length) {
      return put(
        '#appl',
        `<p class="muted">None yet. Name a repeating step or track a device when they show up in "Found" above, add your Shellys and Matter devices with <span class="linky" data-adddev>+ Add a device</span>, or import a backup under Settings → Data.</p>${
          otherRow(Math.max(0.001, V.otherToday || 0))}`,
      )
    }
    const rooms = new Map()
    const RO = [...V.settings.rooms].sort(roomSort)
    for (const s of L) {
      const r = s.room || ''
      if (!rooms.has(r)) {
        rooms.set(r, [])
      }
      rooms.get(r).push(s)
    }
    if (roomsEditing) {
      for (const r of RO) {
        if (!rooms.has(r)) {
          rooms.set(r, [])
        }
      }
    } // editing rooms: empty ones too
    const order = [
      ...rooms.keys(),
    ].sort(roomSort)
    // Edit rooms: each room's heading gets ↑ ↓ (the order of this list and the room pickers), Rename and ✕
    const roomCtl = (r) => {
      const i = RO.indexOf(r)
      if (!r || i < 0) {
        return ''
      }
      return `<span class="ra"><button class="btn btn-link btn-sm" data-roomup="${i}" title="Move up"${i ? '' : ' disabled'}>↑</button><button class="btn btn-link btn-sm" data-roomdown="${i}" title="Move down"${i < RO.length - 1
        ? ''
        : ' disabled'}>↓</button><button class="btn btn-link btn-sm" data-roomren="${esc(r)}">Rename</button><button class="btn btn-link btn-sm" data-roomrm="${esc(r)}" title="Remove this room">✕</button></span>`
    }
    const bar = `<div class="roomsbar${roomsEditing ? ' on' : ''}">${roomsEditing ? '<span class="muted">Move, rename or remove a room on its heading. The order here is the order of the room pickers too.</span>' : ''}<button class="btn btn-link btn-sm" data-roomsedit>${roomsEditing ? 'Done' : 'Edit rooms'}</button></div>`
    const addRoom = roomsEditing
      ? '<div class="gap" style="margin-top:.6rem"><input class="form-control" id="roomNew" maxlength="40" placeholder="New room, e.g. Laundry" style="max-width:16rem"><button class="btn btn-outline-primary btn-sm" id="roomAdd">Add room</button></div>'
      : ''
    // one card per appliance, grouped by room: icon and name (and what measures it), watts now, today's energy with a bar
    // against the busiest appliance today, and Edit
    const top = Math.max(0.001, ...L.map(x => x.today || 0))
    const body = order
      .map((r) => {
        const list = rooms
          .get(r)
          .sort((a, b) => b.running - a.running || b.today - a.today || a.name.localeCompare(b.name))
        const on = list.filter(s => s.running).length
        return (
          `<div class="agrp"><div class="agrp-h${roomsEditing && r
            ? ' edit'
            : ''}"><span>${esc(r || 'No room')} <span class="muted">· ${list.length || 'empty'}${on
            ? `, ${on} running`
            : ''}</span></span>${roomsEditing
            ? roomCtl(r)
            : ''}</div>${
            list
              .map(
                s => `<div class="arow${s.running ? ' on' : ''}">
        <div class="aname">${ico(s.pic)}<div style="min-width:0"><div class="n">${esc(s.name)}${needsLook(s)}</div>${s.devId
            ? `<div class="muted via">via ${esc(s.devName || 'its device')}${s.estimated ? ', switched' : ''}${s.devOk === false
              ? ' · <span class="err">not connected</span>'
              : ''}</div>`
            : ''}</div></div>
        <div class="anow">${s.running
            ? `<span class="pill on">${s.nowW
              ? W(s.nowW)
              : 'running'}</span>${s.phase || s.cycle || s.remaining != null
              ? `<div class="muted">${[
                s.phase && esc(s.phase),
                s.cycle && esc(cycleName(s.cycle)),
                s.remaining != null && `${dur(s.remaining)} left`,
              ].filter(Boolean).join(' · ')}</div>`
              : ''}`
            : `<span class="muted">${[
              s.phase && esc(s.phase),
              s.lastSeen && !(s.phase && s.busy)
                ? ago(s.lastSeen)
                : s.phase
                  ? ''
                  : '–',
            ].filter(Boolean).join(' · ')}</span>`}</div>
        <div class="atoday" title="Today">${kWh(s.today)}<div class="ubar"><div style="width:${Math.round(((s.today || 0) / top) * 100)}%"></div></div></div>
        <div class="aact"><button class="btn btn-link btn-sm" data-edit="${s.id}">Edit</button></div></div>
        ${editing === s.id
            ? editForm(s)
            : ''}`,
              )
              .join('')
          }</div>`
        )
      })
      .join('')
    put('#appl', bar + body + otherRow(top) + addRoom)
  }
  const SURE = {
    exact: 'Exact',
    good: 'Confident',
    rough: 'Rough figure',
    unsure: 'Not sure yet',
  }
  // an appliance's Edit panel, in three groups: Basics, Apple Home, and (folded, remembered) How it's recognised
  const RECOG_KEY = 'home-energy-recog'
  const recogOpen = () => {
    try {
      return localStorage.getItem(RECOG_KEY) === '1'
    } catch {
      return false
    }
  }
  function editForm(s) {
    const steady = s.steadyOutlet === true
      ? 'always'
      : s.steadyOutlet === 'idle'
        ? 'idle'
        : 'off'
    const how = s.estimated
      ? `Switched by ${esc(s.devName || 'its device')}, using ${s.estW
        ? `the ${W(s.estW)} you typed`
        : `about ${W(s.estNow)} learned from the meter`}.`
      : s.metered
        ? `Measured by ${esc(s.devName || 'its device (not connected)')}.`
        : s.wholeCycle
          ? 'Recognised by the pattern of its whole cycle, once it has finished.'
          : `Recognised from whole-house steps of about ${W(s.watts)}${s.stages
            ? ` (+ ${plural(s.stages, 'extra stage')})`
            : ''}.`
    const free = V.devices
      .filter(d => !d.sensor && !d.tracked && (typeof d.watts === 'number' || typeof d.on === 'boolean'))
      .sort((a, b) => a.name.localeCompare(b.name))
    const devOpt = d =>
      `<option value="${esc(d.id)}">${esc(d.name)}${typeof d.watts === 'number'
        ? ` (measures its watts, now ${W(d.watts)})`
        : d.est?.w
          ? ` (switches, about ${W(d.est.w)} learned)`
          : ' (switches, no watts learned yet)'}</option>`
    const check = (f, on, text) =>
      `<label style="display:flex;gap:.4rem;align-items:flex-start;font-weight:400"><input type="checkbox" data-f="${f}"${on ? ' checked' : ''} style="margin-top:.25rem"> ${text}</label>`
    const link = s.devId
      ? ''
      : `<div><label class="l">Measure it with a device</label><div class="gap">
        <select class="form-control" data-link="${s.id}" style="flex:1;min-width:12rem"><option value="">Choose a device…</option>${free.map(devOpt).join('')}</select>
        <button class="btn btn-outline-primary btn-sm" data-dolink="${s.id}">Link</button></div>
        <div class="help">${free.length ? 'Its history stays; its figures then come from the device.' : 'No free devices yet: use + Add a device first.'}</div></div>`
    // an appliance with a device: its devices (several combined count as one), and adding another
    const combo = s.devId
      ? `<div><label class="l">Its devices${s.devs.length > 1
        ? ' (combined)'
        : ''}</label>
        ${s.devs.length > 1
    ? `<div>${s.devs.map(x => `<span class="chip">${esc(x.name)}${x.ok ? '' : ' <span class="err">not connected</span>'} <button class="btn btn-link btn-sm" data-separate="${esc(x.id)}" data-sig="${s.id}" title="Take this device out">✕</button></span>`).join(' ')}</div>`
    : `<div>${esc(s.devs[0]?.name || '')}</div>`}
        ${
  free.length
    ? `<div class="gap" style="margin-top:.4rem"><select class="form-control" data-combinesel="${s.id}" style="flex:1;min-width:12rem"><option value="">Add another device to it…</option>${free.map(devOpt).join('')}</select>
          <button class="btn btn-outline-primary btn-sm" data-combine="${s.id}">Add</button></div>`
    : ''
  }
        ${more('Combine devices that make one thing, like two lamps as "Study lights": their watts are added up, it\'s on while any of them is, and it\'s one outlet in Apple Home. What it learned about its runs starts again when its devices change.')}</div>`
      : ''
    const relink = s.relink
      ? `<div class="note" style="margin-top:0">This was measured through another Homebridge plugin, which this plugin can't read. If it's a Shelly or Matter device, add it with + Add a device and link it below. <button class="btn btn-link btn-sm" data-keep="${s.id}">Keep it on steps</button></div>`
      : ''
    const learned
      = s.metered && !s.estimated
        ? `${s.learnCycles
          ? `Learned from ${plural(s.learnCycles, 'run')}`
          : 'Nothing learned yet'}${s.standbyLearned != null
          ? `, including a standby of about ${W(s.standbyLearned)}`
          : ''}. Empty boxes use what it learned.`
        : ''
    const recog = [
      link,
      combo,
      s.metered
        ? ''
        : `<div><label class="l">Its power</label>${check('variable', s.variable, 'Varies while it runs')}
        <div class="help">${s.varHint ? '<b>Looks like it:</b> its runs often end without a matching step.' : 'A heat pump, an air conditioner, an EV charger.'}</div>
        ${more('Whatever the house draws above what it drew when this started counts as this, and it\'s finished when that falls to next to nothing.')}</div>`,
      s.metered && !s.estimated
        ? `<div><label class="l">Running above (W) <span class="muted">· ${SRC[s.runSrc]}</span></label><input class="form-control" type="number" min="0.5" step="0.5" data-f="runW" value="${s.runSrc === 'set'
          ? s.runW
          : ''}" placeholder="${s.runW} (${SRC[s.runSrc]})"></div>
        <div><label class="l">Finished after this long below (min) <span class="muted">· ${SRC[s.finishSrc]}</span></label><input class="form-control" type="number" min="0" max="240" step="0.5" data-f="finishMin" value="${s.finishSrc === 'set'
    ? s.finishMin
    : ''}" placeholder="${s.finishMin} (${SRC[s.finishSrc]})"></div>`
        : '',
      !s.metered && s.circuit
        ? `<div><label class="l">Circuit</label><div>${esc(s.circuit === 'multi'
          ? 'More than one circuit'
          : (V.em.channels || []).find(c => c.key === s.circuit)?.label || s.circuit)} <button class="btn btn-link btn-sm" data-forgetcircuit="${s.id}">Forget</button></div>
        <div class="help">The clamp or phase its switches happen on. Forget it if that's wrong: it's learned again.</div></div>`
        : '',
      s.estimated
        ? `<div><label class="l">Watts (empty = learned, about ${W(s.estNow)})</label><input class="form-control" type="number" min="0.1" step="0.1" data-f="estW" value="${s.estW ?? ''}"></div>`
        : '',
    ]
      .filter(Boolean)
      .join('')
    const KIND = {
      washer: 'a washing machine',
      dishwasher: 'a dishwasher',
      dryer: 'a dryer',
      coffee: 'a coffee machine',
      oven: 'an oven',
      microwave: 'a microwave',
      cooktop: 'a cooktop',
      fridge: 'a fridge or freezer',
      robot: 'a robot vacuum',
      spa: 'a spa',
      screen: 'a TV, computer or console',
      cylinder: 'a hot water cylinder',
      heatpump: 'a heat pump or air conditioner',
      ev: 'an EV charger',
      printer: 'a 3D printer',
      bread: 'a bread maker',
    }
    const SAYS = {
      washer: s.spinKnown
        ? ''
        : ' Spinning shows as "Washing" until it has finished a run or two.',
      fridge: ' Cooling, defrosting or resting; it knows defrosting after a few runs.',
      robot: ' Its dock charging or drying, emptying the bin, or heating water.',
      spa: ' Heating, filtering or resting.',
      screen: ' On or on standby.',
      cylinder: ' Heating, or up to temperature once it stops by itself. On a timer or ripple control it can also stop because its power was cut.',
      heatpump: ' Working hard or ticking over, once it knows a few runs. Its watts can\'t say if it\'s heating or cooling.',
      oven: ' Preheating, then at temperature.',
      microwave: ' Cooking, or cooking on low.',
      cooktop: ' Cooking or simmering.',
      ev: ' Charging, then topping up as it slows down near full.',
      printer: ' Warming up, then printing.',
      bread: ' Kneading, rising, then baking.',
    }
    const doing = !s.metered && s.kind
      ? `<div data-doing>${more(`The whole-house meter sees when it switches, not each stage. On its own Shelly or Matter plug, or a spare clamp of a Shelly on its circuit, it shows more.${SAYS[s.kind] || ''}`)}</div>`
      : !s.metered || s.estimated || (s.noCycles && !s.kind)
          ? ''
          : `<div data-doing>${more(s.kind
            ? `Its name or icon says it's ${KIND[s.kind]}, so it shows what it's doing.${SAYS[s.kind] || ''}`
            : 'To see more than "Running" (heating, spinning, defrosting…), say in its name what it is: a washing machine, dishwasher, dryer, coffee machine, oven, cooktop, microwave, bread maker, fridge, hot water cylinder, heat pump, EV charger, spa, TV, 3D printer or robot vacuum.')}</div>`
    const cycles
      = s.metered && !s.estimated && !s.noCycles
        ? `<div style="margin-top:.6rem"><label class="l">Cycles learned</label>
      ${
  s.cycles.length
    ? `<div class="scroll"><table><tbody>${s.cycles
      .map(
        c => `<tr><td>${esc(c.name)}</td><td class="num">about ${dur(c.dur)}</td><td class="num">${kWh(c.kwh)}</td><td class="muted">${plural(c.n, 'run')}</td>
        <td class="actions"><button class="btn btn-link btn-sm" data-cyname="${esc(c.id)}" data-sig="${s.id}" data-cur="${esc(c.name)}">Rename</button><button class="btn btn-link btn-sm" data-cyforget="${esc(c.id)}" data-sig="${s.id}" title="Forget this cycle">✕</button></td></tr>`,
      )
      .join('')}</tbody></table></div>`
    : '<div class="help">None yet: each full run teaches it.</div>'
  }
      ${more(`${s.cycles.length ? 'Name them after the programmes they are (Eco, Quick…). ' : ''}Each full run is matched by its power pattern and length; runs that look alike are one cycle. While it runs, the time left comes from the cycle it follows, here and on the Faucet running tile in Apple Home. It's shown once that cycle has run twice and this run clearly follows it, so a cycle it hasn't seen shows none.`)}</div>`
        : ''
    const openRecog = recogOpen() || !!s.relink || !!s.varHint
    return `<div class="edit" data-form="${s.id}">${relink}<p class="help" style="margin:0 0 .3rem">${how}${s.sure
      ? ` <b>${SURE[s.sure.level]}:</b> ${esc(s.sure.why)}`
      : ''}${s.runs
      ? ` ${plural(s.runs, 'run')} so far, ${kWh(s.kwh)} in all.`
      : ''}${s.standbyW != null
      ? ` Uses about ${W(s.standbyW)} while idle.`
      : ''}</p>
      <div class="grp-h">Basics</div><div class="row2">
      <div><label class="l">Name</label><input class="form-control" data-f="name" id="nm-${esc(s.id)}" value="${esc(s.name)}" maxlength="60"></div>
      <div><label class="l">Icon</label>${iconSelect(`ic-${s.id}`, s.icon, `nm-${s.id}`, s.icon
    ? ''
    : s.pic || '')}</div>
      <div><label class="l">Room</label>${roomPicker(`ed-${s.id}`, s.room)}</div></div>${doing}
      <div class="grp-h">Apple Home</div><div class="row2">
      <div><label class="l">Matter outlet</label><select class="form-control" data-f="exposed"><option value="1"${s.exposed ? ' selected' : ''}>Yes, with watts and energy</option><option value="0"${s.exposed ? '' : ' selected'}>No</option></select></div>
      <div><label class="l">Outlet shows On</label><select class="form-control" data-f="steady"><option value="off"${steady === 'off'
    ? ' selected'
    : ''}>While it's running</option><option value="idle"${steady === 'idle'
    ? ' selected'
    : ''}>Through short pauses</option><option value="always"${steady === 'always'
    ? ' selected'
    : ''}>Always (fridge, freezer)</option></select></div>
      <div><label class="l">Pauses up to (minutes)</label><input class="form-control" type="number" min="1" max="180" data-f="idle" value="${s.steadyIdleMin}"></div>
      <div><label class="l">Running tile (HomeKit)</label><select class="form-control" data-f="status">${Object.entries(
    TILE,
  )
    .map(([k, l]) => `<option value="${k}"${k === s.statusType
      ? ' selected'
      : ''}>${l}</option>`)
    .join('')}</select>
        <div class="help">Shows when it runs; tapping it does nothing.</div><div data-tilehint="${s.id}">${tileNote(s, s.tileHint)}</div>${more('Humidifier tiles also show a humidity, and heater and air conditioner tiles a temperature: from a sensor this plugin reads (a Matter hub\'s, say), otherwise 50% or 20°C.')}</div>
      <div><label class="l">Copies of the running tile</label><input class="form-control" type="number" min="1" max="10" data-f="count" value="${s.statusCount}"><div class="help">One for each room you want it in.</div></div>
      <div class="alertrow"><label class="l">Alert</label>${check('alertDone', s.alertDone, 'When it finishes')}${check('alertLong', s.alertLong, 'When it runs far longer than usual')}${s.rest
    ? check('alertQuiet', s.alertQuiet, 'When it hasn\'t run for hours')
    : ''}<label style="font-weight:400;display:flex;gap:.4rem;align-items:center">When it's on for more than <input class="form-control form-control-sm" type="number" min="0" max="1440" step="5" placeholder="off" data-f="leftMin" value="${s.leftMin || ''}" style="width:5rem"> minutes</label>
        ${more(`A sensor tile, "${esc(s.name)} running long", turns on when a run reaches twice its usual length (and 30 minutes over), so the Home app can notify you: a fridge left open, a heater that won't stop. Needs HomeKit on for this plugin's bridge.`)}</div></div>
      <details class="recog" style="margin-top:.6rem"${openRecog ? ' open' : ''}><summary class="grp-h" style="cursor:pointer;display:block">How it's recognised ${openRecog ? '' : '<span style="text-transform:none;letter-spacing:0;font-weight:400">· more</span>'}</summary>
        ${learned
    ? `<p class="help" style="margin:0 0 .4rem">${learned}</p>`
    : ''}<div class="row2">${recog}</div>${cycles}</details>
    <div class="gap" style="margin-top:.8rem"><button class="btn btn-primary btn-sm" data-save="${s.id}">Save</button><button class="btn btn-secondary btn-sm" data-cancel>Cancel</button>
      ${s.devId
    ? `<button class="btn btn-outline-secondary btn-sm" data-untrack="${s.id}">Stop tracking its device</button>`
    : ''}
      ${s.exposed && V.tiles.matterOn
    ? `<button class="btn btn-outline-secondary btn-sm" data-mrefresh="${s.id}" data-mname="${esc(s.name)}" title="If Apple Home doesn't show its watts">Refresh in Apple Home</button>`
    : ''}
      ${s.metered && !s.estimated && (s.learnCycles || s.runSrc === 'learned' || s.finishSrc === 'learned')
    ? `<button class="btn btn-outline-secondary btn-sm" data-forgetlearn="${s.id}">Forget what was learned</button>`
    : ''}
      <button class="btn btn-outline-danger btn-sm" data-forget="${s.id}" style="margin-left:auto">Forget</button></div></div>`
  }

  // ----- Settings → Shellys and Matter devices: the hardware, one row each, with what it reads -----
  const MSTAT = {
    connected: ['ok', 'Connected'],
    connecting: ['wait', 'Connecting…'],
    reconnecting: ['wait', 'Reconnecting…'],
    pairing: ['wait', 'Pairing… (up to 3 minutes)'],
    offline: ['', 'Offline'],
    failed: ['', 'Failed'],
  }
  const readsOf = parts =>
    parts.length
      ? parts
          .map((d) => {
            const t = V.sigs.find(x => x.id === d.tracked)
            return `${esc(d.name)}${t
              ? ` <span class="muted">→ ${esc(t.name)}</span>`
              : d.hidden ? ' <span class="muted">(hidden)</span>' : ' <span class="muted">(not set up)</span>'}`
          })
          .join(' · ')
      : '<span class="muted">nothing to read yet</span>'
  function renderDev() {
    const sys = V.matterSystem
    put('#matterSys', sys.ok
      ? ''
      : `<div class="note">Matter devices can't be read: ${esc(sys.error)}</div>`)
    const groups = []
    for (const s of V.shelly) {
      const parts = V.devices.filter(d => d.protocol === 'shelly' && d.host === s.host && !d.sensor)
      groups.push({
        head: `${esc(s.name || s.model || s.host)} <span class="muted">· Shelly${s.kind
          ? `, ${{ homekit: 'HomeKit firmware', rpc: 'Gen2+', gen1: 'Gen1' }[s.kind] || s.kind}`
          : ''} · ${esc(s.host)}</span>`,
        status: `<span class="dot ${s.ok
          ? 'ok'
          : s.ok == null
            ? 'wait'
            : ''}"></span>${s.ok && s.live
          ? '<span title="Changes arrive the moment they happen">Connected, live</span>'
          : esc(s.ok ? 'Connected' : s.msg)}${!s.ok && s.seen
          ? ` <span class="muted">(last seen ${ago(s.seen)})</span>`
          : ''}`,
        actions: `<button class="btn btn-link btn-sm" data-shrm="${esc(s.host)}" title="Remove this address">✕</button>`,
        parts,
        sort: (s.name || s.host).toLowerCase(),
        kind: 'shelly',
        problem: s.ok === false,
        text: `${s.name} ${s.model} ${s.host} ${parts.map(d => d.name).join(' ')}`,
      })
    }
    for (const m of V.matter) {
      const [c, l] = MSTAT[m.status] || ['', m.status]
      const all = V.devices.filter(d => d.source === m.id)
      const parts = all.filter(d => !d.sensor)
      const sens = all.length - parts.length
      groups.push({
        head: `${esc(m.name)} <span class="muted">· Matter${m.product
          ? `, ${esc(m.product)}`
          : ''}${sens
          ? ` · ${plural(sens, 'sensor')} (not used)`
          : ''}</span>`,
        status: `<span class="dot ${c}"></span>${esc(l)}${m.error
          ? `<div class="err">${esc(m.error)}</div>`
          : ''}`,
        actions: `${['failed', 'offline'].includes(m.status)
          ? `<button class="btn btn-link btn-sm" data-mretry="${m.id}">Try again</button>`
          : ''}<button class="btn btn-link btn-sm" data-mremove="${m.id}" title="Remove">✕</button>`,
        parts,
        sort: m.name.toLowerCase(),
        kind: 'matter',
        problem: ['failed', 'offline'].includes(m.status),
        text: `${m.name} ${m.product} ${parts.map(d => d.name).join(' ')}`,
      })
    }
    const total = groups.length
    const na = groups.filter(g => g.problem).length
    put('#hwNote', `· ${plural(total, 'device')}${na
      ? `, ${na} not connected`
      : ''}`)
    // in Appliances too, so a problem is seen where the appliances are, with a way to the list
    put(
      '#devProblems',
      na
        ? `<span class="err">${plural(na, 'device')} not connected</span> <span class="linky" data-devproblems>Show</span>`
        : '',
    )
    if (!addDev.auto && !total) {
      addDev.auto = true
      addDev(true)
    } // nothing added yet: the forms are open to start with
    put(
      '#sum-set',
      na
        ? `${plural(na, 'device')} not connected`
        : !V.settings.em.host
            ? 'meter not set up'
            : meterDown()
              ? 'meter not connected'
              : '',
    )
    $('#sum-set').classList.toggle('bad', !!$('#sum-set').textContent)
    $('#devFilters').style.display = total > 3 || F.dq || F.dshow
      ? ''
      : 'none'
    if (!total) {
      put('#dcount', '')
      return put('#dev', '<p class="muted">None yet.</p>')
    }
    const show = F.dshow || ''
    const shown = groups
      .filter(
        g =>
          !(show === 'problem' && !g.problem)
          && !(show === 'shelly' && g.kind !== 'shelly')
          && !(show === 'matter' && g.kind !== 'matter')
          && (!F.dq || hasAll(g.text, F.dq)),
      )
      .sort((a, b) => b.problem - a.problem || a.sort.localeCompare(b.sort))
    put('#dcount', shown.length !== total
      ? `${shown.length} of ${total}`
      : plural(total, 'device'))
    if (!shown.length) {
      return put('#dev', '<p class="muted">No device matches. <span class="linky" data-clearf="d">Show all</span></p>')
    }
    put(
      '#dev',
      `<div class="scroll"><table><thead><tr><th>Device</th><th>Status</th><th></th></tr></thead><tbody>
      ${shown.map(g => `<tr><td>${g.head}<div style="font-size:var(--f1);margin-top:.15rem">${readsOf(g.parts)}</div></td><td>${g.status}</td><td class="actions">${g.actions}</td></tr>`).join('')}</tbody></table></div>`,
    )
  }

  // ----- Settings: meter, devices, plan (with its Apple Home tiles), web page, Data -----
  function renderSettings() {
    renderMeter() // these two also open Settings for a new install, and report problems on closed headings
    renderDev()
    if (!$('#sec-set').open) {
      return
    }
    renderMtr()
    renderWeather()
    renderSolarSettings()
    renderCleanSettings()
    renderNotify()
    renderBills()
    renderPlan()
    renderTrial()
    renderSunPlan()
    renderWeb()
    renderHealth()
    renderData()
    renderSummaries()
  }
  // what each closed card says about itself
  function renderSummaries() {
    const S = V.settings
    const T = S.tariff
    const hasRate = T.rate > 0 || T.periods?.some(p => p.rate > 0)
    const note = (id, text) => {
      const el = $(`#${id}`)
      el.textContent = `· ${text}`
    }
    note('meterNote', !S.em.host
      ? 'not set up'
      : V.em.ok
        ? 'connected'
        : meterDown()
          ? 'not connected'
          : 'connecting')
    note('notifyNote', `${V.sigs.reduce((n, s) => n + !!s.alertDone + !!s.alertLong + !!s.leftMin + !!s.alertQuiet, 0) || 'none'} on`)
    note('planNote', `${!hasRate
      ? 'not set'
      : T.mode === 'tou'
        ? 'day and night rates'
        : 'flat rate'}${S.provider?.name
      ? ` · ${S.provider.name}`
      : ''}`)
    note('trialNote', S.trial
      ? S.trial.name || 'one plan'
      : 'none yet')
    note('billNote', S.bills?.length
      ? plural(S.bills.length, 'bill')
      : 'none yet')
    note('webNote', S.web?.on === false
      ? 'off'
      : 'on')
    note('dataNote', V.backups?.length
      ? plural(V.backups.length, 'backup')
      : 'no backups yet')
  }
  // Edit rooms (Your appliances): move up and down, rename, remove, add
  function renderMeter() {
    const em = V.settings.em
    const chs = V.em.channels || []
    if (!$('#card-meter')._init) {
      $('#emHost').value = em.host
      $('#threshold').value = V.settings.threshold
      $('#card-meter')._init = true
      if (!em.host) {
        $('#sec-set').open = true
        if (isFolded('meter')) {
          toggleFold('meter')
        }
      }
    }
    const opts = [
      ['auto', 'First meter found'],
      ...chs.map(c => [c.key, `${c.label} (now ${W(c.p)})`]),
      ['sum', 'All clamps added together'],
    ]
    if (!opts.some(o => o[0] === em.channel)) {
      opts.push([em.channel, em.channel])
    }
    put(
      '#emChannel',
      opts
        .map(([k, l]) => `<option value="${esc(k)}"${k === em.channel
          ? ' selected'
          : ''}>${esc(l)}</option>`)
        .join(''),
    )
  }
  // the whole-home meter's card: the inputs are filled once (so typing isn't lost on refresh); the status is live
  let wxFound = []
  const wxOptions = () => put('#wxPlace', wxFound.length
    ? wxFound.map((p, i) => `<option value="${i}">${esc(p.place)}</option>`).join('')
    : '<option value="">Find your town first</option>', true) // the card has typing in it, not saved yet
  // ---------- solar ----------
  // an amount that can be in your favour
  const signed = v => (v < -0.005
    ? `${money(-v)} credit`
    : money(Math.max(0, v)))
  function solarLines() {
    const S = V.solar
    if (!S) {
      return ''
    }
    const h = n => `${String(n % 24).padStart(2, '0')}:00`
    const F = S.forecast
    return [
      S.spare && `Best time to run things: <b>${h(S.spare.from)}–${h(S.spare.to)}</b>, on spare solar.`,
      F?.weather && (F.kwh == null
        ? `<span class="muted">Learning your panels for tomorrow's solar: ${F.have} of ${F.need} days.</span>`
        : `Tomorrow: about <b>${kWh(F.kwh)}</b> of solar, ${F.sky}.`),
    ].filter(Boolean).map(x => `<div data-solarline>${x}</div>`).join('')
  }
  // ---------- clean power ----------
  const co2 = g => (g < 1000
    ? `${Math.round(g)} g`
    : `${(g / 1000).toFixed(g < 1e4
      ? 1
      : 0)} kg`)
  const EMAPS = '<a href="https://www.electricitymaps.com/" target="_blank" rel="noopener">Electricity Maps</a>'
  function renderClean() {
    const C = V.clean
    if (!C) {
      return put('#clean', '')
    }
    const pad = h => `${String(h % 24).padStart(2, '0')}:00`
    const kpi = (k, t, k2 = '') => `<div><div class="k">${k}</div><div class="t">${t}</div>${k2
      ? `<div class="k2">${k2}</div>`
      : ''}</div>`
    const D = C.today
    const flat = D && !D.best
    const err = V.grid?.error
      ? `<div class="note warn">Electricity Maps gave no figure: ${esc(V.grid.error)}.</div>`
      : ''
    const top = D
      ? Math.max(1, ...D.g)
      : 1
    const chart = D
      ? `<div class="cbars" role="img" aria-label="Grid carbon for each hour today${D.best
        ? `; cleaner from ${pad(D.best.from)} to ${pad(D.best.to)}`
        : ''}">${D.g.map((g, h) => `<i class="${[
        D.hours?.[h]
          ? 'low'
          : '',
        D.seen[h]
          ? ''
          : 'est',
        h === C.hour
          ? 'now'
          : '',
      ].filter(Boolean).join(' ')}" style="height:${Math.max(3, Math.round((g / top) * 100))}%" title="${pad(h)}: ${Math.round(g)} g${D.seen[h]
        ? ''
        : ' (estimate)'}${D.hours?.[h]
        ? ', cleaner'
        : ''}"></i>`).join('')}</div>
      <div class="eaxis"><span>00:00</span><span>12:00</span><span>23:00</span></div>
      <div class="ckey">${flat
    ? ''
    : '<span><i class="low"></i>Cleaner hours</span>'}<span><i></i>Other hours</span><span><i class="est"></i>Faded: estimated</span><span><i class="nowkey"></i>Now</span></div>`
      : ''
    const say = !D
      ? `Learning your grid's usual day: ${C.have} of ${C.need} days so far. The cleaner hours show here after that.`
      : flat
        ? 'Your grid is about as clean all day today, so there\'s no better time to wait for.'
        : C.is
          ? 'Good time to run the washing machine or charge a car: the grid is in one of its cleaner hours.'
          : D.best.from > C.hour
            ? `Better to wait if you can: the grid should be cleaner from ${pad(D.best.from)}.`
            : C.tomorrow?.best
              ? `Today's cleanest hours have passed. Tomorrow's should be ${pad(C.tomorrow.best.from)} to ${pad(C.tomorrow.best.to)}.`
              : 'Today\'s cleanest hours have passed.'
    put('#clean', `<h6 class="sub2">Cleaner hours today</h6>${err}<div class="kpis">
      ${D?.best
    ? kpi(`${pad(D.best.from)} to ${pad(D.best.to)}`, 'cleanest hours today')
    : ''}
      ${kpi(C.g == null
    ? '–'
    : `${C.g} g`, 'CO₂ per kWh now', C.fossil == null
    ? ''
    : `${C.fossil}% from fossil fuel`)}
      ${C.left
    ? kpi(dur(C.left * 60), 'of cleaner power left')
    : ''}
      ${C.used == null
    ? ''
    : kpi(co2(C.used), 'CO₂ from your grid power today')}
      ${C.sun
    ? kpi(co2(C.sun.month), 'CO₂ your solar kept off in 30 days', `${co2(C.sun.today)} today`)
    : ''}</div>
      ${D
    ? `<div class="muted" style="font-size:var(--f1)">Grid carbon, g CO₂ per kWh, each hour</div>${chart}`
    : ''}
      <div class="note">${say}</div>
      ${moreBy(`For ${esc(V.settings.clean.name || V.settings.clean.zone)}. The faded hours are this plugin's own estimate, from the last two weeks here.`, `Data from ${EMAPS}`)}`)
  }
  let zoneFound = []
  const zoneOptions = () => put('#czZone', zoneFound.length
    ? zoneFound.map((z, i) => `<option value="${i}">${esc(z.name)} (${esc(z.zone)})</option>`).join('')
    : '<option value="">Find your region first</option>', true)
  function renderCleanSettings() {
    const c = V.settings.clean
    if (!$('#card-clean')._init) {
      zoneFound = c.zone
        ? [
            { zone: c.zone, name: c.name || c.zone },
          ]
        : []
      zoneOptions()
      $('#czTile').checked = c.tile
      $('#card-clean')._init = true
    }
    $('#czKey').placeholder = c.hasKey ? 'Saved' : 'Paste your key'
    $('#czForget').style.display = c.hasKey ? '' : 'none'
    const ready = c.zone && c.hasKey
    put('#czNote', !ready
      ? '· not set up'
      : V.grid?.error
        ? '· needs a look'
        : `· ${esc(c.name || c.zone)}`, true)
    put('#czStatus', !ready
      ? ''
      : `<span class="muted">${V.grid?.error
        ? `No figure: ${esc(V.grid.error)}.`
        : V.clean?.g != null
          ? `Working: ${V.clean.g} g CO₂ per kWh now.`
          : 'Asking for the first figure…'}</span>`, true)
  }
  function renderSolarSettings() {
    const s = V.settings.solar
    const main = V.settings.em.channel
    const chs = (V.em.channels || []).filter(c => /^(?:em1|emeter):\d$/.test(c.key) && c.key !== main)
    if (!$('#card-solar')._init && (V.em.channels || []).length) {
      $('#solRate').value = s.rate || ''
      $('#solFlip').checked = s.flip
      $('#card-solar')._init = true
    }
    const chosen = $('#card-solar').classList.contains('dirty')
      ? $('#solGen').value
      : s.gen
    const opts = [
      ['', 'None: the main clamp only'],
      ...chs.map(c => [c.key, `${c.label} (now ${W(c.p)})`]),
    ]
    if (chosen && !opts.some(o => o[0] === chosen)) {
      opts.push([chosen, chosen])
    }
    put('#solGen', opts.map(([k, l]) => `<option value="${esc(k)}"${k === chosen
      ? ' selected'
      : ''}>${esc(l)}</option>`).join(''), true)
  }
  function renderWeather() {
    const w = V.settings.weather || { on: false, place: '' }
    if (!$('#card-weather')._init) {
      wxFound = w.place
        ? [
            { place: w.place, lat: w.lat, lon: w.lon },
          ]
        : []
      wxOptions()
      $('#wxOn').checked = w.on === true
      $('#card-weather')._init = true
    }
    put('#wxNote', w.on
      ? `· ${esc(w.place)}`
      : '· off')
  }
  // ---------- notifications: a tile per appliance that Apple Home can notify on ----------
  function restText(r) {
    if (r.state === 'learning') {
      return `Learning how long it rests: ${r.days} of 7 days.`
    }
    if (r.state === 'unknown') {
      return 'Its plug can\'t be read, so this can\'t tell.'
    }
    const span = s => (s >= 5400
      ? `${Math.round(s / 3600)} h`
      : `${Math.max(1, Math.round(s / 60))} min`)
    return r.state === 'quiet'
      ? `<b class="err">Hasn't run for ${span(r.quiet)}</b>`
      : `Says so after ${span(r.limit)} without running.`
  }
  function renderNotify() {
    const tick = (s, k, what) => `<input type="checkbox" data-notify="${esc(s.id)}" data-kind="${k}" aria-label="${what}: ${esc(s.name)}"${s[k] ? ' checked' : ''}>`
    const rests = V.sigs.some(s => s.rest)
    put('#notify', V.sigs.length
      ? `<div class="scroll"><table><thead><tr><th>Appliance</th><th>Finished</th><th>Running too long</th><th>Left on past<span class="onphone"> (min)</span></th>${rests ? '<th>Not running</th>' : ''}</tr></thead><tbody>${V.sigs.map(s => `<tr><td>${esc(withRoom(s.name, s.room))}${s.leftOn
        ? ` <b class="err">on for ${s.leftOn.min} min</b>`
        : ''}</td><td><label class="tap">${tick(s, 'alertDone', 'Finished')}</label></td><td><label class="tap">${tick(s, 'alertLong', 'Running too long')}</label></td>
        <td style="white-space:nowrap"><input class="form-control form-control-sm pnum" type="number" min="0" max="1440" step="5" placeholder="off" data-notify="${esc(s.id)}" data-kind="leftMin" aria-label="Left on past this many minutes: ${esc(s.name)}" value="${s.leftMin || ''}" style="display:inline-block"> <span class="muted offphone">min</span></td>${rests
    ? `<td>${s.rest
      ? `<label class="tap">${tick(s, 'alertQuiet', 'Not running')}</label><div class="help" style="margin:0">${restText(s.rest)}</div>`
      : ''}</td>`
    : ''}</tr>`).join('')}</tbody></table></div>
      <div class="help">"Left on past" is a reminder, not a safety device, and most reliable for an appliance on its own plug.${rests
    ? ' "Not running" watches a fridge or freezer on its own plug. It doesn\'t measure the temperature.'
    : ''}</div>${V.tiles.hapOn ? '' : '<div class="note">These tiles need HomeKit turned on for this plugin\'s bridge, as well as Matter.</div>'}`
      : '<p class="muted">Nothing to choose yet: appliances show here once they\'re named or tracked.</p>')
    put('#notifyHouse', `<div class="pr"><label class="l" for="overKw">Too much on at once</label><div class="pc"><input class="form-control pnum" id="overKw" type="number" min="0" max="100" step="0.5" placeholder="off" value="${V.settings.overKw || ''}"><span class="muted">kW for the whole house</span>${V.now?.over
      ? ' <b class="err">above it now</b>'
      : ''}</div></div>${more(`A "Too Much On" tile turns on when the house has stayed above this for 30 seconds, so a kettle starting doesn't set it off, and turns off once it's been well under it for as long.${V.solar && !V.solar.clamp
      ? ' Without a clamp on your inverter it only sees what you buy, not the solar you use on top.'
      : ''} It's an early warning only. It can't switch anything off or stand in for a breaker.`)}`)
  }
  // ---------- bill check ----------
  let useFile = null // a usage file being looked at: { id, r: what was read }
  let useDays = {} // kWh for each whole day in the last file, to fill in a bill's kWh
  async function readUseFile(columns, save = false) {
    const r = await HB.request('/upload/usage', { id: useFile.id, columns, save })
    if (!r.ok) {
      throw new Error(r.error)
    }
    return r.result
  }
  function choice() {
    const at = id => ($(id)
      ? +$(id).value
      : -1)
    return useFile?.r.columns && $('#ucDate')
      ? {
          date: at('#ucDate'),
          time: at('#ucTime'),
          kwh: at('#ucKwh'),
          sent: at('#ucSent'),
          order: $('#ucOrder').value,
        }
      : undefined
  }
  const dayLong = k => localDay(k, { day: 'numeric', month: 'short', year: 'numeric' })
  function renderUsePreview() {
    if (!useFile) {
      return put('#usePreview', '', true)
    }
    const r = useFile.r
    const C = r.columns
    const n = Object.keys(r.days || {}).length
    const list = (id, label, at, none) => `<div><label class="l" for="${id}">${label}</label><select class="form-control form-control-sm" id="${id}">${none
      ? `<option value="-1"${at < 0
        ? ' selected'
        : ''}>${none}</option>`
      : ''}${C.head.map((h, i) => `<option value="${i}"${i === at
      ? ' selected'
      : ''}>${esc(h || `Column ${i + 1}`)}</option>`).join('')}</select></div>`
    put('#usePreview', `<div class="note" style="margin-top:.6rem">${r.error
      ? `<b class="err">${esc(r.error)}</b>`
      : n
        ? `<b>${esc(dayLong(r.from))} – ${esc(dayLong(r.to))}</b>: ${plural(n, 'whole day')}, ${kWh(r.kwh)}${r.sent
          ? `, ${kWh(r.sent)} sent back`
          : ''}, ${r.hourly ? 'by the hour or finer' : 'by the day'}.`
        : `<b>${plural(r.spans.length, 'total')} of more than a day each</b>, so there's nothing to compare day by day. Look for a daily or half-hourly download.`}
      ${C
    ? `<div class="scroll" style="margin:.5rem 0"><table style="font-size:var(--f1)"><thead><tr>${C.head.slice(0, 12).map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${C.sample.map(x => `<tr>${x.slice(0, 12).map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        ${C.sure || r.error
    ? ''
    : '<p class="err" style="margin:.3rem 0">Day or month first? This file can be read both ways: check the dates above.</p>'}
        <div class="row2" style="grid-template-columns:repeat(auto-fit,minmax(9rem,1fr))">${list('ucDate', 'Date', C.pick.date)}${C.wide
    ? ''
    : `${list('ucTime', 'Time', C.pick.time, 'In the date, or none')}${list('ucKwh', 'kWh used', C.pick.kwh)}${list('ucSent', 'Sent back', C.pick.sent, 'None')}`}
        <div><label class="l" for="ucOrder">Dates like 3/4</label><select class="form-control form-control-sm" id="ucOrder"><option value="dmy"${C.pick.order === 'mdy'
    ? ''
    : ' selected'}>3 April</option><option value="mdy"${C.pick.order === 'mdy'
    ? ' selected'
    : ''}>March 4</option></select></div></div>`
    : ''}
      <div class="gap" style="margin-top:.6rem">${n
    ? '<button class="btn btn-primary btn-sm" id="useSave">Compare with the plugin</button>'
    : ''}<button class="btn btn-link btn-sm" id="useCancel">Cancel</button></div></div>`, true)
  }
  async function renderUse() {
    let c
    try {
      c = await call('usage', {}, true)
    } catch {
      return
    }
    if (!c) {
      return put('#useResult', '', true)
    }
    const clock = h => `${String(h).padStart(2, '0')}:00`
    const far = [...c.days].sort((a, b) => Math.abs(b.ours - b.theirs) - Math.abs(a.ours - a.theirs)).filter(d => Math.abs(d.ours - d.theirs) >= 0.5).slice(0, 3)
    const top = Math.max(0.001, ...c.days.map(d => Math.max(d.ours, d.theirs)))
    const shown = c.days.slice(-31)
    put('#useResult', `<div class="bill"><button class="btn btn-link btn-sm" id="useClear" style="float:right;padding:0" title="Remove these figures">✕</button>${c.days.length
      ? `<div><b>${esc(dayLong(c.days[0].key))} – ${esc(dayLong(c.days.at(-1).key))}</b> · ${plural(c.days.length, 'day')} compared</div>
        <div>Power company ${kWh(c.theirs)} <span class="muted">· plugin ${kWh(c.ours)}</span></div>
        <div>${c.pct == null
    ? ''
    : Math.abs(c.pct) < 0.5
      ? '<b>The same.</b>'
      : `<b>Plugin ${Math.abs(c.pct).toFixed(1)}% ${c.pct > 0
        ? 'more'
        : 'less'}.</b>`}${c.worst
    ? ` Most of the gap is between ${clock(c.worst.from)} and ${clock(c.worst.to)}, when the plugin sees about ${kWh(Math.abs(c.worst.kwh))} a day ${c.worst.kwh > 0
      ? 'less'
      : 'more'}.`
    : ''}</div>
        <div class="usebars" role="img" aria-label="Each day: power company and plugin">${shown.map(d => `<span title="${esc(`${localDay(d.key, { weekday: 'short', day: 'numeric', month: 'short' })}: power company ${kWh(d.theirs)}, plugin ${kWh(d.ours)}`)}"><i style="height:${Math.max(2, Math.round((d.theirs / top) * 100))}%"></i><i class="us" style="height:${Math.max(2, Math.round((d.ours / top) * 100))}%"></i></span>`).join('')}</div>
        <div class="eaxis"><span>${esc(localDay(shown[0].key, { day: 'numeric', month: 'short' }))}</span><span>${esc(localDay(shown.at(-1).key, { day: 'numeric', month: 'short' }))}</span></div>
        <div class="ckey"><span><i class="usethem"></i>Power company</span><span><i class="useus"></i>Plugin</span></div>
        ${far.length
    ? `<div class="help">Furthest apart: ${far.map(d => `${esc(localDay(d.key, { day: 'numeric', month: 'short' }))} (${kWh(d.theirs)} against ${kWh(d.ours)})`).join(', ')}.</div>`
    : ''}`
      : '<div class="muted">None of the days in the file can be compared.</div>'}${c.left
      ? `<div class="help">${plural(c.left, 'day')} left out: more than half an hour of readings is missing.</div>`
      : ''}</div>`, true)
  }
  // a bill's kWh from the usage file, once both its days are chosen and the file has every day between them
  function fillBillKwh() {
    const [a, b] = [$('#billFrom').value, $('#billTo').value]
    if (!a || !b || a > b || $('#billKwh').value) {
      return
    }
    let sum = 0
    for (let k = a, i = 0; k <= b && i < 400; i++) {
      if (useDays[k] == null) {
        return
      }
      sum += useDays[k]
      const [y, m, d] = k.split('-').map(Number)
      const n = new Date(y, m - 1, d + 1, 12)
      k = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`
    }
    $('#billKwh').value = Math.round(sum * 10) / 10
  }
  async function renderBills(force = false) {
    const n = (V.settings.bills || []).length
    const key = JSON.stringify([
      V.settings.bills,
      V.settings.tariff,
      V.haveDays,
      V.settings.features.solar,
    ])
    if (!$('#sec-set').open || (!force && renderBills.key === key)) {
      return
    }
    renderBills.key = key
    renderUse()
    let list = []
    try {
      list = n
        ? await call('bills', {}, true)
        : []
    } catch {
      renderBills.key = null
      return
    }
    const day = k => localDay(k, { day: 'numeric', month: 'short', year: '2-digit' })
    const off = p => (Math.abs(p) < 0.5
      ? 'the same'
      : `${Math.abs(p).toFixed(0)}% ${p > 0
        ? 'more'
        : 'less'}`)
    const verdict = b => (b.have < b.days
      ? `<span class="muted">Not compared: readings for only ${b.have} of its ${b.days} days.</span>`
      : `${b.costPct == null
        ? 'Add your electricity plan to compare the cost.'
        : `Cost: plugin ${off(b.costPct)}.`}${b.kwhPct == null
        ? ''
        : ` kWh: plugin ${off(b.kwhPct)}.`}${b.missHours
        ? ` <span class="muted">About ${b.missHours} h of readings are missing.</span>`
        : ''}`)
    put('#bills', list.map(b => `<div class="bill"><div><b>${esc(day(b.from))} – ${esc(day(b.to))}</b><button class="btn btn-link btn-sm" data-delbill="${b.from}|${b.to}" style="float:right;padding:0" title="Remove this bill">✕</button></div>
      <div>Bill ${money(b.cost)}${b.kwh
    ? ` · ${kWh(b.kwh)}`
    : ''} ${b.have
    ? `<span class="muted">· plugin ${b.ours.cost == null
      ? ''
      : `${money(b.ours.cost)} · `}${kWh(b.ours.kwh)}</span>`
    : ''}</div>
      <div>${verdict(b)}</div></div>`).join(''), true)
  }
  function renderMtr() {
    const m = V.settings.homeMeter || { on: true, name: 'Home Meter' }
    const st = V.meter || {}
    if (!$('#card-mtr')._init) {
      $('#mtrOn').checked = m.on !== false
      $('#mtrName').value = m.name || 'Home Meter'
      $('#card-mtr')._init = true
    }
    const A = appleState()
    const [dot, note, line] = !st.available
      ? ['', 'not available', 'Not available yet']
      : !st.on
          ? ['off', 'off', 'Off: not shown in Apple Home.']
          : !st.published
              ? ['wait', 'starting', 'Starting: waiting for the first reading from the Shelly.']
              : A.ok
                ? ['ok', 'connected', `Connected to Apple Home as "${esc(st.name)}"${st.watts != null
                    ? `, ${W(st.watts)} now`
                    : ''}.`]
                : A.say === 'can\'t tell'
                  ? ['wait', 'on', `Published as "${esc(st.name)}", but it can't tell if Apple Home has added it.`]
                  : ['', 'not in Apple Home', 'Ready, but Apple Home hasn\'t added this plugin\'s Matter bridge yet.']
    put('#mtrNote', `<span class="dot ${dot}"></span>${note}`)
    put('#mtrStatus', `<div><span class="dot ${dot}"></span>${line}${st.available
      ? st.on
        ? more(esc(A.why))
        : ''
      : more('Needs Homebridge 2.5 or later, with Matter on for this plugin\'s bridge.')}</div>`)
  }
  const hours = v =>
    Array.from(
      { length: 25 },
      (_, h) => `<option value="${h}"${h === v
        ? ' selected'
        : ''}>${String(h).padStart(2, '0')}:00</option>`,
    ).join('')
  // the plan: a flat rate, or day and night rates with the night's hours chosen (the day rate is every other hour), plus any
  // extra periods (weekends, a peak). Stored as tariff.rate = the day (or flat) rate, tariff.periods[0] = the night.
  const hourText = h => `${String(h % 24).padStart(2, '0')}:00`
  // the boxes for a plan's prices, shared by the home's own plan (ids starting with p) and another one being tried (q)
  const planRow = (label, body, forId) =>
    `<div class="pr"><label class="l"${forId
      ? ` for="${forId}"`
      : ''}>${label}</label><div class="pc">${body}</div></div>`
  const moneyBox = (id, v, step = '0.0001') =>
    `<div class="money"><span>${esc(V.settings.currency)}</span><input class="form-control" id="${id}" type="number" min="0" step="${step}" value="${v || ''}"></div>`
  function nightHours(from, to) {
    return from === to
      ? 'Night covers no hours: set its hours.'
      : `${hourText(to)}–${hourText(from)}, every hour that isn't night`
  }
  function rateBoxes(T, x) {
    const night = T.periods[0] || {
      name: 'Night',
      from: 21,
      to: 7,
      days: 'all',
      rate: 0,
    }
    const extra = T.periods.slice(1)
    const days = p =>
      [
        ['all', 'Every day'],
        ['weekdays', 'Weekdays'],
        ['weekends', 'Weekends'],
      ]
        .map(([k, l]) => `<option value="${k}"${p.days === k
          ? ' selected'
          : ''}>${l}</option>`)
        .join('')
    return `<div class="psec"><div class="ph">Rates</div>
      ${planRow('Plan', `<select class="form-control" id="${x}Mode"><option value="single"${T.mode !== 'tou'
    ? ' selected'
    : ''}>One rate all day</option><option value="tou"${T.mode === 'tou'
    ? ' selected'
    : ''}>Day and night rates</option></select>`, `${x}Mode`)}
      ${
  T.mode === 'tou'
    ? `${planRow('Day rate', `${moneyBox(`${x}Rate`, T.rate)}<span class="muted">per kWh</span><span class="help" id="${x}DayHours">${nightHours(night.from, night.to)}</span>`, `${x}Rate`)}
      ${planRow('Night rate', `${moneyBox(`${x}Night`, night.rate)}<span class="muted">per kWh, from</span><select class="form-control" id="${x}NFrom" title="Night from">${hours(night.from)}</select><span class="muted">until</span><select class="form-control" id="${x}NTo" title="Night until">${hours(night.to)}</select>`, `${x}Night`)}
      ${
  extra.length
    ? `<div class="pr wide"><span class="l">Other rates</span><div class="pc" style="display:block"><div class="scroll"><table><thead><tr><th>Name</th><th>From</th><th>Until</th><th>Days</th><th>Rate</th><th></th></tr></thead><tbody>${extra
      .map(
        (p, k) => `<tr data-per="${k + 1}">
      <td><input class="form-control form-control-sm" data-p="name" value="${esc(p.name)}" maxlength="30"></td>
      <td><select class="form-control form-control-sm" data-p="from">${hours(p.from)}</select></td><td><select class="form-control form-control-sm" data-p="to">${hours(p.to)}</select></td>
      <td><select class="form-control form-control-sm" data-p="days">${days(p)}</select></td>
      <td><input class="form-control form-control-sm" type="number" min="0" step="0.0001" data-p="rate" value="${p.rate}"></td><td><button class="btn btn-link btn-sm" data-delper="${k + 1}" data-of="${x}" title="Remove this rate">✕</button></td></tr>`,
      )
      .join('')}</tbody></table></div><div class="help">These come first in their hours.</div></div></div>`
    : ''
  }
      <div class="pr"><span></span><div class="pc"><button class="btn btn-link btn-sm" ${x === 'p'
    ? 'id="addPer" '
    : ''}data-addper="${x}" style="padding-left:0"${T.periods.length >= 8
    ? ' disabled'
    : ''}>+ Add another rate (weekends, a peak…)</button></div></div>`
    : planRow('Rate', `${moneyBox(`${x}Rate`, T.rate)}<span class="muted">per kWh</span>`, `${x}Rate`)
  }
    </div>
    <div class="psec"><div class="ph">Charges</div>
      ${planRow('Daily fixed charge', `${moneyBox(`${x}Fixed`, T.fixed, '0.01')}<span class="muted">a day, whatever you use</span>`, `${x}Fixed`)}
      ${planRow('Tax', `<input class="form-control pnum" id="${x}Tax" type="number" min="0" max="50" step="0.1" value="${T.tax || ''}"><span class="muted">%</span><label style="font-weight:400;margin:0"><input type="checkbox" id="${x}TaxIncl"${T.taxIncl !== false
    ? ' checked'
    : ''}> prices already include it</label>`, `${x}Tax`)}`
  }
  function readRates(was0, x) {
    const box = $(x === 'p'
      ? '#plan'
      : '#trial')
    const T = { ...was0 }
    const was = T.periods || []
    T.mode = $(`#${x}Mode`).value
    T.rate = +$(`#${x}Rate`).value || 0
    T.fixed = +$(`#${x}Fixed`).value || 0
    T.tax = +$(`#${x}Tax`).value || 0
    T.taxIncl = $(`#${x}TaxIncl`).checked
    if ($(`#${x}Night`)) {
      const night = {
        ...(was[0] || { name: 'Night', days: 'all' }),
        rate: +$(`#${x}Night`).value || 0,
        from: +$(`#${x}NFrom`).value,
        to: +$(`#${x}NTo`).value,
      }
      T.periods = [
        night,
        ...[
          ...box.querySelectorAll('tr[data-per]'),
        ].map((tr) => {
          const g = k => tr.querySelector(`[data-p="${k}"]`).value
          return {
            name: g('name'),
            from: +g('from'),
            to: +g('to'),
            days: g('days'),
            rate: +g('rate') || 0,
          }
        }),
      ]
    } else {
      T.periods = was
    }
    return T
  }
  // ---------- another company's plan, tried on this home's readings ----------
  let trialDraft = null // { name, tariff, sell } while it's being typed
  let trialCosts = null
  async function renderTrial(force = false) {
    const saved = V.settings.trial
    const X = trialDraft || saved || {
      name: '',
      sell: V.settings.solar.rate,
      tariff: {
        mode: V.settings.tariff.mode,
        rate: 0,
        fixed: 0,
        tax: V.settings.tariff.tax,
        taxIncl: V.settings.tariff.taxIncl,
        periods: [],
      },
    }
    put(
      '#trial',
      `<div class="psec"><div class="help pdesc">Type in another plan's prices to see what your own days would have cost on it. Nothing is looked up online, and your own plan stays as it is.</div>
      ${planRow('Name', `<input class="form-control pwide" id="qName" maxlength="40" placeholder="Company or plan" autocomplete="off" value="${esc(X.name)}">`, 'qName')}
    </div>
    ${rateBoxes(X.tariff, 'q')}
      ${V.settings.features.solar
    ? planRow('Buy-back rate', `${moneyBox('qSell', X.sell)}<span class="muted">per kWh sent back</span>`, 'qSell')
    : ''}
    </div>
    <div class="gap" style="margin-top:.8rem"><button class="btn btn-primary btn-sm" id="tryPlan">Compare</button>${saved
    ? '<button class="btn btn-link btn-sm" id="clearTrial">Remove this plan</button>'
    : ''}</div>
    <div id="trialOut"></div>`,
      force,
    )
    if (!$('#sec-set').open) {
      return
    }
    const key = JSON.stringify([
      saved,
      V.settings.tariff,
      V.settings.solar.rate,
      V.settings.features.solar,
      V.haveDays,
    ])
    if (renderTrial.key !== key) {
      renderTrial.key = key
      try {
        trialCosts = saved
          ? await call('trial', {}, true)
          : null
      } catch {
        renderTrial.key = null
        return
      }
    }
    trialOut()
  }
  function trialOut() {
    const saved = V.settings.trial
    if (!saved) {
      return put('#trialOut', '')
    }
    const T = V.settings.tariff
    if (!(T.rate > 0 || (T.mode === 'tou' && T.periods.some(p => p.rate > 0)))) {
      return put('#trialOut', '<p>Add your own electricity plan first, to have something to compare with.</p>')
    }
    if (!trialCosts?.month) {
      return put('#trialOut', '<p class="muted">Needs a full day of readings first.</p>')
    }
    const name = saved.name || 'The other plan'
    const line = (label, c) => {
      const d = c.other - c.mine
      const alike = Math.abs(d) < 0.01 * Math.max(1, Math.abs(c.mine))
      return `<tr><td>${label}${c.days < c.of
        ? `<div class="help" style="margin:0">${c.days} of ${c.of} days have readings</div>`
        : ''}</td><td class="num">${money(c.mine)}</td><td class="num">${money(c.other)}</td><td class="num">${alike
        ? '<span class="muted">about the same</span>'
        : `<b style="color:${d > 0
          ? 'var(--warn)'
          : 'var(--ok)'}">${money(Math.abs(d))} ${d > 0
          ? 'more'
          : 'less'}</b>`}</td></tr>`
    }
    put('#trialOut', `<div class="scroll" style="margin-top:.6rem"><table><thead><tr><th></th><th class="num">Your plan</th><th class="num">${esc(name)}</th><th class="num">Difference</th></tr></thead><tbody>
      ${line('Last 30 days', trialCosts.month)}${trialCosts.year
    ? line('Last 12 months', trialCosts.year)
    : ''}</tbody></table></div>
      <div class="help">With daily charges and tax${V.settings.features.solar
    ? ', after what you were paid for solar'
    : ''}.${trialCosts.year
    ? ''
    : ' Use changes with the seasons, so a month doesn\'t show a whole year: a year\'s figure comes with about 11 months of readings.'} Check the other plan for exit fees, joining credits and price changes, which aren't counted here.</div>
      <div style="margin-top:.5rem"><button class="btn btn-outline-secondary btn-sm" id="useTrial">I've switched: make this my plan</button></div>`)
  }
  function readTrial() {
    return {
      name: $('#qName').value,
      sell: $('#qSell')
        ? +$('#qSell').value || 0
        : V.settings.trial?.sell ?? V.settings.solar.rate,
      tariff: readRates(trialDraft?.tariff || V.settings.trial?.tariff || { periods: [] }, 'q'),
    }
  }
  // ---------- would solar pay off? (for a home without panels) ----------
  let spFound = []
  let spWorth = null
  const COMPASS = {
    N: 'north',
    NE: 'north-east',
    E: 'east',
    SE: 'south-east',
    S: 'south',
    SW: 'south-west',
    W: 'west',
    NW: 'north-west',
  }
  const spOptions = () => put('#spPlace', spFound.length
    ? spFound.map((p, i) => `<option value="${i}">${esc(p.place)}</option>`).join('')
    : '<option value="">Find your town first</option>', true)
  // a calculator that also knows the roof, its shade and local prices
  function spLink(place) {
    const [name, url] = place.endsWith('Australia')
      ? ['SunSPOT', 'https://www.sunspot.org.au/']
      : place.endsWith('New Zealand')
        ? ['the Gen Less solar calculator', 'https://www.genless.govt.nz/for-everyone/at-home/explore-solar-energy/']
        : place.endsWith('United States')
          ? ['PVWatts', 'https://pvwatts.nlr.gov/']
          : ['PVGIS', 'https://joint-research-centre.ec.europa.eu/photovoltaic-geographical-information-system-pvgis_en']
    return `<a href="${url}" target="_blank" rel="noopener">${name}</a>`
  }
  const spCash = (v) => {
    const step = v >= 1000
      ? 50
      : v >= 100
        ? 10
        : 1
    return money(Math.round(v / step) * step).replace(/[.,]00$/, '')
  }
  const aKwh = n => `${/^(?:8|11(?!\d)|18(?!\d))/.test(String(n))
    ? 'an'
    : 'a'} ${n} kWh`
  const spKwh = v => `${(Math.round(v / 50) * 50).toLocaleString()} kWh`
  // how solar works, as a picture; with this home's own figures once they're worked out
  function spHow() {
    const S = spWorth?.show
    const bat = S?.stored > 0
    const out = bat
      ? 4
      : 3
    const badge = (n, x, y, c = n) => `<g class="spb b${c}"><circle cx="${x}" cy="${y}" r="10"/><text x="${x}" y="${y + 4.3}" text-anchor="middle">${n}</text></g>`
    const rays = Array.from({ length: 8 }, (_, i) => `<line x1="0" y1="-29" x2="0" y2="-36" transform="rotate(${i * 45})"/>`).join('')
    const row = (n, title, text, c = n) => `<li><span class="spn b${c}">${n}</span><span><b>${title}</b> ${text}</span></li>`
    put('#spHow', `<div class="sphow"><svg viewBox="0 0 400 236" role="img" aria-label="How solar works: the sun shines on the panels, the home uses that power first, what's left goes to the grid, and at night power comes from the grid">
      <g class="spsun" transform="translate(52 52)"><circle r="22"/>${rays}</g>
      <g class="spbeam"><line x1="82" y1="68" x2="126" y2="92"/><line x1="72" y1="82" x2="110" y2="108"/></g>
      <line class="spground" x1="8" y1="216" x2="392" y2="216"/>
      <path class="spwall" d="M122 216V134L192 82L262 134V216Z"/><path class="sproof" d="M108 144L192 80L276 144"/>
      <g class="sppanel" transform="translate(114 130) rotate(-37.3)">${[0, 1, 2, 3].map(i => `<rect x="${i * 23}" y="-5" width="21" height="9" rx="1"/>`).join('')}</g>
      <rect class="spwin" x="140" y="152" width="30" height="26" rx="2"/><path class="spline" d="M155 152V178M140 165H170"/>
      <rect class="spdoor" x="206" y="164" width="28" height="52" rx="2"/>
      <path class="spself" d="M166 106V146" marker-end="url(#spA2)"/>
      <path class="sppole" d="M362 216V98M344 110H380M348 124H376"/>
      <path class="spback" d="M272 158H344" marker-end="url(#spA3)"/><path class="spbuy" d="M350 192H274" marker-end="url(#spA4)"/>
      <defs>${[2, 3, 4].map(n => `<marker id="spA${n}" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto"><path class="spa${n}" d="M0 0L10 5L0 10Z"/></marker>`).join('')}</defs>
      ${badge(1, 108, 66)}${badge(2, 188, 126)}${badge(out, 308, 142, 3)}${badge(out + 1, 310, 176, 4)}${bat
    ? `<g class="spbat"><rect x="240" y="178" width="16" height="30" rx="2"/><path d="M244 202H252M244 196H252M244 190H252"/></g>${badge(3, 248, 161, 5)}`
    : ''}
    </svg><ol>
      ${row(1, 'The sun makes power.', S
    ? `${S.kw} kW of panels would make about ${spKwh(S.made)} a year here.`
    : 'Panels work in any daylight, and best in full sun.')}
      ${row(2, 'Your home uses it first.', S
    ? `About ${spKwh(S.self)} a year you wouldn't have to buy${S.saved == null
      ? ''
      : `, saving about <b>${spCash(S.saved)}</b>`}.`
    : 'Each kWh is one you don\'t have to buy.')}
      ${bat
    ? row(3, 'The battery saves some for later.', `About ${spKwh(S.stored)} a year, mostly for the evening and night${S.kept == null
        ? ''
        : `, saving about <b>${spCash(S.kept)}</b>`}.`, 5)
    : ''}
      ${row(out, 'What\'s left goes to the grid.', S
    ? `About ${spKwh(S.back)} a year${S.earned == null
      ? ''
      : S.earned > 0
        ? `, worth about <b>${spCash(S.earned)}</b>`
        : ', with nothing paid for it yet: add your buy-back rate'}.`
    : 'Your power company may pay you for it.', 3)}
      ${row(out + 1, 'The rest still comes from the grid.', S
    ? `At night and on dull days: about ${spKwh(S.bought)} a year.`
    : 'At night, and on dull days.', 4)}
    </ol></div>`, true)
  }
  // an average day, hour by hour: used from the panels, still bought, and sent back
  let spWhen = 'year'
  function spDay(S) {
    const D = S.days
    const A = D[spWhen] || D.year
    const month = m => new Date(2026, m - 1, 15).toLocaleDateString([], { month: 'long' })
    const top = Math.max(...Object.values(D).flatMap(x => x.use.map((u, h) => u + x.back[h]))) || 1
    const H = 130
    const sum = a => a.reduce((x, v) => x + v, 0)
    const stored = sum(A.stored)
    const self = sum(A.self)
    const bars = A.use.map((u, h) => {
      let y = H + 8
      const parts = [
        ['self', A.self[h]],
        ['bat', A.stored[h]],
        [
          'buy',
          Math.max(0, u - A.self[h] - A.stored[h]),
        ],
        ['back', A.back[h]],
      ]
      const rects = parts.map(([k, v]) => {
        const t = (v / top) * H
        y -= t
        return t < 0.4
          ? ''
          : `<rect class="sp${k}f" x="${30 + h * 15}" y="${y.toFixed(1)}" width="13" height="${Math.max(0.4, t - 1).toFixed(1)}"/>`
      }).join('')
      const two = n => String(n).padStart(2, '0')
      return `<g><title>${two(h)}:00–${two((h + 1) % 24)}:00: ${parts[0][1].toFixed(2)} kWh from the panels, ${stored
        ? `${parts[1][1].toFixed(2)} kWh from the battery, `
        : ''}${parts[2][1].toFixed(2)} kWh bought, ${parts[3][1].toFixed(2)} kWh sent back</title><rect class="sphit" x="${29 + h * 15}" y="8" width="15" height="${H}"/>${rects}</g>`
    }).join('')
    const step = [0.25, 0.5, 1, 2, 5, 10].find(x => top / x <= 4) || 20
    const lines = Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step)
      .map(v => `<line class="spgrid" x1="28" x2="392" y1="${H + 8 - (v / top) * H}" y2="${H + 8 - (v / top) * H}"/><text x="24" y="${H + 12 - (v / top) * H}" text-anchor="end">${v}</text>`)
      .join('')
    const pick = (k, label) => `<button class="btn btn-sm ${spWhen === k
      ? 'btn-primary'
      : 'btn-outline-primary'}" data-spday="${k}" aria-pressed="${spWhen === k}">${label}</button>`
    const key = (k, label, v) => `<span><i class="sp${k}k"></i>${label} <b>${v.toFixed(1)} kWh</b></span>`
    return `<div class="spday"><h6 class="sub2">An average day with ${S.kw} kW${stored
      ? ` and ${aKwh(V.settings.solarPlan.battery)} battery`
      : ''} <span class="muted" style="font-weight:400;font-size:var(--f1)">kWh in each hour</span></h6>${D.high
      ? `<div class="gap">${pick('year', 'Whole year')}${pick('high', `Sunniest: ${month(D.high.month)}`)}${pick('low', `Dullest: ${month(D.low.month)}`)}</div>`
      : ''}
      <svg viewBox="0 0 412 160" role="img" aria-label="Each hour of an average day: ${self.toFixed(1)} kWh used from the panels, ${stored
    ? `${stored.toFixed(1)} from the battery, `
    : ''}${(sum(A.use) - self - stored).toFixed(1)} bought and ${sum(A.back).toFixed(1)} sent back">${lines}${bars}${[0, 6, 12, 18, 24].map(h => `<text x="${30 + h * 15}" y="154" text-anchor="middle">${String(h % 24).padStart(2, '0')}:00</text>`).join('')}</svg>
      <div class="spkey">${key('self', 'From your panels', self)}${stored
    ? key('bat', 'From the battery', stored)
    : ''}${key('buy', 'Still bought', sum(A.use) - self - stored)}${key('back', 'Sent back', sum(A.back))}</div>
      </div>`
  }
  // more roofs with panels: the first is in the page, and these are [{ facing, tilt, kw }] for a second and third
  let spRoofs = []
  let spW = 0 // watts of one panel: with it the roofs' boxes count panels, without it they're kW
  const slopeOf = tilt => [
    ...$('#spTilt').options,
  ].reduce((a, o) => (Math.abs(o.value - tilt) < Math.abs(a - tilt)
    ? o.value
    : a), '25')
  const spRound = v => Math.round(v * 100) / 100
  // kW as a roof's box shows them, and back again
  const spBox = kw => (spW
    ? Math.round((kw * 1000) / spW)
    : spRound(kw)) || ''
  const spKwOf = v => (spW
    ? (+v * spW) / 1000
    : +v) || 0
  function spDrawRoofs() {
    const more = spRoofs.length > 0
    const same = (id, picked) => [
      ...$(id).options,
    ].map(o => `<option value="${esc(o.value)}"${o.value === String(picked)
      ? ' selected'
      : ''}>${esc(o.text)}</option>`).join('')
    put('#spRoofs', spRoofs.map((r, i) => `<div class="pr" data-sproof="${i}"><span class="l">Roof ${i + 2}</span><div class="pc">
      <select class="form-control" data-r="facing" aria-label="Roof ${i + 2} faces">${same('#spFacing', r.facing)}</select>
      <select class="form-control" data-r="tilt" aria-label="Roof ${i + 2} slope">${same('#spTilt', slopeOf(r.tilt))}</select>
      <input class="form-control pnum" data-r="kw" type="number" min="0.1" max="1000" step="any" value="${spBox(r.kw)}" aria-label="Roof ${i + 2}: ${spW ? 'panels' : 'kW of panels'}"><span class="muted">${spW ? 'panels' : 'kW'}</span>
      <button class="btn btn-link btn-sm" data-sprofdel="${i}" aria-label="Remove roof ${i + 2}">Remove</button></div></div>`).join(''), true)
    $('#spKwRow').style.display = more ? '' : 'none'
    $('#spAddRoof').style.display = spRoofs.length < 2
      ? ''
      : 'none'
    $('#spKwUnit').textContent = spW ? 'panels' : 'kW'
    spSum()
  }
  // what's typed in the roofs' boxes, the first included
  const spTyped = () => [
    {
      facing: $('#spFacing').value,
      tilt: +$('#spTilt').value,
      kw: spKwOf($('#spKw').value),
    },
    ...$$('#spRoofs [data-sproof]').map((row) => {
      const of = k => row.querySelector(`[data-r="${k}"]`).value
      return {
        facing: of('facing'),
        tilt: +of('tilt'),
        kw: spKwOf(of('kw')),
      }
    }),
  ]
  // the size is worked out from the roofs, or from the panels and their watts; typed only without either
  function spSum() {
    const roofs = spRoofs.length > 0
    if (roofs) {
      const kw = spTyped().reduce((t, r) => t + r.kw, 0)
      $('#spCount').value = spW
        ? spBox(kw)
        : ''
      $('#spSize').value = spRound(kw) || ''
    }
    const counted = !roofs && $('#spCount').value > 0 && $('#spWatts').value >= 50
    if (counted) {
      $('#spSize').value = spRound(($('#spCount').value * $('#spWatts').value) / 1000)
    }
    $('#spCount').readOnly = roofs
    $('#spSize').readOnly = roofs || counted
    $('#spSizeNote').textContent = roofs
      ? 'kW of panels, added up from your roofs'
      : counted
        ? 'kW, from your panels'
        : 'kW of panels'
  }
  // the watts typed: what's in the roofs' boxes stays the same panels
  function spSetWatts(w) {
    if (w === spW) {
      return
    }
    if (!spRoofs.length || (w && spW)) {
      spW = w // the counts stay, and the kW follow
      spRoofs = spRoofs.length
        ? spTyped().slice(1)
        : spRoofs
      return spDrawRoofs()
    }
    const was = spTyped()
    spW = w
    spRoofs = was.slice(1)
    $('#spKw').value = spBox(was[0].kw)
    spDrawRoofs()
  }
  const spTaxShow = () => ($('#spTaxRow').style.display = $('#spTaxIncl').checked
    ? 'none'
    : '')
  $('#card-sunplan').addEventListener('input', (ev) => {
    if (['spKw', 'spCount', 'spWatts'].includes(ev.target.id) || ev.target.dataset.r === 'kw') {
      spSum()
    }
  })
  // the watts once they're all typed, not at each figure
  $('#card-sunplan').addEventListener('change', (ev) => {
    if (ev.target.id === 'spWatts') {
      spSetWatts(+ev.target.value >= 50
        ? +ev.target.value
        : 0)
    } else if (ev.target.id === 'spTaxIncl') {
      spTaxShow()
    }
  })
  async function renderSunPlan(force = false) {
    const s = V.settings.solarPlan
    const card = $('#card-sunplan')
    if (!card._init) {
      const wx = V.settings.weather
      const from = s.place
        ? s
        : wx?.place
          ? wx
          : null
      spFound = from
        ? [
            { place: from.place, lat: from.lat, lon: from.lon },
          ]
        : []
      spOptions()
      spRoofs = (s.roofs || []).slice(1)
      $('#spFacing').value = s.roofs?.[0]?.facing ?? s.facing
      $('#spTilt').value = slopeOf(s.roofs?.[0]?.tilt ?? s.tilt)
      spW = s.watts || 0
      $('#spWatts').value = spW || ''
      $('#spCount').value = spW
        ? spBox(s.size)
        : ''
      $('#spKw').value = spBox(s.roofs?.[0]?.kw || 0)
      spDrawRoofs()
      $('#spNet').value = s.net ? '1' : ''
      for (const [id, k] of Object.entries({
        spSell: 'sell',
        spSize: 'size',
        spPrice: 'price',
        spRebate: 'rebate',
        spInv: 'inverter',
        spBatPrice: 'batteryPrice',
        spBoth: 'together',
      })) {
        $(`#${id}`).value = s[k] || ''
      }
      const n = s.batteries || 1
      $('#spBats').value = s.battery ? n : ''
      $('#spBat').value = s.battery
        ? spRound(s.battery / n)
        : ''
      $('#spTax').value = s.tax || V.settings.tariff?.tax || ''
      $('#spTaxIncl').checked = !s.tax
      spTaxShow()
      spSum()
      card._init = true
    }
    $('#spNote').textContent = s.on
      ? `· ${s.place}`
      : '· off'
    $('#spOff').style.display = s.on ? '' : 'none'
    if (!s.on || V.settings.features.solar || !V.settings.features.costs) {
      spWorth = null
      renderSunPlan.key = null
      spHow()
      return put('#spOut', '', true)
    }
    if (isFolded('sunplan') && !force) {
      return // nothing is asked for until it's looked at
    }
    const key = JSON.stringify([s, V.settings.tariff, V.haveDays])
    if (renderSunPlan.key !== key) {
      renderSunPlan.key = key
      if (!spWorth) {
        put('#spOut', '<p class="muted">Working it out…</p>', true)
      }
      try {
        spWorth = await call('solarPlan', {}, true)
      } catch (e) {
        spWorth = { error: e.message }
      }
      if (spWorth?.error || spWorth?.trouble) {
        // tried again after a few minutes, not at every refresh
        setTimeout(() => (renderSunPlan.key = null), 5 * 60e3)
      }
    }
    spOut()
  }
  function spOut() {
    const R = spWorth
    spHow()
    const s = V.settings.solarPlan
    if (!R) {
      return put('#spOut', '', true)
    }
    if (R.error) {
      return put('#spOut', `<p class="err">${esc(R.error)}.</p>`, true)
    }
    const T = R.trouble
    const warning = T
      ? `<div class="note warn"><b>${T.kind === 'short'
        ? 'Open-Meteo isn\'t answering just now.'
        : T.kind === 'stopped'
          ? `Open-Meteo hasn't supplied the sunshine since ${new Date(T.since).toLocaleDateString([], { day: 'numeric', month: 'long' })}.`
          : 'Open-Meteo no longer supplies this sunshine, or has changed how.'}</b> ${T.kind === 'short'
        ? 'It\'s usually back soon, and this tries again by itself.'
        : 'Check for a plugin update.'} ${T.old
        ? 'The figures below use the last sunshine it sent.'
        : 'Solar and battery figures can\'t be worked out without it. Everything else in the plugin carries on.'}</div>`
      : ''
    if (T && !T.old) {
      return put('#spOut', warning, true)
    }
    if (!R.sizes) {
      return put('#spOut', `${warning}<p class="muted">Needs ${R.need} days of readings first: ${R.days} so far.</p>`, true)
    }
    const near = v => Math.round(v / 50) * 50
    const cash = spCash
    const pct = (a, b) => `${Math.round((a / b) * 100)}%`
    const span = (a, b) => (a === b
      ? a
      : `${a}–${b}`)
    const Q = R.sizes.find(x => x.quoted)
    const years = v => (v >= 30
      ? 'over 30'
      : v < 10
        ? String(Math.round(v * 2) / 2)
        : String(Math.round(v)))
    const B = R.battery?.extra
      ? R.battery
      : null
    let batteryText = ''
    if (B?.extra.hi < 1) {
      batteryText = `${aKwh(B.kwh).replace('a', 'A')} battery wouldn't save anything more here.`
    } else if (B) {
      const long = B.years && (B.years.lo >= 30
        ? 'over 30'
        : `about ${B.years.hi >= 30
          ? `${years(B.years.lo)} to over 30`
          : span(years(B.years.lo), years(B.years.hi))}`)
      batteryText = `With ${R.show.kw} kW of panels, ${aKwh(B.kwh)} battery would save <b>${span(cash(B.extra.lo), cash(B.extra.hi))}</b> a year more${long
        ? `, so it would take <b>${long} years</b> to pay back. Compare that with how long it's guaranteed for.`
        : R.whole
          ? '.'
          : '. Add its price to see how long that takes to pay back.'}`
    }
    const W = R.whole
    const wholeText = W
      ? `${s.together && !s.price
        ? 'Your quote, panels and battery together,'
        : 'Panels and battery together'} would ${W.years.lo >= 30
        ? 'take <b>over 30 years</b> to pay back.'
        : `pay for ${s.together && !s.price
          ? 'itself'
          : 'themselves'} in <b>about ${W.years.hi >= 30
          ? `${years(W.years.lo)} to over 30`
          : span(years(W.years.lo), years(W.years.hi))} years</b>.`}`
      : s.together > 0 && !s.battery
        ? 'Add the battery\'s size to see how long both take to pay back.'
        : ''
    const before = s.together || (s.price || 0) + (s.batteryPrice || 0)
    const sumText = [
      s.tax && before
        ? `With ${s.tax}% tax added, the quote comes to ${money(before * (1 + s.tax / 100))}.`
        : '',
      R.trim
        ? R.trim.hi < 0.01
          ? `The ${s.inverter} kW inverter is big enough for these panels: it would hold back almost nothing.`
          : `The ${s.inverter} kW inverter would hold back ${R.trim.mid < 0.01
            ? `up to ${pct(R.trim.hi, 1)}`
            : `about ${span(pct(R.trim.mid, 1), pct(R.trim.hi, 1))}`} of what these panels could make.`
        : '',
    ].filter(Boolean).join(' ')
    const answer = !Q
      ? s.price > 0
        ? 'Add the size in your quote to see how long it takes to pay back.'
        : ''
      : Q.years
        ? Q.years.lo >= 30
          ? 'Your quote would take <b>over 30 years</b> to pay back.'
          : `Your quote would pay for itself in <b>about ${Q.years.hi >= 30
            ? `${years(Q.years.lo)} to over 30`
            : span(years(Q.years.lo), years(Q.years.hi))} years</b>.`
        : Q.saved && !(s.price > s.rebate) && !s.together
          ? 'Add the price in your quote to see how long it takes to pay back.'
          : ''
    put('#spOut', `<div class="spout">${warning}${answer
      ? `<p class="spanswer">${answer}</p>`
      : ''}${batteryText
      ? `<p class="spanswer">${batteryText}</p>`
      : ''}${wholeText
      ? `<p class="spanswer">${wholeText}</p>`
      : ''}${sumText
      ? `<p class="muted">${sumText}</p>`
      : ''}${R.clock
      ? ''
      : '<p class="sprough"><b class="err">Check the clock.</b> By this computer\'s time the sun is highest at an odd hour, so its time zone isn\'t your town\'s. Set it on the computer Homebridge runs on, or day and night prices will be wrong too.</p>'}
      ${R.rough
    ? `<p class="sprough"><b>Rough:</b> this has ${R.days} days of your readings, and the rest of the year is filled in from your average day. Use changes with the seasons, so look again once there's a year.</p>`
    : ''}
      <div class="scroll"><table class="spsizes"><thead><tr><th>Panels</th><th class="num">They'd make a year</th><th class="num">Used at home</th><th class="num">Of all you use</th>${R.sizes[0].saved
    ? '<th class="num">You\'d save a year</th>'
    : ''}</tr></thead><tbody>${R.sizes.map(x => `<tr${x.quoted ? ' class="spquote"' : ''}><td><b>${x.kw} kW</b>${x.quoted ? ' <span class="muted">your quote</span>' : ''}</td><td class="num">${span(near(x.made.lo).toLocaleString(), near(x.made.hi).toLocaleString())} kWh</td><td class="num"><span class="offphone">about </span>${pct(x.self.mid, x.made.mid)}</td><td class="num"><span class="offphone">about </span>${pct(x.self.mid, R.use)}</td>${x.saved
    ? `<td class="num"><b>${span(cash(x.saved.lo), cash(x.saved.hi))}</b></td>`
    : ''}</tr>`).join('')}</tbody></table></div>
      ${R.sizes[0].saved ? '' : '<p>Add your electricity plan to see what you\'d save.</p>'}
      ${spDay(R.show)}
      ${moreBy(`<p>Panels ${s.roofs?.length
    ? `on ${s.roofs.length} roofs, `
    : ''}facing ${listOf(R.facing.map(f => COMPASS[f]))}, in ${esc(s.place)}${R.sizes[0].saved
    ? ', at the prices in your electricity plan now'
    : ''}${s.net
    ? ', with power sent back taken off what you buy each month. Net metering rules differ, so that part is approximate'
    : s.sell
      ? ''
      : ', with nothing paid for power sent back'}.${s.roofs?.length ? ' The other sizes are shared over your roofs the same way.' : ''}</p><p>Running the washing machine, dishwasher or hot water while the sun is out turns more of what's sent back into power you don't buy.</p>${R.battery
    ? '<p>The table is without the battery. Charging it with cheap night power, and having power in a power cut, aren\'t counted.</p>'
    : ''}${R.trim
    ? '<p>What the inverter holds back is worked out from hourly sunshine, so a bright few minutes can lose a little more. With a battery, some inverters store it instead.</p>'
    : ''}<p>Shade, price rises, loans, upkeep, limits on sending power back and panels ageing aren't counted. For shade and local prices, try ${spLink(s.place)}.</p>`, 'A guide, not financial advice. An estimate from sunshine by <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>')}</div>`, true)
  }
  function renderPlan(force = false) {
    const T = planDraft || V.settings.tariff
    const cur = V.settings.currency
    const tou = T.mode === 'tou' && T.periods.length
    const row = planRow
    // the provider's boxes keep what's typed while the rates above are being changed
    const P = V.settings.provider || { name: '', inMeter: false }
    const provName = planDraft && $('#provName')
      ? $('#provName').value
      : P.name || ''
    const provMeter = planDraft && $('#provMeter')
      ? $('#provMeter').checked
      : P.inMeter === true
    put(
      '#plan',
      `<div class="psec"><div class="ph">Provider</div>
      ${row('Energy company', `<input class="form-control pwide" id="provName" maxlength="40" placeholder="Who you buy from" autocomplete="off" value="${esc(provName)}">`, 'provName')}
      ${row('Apple Home', `<label><input type="checkbox" id="provMeter"${provMeter ? ' checked' : ''}> Add it to the whole-home meter's name</label>`, 'provMeter')}
    </div>
    ${rateBoxes(T, 'p')}
      ${row('Currency symbol', `<input class="form-control pcur" id="pCur" maxlength="4" value="${esc(cur)}">`, 'pCur')}
    </div>
    <div class="psec"><div class="ph">Your bill</div>
      ${row(
    'Starts on day',
    `<select class="form-control" id="pBillDay">${Array.from({ length: 28 }, (_, i) => i + 1)
      .map(
        n =>
          `<option value="${n}"${n === (V.settings.billDay || 1)
            ? ' selected'
            : ''}>${n === 1
            ? '1 (calendar month)'
            : n}</option>`,
      )
      .join('')}</select>`,
    'pBillDay',
  )}
      ${row('Budget', `<div class="money pmoney"><span>${esc(cur)}</span><input class="form-control" id="pBudget" type="number" min="0" step="1" value="${V.settings.budget || ''}" placeholder="none"></div><span class="muted">per bill</span>`, 'pBudget')}
      ${more('The bill day is the day of the month your bill starts on, as on your bill. Today\'s bill total, its forecast and the budget follow it. Leave the budget empty for none.')}
    </div>
    <div class="psec"><div class="ph">Apple Home tiles</div>
      ${tou || V.settings.features.solar
    ? `<label class="pchk"><input type="checkbox" id="pCheap"${V.settings.cheapTile ? ' checked' : ''}> <span><b>Cheap Power Now</b> <span class="muted">· on ${[
      tou ? 'during this plan\'s cheapest hours' : '',
      V.settings.features.solar ? 'while there\'s spare solar' : '',
    ].filter(Boolean).join(' or ')}, for automations</span></span></label>`
    : ''}
      <label class="pchk"><input type="checkbox" id="pBudgetTile"${V.settings.budgetTile ? ' checked' : ''}> <span><b>Over Budget</b> <span class="muted">· on while this bill is heading over its budget</span></span></label>
    </div>
    <div class="gap" style="margin-top:.8rem"><button class="btn btn-primary btn-sm" id="savePlan">Save</button><span class="unsaved-note">Not saved yet</span></div>`,
      force,
    )
  }
  function readPlan() {
    return readRates(planDraft || V.settings.tariff, 'p')
  }
  // the plugin's own web page: switched on and given a PIN here, in the Homebridge UI only
  function renderWeb() {
    const w = V.web
    if (HB.web) {
      return put(
        '#webcard',
        '<p class="help" style="margin:0">You\'re on the web page now. Its PIN, and switching it off, are on the plugin\'s settings page in the Homebridge UI.</p>',
      )
    }
    const prow = (l, v) => `<div class="pr"><span class="l">${l}</span><div class="pc">${v}</div></div>`
    if (!w.port) {
      return put(
        '#webcard',
        sec(
          'Access',
          'The same page in a full browser window, for your home network only, behind a PIN.',
          '',
          '<p class="muted">Switched off in config.json ("webPort": 0).</p>',
        ),
      )
    }
    put(
      '#webcard',
      sec(
        'Access',
        'The same page in a full browser window, for phones and computers on your home network only.',
        'The page is encrypted (HTTPS) with a certificate this plugin made itself, so each browser warns once that it doesn\'t know it. Before you accept, check that the fingerprint your browser shows for the certificate matches the one here.',
        `<label class="pchk"><input type="checkbox" id="webOn"${w.on ? ' checked' : ''}> <span><b>Web page on</b></span></label>
      <div class="pr"><label class="l" for="webShow">Show</label><div class="pc"><select class="form-control pwide" id="webShow"><option value="">Everything</option><option value="today"${w.today ? ' selected' : ''}>Today and Energy only</option></select></div></div>
      ${w.today
    ? `<p class="help" style="margin-top:0">For a screen that stays on, such as an iPad or Apple HomeView. It shows today's figures, the house and Energy, and can't change anything.</p>
      <label class="pchk"><input type="checkbox" id="webAwake"${w.awake ? ' checked' : ''}> <span><b>Keep the screen on</b> <span class="muted">· while the page is open, where the device allows it; best for one that's plugged in</span></span></label>`
    : ''}
      <label class="pchk"${w.today ? ' hidden' : ''}><input type="checkbox" id="webRO"${w.readOnly ? ' checked' : ''}> <span><b>View only</b> <span class="muted">· recommended: shows everything, changes nothing: for phones and the rest of the family</span></span></label>
      ${w.readOnly ? '' : '<div class="note warn" style="margin-top:0">Anyone with the PIN can change settings and add or remove devices.</div>'}
      ${!w.on
    ? ''
    : w.running
      ? prow('Open', w.urls.length
          ? w.urls.map(u => `<b>${esc(u)}</b>`).join(' or ')
          : `https://&lt;this computer's address&gt;:${w.port}/`)
      : prow(
          'Open',
          w.pinSet
            ? '<span class="muted">starting…</span>'
            : '<span class="err">opens once you set a PIN below</span>',
        )}
      ${w.on && w.running && w.fingerprint
    ? prow('Fingerprint', `<span class="help" style="margin:0;overflow-wrap:anywhere">SHA-256 ${esc(w.fingerprint)}</span>`)
    : ''}`,
      )
      + sec(
        'PIN',
        'Needed to sign in. Changing it signs every browser out.',
        'A browser stays signed in for 30 days. Five wrong PINs make that device wait 10 minutes, and many wrong PINs across the network pause signing in for everyone for a while. At least 6 characters; easy ones like 123456 aren\'t allowed.',
        `<div class="pr"><label class="l" for="webPin">${w.pinSet ? 'New PIN' : 'PIN'}</label><div class="pc"><input class="form-control pwide" id="webPin" type="password" autocomplete="new-password" placeholder="6 or more characters"><button class="btn btn-primary btn-sm" id="saveWebPin">${w.pinSet ? 'Change PIN' : 'Set PIN'}</button>
        ${w.sessions
    ? `<button class="btn btn-outline-secondary btn-sm" id="webSignOut">Sign out ${plural(w.sessions, 'browser')}</button>`
    : ''}</div></div>`,
      ),
    )
  }
  // how the saved data is doing: last saved, file sizes, today's missing readings, and the check against the meter's count
  function renderHealth() {
    const H = V.health
    if (!H) {
      return put('#health', '')
    }
    const kb = b => (b >= 1048576
      ? `${(b / 1048576).toFixed(1)} MB`
      : `${Math.max(1, Math.round(b / 1024))} KB`)
    const prow = (l, v) => `<div class="pr"><span class="l">${l}</span><div class="pc">${v}</div></div>`
    const rows = [
      ...(H.pastDays
        ? [
            prow('Past days', `${plural(H.pastDays, 'day')} from before this install, read from the meter's own records. They show as ${esc(otherName())}.`),
          ]
        : []),
      prow(
        'Last saved',
        H.savedAt
          ? `${ago(H.savedAt)}${H.bytes
            ? ` · ${kb(H.bytes)}, older days ${kb(H.histBytes)}`
            : ''}`
          : 'not yet',
      ),
      prow(
        'Today',
        esc(
          H.missMin
            ? `${H.missMin} min without readings${H.fillKwh > 0.005
              ? `, ${kWh(H.fillKwh)} filled in from the meter's own count`
              : H.counter ? '' : ' (this meter keeps no count to fill them in from)'}`
            : 'no readings missed',
        ),
      ),
    ]
    if (H.check) {
      rows.push(
        prow(
          `Last ${H.check.days} days`,
          esc(`${within(H.check)} the meter's own count (${kWh(H.check.ours)} vs ${kWh(H.check.meter)})`),
        ),
      )
    }
    const bad = H.recovered
      ? `<div class="note" style="border-left-color:var(--warn)">${H.recovered.fresh
        ? `The saved ${esc(H.recovered.what)} couldn't be read at start-up and there was no earlier copy, so it started fresh. Import a backup below to bring it back.`
        : `The saved ${esc(H.recovered.what)} couldn't be read at start-up, so the copy from up to a day earlier was used.`} The unreadable file was kept beside it.</div>`
      : ''
    put(
      '#health',
      sec(
        'Health',
        'How the saved data is doing.',
        'Readings are saved every few minutes, and within half a minute when you change something. Older days are kept in a second file that is only written when they change. A copy of each from up to a day earlier is kept too, and used if a file is ever damaged, say by a power cut. Gaps with no readings (a restart, Wi-Fi dropping out) are filled in from the meter\'s own running count where it keeps one, and put on Other.',
        rows.join('') + bad,
      ),
    )
  }
  function renderData() {
    const B = V.backups || []
    const imp = V.imported
    const nice = n =>
      n.replace(/^shelly-home-energy-|\.json$/g, '').replace(/^(\d{4}-\d\d-\d\d)-(\d\d)(\d\d)(\d\d)$/, '$1 $2:$3:$4')
    const list = B.length
      ? `<div class="scroll" style="margin-top:.6rem"><table><thead><tr><th>Saved on the Homebridge computer</th><th class="num">Size</th><th></th></tr></thead><tbody>${B.map(f => `<tr><td>${esc(nice(f.name))}</td><td class="num">${Math.round(f.size / 1024)} KB</td><td class="actions"><button class="btn btn-link btn-sm" data-impbk="${esc(f.name)}">Import</button></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="help" style="margin-top:.5rem">No backups on the Homebridge computer yet.</p>'
    put(
      '#data',
      sec(
        'Backups',
        'Everything it has learned and recorded: download one, or bring one back.',
        'A backup has your appliances (with their Apple Home tiles), power steps, runs, daily and hourly energy, learned watts, Matter devices and energy settings, never the web page\'s PIN. Each one is saved on the Homebridge computer, where the newest 10 are kept and listed here, and downloaded to this device where the browser allows it (the Homebridge UI may not; the web page does). Importing brings those back; nothing else in the file is kept, and importing again replaces what came from the last import.',
        `<div class="gap"><button class="btn btn-outline-secondary btn-sm" id="export">Download a backup</button><label class="btn btn-outline-secondary btn-sm" style="margin:0">Import a backup file…<input type="file" id="impFile" accept=".json,application/json" hidden></label><span id="impMsg" class="muted"></span></div>
      ${list}${imp
    ? `<div class="note">Last import: ${esc(imp.from)}, ${new Date(imp.at).toLocaleString()}: ${imp.counts.appliances} appliances, ${imp.counts.steps} steps, ${imp.counts.days} days of energy, ${imp.counts.matter} Matter devices.</div>`
    : ''}`,
      ) + sec(
        'Spreadsheet',
        'Your readings as a CSV file, for Excel, Numbers or Google Sheets.',
        'A column for each appliance, one for everything else, and what the energy cost at the prices in your electricity plan now. Days go back as far as they\'re kept (about two years), hours about a year. Anything that wasn\'t read is left empty. Anyone you give the file to can see when people are at home and when they\'re away.',
        '<div class="gap"><button class="btn btn-outline-secondary btn-sm" data-csv="day">Download by day</button><button class="btn btn-outline-secondary btn-sm" data-csv="hour">Download by hour</button><span id="csvMsg" class="muted"></span></div>',
      ) + recCard(),
    )
  }

  // ---------- Find Shellys ----------
  const lc = v => String(v || '').toLowerCase()
  function foundState(f) {
    const hosts = V.settings.shellyHosts.map(lc)
    const as = hosts.find(h => h === lc(f.host) || h === lc(f.ip))
    const added = !!as || (!!f.idPrefix && V.devices.some(d => d.id.startsWith(f.idPrefix)))
    return {
      added,
      as,
      canName: !!as && as === lc(f.ip) && lc(f.host) !== lc(f.ip),
      meter: [
        lc(f.ip),
        lc(f.host),
      ].includes(lc(V.settings.em.host)),
    }
  }
  function renderFound() {
    if (finding) {
      return put('#found', '<p class="muted" style="margin:.5rem 0 0">Looking… this takes about 10 seconds.</p>')
    }
    if (!FOUND) {
      return put('#found', '')
    }
    const F = FOUND.found
    const nets = esc(FOUND.networks.join(', '))
    if (!F.length) {
      return put(
        '#found',
        `<div class="note" style="margin-top:.5rem">No Shellys answered at the ${FOUND.scanned} addresses on ${nets}. If your Shellys are on a separate network for smart devices, or switched off, add them by address below.</div>`,
      )
    }
    const rows = F.map((f) => {
      const st = foundState(f)
      const what = f.password
        ? '<span class="pill warn">password set</span> can\'t be read until device authentication is turned off in the Shelly app'
        : f.channels
          ? `${f.channels} channel${f.channels === 1
            ? ''
            : 's'}${f.measures ? ', measures watts' : ', on/off only'}${f.parts.length
            ? `<div class="muted" style="font-size:var(--f1)">${f.parts.map(esc).join(', ')}</div>`
            : ''}`
          : 'no relays or power meters'
      const kind = f.kind === 'homekit'
        ? 'HomeKit firmware'
        : f.gen
          ? `Gen${f.gen}`
          : ''
      const addr = `${esc(f.host)}${f.host !== f.ip
        ? `<div class="muted" style="font-size:var(--f1)">${esc(f.ip)}</div>`
        : ''}`
      const act = st.added
        ? `<span class="muted">Added</span>${st.canName
          ? ` <button class="btn btn-link btn-sm" data-usename="${esc(f.ip)}" data-to="${esc(f.host)}" title="Keep working when the router gives it a new address">Use its name</button>`
          : ''}`
        : f.password
          ? ''
          : `<button class="btn btn-link btn-sm" data-addfound="${esc(f.host)}">Add</button>`
      return `<tr><td>${esc(f.name || f.app || f.model || 'Shelly')}${st.meter ? ' <span class="pill">whole-house meter</span>' : ''}<div class="muted" style="font-size:var(--f1)">${esc([f.model, kind].filter(Boolean).join(' · '))}</div></td><td>${what}</td><td>${addr}</td><td class="actions">${act}</td></tr>`
    }).join('')
    const fresh = F.filter(f => !f.password && !foundState(f).added)
    put(
      '#found',
      `<p style="margin:.5rem 0 .3rem">Found ${F.length} Shelly${F.length === 1
        ? ''
        : 's'} at ${FOUND.scanned} addresses on ${nets}${fresh.length
        ? `, ${fresh.length} not added yet`
        : ', all added'}.
        ${fresh.length > 1
    ? `<button class="btn btn-primary btn-sm" id="addAllFound">Add all ${fresh.length}</button>`
    : ''} <button class="btn btn-link btn-sm" id="closeFound">Close</button></p>
      <div class="scroll"><table><thead><tr><th>Shelly</th><th>What it gives</th><th>Address</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="help" style="margin:.3rem 0 0">A .local name is used where the Shelly has one that works from this computer, so it keeps working when your router gives it a new address.</p>`,
    )
  }
  async function doFind() {
    finding = true
    renderFound()
    $('#findShellys').disabled = true
    try {
      FOUND = await call('shellyFind')
    } catch (e) {
      if (!e.shown) {
        HB.toast.error(e.message, 'Find Shellys')
      }
    } finally {
      finding = false
      $('#findShellys').disabled = false
      renderFound()
    }
  }

  // how well recognition did on a recording: your plugs' switches are the answer key
  let SCORE = null
  let scoring = null
  const notLearnedHtml = list => (list?.length
    ? `<p style="margin:.5rem 0 .3rem"><b>Not learned</b>, so not in the score: ${list.map(d => `${esc(d.device)} (${d.switches} switch${d.switches === 1
      ? ''
      : 'es'})`).join(', ')}. Too few of their switches in the first half could be told apart from the rest.</p>`
    : '')
  function scoreHtml() {
    if (scoring) {
      return '<p class="muted" data-score>Checking the recording…</p>'
    }

    if (!SCORE) {
      return ''
    }

    const s = SCORE.r
    if (!s.switches) {
      return `<div data-score><p>Not enough to check: it needs a Shelly or Matter device that measures its own watts, switching at least twice in the first half of the recording and again in the second.</p>${notLearnedHtml(s.notLearned)}</div>`
    }

    return `<div data-score style="margin-top:.5rem"><p style="margin-bottom:.3rem"><b>${s.right} of ${s.switches}</b> switches went to the right appliance (${s.share}%). Wrong: ${s.wrong}. Not recognised: ${s.unclaimed}. Missed: ${s.missed}.${s.extra
      ? ` Other switches wrongly given to these appliances: ${s.extra}.`
      : ''}</p>
      <div class="scroll"><table><thead><tr><th>Device</th><th class="num">Right</th><th class="num">Wrong</th><th class="num">Not recognised</th><th class="num">Missed</th></tr></thead><tbody>${s.devices.map(d => `<tr><td>${esc(d.device)}</td><td class="num">${d.right}</td><td class="num">${d.wrong}</td><td class="num">${d.unclaimed}</td><td class="num">${d.missed}</td></tr>`).join('')}</tbody></table></div>
      ${notLearnedHtml(s.notLearned)}
      <div class="help">Appliances are named from the first half of the recording and checked on the second, without using your own names.</div></div>`
  }
  async function doScore(name) {
    if (scoring) {
      return
    }

    scoring = name
    SCORE = null
    renderSettings()
    try {
      SCORE = { r: await call('recScore', { name }) }
    } catch (e) {
      if (!e.shown) {
        HB.toast.error(e.message, 'Shelly Home Energy')
      }
    } finally {
      scoring = null
      renderSettings()
    }
  }
  // Record readings: a day of the meter's readings and the devices' changes, to tune how appliances are found on real data
  function recCard() {
    const R = V.rec
    if (!R || !V.settings.features.advanced) {
      return ''
    }
    const kb = n => (n >= 1048576
      ? `${(n / 1048576).toFixed(1)} MB`
      : `${Math.max(1, Math.round(n / 1024))} KB`)
    const nice = n => n.replace(/^rec-|\.jsonl\.gz$/g, '').replace(/^(\d{4}-\d\d-\d\d)-(\d\d)(\d\d)(\d\d)?$/, (_, d, h, m, s) => `${d} ${h}:${m}${s
      ? `:${s}`
      : ''}`)
    return sec(
      'Record readings',
      'A day or a week of readings, to check and tune how appliances are found.',
      'Every reading of the whole-house meter and every change of your Shellys and Matter devices. The copy kept on the Homebridge computer has your devices\' names; a download never does (devices are numbered, with only the kind of appliance each one powers) and never has addresses or rooms. An AI chat can then tell you what it shows: the steps are below once a recording has finished.',
      `
      ${R.on
    ? `<p>Recording since ${new Date(R.start).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}, until ${new Date(R.until).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}. <button class="btn btn-outline-secondary btn-sm" id="recStop">Stop now</button></p>`
    : `<div class="gap"><button class="btn btn-outline-secondary btn-sm" id="recStart" data-rec="24">Record 24 hours</button><button class="btn btn-outline-secondary btn-sm" data-rec="168">Record 7 days</button></div><div class="help">A normal day is best, and a week catches wash days too. A week takes about ${Math.ceil(R.weekBytes / 1e6)} MB. It carries on after a restart.</div>`}
      ${
  R.list.length
    ? `<div class="scroll" style="margin-top:.4rem"><table><tbody>${R.list.map(f => `<tr><td>${esc(nice(f.name))}${f.recording ? ' <span class="pill on">recording</span>' : ''}</td><td class="num">${kb(f.size)}</td><td class="actions">${f.recording
      ? ''
      : `<button class="btn btn-link btn-sm" data-recscore="${esc(f.name)}" title="How often each switch went to the right appliance">Check recognition</button><button class="btn btn-link btn-sm" data-recdl="${esc(f.name)}">Download</button><button class="btn btn-link btn-sm" data-recrm="${esc(f.name)}" title="Delete">✕</button>`}</td></tr>`).join('')}</tbody></table></div>
        <div class="help">Kept in ${esc(R.folder)} (the newest 5). The Homebridge UI may not let the browser download it; the web page does.</div>`
    : ''
  }
      ${scoreHtml()}${R.list.some(f => !f.recording)
    ? recSteps()
    : ''}`,
    )
  }
  // what to do with a downloaded recording: unzip it and give it to an AI chat with this prompt
  const REC_PROMPT = `I've attached a recording from my home energy monitor: a Shelly EM whole-house meter read every second, plus the smart plugs and switches it also reads. It's a text file of JSON lines.

The first line is a header: "start" is when it began (ms since 1970, UTC), "tzOffsetMin" is my time zone's offset from UTC in minutes (add it to get my local time), "threshold" is the smallest power step in watts the monitor pays attention to, and "format" describes the lines that follow:
- ["m", time, watts, reactive]: the whole house's power, once a second (reactive power in VAR, or null).
- ["g", time]: nothing was recorded between the line before and this one (a restart).
- ["d", time, device, kind, on, watts, type]: a plug or switch the monitor reads directly changed. Devices are numbered; "kind" (given the first time only) is the kind of appliance it powers where I've said, e.g. "kettle".

Please work it out from the data only, using my local time:
1. The recording in brief (say how long it is): total kWh, kWh a day, the always-on (base) load in watts, the peak and when it happened.
2. The appliances you can pick out from the whole-house power that the numbered devices don't explain: for each, its likely kind (going by its watts, how long it runs, how often, the shape of its switch-on and the time of day, e.g. a fridge cycling, a kettle, an oven, a dryer, a heat pump), its typical watts, run length, runs a day and kWh, and how sure you are.
3. What the numbered devices used.
4. Anything unusual: high standby, something running all night, a fridge or freezer that runs more than it should.
5. The three changes that would save the most, with the kWh each would save in a year.
Keep it short, and say when the data isn't enough to tell.`
  function recSteps() {
    return `<div class="note recsteps"><b>What to do with a recording</b>
      <ol><li>Download it with <b>Download</b> above.</li><li>Unzip it: double-click it (on a Mac or Windows). That gives a text file ending .jsonl. If your AI chat won't take that, rename it to end in .txt.</li>
        <li>Open an AI chat (Claude or another), attach the file and paste this prompt:</li></ol>
      <textarea class="form-control" id="recPrompt" readonly rows="6" spellcheck="false">${esc(REC_PROMPT)}</textarea>
      <div class="gap" style="margin-top:.4rem"><button class="btn btn-outline-secondary btn-sm" id="recCopy">Copy the prompt</button><span class="help">A download has no names, ids or addresses: devices are numbered, with only the kind of appliance each one powers.</span></div></div>`
  }
  async function recDownload(name) {
    try {
      const s = await HB.request('/rec/start', { name })
      if (!s.ok) {
        throw new Error(s.error)
      }
      let b64 = ''
      for (let i = 0; i < s.n; i++) b64 += await HB.request('/rec/piece', { id: s.id, i })
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      saveFile(name, bytes, 'application/gzip')
    } catch (e) {
      HB.toast.error(e.message, 'Recording')
    }
  }

  // ---------- actions ----------
  // a tap on the energy flow says what that band is
  document.addEventListener('click', (ev) => {
    const f = ev.target.closest('[data-flow]')
    if (f) {
      $('#flowPick').textContent = f.getAttribute('data-flow')
    }
  })
  document.addEventListener('click', async (ev) => {
    const et = ev.target.closest('[data-etab], [data-tohours]')
    if (et) {
      etab = et.dataset.etab || 'clean'
      try {
        localStorage.setItem(ETAB_KEY, etab)
      } catch {}
      showTab()
      if (!et.dataset.etab) {
        if (isFolded('summary')) {
          toggleFold('summary')
        }
        $('#energyBox').scrollIntoView({ block: 'start' })
      }
      return renderWeek() // drawn for the width it has, which it only has once it shows
    }
    const fh = ev.target.closest('[data-fold]')
    if (fh) {
      return toggleFold(fh.dataset.fold)
    }

    if (ev.target.closest('[data-recentmore]')) {
      allRecent = !allRecent
      return renderRecent()
    }
    const wm = ev.target.closest('[data-wkmode]')
    if (wm) {
      wkMode = wm.dataset.wkmode
      try {
        localStorage.setItem(WK_KEY, wkMode)
      } catch {}
      return renderWeek()
    }
    const RO = () => [...V.settings.rooms].sort(roomSort)
    const ru = ev.target.closest('[data-roomup],[data-roomdown]')
    if (ru) {
      const R = RO()
      const i = +(ru.dataset.roomup ?? ru.dataset.roomdown)
      const j = ru.dataset.roomup != null
        ? i - 1
        : i + 1
      if (j < 0 || j >= R.length) {
        return
      }
      [R[i], R[j]] = [R[j], R[i]]
      await act('roomOrder', { rooms: R })
      return
    }
    const rr = ev.target.closest('[data-roomren]')
    if (rr) {
      const from = rr.dataset.roomren
      const to = await ask(rr, `Rename "${from}" to:`, { input: from, ok: 'Rename' })
      if (to == null || !to.trim() || to.trim() === from) {
        return
      }
      const merge = V.settings.rooms.includes(to.trim())
      if (
        merge
        && !(await ask(rr, `There's already a room called "${to.trim()}". Put everything in "${from}" into it?`, {
          ok: 'Make them one',
        }))
      ) {
        return
      }
      await act(
        'roomRename',
        {
          from,
          to: to.trim(),
        },
        merge
          ? `"${from}" is now part of "${to.trim()}"`
          : `Renamed to "${to.trim()}"`,
      )
      return
    }
    const rm = ev.target.closest('[data-roomrm]')
    if (rm) {
      const r = rm.dataset.roomrm
      const k = V.sigs.filter(s => (s.room || '') === r).length
      if (
        !(await ask(rm, k
          ? `Remove "${r}"? Its ${plural(k, 'appliance')} will have no room.`
          : `Remove "${r}"?`, {
          ok: 'Remove',
          danger: true,
        }))
      ) {
        return
      }
      await act('roomRemove', { name: r }, `Removed "${r}"`)
      return
    }
    if (ev.target.id === 'roomAdd') {
      const v = $('#roomNew').value.trim()
      if (!v) {
        return HB.toast.error('Type the room\'s name', 'Shelly Home Energy')
      }
      if ((await act('roomAdd', { name: v }, `Added "${v}"`)) !== undefined) {
        $('#roomNew').value = ''
      }
      return
    }
    const tg = ev.target.closest('[data-todogone]')
    const at = ev.target.closest('[data-addtap]')
    if (at) {
      return act('editSig', { id: at.dataset.addtap, tap: true }, 'Added. It shows in Apple Home in a moment')
    }
    if (tg?.dataset.todogone.startsWith('tap:')) { // not wanted: not asked again
      return act('editSig', {
        id: tg.dataset.todogone.slice(4),
        tap: false,
      })
    }
    if (tg) {
      const o = todoGone()
      o[tg.dataset.todogone] = Date.now()
      try {
        localStorage.setItem(TODO_KEY, JSON.stringify(o))
      } catch {}
      $('#todo')._html = null
      return renderToday()
    }
    const su = ev.target.closest('[data-setuptoggle]')
    if (su) {
      try {
        localStorage.setItem(SETUP_KEY, su.getAttribute('aria-expanded') === 'true'
          ? '0'
          : '1')
      } catch {}
      return renderToday()
    }
    if (ev.target.closest('[data-setupdone]')) {
      try {
        localStorage.setItem('home-energy-setup-done', '1')
      } catch {}
      $('#todo')._html = null
      return renderToday()
    }
    if (ev.target.closest('[data-adddev]')) {
      openSec('sec-appl')
      addDev(true)
      return $('#shellyAdd').focus()
    }
    if (ev.target.closest('[data-devproblems]') || ev.target.closest('[data-goto="devprob"]')) {
      return showProblems()
    }
    const link = ev.target.closest('[data-goto]')
    if (link) {
      return link.dataset.goto.startsWith('card-')
        ? openCard(link.dataset.goto)
        : openSec(link.dataset.goto)
    }
    const clr = ev.target.closest('[data-clearf]')
    if (clr) {
      const a = clr.dataset.clearf === 'a'
      for (const id of a
        ? ['aq', 'aroom', 'ashow']
        : ['dq', 'dshow']) {
        F[id] = ''
        $(`#${id}`).value = ''
      }
      saveF()
      return a
        ? renderAppl()
        : renderDev()
    }
    if (ev.target.id === 'recCopy') {
      // the clipboard can be blocked in the Homebridge UI's frame: then the text is selected to copy by hand
      const ta = $('#recPrompt')
      let ok = false
      try {
        await navigator.clipboard.writeText(ta.value)
        ok = true
      } catch {
        ta.focus()
        ta.select()
        try {
          ok = document.execCommand('copy')
        } catch {}
      }
      return ok
        ? HB.toast.success('Prompt copied', 'Shelly Home Energy')
        : HB.toast.error(
            'Copying isn\'t allowed here: the prompt is selected, so press ⌘C or Ctrl+C.',
            'Shelly Home Energy',
          )
    }
    if (ev.target.closest('[data-roomsedit]')) {
      // Edit rooms / Done: while editing, the whole list (no filters) and every room, empty ones too
      roomsEditing = !roomsEditing
      if (roomsEditing) {
        for (const id of ['aq', 'aroom', 'ashow']) {
          F[id] = ''
          $(`#${id}`).value = ''
        }
        saveF()
      }
      $('#appl')._html = null
      return renderAppl()
    }
    const b = ev.target.closest('button')
    if (!b || b.closest('.ask')) {
      return
    }
    const d = b.dataset
    if (d.edit) {
      editing = editing === d.edit
        ? null
        : d.edit
      naming = null
      otherDraft = null
      renderAppl()
    } else if (d.cancel !== undefined) {
      editing = null
      naming = null
      renderAppl()
      renderPat()
    } else if (d.save) {
      const f = $(`[data-form="${d.save}"]`)
      const g = k => f.querySelector(`[data-f="${k}"]`)?.value
      const st = g('steady')
      const room = roomOf(`ed-${d.save}`)
      if (room === null) {
        return HB.toast.error('Type the new room\'s name', 'Shelly Home Energy')
      }
      const o = {
        id: d.save,
        name: g('name'),
        icon: $(`#ic-${d.save}`).value || null,
        room,
        exposed: g('exposed') === '1',
        steadyOutlet: st === 'always'
          ? true
          : st === 'idle'
            ? 'idle'
            : false,
        steadyIdleMin: +g('idle') || 10,
        statusType: g('status'),
        tap: g('status') === 'none' && f.querySelector('[data-f="status"]').dataset.chosen
          ? false
          : undefined,
        statusCount: +g('count') || 1,
        alertLong: !!f.querySelector('[data-f="alertLong"]')?.checked,
        alertDone: !!f.querySelector('[data-f="alertDone"]')?.checked,
        leftMin: +g('leftMin') || 0,
        ...(f.querySelector('[data-f="alertQuiet"]')
          ? { alertQuiet: f.querySelector('[data-f="alertQuiet"]').checked }
          : {}),
      }
      const vb = f.querySelector('[data-f="variable"]')
      if (vb) {
        o.variable = vb.checked
      }
      if (g('runW') != null) {
        o.runW = g('runW') === ''
          ? null
          : +g('runW')
      }
      if (g('finishMin') != null) {
        o.finishMin = g('finishMin') === ''
          ? null
          : +g('finishMin')
      }
      // renamed to an appliance that already exists (a spa's heater named separately from its pump): offer to make them one
      // names are unique per room: "Downlights" can be in two rooms; only the same name in the same room is the same appliance
      const me = V.sigs.find(x => x.id === d.save)
      const other = V.sigs.find(
        x =>
          x.id !== d.save
          && x.name.trim().toLowerCase()
          === String(o.name || '')
            .trim()
            .toLowerCase()
            && (x.room || '') === (o.room ?? me.room ?? ''),
      )
      if (other) {
        if (me.devId || other.devId) {
          return HB.toast.error(
            `There's already an appliance called "${other.name}" in ${other.room || 'No room'}. Give it another room, or to count two devices as one, open "${other.name}" and use "Add another device to it".`,
            'Shelly Home Energy',
          )
        }
        if (
          !(await ask(
            b,
            `There's already an appliance called "${other.name}". Make "${me.name}" part of it? Its runs and energy move to "${other.name}"; where it runs while "${other.name}" is running, it counts as part of that run (a spa's heater during its pump's run, say). "${me.name}" and its Apple Home tiles are removed.`,
            { ok: 'Make them one' },
          ))
        ) {
          return
        }
        if (
          (await act('mergeSig', { from: me.id, into: other.id }, `"${me.name}" is now part of "${other.name}"`))
          !== undefined
        ) {
          editing = null
          renderAppl()
        }
        return
      }
      if ((await act('editSig', o, 'Saved')) === undefined) {
        return
      }
      if (g('estW') != null) {
        await act('estWatts', {
          id: d.save,
          watts: g('estW') === ''
            ? null
            : +g('estW'),
        })
      }
      editing = null
      renderAppl()
    } else if (d.untrack) {
      if (
        await ask(
          b,
          'Stop tracking its device? The appliance keeps its history and is recognised from whole-house steps again.',
          { ok: 'Stop tracking' },
        )
      ) {
        await act('untrack', { id: d.untrack }, 'Stopped tracking')
        editing = null
        renderAppl()
      }
    } else if (d.forget) {
      const s = V.sigs.find(x => x.id === d.forget)
      if (
        s
        && (await ask(
          b,
          `Forget "${s.name}"? Its tiles leave Apple Home (with any automations that use them) and its steps go back to unnamed. Its energy stays in the daily totals.`,
          { ok: 'Forget', danger: true },
        ))
      ) {
        await act('forgetSig', { id: d.forget }, 'Forgotten')
        editing = null
        renderAppl()
      }
    } else if (d.name) {
      naming = naming === d.name
        ? null
        : d.name
      editing = null
      renderPat()
      setTimeout(() => $('#nmName')?.focus(), 50)
    } else if (d.doname) {
      const name = $('#nmName').value.trim()
      if (!name) {
        return HB.toast.error('Give it a name', 'Shelly Home Energy')
      }
      const room = roomOf('nm')
      if (room === null) {
        return HB.toast.error('Type the new room\'s name', 'Shelly Home Energy')
      }
      if (
        (await act(
          'nameCluster',
          {
            key: d.doname,
            name,
            icon: $('#nmIcon').value || null,
            room,
            tap: tapWanted('nmName nmIcon'),
          },
          `Named "${name}"`,
        )) !== undefined
      ) {
        naming = null
        renderPat()
        renderAppl()
      }
    } else if (d.yes) {
      const p = V.patterns.find(x => x.key === d.yes)
      if (p?.suggestion) {
        const had = p.suggestion.sig
        const id = await act(
          'nameCluster',
          {
            key: p.key,
            name: p.suggestion.name,
            icon: p.suggestion.icon,
            sigId: had || null,
          },
          `Named "${p.suggestion.name}"`,
        )
        if (!had) {
          tapToo(id)
        }
      }
    } else if (d.no) {
      const p = V.patterns.find(x => x.key === d.no)
      if (p?.suggestion) {
        await act('dismiss', { name: p.suggestion.name, w: p.mean })
      }
    } else if (d.track) {
      const dv = V.devices.find(x => x.id === d.track)
      if (!dv) {
        return
      }
      let watts = null
      if (typeof dv.watts !== 'number') {
        const est = dv.est?.w
        const a = await ask(
          b,
          `"${dv.name}" doesn't measure its own power. Watts it uses when on${est
            ? ` (learned: about ${Math.round(est)} W; leave empty to use that)`
            : ''}:`,
          {
            input: '',
            placeholder: est
              ? String(Math.round(est))
              : 'watts',
            ok: 'Track',
          },
        )
        if (a === null) {
          return
        }
        if (a.trim()) {
          watts = +a.trim()
        } else if (!est) {
          return HB.toast.error('No learned figure yet: type its watts.', 'Shelly Home Energy')
        }
      }
      tapToo(await act('track', { devId: dv.id, watts }, `Tracking "${dv.name}"`))
    } else if (d.combine) {
      const sel = $(`[data-combinesel="${d.combine}"]`)
      const dv = V.devices.find(x => x.id === sel?.value)
      const s = V.sigs.find(x => x.id === d.combine)
      if (!dv) {
        return HB.toast.error('Choose the device to add first', 'Shelly Home Energy')
      }
      let watts = null
      if (typeof dv.watts !== 'number' && s.estimated && !dv.est?.w) {
        const a = await ask(
          b,
          `"${dv.name}" only switches on and off, and no watts are learned for it yet. Watts it uses when on:`,
          { input: '', placeholder: 'watts', ok: 'Add' },
        )
        if (a === null) {
          return
        }
        if (!(+a > 0)) {
          return HB.toast.error('Type its watts', 'Shelly Home Energy')
        }
        watts = +a
      }
      if (
        (await act('combine', { id: d.combine, devId: dv.id, watts }, `${dv.name} added to "${s.name}"`)) !== undefined
      ) {
        document.activeElement?.blur?.()
        renderAppl()
      } // the open panel shows its devices now
    } else if (d.separate) {
      const s = V.sigs.find(x => x.id === d.sig)
      const x = s?.devs.find(y => y.id === d.separate)
      if (
        await ask(
          b,
          `Take ${x?.name || 'this device'} out of "${s?.name}"? ${s?.devs.length > 1
            ? 'The other devices stay part of it.'
            : ''} What it learned about its runs starts again.`,
          { ok: 'Take it out' },
        )
      ) {
        if ((await act('separate', { id: d.sig, devId: d.separate }, 'Taken out')) !== undefined) {
          document.activeElement?.blur?.()
          if (!V.sigs.find(x => x.id === d.sig)?.devId) {
            editing = null
          }
          renderAppl()
        }
      }
    } else if (d.dolink) {
      const sel = $(`[data-link="${d.dolink}"]`)
      const dv = V.devices.find(x => x.id === sel?.value)
      const s = V.sigs.find(x => x.id === d.dolink)
      if (!dv) {
        return HB.toast.error('Choose its device first', 'Shelly Home Energy')
      }
      let watts = null
      if (typeof dv.watts !== 'number') {
        // the device's own learned figure if it has one; otherwise what the appliance learned from whole-house steps, filled in
        const est = dv.est?.w
        const fromSteps = !est && s.watts > 0
          ? Math.round(s.watts)
          : null
        const a = await ask(
          b,
          `"${dv.name}" only switches on and off, so its watts come from ${est
            ? `what it learned: about ${Math.round(est)} W (leave empty to keep learning it, or type a figure)`
            : fromSteps
              ? `"${s.name}": about ${fromSteps} W learned from your meter (change it if you know better)`
              : 'you: type how many watts it uses when on'}.`,
          {
            input: fromSteps
              ? String(fromSteps)
              : '',
            placeholder: est
              ? String(Math.round(est))
              : 'watts',
            ok: 'Link',
          },
        )
        if (a === null) {
          return
        }
        if (a.trim()) {
          watts = +a.trim()
          if (!(watts > 0)) {
            return HB.toast.error('Type its watts as a number, like 300.', 'Shelly Home Energy')
          }
        } else if (!est) {
          return HB.toast.error('Type how many watts it uses when on, then press Link.', 'Shelly Home Energy')
        }
      }
      if (
        (await act('track', { devId: dv.id, watts, sigId: d.dolink }, `"${s.name}" is now measured by ${dv.name}`))
        !== undefined
      ) {
        editing = null
        renderAppl()
      }
    } else if (d.cyname) {
      const n = await ask(b, 'Name for this cycle', { input: d.cur, placeholder: 'Eco', ok: 'Rename' })
      if (n?.trim()) {
        await act('nameCycle', {
          id: d.sig,
          prog: d.cyname,
          name: n.trim(),
        }, 'Renamed')
      }
    } else if (d.cyforget) {
      if (
        await ask(b, 'Forget this cycle and the runs it was learned from? It\'s learned again if it runs again.', {
          ok: 'Forget',
          danger: true,
        })
      ) {
        await act('forgetCycle', { id: d.sig, prog: d.cyforget }, 'Forgotten')
      }
    } else if (d.forgetlearn) {
      if (
        await ask(
          b,
          'Forget the running level and finish wait learned for this appliance? It goes back to the defaults (5 W, and 5 minutes, or 30 for a washing machine, dishwasher, dryer or bread maker) and learns again from its next runs.',
          { ok: 'Forget' },
        )
      ) {
        await act('forgetLearned', { id: d.forgetlearn }, 'Forgotten')
        renderAppl()
      }
    } else if (d.keep) {
      if ((await act('keepSteps', { id: d.keep }, 'Kept on steps')) !== undefined) {
        editing = null
        renderAppl()
      }
    } else if (d.tipno) {
      await act('dismissTip', { key: d.tipno })
    } else if (d.tipdone) {
      if ((await act('tipDone', { key: d.tipdone }, 'Noted. What changed shows in about two weeks')) !== undefined) {
        renderOutcomes()
      }
    } else if (d.tipundone) {
      await act('tipUndone', { key: d.tipundone })
      renderOutcomes()
    } else if (d.tipsmore !== undefined) {
      allTips = !allTips
      renderTips()
    } else if (d.tipsall !== undefined) {
      await act('dismissTip', {})
    } else if (d.hide) {
      await act('hideDevice', { id: d.hide, hide: true })
    } else if (d.unhide) {
      await act('hideDevice', { id: d.unhide, hide: false })
    } else if (d.allfound !== undefined) {
      allFound = !allFound
      renderPat()
    } else if (d.showhidden !== undefined) {
      showHidden = !showHidden
      renderPat()
    } else if (d.estreset) {
      if (await ask(b, 'Forget the readings learned for this device?', { ok: 'Forget them' })) {
        await act('estReset', { devId: d.estreset })
      }
    } else if (d.shrm) {
      if (
        await ask(
          b,
          `Stop reading the Shelly at ${d.shrm}? Appliances tracked through it stop getting readings until you track them again or add it back.`,
          { ok: 'Remove', danger: true },
        )
      ) {
        await act('setSettings', {
          shellyHosts: V.settings.shellyHosts.filter(h => h !== d.shrm),
        }, 'Removed')
      }
    } else if (d.mretry) {
      const code = await ask(b, 'Turn on pairing mode for the device in the Home app again, and paste the new code:', {
        input: '',
        placeholder: '1234-567-8901',
        ok: 'Pair',
      })
      if (code) {
        await act('matterRetry', { id: d.mretry, code }, 'Pairing…')
      }
    } else if (d.mremove) {
      const m = V.matter.find(x => x.id === d.mremove)
      if (
        m
        && (await ask(
          b,
          `Remove "${m.name}"? This plugin leaves the device; it stays in Apple Home. Appliances it measured go back to being recognised from steps.`,
          { ok: 'Remove', danger: true },
        ))
      ) {
        await act('matterRemove', { id: m.id }, 'Removed')
      }
    } else if (d.delper && d.of === 'q') {
      trialDraft = readTrial()
      trialDraft.tariff.periods.splice(+d.delper, 1)
      renderTrial(true)
    } else if (d.delper) {
      planDraft = readPlan()
      planDraft.periods.splice(+d.delper, 1)
      renderPlan(true)
    } else if (d.days) {
      sumDays = +d.days
      renderSummary()
    } else if (d.sumby) {
      sumBy = d.sumby
      renderSummary()
    } else if (d.impbk) {
      if (
        await ask(b, 'Import this backup? Appliances and history from it replace what came from any earlier import.', {
          ok: 'Import',
        })
      ) {
        await doImport(() => call('importBackup', { name: d.impbk }))
      }
    } else if (b.id === 'saveMeter') {
      try {
        await call('setSettings', {
          em: {
            host: $('#emHost').value.trim(),
            channel: $('#emChannel').value,
          },
          threshold: +$('#threshold').value || 40,
        })
        await saveConfigHost($('#emHost').value.trim())
        $('#meterMsg').textContent = ''
        saved('card-meter')
        HB.toast.success('Saved', 'Whole-house meter')
        await refresh(true)
      } catch (e) {
        if (!e.shown) {
          HB.toast.error(e.message)
        }
      }
    } else if (b.id === 'saveMtr') {
      try {
        await call('setSettings', {
          homeMeter: { on: $('#mtrOn').checked, name: $('#mtrName').value.trim() || 'Home Meter' },
        })
        $('#mtrMsg').textContent = ''
        saved('card-mtr')
        HB.toast.success('Saved', 'Whole-home meter')
        await refresh(true)
      } catch (e) {
        if (!e.shown) {
          HB.toast.error(e.message)
        }
      }
    } else if (b.id === 'wxFind') {
      try {
        $('#wxMsg').textContent = 'Looking…'
        wxFound = await call('weatherFind', { name: $('#wxTown').value }, true)
        $('#wxMsg').textContent = wxFound.length ? 'Choose your town, tick the box and save.' : 'No town by that name.'
        wxOptions()
      } catch (e) {
        $('#wxMsg').textContent = e.message
      }
    } else if (d.spday) {
      spWhen = d.spday
      spOut()
    } else if (b.id === 'spFind') {
      try {
        $('#spMsg').textContent = 'Looking…'
        spFound = await call('weatherFind', { name: $('#spTown').value }, true)
        $('#spMsg').textContent = spFound.length ? 'Choose your town, then press Work it out.' : 'No town by that name.'
        spOptions()
      } catch (e) {
        $('#spMsg').textContent = e.message
      }
    } else if (b.id === 'spAddRoof') {
      if (!spRoofs.length) {
        $('#spKw').value = spBox(+$('#spSize').value) // what was typed for the whole quote, to share out
      }
      spRoofs = [
        ...spTyped().slice(1),
        { facing: '', tilt: 25, kw: 0 },
      ]
      spDrawRoofs()
      $('#card-sunplan').classList.add('dirty')
    } else if (d.sprofdel) {
      spRoofs = spTyped().slice(1).filter((_, i) => i !== +d.sprofdel)
      spDrawRoofs()
      $('#card-sunplan').classList.add('dirty')
    } else if (b.id === 'spGo') {
      const roofs = spRoofs.length
        ? spTyped()
        : []
      const p = spFound[+$('#spPlace').value]
      const box = id => +$(`#${id}`).value || 0
      if (!p || $('#spPlace').value === '') {
        $('#spMsg').textContent = 'Find your town first.'
      } else if (roofs.some(r => !r.kw)) {
        $('#spMsg').textContent = `Type the ${spW ? 'panels' : 'kW of panels'} on each roof, or remove the roof.`
      } else if (!$('#spTaxIncl').checked && !box('spTax')) {
        $('#spMsg').textContent = 'Type the tax to add, or tick that the prices include it.'
      } else if ((await act('solarPlanSet', {
        on: true,
        ...p,
        facing: $('#spFacing').value,
        tilt: +$('#spTilt').value,
        net: $('#spNet').value === '1',
        sell: box('spSell'),
        size: box('spSize'),
        watts: spW && (roofs.length || box('spCount'))
          ? spW
          : 0,
        inverter: box('spInv'),
        price: box('spPrice'),
        rebate: box('spRebate'),
        battery: spRound((box('spBats') || 1) * box('spBat')),
        batteries: box('spBats') || 1,
        batteryPrice: box('spBatPrice'),
        together: box('spBoth'),
        tax: $('#spTaxIncl').checked
          ? 0
          : box('spTax'),
        roofs,
      }, 'Saved')) !== undefined) {
        $('#spMsg').textContent = ''
        saved('card-sunplan')
        await refresh(true)
        await renderSunPlan(true)
      }
    } else if (b.id === 'spOff') {
      if ((await act('solarPlanSet', { on: false }, 'Turned off')) !== undefined) {
        saved('card-sunplan')
        await refresh(true)
        await renderSunPlan(true)
      }
    } else if (b.id === 'czFind') {
      try {
        $('#czMsg').textContent = 'Looking…'
        zoneFound = await call('zoneFind', { name: $('#czName').value }, true)
        $('#czMsg').textContent = zoneFound.length ? 'Choose the region shown beside your key, paste the key and save.' : 'No region by that name.'
        zoneOptions()
      } catch (e) {
        $('#czMsg').textContent = e.message
      }
    } else if (b.id === 'czForget') {
      if (await ask(b, 'Forget the saved key? The cleaner hours stop until you add one again.', { ok: 'Forget' })) {
        await act('setSettings', {
          clean: { forgetKey: true },
        }, 'Forgotten')
        $('#card-clean')._init = false
        saved('card-clean')
        await refresh(true)
      }
    } else if (b.id === 'saveClean') {
      if ((await act('setSettings', {
        clean: {
          ...(zoneFound[+$('#czZone').value] || {}),
          key: $('#czKey').value,
          tile: $('#czTile').checked,
        },
      }, 'Saved')) !== undefined) {
        $('#czKey').value = ''
        $('#czMsg').textContent = ''
        saved('card-clean')
        await refresh(true)
        renderSummary()
        renderForecast(true)
      }
    } else if (b.id === 'saveSolar') {
      if (await act('setSettings', {
        solar: { rate: +$('#solRate').value || 0, gen: $('#solGen').value, flip: $('#solFlip').checked },
      }, 'Saved')) {
        saved('card-solar')
      }
    } else if (b.id === 'saveWeather') {
      try {
        const p = wxFound[+$('#wxPlace').value]
        await call('setSettings', {
          weather: {
            on: $('#wxOn').checked,
            ...(p || {}),
          },
        })
        $('#wxMsg').textContent = ''
        saved('card-weather')
        HB.toast.success('Saved', 'Weather')
        await refresh(true)
        await renderForecast(true)
      } catch (e) {
        if (!e.shown) {
          HB.toast.error(e.message)
        }
      }
    } else if (b.id === 'addBill') {
      const ok = await act('addBill', {
        from: $('#billFrom').value,
        to: $('#billTo').value,
        cost: +$('#billCost').value,
        kwh: +$('#billKwh').value,
      }, 'Added')
      if (ok !== undefined) {
        saved('card-bill')
        for (const id of [
          'billFrom',
          'billTo',
          'billCost',
          'billKwh',
        ]) {
          $(`#${id}`).value = ''
        }
        await renderBills(true)
      }
    } else if (b.id === 'useCancel') {
      useFile = null
      renderUsePreview()
    } else if (b.id === 'useSave') {
      try {
        const r = await readUseFile(choice(), true)
        useDays = Object.fromEntries(Object.entries(r.days).map(([k, x]) => [k, x.kwh]))
        useFile = null
        renderUsePreview()
        await renderUse()
        HB.toast.success('Compared with the plugin\'s readings', 'Usage file')
        fillBillKwh()
        await refresh(true)
      } catch (e) {
        HB.toast.error(e.message, 'Usage file')
      }
    } else if (b.id === 'useClear') {
      if (await ask(b, 'Remove the power company\'s figures?', { ok: 'Remove' })) {
        useDays = {}
        await act('usageClear', {}, 'Removed')
        await renderUse()
      }
    } else if (b.dataset.delbill) {
      const [from, to] = b.dataset.delbill.split('|')
      if (await ask(b, 'Remove this bill?', { ok: 'Remove' })) {
        await act('removeBill', { from, to }, 'Removed')
        await renderBills(true)
      }
    } else if (b.id === 'firstSetup') {
      firstSetup()
    } else if (d.rec) {
      await act('recStart', { hours: +d.rec }, +d.rec > 24
        ? 'Recording for 7 days'
        : 'Recording for 24 hours')
    } else if (b.id === 'recStop') {
      await act('recStop', {}, 'Recording stopped')
    } else if (d.recdl) {
      recDownload(d.recdl)
    } else if (d.recscore) {
      doScore(d.recscore)
    } else if (d.right) {
      await act('answerStep', { id: d.right, sigId: d.sig }, 'Noted')
    } else if (d.wrong) {
      wrongFor = d.wrong
      renderRecent()
      $(`[data-answer="${d.wrong}"]`)?.focus()
    } else if (d.forgetcircuit) {
      await act('forgetCircuit', { id: d.forgetcircuit }, 'Forgotten')
    } else if (d.recrm) {
      if (await ask(b, 'Delete this recording?', { ok: 'Delete', danger: true })) {
        await act('recRemove', { name: d.recrm }, 'Deleted')
      }
    } else if (b.id === 'findShellys') {
      doFind()
    } else if (b.id === 'addDevBtn') {
      addDev()
    } else if (b.id === 'recentBtn' || b.id === 'recentClose') {
      recentOpen = b.id === 'recentBtn' && !recentOpen
      wrongFor = null
      renderRecent()
    } else if (b.id === 'teachBtn') {
      teachOpen = !teachOpen
      render()
    } else if (d.teach) {
      await teachClick(d.teach)
    } else if (b.id === 'addDevClose') {
      addDev(false)
    } else if (b.id === 'closeFound') {
      FOUND = null
      renderFound()
    } else if (d.addfound) {
      await act('setSettings', {
        shellyHosts: [...V.settings.shellyHosts, d.addfound],
      }, 'Added')
    } else if (b.id === 'addAllFound') {
      const add = FOUND.found.filter(f => !f.password && !foundState(f).added).map(f => f.host)
      await act('setSettings', {
        shellyHosts: [
          ...V.settings.shellyHosts,
          ...add,
        ],
      }, `Added ${add.length} Shellys`)
    } else if (d.usename) {
      await act('setSettings', {
        shellyHosts: V.settings.shellyHosts.map(h => (lc(h) === lc(d.usename)
          ? d.to
          : h)),
      }, 'Now using its name')
    } else if (b.id === 'addShelly') {
      const v = $('#shellyAdd').value.trim()
      if (!v) {
        return HB.toast.error('Type the Shelly\'s address', 'Devices')
      }

      if ((await act('setSettings', {
        shellyHosts: [
          ...V.settings.shellyHosts,
          ...v.split(/[\s,;]+/),
        ],
      }, 'Added')) !== undefined) {
        $('#shellyAdd').value = ''
      }
    } else if (b.id === 'addMatter') {
      const name = $('#mName').value.trim()
      const code = $('#mCode').value.trim()
      if (!name || !code) {
        return HB.toast.error('Give it a name and paste its pairing code', 'Matter')
      }

      if ((await act('matterAdd', { name, code }, 'Pairing… this can take a minute')) !== undefined) {
        $('#mName').value = ''
        $('#mCode').value = ''
      }
    } else if (d.addper) {
      const more = {
        name: 'Weekend',
        from: 0,
        to: 24,
        days: 'weekends',
        rate: 0,
      }
      if (d.addper === 'q') {
        trialDraft = readTrial()
        trialDraft.tariff.periods.push(more)
        renderTrial(true)
      } else {
        planDraft = readPlan()
        planDraft.periods.push(more)
        renderPlan(true)
      }
    } else if (b.id === 'tryPlan') {
      if ((await act('trialSet', readTrial(), 'Compared')) !== undefined) {
        trialDraft = null
        await renderTrial(true)
      }
    } else if (b.id === 'clearTrial') {
      if ((await act('trialClear', {}, 'Removed')) !== undefined) {
        trialDraft = null
        await renderTrial(true)
      }
    } else if (b.id === 'useTrial') {
      if (await ask(b, 'Make this your electricity plan? Costs are then worked out with it, past days too. Your plan now is kept here, so you can switch back.', { ok: 'Make it my plan' })) {
        if ((await act('trialUse', {}, 'Your plan is changed')) !== undefined) {
          trialDraft = null
          planDraft = null
          renderPlan(true)
          await renderTrial(true)
          renderSummary()
        }
      }
    } else if (b.id === 'savePlan') {
      const T = readPlan()
      const cheap = $('#pCheap')
        ? $('#pCheap').checked && ((T.mode === 'tou' && T.periods.length > 0) || !!V.settings.features.solar)
        : false
      const budget = +($('#pBudget')?.value || 0)
      if (!(budget >= 0)) {
        return HB.toast.error('The budget is a number, like 250', 'Shelly Home Energy')
      }

      if ((await act('setSettings', {
        tariff: T,
        currency: $('#pCur').value || '$',
        billDay: +($('#pBillDay')?.value || 1),
        cheapTile: cheap,
        budget,
        budgetTile: !!$('#pBudgetTile')?.checked && budget > 0,
        provider: {
          name: $('#provName').value,
          inMeter: $('#provMeter').checked,
        },
      }, 'Plan saved')) !== undefined) {
        planDraft = null
        saved('card-plan')
        renderPlan(true)
        renderSummary()
      }
    } else if (d.mrefresh) {
      if (await ask(b, `Publish "${d.mname}" to Apple Home again as a new outlet? The current one disappears from the Home app, and the new one appears within a minute or so, in your default room. Put it in its room again, and redo any automations or scenes that used it.`, { ok: 'Refresh in Apple Home' })) {
        await act('matterRefresh', { id: d.mrefresh }, `"${d.mname}" published again: look for it in the Home app in a minute or so`)
      }
    } else if (b.id === 'saveTiles') {
      if ((await act('setSettings', {
        other: { on: $('#tOther').checked, name: $('#tOtherName').value },
      }, 'Saved')) !== undefined) {
        otherDraft = null
        editing = null
        renderAppl()
      }
    } else if (b.id === 'export') {
      doExport()
    } else if (d.csv) {
      b.disabled = true
      $('#csvMsg').textContent = 'Making the file…'
      try {
        const f = await fetchFile({ csv: d.csv })
        saveFile(f.savedAs, f.text, 'text/csv')
        $('#csvMsg').textContent = `${f.savedAs}. If nothing was downloaded, use the plugin's web page: the Homebridge UI may not allow downloads.`
      } catch (e) {
        $('#csvMsg').textContent = e.message
      } finally {
        b.disabled = false
      }
    } else if (b.id === 'saveWebPin') {
      const pin = $('#webPin').value
      if ((await act('webSetPin', { pin }, 'PIN saved')) !== undefined) {
        $('#webPin').value = ''
      }
    } else if (b.id === 'webSignOut') {
      if (await ask(b, 'Sign every browser out of the web page? They need the PIN again.', { ok: 'Sign out' })) {
        await act('webSignOutAll', {}, 'Signed out')
      }
    }
  })
  document.addEventListener('change', (ev) => {
    if (ev.target.matches?.('[data-iconsel]')) {
      const p = ev.target.previousElementSibling
      if (p?.matches('[data-icoprev]')) {
        showIcon(ev.target)
      }
    }
  })
  // a Settings card with a Save button: "Not saved yet" from the first change until it's saved
  const markDirty = (ev) => {
    const c = ev.target.closest?.('[data-savecard]')
    if (c && ev.target.matches('input, select, textarea')) {
      c.classList.add('dirty')
    }
  }
  document.addEventListener('change', async (ev) => {
    if (ev.target.id === 'overKw') {
      await act('setSettings', { overKw: +ev.target.value || 0 }, +ev.target.value
        ? 'Saved'
        : 'Turned off')
      return
    }
    const feature = ev.target.dataset?.feature
    if (feature) {
      if (feature === 'solar' && ev.target.checked) {
        try {
          localStorage.removeItem('home-energy-setup-done')
        } catch {}
      }
      await act('setSettings', {
        features: { [feature]: ev.target.checked },
      }, 'Saved')
      if (feature === 'costs') {
        renderForecast(true)
      }
      return
    }
    const id = ev.target.dataset?.notify
    if (id) {
      act('editSig', {
        id,
        [ev.target.dataset.kind]: ev.target.type === 'checkbox'
          ? ev.target.checked
          : +ev.target.value || 0,
      }, 'Saved')
    }
  })
  document.addEventListener('input', markDirty)
  document.addEventListener('change', markDirty)
  const saved = id => $(`#${id}`)?.classList.remove('dirty')
  document.addEventListener(
    'toggle',
    (ev) => {
      if (ev.target.matches?.('details.recog')) {
        try {
          localStorage.setItem(RECOG_KEY, ev.target.open ? '1' : '0')
        } catch {}
      }
    },
    true,
  )
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && ev.target.id === 'shellyAdd') {
      $('#addShelly').click()
    }
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.dataset?.fold) {
      ev.preventDefault()
      toggleFold(ev.target.dataset.fold)
    }
  })
  document.addEventListener('input', (ev) => {
    if (ev.target.closest?.('[data-otherform]')) {
      otherDraft = { on: $('#tOther').checked, name: $('#tOtherName').value }
    } // kept through refreshes
    const id = ev.target.id
    if (!['aq', 'aroom', 'ashow', 'dq', 'dshow'].includes(id)) {
      return
    }
    F[id] = ev.target.value
    saveF()
    if (V) {
      if (id[0] === 'a') {
        renderAppl()
      } else {
        renderDev()
      }
    }
  })
  document.addEventListener('change', async (ev) => {
    // a device's room in Found: saved as soon as it's chosen (a new room once its name is typed)
    const dv = ev.target.closest('[data-roompick^="dv-"]')
    if (
      dv
      && (ev.target.matches('[data-roomnew]') || (ev.target.matches('[data-roomsel]') && ev.target.value !== '__new'))
    ) {
      const room = roomOf(dv.dataset.roompick)
      if (room != null) {
        act('setDevRoom', {
          id: dv.dataset.roompick.slice(3),
          room,
        }, room
          ? `Room: ${room}`
          : 'No room').then(() =>
          refresh(true))
      }
      if (ev.target.matches('[data-roomnew]')) {
        return
      }
    }
    if (ev.target.matches('[data-roomsel]')) {
      const box = ev.target.parentElement.querySelector('[data-roomnew]')
      const nw = ev.target.value === '__new'
      box.style.display = nw ? '' : 'none'
      if (nw) {
        box.focus()
      }
      return
    }
    const planOf = ev.target.closest('#plan')
      ? 'p'
      : ev.target.closest('#trial')
        ? 'q'
        : ''
    if (planOf && ev.target.id !== 'pCheap') {
      const x = planOf
      const read = () => (x === 'p'
        ? (planDraft = readPlan())
        : (trialDraft = readTrial()).tariff)
      const T = read()
      if (ev.target.id === `${x}Mode`) {
        if (T.mode === 'tou' && !T.periods.length) {
          T.periods.push({
            name: 'Night',
            from: 21,
            to: 7,
            days: 'all',
            rate: 0,
          })
        }
        if (x === 'p') {
          renderPlan(true)
        } else {
          renderTrial(true)
        }
      } else if (ev.target.id === `${x}NFrom` || ev.target.id === `${x}NTo`) {
        $(`#${x}DayHours`).textContent = nightHours(+$(`#${x}NFrom`).value, +$(`#${x}NTo`).value)
      }
    }

    if (ev.target.dataset?.answer) {
      const v = ev.target.value
      if (v === '?') {
        return
      }

      wrongFor = null
      ev.target.blur()
      await act('answerStep', { id: ev.target.dataset.answer, sigId: v || null }, 'Noted')
      return
    }
    if (ev.target.id === 'webRO') {
      ev.target.blur()
      await act(
        'webSet',
        { readOnly: ev.target.checked },
        ev.target.checked ? 'The web page is now view-only' : 'The web page can change things again',
      )
      return
    }
    if (ev.target.id === 'webShow') {
      ev.target.blur()
      await act('webSet', { today: ev.target.value === 'today' }, ev.target.value === 'today'
        ? 'The web page now shows Today and Energy only'
        : 'The web page now shows everything')
      return
    }
    if (ev.target.id === 'webAwake') {
      await act('webSet', { awake: ev.target.checked }, ev.target.checked ? 'The screen stays on while the page is open' : 'The screen can turn off')
      return
    }
    if (ev.target.id === 'webOn') {
      await act('webSet', { on: ev.target.checked }, ev.target.checked ? 'Web page on' : 'Web page off')
      return
    }
    if (ev.target.id === 'useFile' && ev.target.files[0]) {
      const f = ev.target.files[0]
      ev.target.value = ''
      try {
        useFile = { id: await sendFile(f, '#useMsg') }
        useFile.r = await readUseFile()
      } catch (e) {
        useFile = null
        $('#useMsg').textContent = ''
        HB.toast.error(e.message, 'Usage file')
      }
      renderUsePreview()
      return
    }
    if (useFile && /^uc(?:Date|Time|Kwh|Sent|Order)$/.test(ev.target.id)) {
      try {
        useFile.r = await readUseFile(choice())
      } catch (e) {
        HB.toast.error(e.message, 'Usage file')
      }
      renderUsePreview()
      return
    }
    if (ev.target.id === 'billFrom' || ev.target.id === 'billTo') {
      fillBillKwh()
    }
    if (ev.target.id === 'impFile' && ev.target.files[0]) {
      const f = ev.target.files[0]
      ev.target.value = ''
      if (
        await ask(
          ev.target.closest('.gap'),
          `Import "${f.name}"? Appliances and history from it replace what came from any earlier import.`,
          { ok: 'Import' },
        )
      ) {
        doImport(() => upload(f))
      }
    }
  })

  async function doImport(run) {
    HB.showSpinner()
    try {
      const r = await run()
      HB.toast.success(
        `Imported ${r.counts.appliances} appliances and ${r.counts.days} days of energy.`,
        'Shelly Home Energy',
      )
      await refresh(true)
    } catch (e) {
      if (!e.shown) {
        HB.toast.error(e.message, 'Import')
      }
    } finally {
      HB.hideSpinner()
    }
  }
  async function sendFile(file, msg) {
    if (file.size > 80 * 1024 * 1024) {
      throw new Error('That file is too large.')
    }
    const text = await file.text()
    $(msg).textContent = 'Sending…'
    const st = await HB.request('/upload/start', { size: text.length, name: file.name })
    for (let i = 0, k = 0; i < text.length; i += st.piece, k++) {
      await HB.request('/upload/piece', {
        id: st.id,
        i: k,
        data: text.slice(i, i + st.piece),
      })
    }
    $(msg).textContent = ''
    return st.id
  }
  async function upload(file) {
    const id = await sendFile(file, '#impMsg')
    const r = await HB.request('/upload/finish', { id })
    if (!r.ok) {
      throw new Error(r.error)
    }
    return r.result
  }
  // a backup, or with csv the readings for a spreadsheet, in pieces
  async function fetchFile(what = {}) {
    const s = await HB.request('/export/start', what)
    if (!s.ok) {
      throw new Error(s.error)
    }
    let text = ''
    for (let i = 0; i < s.n; i++) text += await HB.request('/export/piece', { id: s.id, i })
    return { ...s, text }
  }
  async function doExport() {
    const btn = $('#export')
    if (btn) {
      btn.disabled = true
    }
    try {
      const { text, ...s } = await fetchFile()
      await refresh(true)
      HB.toast.success(
        `Saved on the Homebridge computer as ${s.savedAs}, in ${s.folder}. It's listed under Import from backup.`,
        'Backup',
      )
      // the Homebridge UI shows this page in a frame that may not allow downloads; the copy above is kept either way
      try {
        saveFile(s.savedAs, text, 'application/json')
      } catch {}
    } catch (e) {
      HB.toast.error(e.message, 'Backup')
    } finally {
      if (btn) {
        btn.disabled = false
      }
    }
  }
  // config.json: keep the Shelly EM address there too (used on a fresh start)
  async function pluginConfig() {
    const c = await HB.getPluginConfig()
    return c.length
      ? c
      : [
          { platform: 'ShellyHomeEnergy', name: 'Shelly Home Energy' },
        ]
  }
  async function saveConfig(c) {
    await HB.updatePluginConfig(c)
    if (typeof HB.savePluginConfig === 'function') {
      await HB.savePluginConfig()
    }
  }
  async function saveConfigHost(host) {
    if (HB.web) {
      return
    }
    try {
      const c = await pluginConfig()
      if (c[0].host === host) {
        return
      }
      c[0].host = host || undefined
      await saveConfig(c)
    } catch (e) {
      console.warn(e)
    }
  }
  refresh(true).then(() => renderSummary())
  setInterval(() => {
    if (!document.hidden) {
      refresh()
      if ($('#sec-today').open && Date.now() - (renderSummary.at || 0) > 30000) {
        renderSummary.at = Date.now()
        renderSummary()
      }
    }
  }, 3000)
})()
