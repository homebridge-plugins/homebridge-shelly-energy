// The platform: learns your appliances from a Shelly EM whole-house meter, reads Shellys and Matter devices on your home
// network for exact figures, and shows each appliance in Apple Home as a Matter outlet with live watts and energy. Settings
// are on the plugin's own page in the Homebridge UI. Nothing leaves your home network.

import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { appleHome } from './apple-home.js'
import { DISPLAY, PLATFORM_NAME, PLUGIN_NAME } from './constants.js'
import { startControl } from './control.js'
import { findShellys, scanTargets } from './discover.js'
import { meterTitle } from './engine-shared.js'
import { Engine } from './engine.js'
import { loadHistory, reshapeGap, wantsHistory } from './gap.js'
import { GridCarbon } from './grid-carbon.js'
import { HapTiles } from './hap-tiles.js'
import { HomeMeter, isHomeMeter } from './home-meter.js'
import { lanHost } from './hosts.js'
import { ICON_LABELS, ICON_PATHS, iconLabel, UI_ICONS } from './icons.js'
import { importBackup, listBackups, readBackup, saveBackup } from './import.js'
import { KnownIds } from './known-ids.js'
import { MatterDevices } from './matter-devices.js'
import { MatterTiles } from './matter-tiles.js'
import { readHistory } from './meter-history.js'
import { iconForName } from './name-icon.js'
import { tileFor } from './phases.js'
import { privateDir } from './private-dir.js'
import { readingsCsv } from './readings-csv.js'
import { Recorder } from './recorder.js'
import { scoreInThread } from './score.js'
import { ShellyDevices } from './shelly-devices.js'
import { EmPoller } from './shelly-em.js'
import { azimuthOf, bestFacing, mixSun, roofsOf, solarWorth, sunTrouble } from './solar-plan.js'
import { Weather } from './weather.js'
import { hashPin, webPublic } from './web-auth.js'
import { webCert } from './web-tls.js'
import { startWeb } from './web.js'

const VERSION = createRequire(import.meta.url)('../package.json').version

// the meter's minute records over a gap as [{ t, use, imp, exp, gen }] in Wh, or null when they can't all be read
async function gapRows(host, keys, solar, gap) {
  const by = new Map()
  const add = async (key, take) => {
    const rows = await readHistory(host, key, gap.from, gap.to)
    for (const r of rows || []) {
      const x = by.get(r.t) ?? { t: r.t, imp: 0, exp: 0, gen: 0 }
      take(x, r)
      by.set(r.t, x)
    }
    return !!rows?.length
  }
  if (!keys.length) {
    return null
  }
  for (const key of keys) {
    if (!(await add(key, (x, r) => {
      x.imp += solar?.flip ? r.outWh : r.inWh
      x.exp += solar?.flip ? r.inWh : r.outWh
    }))) {
      return null
    }
  }
  if (solar?.gen && !(await add(solar.gen, (x, r) => (x.gen += r.inWh + r.outWh)))) {
    return null
  }
  return [
    ...by.values(),
  ].map(x => ({
    ...x,
    use: solar?.gen
      ? Math.max(0, x.imp + x.gen - x.exp)
      : x.imp,
  }))
}

export class ShellyHomeEnergyPlatform {
  constructor(log, config, api) {
    this.log = log
    this.api = api
    this.config = config || {}
    this.timers = []
    this.cachedMatter = []
    this.storage = api.user.storagePath()
    this.dir = path.join(this.storage, 'home-energy')
    privateDir(this.dir) // household data and the Matter controller's credentials: this account only
    checkBridgeConfig(api, log)

    const e = (this.engine = new Engine({
      file: path.join(this.dir, 'state.json'),
      log,
      defaults: {
        threshold: this.config.threshold ?? 40,
        em: {
          host: lanHost(this.config.host),
          channel: this.config.channel || 'auto',
        },
        homeMeter: { on: this.config.homeMeter !== false, name: this.config.homeMeterName },
      },
    }))
    if (this.config.host && !lanHost(this.config.host)) {
      log.warn(
        'The Shelly EM address in config.json isn\'t on your home network, so it isn\'t used. Set it on the plugin\'s settings page.',
      )
    }
    if (!e.settings.em.host) {
      log.warn('No Shelly EM address yet: set it on this plugin\'s settings page in the Homebridge UI.')
    }

    const mcDir = path.join(this.dir, 'matter-controller')
    this.matterDevices = new MatterDevices({
      engine: e,
      log,
      storageDir: mcDir,
      logLevel: this.config.matterLogLevel || 'warn',
    })
    this.rec = new Recorder({ dir: this.dir, log, plugin: VERSION })
    this.weather = new Weather()
    this.grid = new GridCarbon()
    // the whole-home meter in Apple Home's Energy view (lib/home-meter.js): on by default, off with "homeMeter": false in config.json
    this.homeMeter = new HomeMeter({
      api,
      log,
      dir: this.dir,
      pluginName: PLUGIN_NAME,
      platformName: PLATFORM_NAME,
      name: meterTitle(e.settings),
      enabled: e.settings.homeMeter.on,
    })
    e.on('homeMeter', () => this.homeMeter.configure({
      on: e.settings.homeMeter.on,
      name: meterTitle(e.settings),
    })) // the settings page: applied at once
    // the meter's apart from the devices': under one name, the one would put back what removing the other has just forgotten
    const known = file => new KnownIds({
      file: path.join(this.dir, file),
      log,
    })
    this.em = new EmPoller({
      log,
      ids: known('known-meter.json'),
      onSample: (t, p, q, wh, ch, clamps, { volts, ...solar } = {}) => {
        e.setVolts(volts)
        const house = e.solarSample(t, { grid: p, whIn: wh, ...solar })
        this.rec.sample(t, house.p, q, ch) // what recognition sees: with Solar, grid and panels together
        e.processSample(t, house.p, q, house.wh, ch)
        this.pastDays()
        // Apple Home's meter stays what the grid saw; a clamp fitted backwards is turned round for it too
        const flip = e.solarOn()?.flip === true
        // what was sent back, only with Solar on
        const out = flip
          ? wh
          : solar.whOut ?? null
        this.homeMeter.reading(
          flip
            ? -p
            : p,
          flip ? solar.whOut : wh,
          `${e.settings.em.host}|${e.settings.em.channel}|${clamps}${flip ? '|flipped' : ''}`,
          e.solarOn()
            ? out
            : undefined,
        )
      },
      onStatus: (s) => {
        this.emStatus = s
        if (s.ok) {
          this.matter?.pushAll() // read for the first time, or again: the outlets show it at once
        } else {
          this.homeMeter.blank()
        }
      },
    })
    e.on('source', (_name, list, t) => this.rec.devices(list, t)) // for a recording
    this.emStatus = this.em.status
    // the clamp(s) used as the whole-house meter aren't offered as devices too (that would count them twice)
    this.shelly = new ShellyDevices({
      log,
      ids: known('known-shellys.json'),
      hosts: e.settings.shellyHosts,
      onChange: () => this.shelly && e.setSource('shelly', this.shelly.list()),
      isMain: (host, key) => (host === e.settings.em.host || this.shelly?.addressOf(host) === this.em.address() || (!!this.em.mac && this.shelly?.idOf(host) === this.em.mac)) && ((this.em.keys || []).includes(key) || key === this.em.gen),
    })
    this.hap = new HapTiles({
      api,
      log,
      engine: e,
      pluginName: PLUGIN_NAME,
      platformName: PLATFORM_NAME,
      manufacturer: DISPLAY,
    })

    const meter = () => {
      this.em.gen = e.solarOn()?.gen || ''
      this.em.set(e.settings.em.host, e.settings.em.channel)
    }
    e.on('em', meter)
    e.on('features', meter)
    e.on('gap', gap => this.sharpenGap(gap))
    e.on('features', () => this.applyFeatures())
    e.on('shellyHosts', () => this.shelly.setHosts(e.settings.shellyHosts))
    e.on('finished', (s, dur) =>
      log.info(
        `${e.label(s)} finished (ran ${dur >= 3600
          ? `${(dur / 3600).toFixed(1)} h`
          : `${Math.max(1, Math.round(dur / 60))} min`}).`,
      ))
    e.on('finished', (s, _dur, assumed) => {
      if (!assumed && s.alertDone) {
        this.hap.finished(s.id)
      }
    })
    e.on('learned', (s, what) => log.info(`${e.label(s)}: learned ${what}.`))
    e.on('long', (s, L) =>
      log.warn(
        `${e.label(s)} has been running ${L.el >= 3600
          ? `${(L.el / 3600).toFixed(1)} h`
          : `${Math.round(L.el / 60)} min`}, against its usual ${L.usual >= 3600
          ? `${(L.usual / 3600).toFixed(1)} h`
          : `${Math.round(L.usual / 60)} min`}. Worth a look.`,
      ))
    const span = sec => (sec >= 5400
      ? `${Math.round(sec / 3600)} h`
      : `${Math.round(sec / 60)} min`)
    e.on('left', (s, { min }) =>
      log.warn(`${e.label(s)} has been on for ${span(min * 60)}, past the ${s.leftMin} min you set.`))
    e.on('over', ({ on, top }) => {
      if (on) {
        const most = e.sigs.filter(s => e.now?.alloc.per[s.id] > 50).sort((a, b) => e.now.alloc.per[b.id] - e.now.alloc.per[a.id]).slice(0, 3)
        log.warn(`Too much on at once: the house is using ${(top / 1000).toFixed(1)} kW, above the ${e.settings.overKw} kW you set.${most.length
          ? ` The most: ${most.map(s => e.label(s)).join(', ')}.`
          : ''}`)
      }
      if (this.started) {
        this.hap.pushAll()
      }
    })
    e.on('quiet', (s, { quiet }) =>
      log.warn(`${e.label(s)} hasn't run for ${span(quiet)}, far longer than it usually rests. Check that it's on and cold.`))
    e.on('event', (ev, s) => {
      log.debug(
        `${ev.dir === 'on'
          ? '▲'
          : '▼'} ${Math.abs(ev.d)} W ${s
          ? e.label(s)
          : ev.sig ? '(measured)' : 'unnamed'}`,
      )
    })
    // a step changes several things at once: the tiles are brought up to date once, a moment later, not for each change
    e.on('changed', () => {
      if (!this.started || this.pushSoon) {
        return
      }
      this.pushSoon = setTimeout(() => {
        this.pushSoon = null
        this.hap.pushAll()
      }, 300)
    })
    const tiles = () => {
      if (!this.started) {
        return
      }
      this.matter?.sync()
      this.hap.sync()
    }
    e.on('sigs', tiles)
    e.on('tiles', tiles)

    api.on('didFinishLaunching', () => this.start().catch(err => log.error(`Starting failed: ${err.stack || err}`)))
    api.on('shutdown', () => this.stop())
  }

  // Homebridge hands back its cached HomeKit (HAP) tiles here, before didFinishLaunching
  configureAccessory(acc) {
    this.hap.configureAccessory(acc)
  }

  // ...and its cached Matter outlets here (MatterTiles removes any no longer wanted)
  configureMatterAccessory(acc) {
    this.cachedMatter.push(acc)
  }

  async start() {
    const api = this.api
    const e = this.engine
    // Homebridge 2.6.1 says whether its Matter server came up; on 2.5 a bridge's Matter can be for separate accessories only
    const state = api.getMatterServerState?.()
    this.matterFailed = state === 'failed' || state === 'stopped'
    const matterOn = (typeof api.isMatterEnabled === 'function'
      ? api.isMatterEnabled()
      : !!api.matter) && !api.isMatterExternalsOnly?.()
    if (this.matterFailed) {
      this.log.warn('Matter is on for this plugin\'s bridge but didn\'t start, so appliances won\'t appear in Apple Home. Often another program is using its port: look for the Matter error higher up in this log, then restart Homebridge.')
    } else if (matterOn && api.matter) {
      const savedMeter = this.cachedMatter.find(acc => isHomeMeter(api.matter, acc)) // before sync() empties the list
      this.matter = new MatterTiles({
        api,
        log: this.log,
        engine: e,
        pluginName: PLUGIN_NAME,
        platformName: PLATFORM_NAME,
        manufacturer: DISPLAY,
        cached: this.cachedMatter,
      })
      await this.matter.sync()
      this.timers.push(setInterval(() => this.matter.pushAll(), 5000))
      if (this.homeMeter.start(savedMeter)) {
        this.log.debug?.('Whole-home meter started.')
      }
    } else {
      this.log.warn(
        'Matter is off for the bridge this plugin runs on, so appliances won\'t appear in Apple Home. Turn on Matter in the plugin\'s Child Bridge Config (or the main bridge\'s, if it isn\'t on a child bridge; Homebridge 2.4 or newer) and restart.',
      )
    }
    // whether Apple Home has added this bridge, for the lights on the page
    this.apple = { matter: null, homekit: null }
    this.pairing = async () => {
      this.pairingAt = Date.now()
      this.apple = await appleHome(api.user, PLATFORM_NAME)
    }
    this.pairing()
    this.started = true
    e.hapOn = this.hap.hapOn
    this.hap.sync()
    this.timers.push(setInterval(() => this.hap.pushAll(), 30000)) // countdowns and the alert tiles change without an event
    this.timers.push(setInterval(() => e.checkLong(), 60e3))
    this.timers.push(setInterval(() => e.watch(), 60e3))
    if (e.matterDevices.length) {
      this.matterDevices.start()
    }
    this.em.set(e.settings.em.host, e.settings.em.channel)
    this.em.start()
    this.shelly.start()
    // settings, appliances and tiles save within 30 s; readings (every second) every 5 minutes
    this.timers.push(
      setInterval(() => {
        if (e.dirty || (e.dataDirty && Date.now() - e.savedAt > 5 * 60e3)) {
          e.save()
        }
      }, 30000),
    )
    // the forecast is kept daily even when nobody opens the page
    const forecast = () => this.refreshForecast()
    this.timers.push(setInterval(forecast, 3600e3))
    e.on('sky', forecast)
    // clean power: each minute it sees whether it's time to ask again (lib/grid-carbon.js)
    const clean = () => this.refreshClean()
    this.timers.push(setInterval(clean, 60e3))
    e.on('clean', () => {
      this.grid.reset()
      clean()
    })
    clean()
    forecast()
    this.control = startControl({
      dataDir: this.dir,
      actions: this.actions(),
      log: this.log,
    })
    this.webPort
      = Number.isInteger(+this.config.webPort) && +this.config.webPort >= 0 && +this.config.webPort <= 65535
        ? +this.config.webPort
        : 8591
    this.em.gen = e.solarOn()?.gen || ''
    // an update from before the switches: recordings made earlier count as using Advanced
    if (e.featuresGuessed && this.rec.status().list.length) {
      e.settings.features.advanced = true
    }
    if (e.settings.features.advanced) {
      this.rec.resume()
    }
    this.startWeb()
    this.log.info(
      `${DISPLAY} ${VERSION}: ${e.sigs.length} appliance${e.sigs.length === 1
        ? ''
        : 's'}, ${e.settings.shellyHosts.length} Shelly address${e.settings.shellyHosts.length === 1
        ? ''
        : 'es'}, ${e.matterDevices.length} Matter device${e.matterDevices.length === 1
        ? ''
        : 's'}.`,
    )
  }

  // the web page on the home network (lib/web.js): only once a PIN is set, and unless switched off on the settings page;
  // webPort 0 in config.json = never
  startWeb() {
    if (this.web || !this.webPort || !this.engine.settings.features.advanced || !this.engine.settings.web.on || !this.engine.settings.web.pin) {
      return
    }
    // its port opens only once a PIN is set
    let tls
    try {
      tls = webCert(this.dir)
    } catch (e) {
      this.log.warn(`The web page couldn't start: its certificate couldn't be made (${e.message}).`)
      return
    }
    this.webFingerprint = tls.fingerprint
    this.web = startWeb({
      tls,
      port: this.webPort,
      engine: this.engine,
      actions: this.actions(),
      storagePath: this.storage,
      configPath: this.api.user.configPath(),
      log: this.log,
      onSaveNeeded: () => {
        this.engine.dirty = true
      },
    })
  }

  // after a gap: ask the meter when the energy was used. The wait lets it store the last minute.
  sharpenGap(gap, wait = 90e3) {
    const e = this.engine
    const later = setTimeout(async () => {
      try {
        const rows = await gapRows(this.em.address(), this.em.keys || [], e.solarOn(), gap)
        if (rows && reshapeGap(e, gap, rows)) {
          this.log.info('A gap in the readings was placed in the right hours from the meter\'s own records.')
        }
      } catch (err) {
        this.log.debug?.(`The meter's records couldn't be read: ${err.message}`)
      }
    }, wait)
    later.unref?.()
    this.timers.push(later)
  }

  // a new install: the days the meter still has, so the graphs aren't empty. Once, and again if another clamp is chosen.
  async pastDays() {
    const e = this.engine
    const keys = [
      ...(this.em.keys || []),
    ]
    const source = `${e.settings.em.host}|${keys.join('+')}`
    if (this.loadingHistory || this.historyTried === source || !keys.length || !wantsHistory(e, source)) {
      return
    }
    this.loadingHistory = true
    this.historyTried = source // once a run, whether it works or not
    try {
      const days = await loadHistory(
        e,
        source,
        (from, to) => gapRows(this.em.address(), keys, e.solarOn(), { from, to }),
        {
          stopped: () => this.stopped,
        },
      )
      if (days) {
        this.log.info(`${days} past day${days === 1
          ? ''
          : 's'} read from the meter's own records.`)
      }
    } catch (err) {
      this.log.debug?.(`Past days couldn't be read from the meter: ${err.message}`)
    } finally {
      this.loadingHistory = false
    }
  }

  // a switch on Settings → Features was changed
  applyFeatures() {
    if (this.engine.settings.features.advanced) {
      this.startWeb()
    } else {
      this.stopWeb()
      this.rec.stop()
    }
  }

  stopWeb() {
    this.web?.close()
    this.web = null
  }

  webInfo() {
    const ips = Object.values(os.networkInterfaces())
      .flat()
      .filter(a => a && a.family === 'IPv4' && !a.internal && lanHost(a.address))
      .map(a => a.address)
    return {
      ...webPublic(this.engine.settings.web),
      port: this.webPort,
      running: !!this.web,
      fingerprint: this.web ? this.webFingerprint : null,
      urls: this.webPort
        ? ips.map(ip => `https://${ip}:${this.webPort}/`)
        : [],
    }
  }

  stop() {
    this.stopped = true
    this.timers.forEach(clearInterval)
    clearTimeout(this.pushSoon)
    this.stopWeb()
    this.em.stop()
    this.shelly.stop()
    this.matterDevices.stop()
    this.control?.close()
    this.rec.pause() // carried on after a restart
    this.homeMeter.stop()
    this.engine.histDue = true // the last save looks at everything
    this.engine.save()
  }

  // the daily temperatures, only when the weather is switched on: nothing is sent otherwise
  async weatherNow() {
    const e = this.engine
    const w = e.settings.weather
    const solar = !!e.solarOn()?.gen // sunshine is asked for only when there are panels to work it out for
    if (!w.on || !(e.settings.features.costs || solar)) {
      e.sky = null
      return { weather: {}, error: null }
    }
    const { temps, error, sky } = await this.weather.temps(w.lat, w.lon, Date.now(), solar)
    e.sky = solar
      ? sky ?? null
      : null
    return { weather: temps, error }
  }

  // the sunshine on each roof with panels, one after another, as one. Throws like sunYear, with the last good year when there is one
  async roofSun(p) {
    const roofs = roofsOf(p)
    const suns = []
    let failed = null
    for (const r of roofs) {
      try {
        suns.push(await this.weather.sunYear(p.lat, p.lon, r.tilt, azimuthOf(r.facing || bestFacing(p.lat))))
      } catch (err) {
        failed = err
        if (!err.sun) {
          throw Object.assign(new Error(err.message), { gone: err.gone })
        }
        suns.push(err.sun)
      }
    }
    const sun = mixSun(suns, roofs.map(r => r.kw))
    if (failed) {
      throw Object.assign(new Error(failed.message), { gone: failed.gone, sun })
    }
    return sun
  }

  // the last year's sunshine for "Would solar or a battery pay off?", and a warning when it can't be had: { sun, trouble }
  async sunshine() {
    const e = this.engine
    const p = e.settings.solarPlan
    try {
      const sun = await this.roofSun(p)
      if (p.since) {
        this.log.info('Solar: Open-Meteo is supplying the sunshine again.')
      }
      e.noteSun(0)
      this.sunWarned = null
      return { sun, trouble: null }
    } catch (err) {
      const since = p.since || Date.now()
      e.noteSun(since)
      const kind = sunTrouble(err, since)
      if (this.sunWarned !== kind) {
        this.sunWarned = kind
        this.log.warn(`Solar: no sunshine from Open-Meteo: ${err.message}.${kind === 'short'
          ? ' It will be tried again.'
          : ' It may have stopped or changed: check for a plugin update. The rest of the plugin carries on.'}`)
      }
      return {
        sun: err.sun ?? null,
        trouble: {
          kind,
          since,
          message: err.message,
          old: !!err.sun,
        },
      }
    }
  }

  // how clean the grid is, only when clean power is switched on: nothing is sent otherwise
  async refreshClean() {
    const c = this.engine.cleanOn()
    if (!c) {
      return
    }
    const was = this.grid.error
    const got = await this.grid.read(c)
    if (got) {
      this.engine.noteCarbon(got)
      this.hap.pushAll()
    } else if (this.grid.error && this.grid.error !== was) {
      this.log.warn(`Clean power: Electricity Maps gave no figure: ${this.grid.error}.`)
    }
  }

  refreshForecast() {
    const e = this.engine
    return this.weatherNow()
      .then(({ weather }) => e.settings.features.costs && e.recordForecast(Date.now(), weather))
      .catch(err => this.log.debug?.(`The forecast couldn't be updated: ${err.message}`))
  }

  // what the settings page can do (lib/control.js passes each request here)
  actions() {
    const e = this.engine
    const user = m => Object.assign(new Error(m), { user: true })
    const tilesSummary = () => ({
      matterOn: !!this.matter,
      matterFailed: !!this.matterFailed,
      hapOn: this.hap.hapOn,
      outlets: this.matter?.registered.size ?? 0,
      apple: this.apple ?? { matter: null, homekit: null },
    })
    return {
      // icons only when the page asks (once, when it opens), not on every refresh
      view: (a) => {
        // the lights' files are only read while somebody has the page open
        if (this.pairing && Date.now() - this.pairingAt > 10e3) {
          this.pairing()
        }
        return {
          ...e.view(),
          plugin: {
            version: VERSION,
            name: DISPLAY,
            started: !!this.started,
            icons: a?.icons ? ICON_PATHS : null,
            iconLabels: a?.icons ? ICON_LABELS : null,
          },
          em: this.emStatus,
          shelly: this.shelly.status(),
          tiles: tilesSummary(),
          backups: listBackups(this.dir),
          web: this.webInfo(),
          rec: this.rec.status(),
          meter: this.homeMeter.status(),
          grid: { error: this.grid.error, at: this.grid.at },
        }
      },
      // recording readings for tuning (Settings → Data)
      recStart: ({ hours }) => this.rec.start(hours, { threshold: e.settings.threshold }),
      recStop: () => this.rec.stop(),
      recRemove: ({ name }) => this.rec.remove(String(name || '')),
      // how well recognition did on a recording: in its own thread, so meter readings carry on; one at a time
      recScore: async ({ name }) => {
        const file = this.rec.path(String(name || ''))
        if (this.scoring) {
          throw user('Already checking a recording: wait for it to finish.')
        }

        this.scoring = scoreInThread(file)
        try {
          return await this.scoring
        } finally {
          this.scoring = null
        }
      },
      teachStart: ({ name, icon, room, mode, tap }) => e.teachStart({ name, icon, room, mode, tap }),
      teachFinish: () => e.teachFinish(),
      teachCancel: () => e.teachCancel(),
      answerStep: ({ id, sigId }) => e.answerStep(String(id || ''), sigId
        ? String(sigId)
        : null),
      forgetCircuit: ({ id }) => {
        e.forgetCircuit(id)
        return true
      },
      // a download: anonymized, each device only as the kind of appliance it powers (from that appliance's icon)
      recRead: async ({ name }) => ({
        name,
        data: (await this.rec
          .readGently(String(name || ''), {
            kindOf: (id) => {
              const ic = e.trackedBy(id)?.icon
              return ic && ic !== 'none' && !UI_ICONS.includes(ic)
                ? iconLabel(ic)
                : null
            },
          }))
          .toString('base64'),
      }),
      // the web page's PIN and switch: the settings page in the Homebridge UI only (lib/web.js never passes these on)
      webSetPin: ({ pin }) => {
        e.settings.web.pin = hashPin(pin)
        e.useFeature('advanced')
        e.settings.web.tokens = []
        e.changed()
        e.save()
        this.log.info('Web page: a new PIN was set; every browser has to sign in again.')
        this.startWeb()
        return true
      },
      webSignOutAll: () => {
        e.settings.web.tokens = []
        e.changed()
        e.save()
        return true
      },
      webSet: ({ on, readOnly, today, awake }) => {
        if (today != null) {
          e.settings.web.today = today === true
          e.changed()
        }
        if (awake != null) {
          e.settings.web.awake = awake === true
          e.changed()
        }
        if (readOnly != null) {
          e.settings.web.readOnly = readOnly === true
          e.changed()
        }
        if (on != null) {
          e.settings.web.on = on === true
          e.changed()
          if (on === true) {
            e.useFeature('advanced')
            this.startWeb()
          } else {
            this.stopWeb()
          }
        }
        return true
      },
      // the week ahead (with the weather when it's on), and the towns to choose the weather's from
      forecast: async () => {
        const { weather, error } = await this.weatherNow()
        e.recordForecast(Date.now(), weather)
        const on = e.settings.weather.on
        return {
          ...e.weekAhead(Date.now(), weather),
          solar: e.solarWeek(),
          weather: {
            on,
            place: on ? e.settings.weather.place : '',
            error,
          },
        }
      },
      weatherFind: ({ name }) => this.weather.find(name),
      zoneFind: ({ name }) => this.grid.find(name),
      bills: () => e.billChecks(),
      addBill: (bill) => {
        e.addBill(bill)
        return true
      },
      removeBill: ({ from, to }) => {
        e.removeBill(from, to)
        return true
      },
      // the power company's own figures for each day, from a file (lib/usage-file.js)
      usage: () => e.usageCheck(),
      usageSave: ({ days }) => e.saveUsage({ days }),
      usageClear: () => {
        e.clearUsage()
        return true
      },
      // another company's plan, tried on this home's readings
      trial: () => e.trialCosts(),
      // the sunshine is asked for only while this is on
      solarPlan: async () => {
        const p = e.settings.solarPlan
        if (!p.on || !e.settings.features.costs) {
          return null
        }
        const facing = [
          ...new Set(roofsOf(p).map(r => r.facing || bestFacing(p.lat))),
        ]
        const { sun, trouble } = await this.sunshine()
        return {
          facing,
          trouble,
          ...(sun
            ? solarWorth({
                sun,
                energy: e.energy,
                plan: p,
                tariff: e.settings.tariff,
              })
            : {}),
        }
      },
      solarPlanSet: (o) => {
        e.setSolarPlan(o)
        return true
      },
      trialSet: (plan) => {
        e.setTrial(plan)
        return true
      },
      trialClear: () => {
        e.clearTrial()
        return true
      },
      trialUse: () => {
        e.useTrial()
        return true
      },
      report: ({ days }) => e.report(days),
      summary: ({ days, back }) =>
        e.summary(days, Date.now() - Math.min(366, Math.max(0, Math.round(+back) || 0)) * 86400e3), // back: days earlier (last week)
      setSettings: (args) => {
        e.setSettings(args)
        return true
      },
      editSig: ({ id, ...o }) => {
        e.editSig(id, o)
        return true
      },
      forgetSig: ({ id }) => {
        e.forgetSig(id)
        return true
      },
      nameCluster: ({ key, name, icon, room, sigId, tap }) =>
        e.nameCluster(key, name, icon, { room, sigId: sigId || null, tap }).id,
      tileFor: ({ name, icon }) => tileFor({
        name: String(name || ''),
        icon,
      }),
      iconFor: ({ name }) => iconForName(name, true),
      mergeSig: ({ from, into }) => e.mergeSig(from, into).id,
      dismiss: ({ name, w }) => {
        e.dismissSuggestion(name, w)
        return true
      },
      track: ({ devId, watts, sigId }) => e.track(devId, watts, sigId || null).id,
      keepSteps: ({ id }) => {
        e.keepSteps(id)
        return true
      },
      forgetLearned: ({ id }) => {
        e.forgetLearned(id)
        return true
      },
      matterRefresh: async ({ id }) => {
        if (!this.matter) {
          throw user(
            'Matter is off for the bridge this plugin runs on, so there are no outlets in Apple Home to refresh.',
          )
        }
        return this.matter.refresh(String(id || ''))
      },
      nameCycle: ({ id, prog, name }) => {
        e.nameCycle(id, prog, name)
        return true
      },
      forgetCycle: ({ id, prog }) => {
        e.forgetCycle(id, prog)
        return true
      },
      roomOrder: ({ rooms }) => {
        e.setRoomOrder(rooms)
        return true
      },
      roomRename: ({ from, to }) => {
        e.renameRoom(from, to)
        return true
      },
      roomRemove: ({ name }) => {
        e.removeRoom(name)
        return true
      },
      roomAdd: ({ name }) => {
        const r = e.cleanRoom(name)
        if (!r) {
          throw Object.assign(new Error('Type the room\'s name'), { user: true })
        }
        e.noteRoom(r)
        e.changed()
        return true
      },
      hideDevice: ({ id, hide }) => {
        e.hideDevice(id, hide !== false)
        return true
      },
      setDevRoom: ({ id, room }) => {
        e.setDevRoom(id, room)
        return true
      },
      dismissTip: ({ key }) => {
        e.dismissTip(key || null)
        return true
      },
      tipDone: ({ key }) => {
        e.tipDone(String(key || ''))
        return true
      },
      tipUndone: ({ key }) => {
        e.tipUndone(String(key || ''))
        return true
      },
      outcomes: async () => {
        const on = e.settings.weather.on
        const { weather } = e.settings.tipsDone.some(d => !d.result)
          ? await this.weatherNow()
          : {}
        return {
          list: e.outcomes(Date.now(), weather),
          weather: on,
        }
      },
      untrack: ({ id }) => {
        e.untrack(id)
        return true
      },
      estWatts: ({ id, watts }) => {
        e.setEstWatts(id, watts)
        return true
      },
      estReset: ({ devId }) => {
        e.estReset(devId)
        return true
      },
      combine: ({ id, devId, watts }) => {
        e.combine(id, devId, watts)
        return true
      },
      separate: ({ id, devId }) => {
        e.separate(id, devId)
        return true
      },
      matterAdd: ({ name, code }) => {
        if (!/^(?:MT:[0-9A-Z.\-]+|[\d\s-]{11,30})$/i.test(String(code || '').trim())) {
          throw user('Enter the pairing code from the Home app: 11 digits (dashes are fine).')
        }
        const m = e.addMatter({ name })
        this.matterDevices.pair(m.id, code)
        return m.id
      },
      matterRetry: ({ id, code }) => {
        if (!e.matterById(id)) {
          throw user('Unknown Matter device')
        }
        this.matterDevices.pair(id, code)
        return true
      },
      matterRemove: ({ id }) => {
        const m = e.removeMatter(id)
        if (!m) {
          throw user('Unknown Matter device')
        }
        if (m.nodeId) {
          this.matterDevices.unpair(m.nodeId)
        }
        // appliances it measured: on their own they go back to steps; in a combined one, just this device leaves
        for (const s of e.sigs.filter(x => e.devsOf(x).some(d => d.startsWith(`mhub:${m.nodeId}:`)))) {
          for (const d of e.devsOf(s).filter(x => x.startsWith(`mhub:${m.nodeId}:`))) {
            if (e.sigById(s.id)?.devId) {
              e.separate(s.id, d)
            }
          }
        }
        return true
      },
      // Find Shellys (Settings → Shellys and Matter devices): one scan at a time; a second request waits for the same answer
      shellyFind: () =>
        (this.finding ??= this.findShellys().finally(() => {
          this.finding = null
        })),
      importBackup: ({ name }) => {
        const r = importBackup(e, readBackup(this.dir, name), {
          from: `the backup of ${String(name).replace(/^shelly-home-energy-|\.json$/g, '')}`,
        })
        this.afterImport()
        return r
      },
      importFile: ({ data, name }) => {
        const r = importBackup(e, data, { from: `a backup file${name
          ? ` (${String(name).slice(0, 60)})`
          : ''}` })
        this.afterImport()
        return r
      },
      // a backup: saved on this computer first (the Homebridge UI's page can't always download files), then returned to the page
      // the readings as a spreadsheet file; fetched in pieces like a backup (homebridge-ui/handlers.js)
      readingsCsv: ({ by } = {}) => readingsCsv(e, by === 'hour'
        ? 'hour'
        : 'day', e.settings.other?.name || 'Other'),
      exportData: () => {
        const d = e.toData()
        const data = {
          ...d,
          settings: {
            ...d.settings,
            web: undefined,
            clean: {
              ...d.settings.clean,
              key: '',
            },
          },
          exported: Date.now(),
          plugin: `${PLUGIN_NAME} ${VERSION}`,
        } // never the PIN, sign-ins or the Electricity Maps key
        const saved = saveBackup(this.dir, data)
        this.log.info(`Saved a backup: ${path.join(this.dir, 'backups', saved)}`)
        return { ...data, savedAs: saved }
      },
    }
  }

  // the addresses Find Shellys asks: this computer's home networks (the tests swap in their pretend Shellys)
  scanAddresses() {
    return scanTargets()
  }

  async findShellys() {
    const targets = this.scanAddresses()
    if (!targets.hosts.length) {
      throw Object.assign(
        new Error(
          'This computer doesn\'t seem to be on a home network, so there\'s nowhere to look. Add Shellys by address instead.',
        ),
        { user: true },
      )
    }
    this.log.info(`Looking for Shellys at ${targets.hosts.length} addresses on ${targets.networks.join(', ')}…`)
    const r = await findShellys({ targets })
    this.log.info(`Found ${r.found.length} Shelly${r.found.length === 1
      ? ''
      : 's'} in ${Math.round(r.ms / 1000)} s.`)
    // how its readings are named, so one added under another address still shows as added
    for (const s of r.found) {
      s.idPrefix = s.id
        ? `${{ rpc: 'shrpc', gen1: 'shg1', homekit: 'shk' }[s.kind]}:${s.id}:`
        : null
    }
    return r
  }

  afterImport() {
    if (this.engine.matterDevices.length) {
      this.matterDevices.connectAll()
    }
    this.em.set(this.engine.settings.em.host, this.engine.settings.em.channel)
  }
}

// Matter starts on a child bridge whose settings Homebridge accepts, or on the main bridge when Matter is on there: say what to fix
function checkBridgeConfig(api, log) {
  let cfg
  try {
    cfg = JSON.parse(fs.readFileSync(api.user.configPath(), 'utf8'))
  } catch {
    return
  }
  const plats = cfg.platforms || []
  const blocks = [
    ...plats,
    ...(cfg.accessories || []),
  ]
  const mine = plats.find(p => p.platform === PLATFORM_NAME)
  if (plats.filter(p => p.platform === PLATFORM_NAME).length > 1) {
    log.warn(
      'There are two ShellyHomeEnergy blocks in config.json. Keep one (the one with your child bridge settings) and restart.',
    )
  }
  const b = mine?._bridge
  if (!b) {
    // on the main bridge: fine when Matter is on there
    if (!cfg.bridge?.matter || cfg.bridge.matter.enabled === false) {
      log.warn(
        'Matter is off for the main bridge, which this plugin runs on. Turn on Matter for the main bridge, or put this plugin on a child bridge with Matter on (Plugins tab, its ⋮ menu → Child Bridge Config), Save, and restart.',
      )
    }
    return
  }
  if (!b.matter || b.matter.enabled === false) {
    log.warn(
      'Matter is off for this plugin\'s child bridge. Turn on "Enable Matter" in its Child Bridge Config, Save, and restart.',
    )
    return
  }
  for (const o of blocks) {
    if (o === mine || !o._bridge) {
      continue
    }
    const who = `"${o.name || o.platform || o.accessory}"`
    if (o._bridge.username && o._bridge.username === b.username) {
      log.warn(
        `This plugin's child bridge has the same bridge ID as ${who}. Remove one of them in JSON Config and restart.`,
      )
    }
    if (b.matter.port && o._bridge.matter?.port === b.matter.port) {
      log.warn(
        `This plugin's Matter port ${b.matter.port} is also used by ${who}, so Homebridge will turn Matter off for one of them. Change the port in Child Bridge Config and restart.`,
      )
    }
  }
  if (b.matter.port && cfg.bridge?.matter?.port === b.matter.port) {
    log.warn(
      `This plugin's Matter port ${b.matter.port} is also the main bridge's Matter port. Change one of them and restart.`,
    )
  }
}
