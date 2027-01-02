// Alerts: an appliance left on past a set time, and a fridge or freezer on its own plug that has stopped running.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { it } from 'vitest'

import { fakeApi, fakeLog, Service } from '../test/fake-homebridge.js'
import { Engine } from './engine.js'
import { HapTiles } from './hap-tiles.js'
import { importBackup } from './import.js'
import { cleanLeft, restState, restStep, useStep } from './watch.js'

const MIN = 60e3
const HOUR = 3600e3
const DAY = 24 * HOUR
const quiet = {
  info() {},
  warn() {},
  error() {},
  debug() {},
}
function mk() {
  return new Engine({
    file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'he-watch-')), 'state.json'),
    log: quiet,
  })
}
function tiles(e) {
  const api = fakeApi()
  const h = new HapTiles({
    api,
    log: fakeLog(),
    engine: e,
    pluginName: 'p',
    platformName: 'q',
  })
  h.sync()
  return {
    h,
    api,
    of: name => api.rec.hapReg.find(a => a.displayName === name)?.getService(Service.OccupancySensor),
  }
}

it('minutes: whole, at most a day, 0 for none', () => {
  assert.deepEqual([45, '45', 0, -3, 'x', null, 5000, 1.4].map(cleanLeft), [45, 45, 0, 0, 0, 0, 1440, 1])
})

it('left on: an iron\'s thermostat clicking is one use; once it has been off for a while the next is a new one', () => {
  let u = null
  const t0 = 1e12
  // on for 1 minute in every 4
  for (let m = 0; m <= 50; m++) {
    const start = m % 4 === 0
      ? t0 + m * MIN
      : null
    const off = m % 4 && m
      ? t0 + (m - (m % 4) + 1) * MIN
      : null
    u = useStep(u, { start, off }, t0 + m * MIN)
  }
  assert.equal(u.start, t0)
  const off = t0 + 49 * MIN
  assert.ok(useStep(u, { start: null, off }, off + 9 * MIN))
  assert.equal(useStep(u, { start: null, off }, off + 11 * MIN), null)
  assert.equal(useStep(u, { start: off + 20 * MIN, off }, off + 20 * MIN).start, off + 20 * MIN)
})

it('left on: the tile turns on once at the time set, stays on over a restart, and off when it stops; said once', () => {
  const e = mk()
  const iron = e.newSig('Iron', { watts: 1500 })
  assert.equal(e.settings.features.alerts, false)
  e.editSig(iron.id, { leftMin: 45 })
  assert.equal(e.settings.features.alerts, true, 'asking for it switches Alerts on')
  const { h, of } = tiles(e)
  const occ = () => of('Iron left on').value('OccupancyDetected')
  let said = 0
  e.on('left', () => said++)
  const now = Date.now()
  e.running[iron.id] = now - 44 * MIN
  e.watch(now)
  h.pushAll()
  assert.equal(occ(), 0)
  e.running[iron.id] = now - 46 * MIN
  iron.use = null
  e.watch(now)
  h.pushAll()
  assert.equal(occ(), 1)
  e.watch(now + MIN)
  assert.equal(said, 1)
  assert.equal(e.view().sigs[0].leftOn.min, 46)
  // restart
  const again = mk()
  again.fromData(JSON.parse(JSON.stringify(e.toData())))
  again.on('left', () => said++)
  again.watch(now + 2 * MIN)
  assert.equal(said, 1, 'not said again')
  assert.ok(again.leftOn(again.sigs[0], now + 2 * MIN))
  // off
  delete e.running[iron.id]
  e.lastOffAt[iron.id] = now - 15 * MIN
  iron.use.at = now - 15 * MIN
  e.watch(now)
  h.pushAll()
  assert.equal(occ(), 0)
  // taken away
  e.editSig(iron.id, { leftMin: 0 })
  h.sync()
  assert.ok(!h.wanted().some(w => w.flag === 'left'))
  assert.equal(iron.use, undefined)
})

it('a freezer\'s rests: learned for a week, then a long one is said; a defrost, or a plug that can\'t be read, isn\'t', () => {
  const t0 = 1e12
  let q
  let t = t0
  let off = null
  const states = new Set()
  const look = (start, known = true) => {
    q = restStep(q, { start, off, known }, t)
    states.add(restState(q, known, t).state)
    t += MIN
  }
  // 20 minutes on, 40 off, for ten days, with a 90-minute rest around a defrost each day
  for (let d = 0; d < 10; d++) {
    for (let c = 0; c < 23; c++) {
      const start = t
      for (let i = 0; i < 20; i++) look(start)
      off = t
      for (let i = 0; i < (c === 5
        ? 90
        : 40); i++) look(null)
    }
  }
  assert.deepEqual([...states], ['learning', 'ok'])
  const ok = restState(q, true, t)
  assert.ok(ok.limit >= 3 * 3600 && ok.limit <= 5 * 3600, `${ok.limit}`)
  // it stops
  let m = 0
  while (restState(q, true, t).state !== 'quiet' && m < 2000) {
    look(null)
    m++
  }
  assert.ok(m > 180 && m < 300, `said after ${m} minutes more`)
  // running again: fine at once
  look(t)
  assert.equal(restState(q, true, t).state, 'ok')
  // the plug is lost for a day while it's off, then back: what it did meanwhile isn't known, so it starts counting again
  off = t
  look(null)
  const gaps = q.gaps.length
  for (let i = 0; i < 1440; i++) look(null, false)
  assert.equal(restState(q, false, t).state, 'unknown')
  look(null)
  assert.equal(restState(q, true, t).state, 'ok')
  look(t)
  assert.equal(q.gaps.length, gaps + 1)
  assert.ok(q.gaps.at(-1) < 300, 'the day away isn\'t taken for a rest')
})

it('a freezer that hardly ever stops (an inverter one): a stop of three hours is still said', () => {
  let t = 1e12
  let q
  const start = t
  for (let i = 0; i < 9 * 1440; i++, t += MIN) q = restStep(q, { start, off: null, known: true }, t)
  const off = t
  for (let i = 0; i < 175; i++, t += MIN) q = restStep(q, { start: null, off, known: true }, t)
  assert.equal(restState(q, true, t).state, 'ok')
  for (let i = 0; i < 10; i++, t += MIN) q = restStep(q, { start: null, off, known: true }, t)
  assert.equal(restState(q, true, t).state, 'quiet')
})

it('only for a fridge or freezer on its own plug; the tile isn\'t active while its plug can\'t be read', () => {
  const e = mk()
  const guess = e.newSig('Fridge', { watts: 120 })
  assert.throws(() => e.editSig(guess.id, { alertQuiet: true }), /own plug/)
  const dev = {
    id: 'shrpc:a:0',
    name: 'Freezer plug',
    type: 'Outlet',
    on: true,
    values: { Watts: 80 },
    reachable: true,
  }
  e.setSource('shelly', [dev])
  const s = e.track(dev.id)
  e.editSig(s.id, { name: 'Freezer', alertQuiet: true })
  assert.equal(e.restNow(s).state, 'learning')
  const now = Date.now()
  s.rest = {
    from: now - 20 * DAY,
    seen: now - MIN,
    off: now - 6 * HOUR,
    gaps: [2400, 3000],
  }
  delete e.running[s.id]
  const { h, of } = tiles(e)
  const svc = of('Freezer not running')
  assert.equal(svc.value('OccupancyDetected'), 1)
  assert.equal(svc.value('StatusActive'), true)
  let said = 0
  e.on('quiet', () => said++)
  e.watch(now)
  e.watch(now + MIN)
  assert.equal(said, 1)
  e.setSource('shelly', [
    { ...dev, reachable: false },
  ])
  h.pushAll()
  assert.equal(svc.value('OccupancyDetected'), 0)
  assert.equal(svc.value('StatusActive'), false)
  // both choices come back with a backup
  e.editSig(s.id, { leftMin: 90 })
  const other = mk()
  importBackup(other, JSON.parse(JSON.stringify(e.toData())))
  const back = other.sigs.find(x => x.name === 'Freezer')
  assert.deepEqual([back.leftMin, back.alertQuiet], [90, true])
  assert.equal(other.settings.features.alerts, true)
})

it('left on: not said when it was switched off before its time, though the pause after it runs past it', () => {
  const e = mk()
  const iron = e.newSig('Iron', { watts: 1500 })
  e.editSig(iron.id, { leftMin: 60 })
  let said = 0
  e.on('left', () => said++)
  const t0 = Date.now()
  e.running[iron.id] = t0
  for (let m = 0; m < 55; m++) e.watch(t0 + m * MIN)
  delete e.running[iron.id]
  e.lastOffAt[iron.id] = t0 + 55 * MIN
  for (let m = 55; m <= 70; m++) {
    e.watch(t0 + m * MIN)
    assert.equal(e.leftOn(iron, t0 + m * MIN), null, `at ${m} minutes`)
  }
  assert.equal(said, 0)
  // on past it: said, and a click of its thermostat doesn't take it back
  e.running[iron.id] = t0 + 100 * MIN
  for (let m = 100; m <= 161; m++) e.watch(t0 + m * MIN)
  assert.equal(said, 1)
  delete e.running[iron.id]
  e.lastOffAt[iron.id] = t0 + 161 * MIN
  e.watch(t0 + 165 * MIN)
  assert.ok(e.leftOn(iron, t0 + 165 * MIN))
})

it('left on: the time Homebridge was off isn\'t counted, if it was on before and after', () => {
  const e = mk()
  const iron = e.newSig('Iron', { watts: 1500 })
  e.editSig(iron.id, { leftMin: 60 })
  const t0 = Date.now() - 12 * HOUR
  e.running[iron.id] = t0
  for (let m = 0; m <= 20; m++) e.watch(t0 + m * MIN)
  const again = mk()
  again.fromData(JSON.parse(JSON.stringify(e.toData())))
  again.running[iron.id] = t0
  const s = again.sigById(iron.id)
  const t1 = t0 + 8 * HOUR
  assert.equal(again.leftOn(s, t1), null, 'before the first look')
  let said = null
  again.on('left', (_s, on) => (said = on))
  for (let m = 0; m <= 39; m++) again.watch(t1 + m * MIN)
  assert.equal(said, null, '20 minutes before and 39 after')
  for (let m = 40; m <= 42; m++) again.watch(t1 + m * MIN)
  assert.equal(said.min, 60)
  // a restart of a few minutes is still the same use
  assert.equal(useStep({ start: t0, at: t0 + 5 * MIN }, { start: t0, off: null }, t0 + 8 * MIN).away, undefined)
})

it('left on: switched off while Homebridge was off, the time it was off isn\'t counted', () => {
  const t0 = Date.now() - 12 * HOUR
  const t1 = t0 + 20 * MIN + 5 * HOUR
  // after the start its run is ended: at the first look already, or seconds after it
  for (const late of [false, true]) {
    const e = mk()
    const iron = e.newSig('Iron', { watts: 1500 })
    e.editSig(iron.id, { leftMin: 60 })
    e.running[iron.id] = t0
    for (let m = 0; m <= 20; m++) e.watch(t0 + m * MIN)
    const again = mk()
    again.fromData(JSON.parse(JSON.stringify(e.toData())))
    const s = again.sigById(iron.id)
    let said = 0
    again.on('left', () => said++)
    again.running[iron.id] = t0
    if (late) {
      again.watch(t1)
    }
    delete again.running[iron.id]
    again.lastOffAt[iron.id] = t1 + 5e3
    for (let m = 1; m <= 15; m++) {
      assert.equal(again.leftOn(s, t1 + m * MIN), null, `${m} minutes after the start`)
      again.watch(t1 + m * MIN)
    }
    assert.equal(said, 0)
    assert.equal(s.use, undefined)
    // the next time it's used counts from its own start
    again.running[iron.id] = t1 + HOUR
    for (let m = 60; m <= 121; m++) again.watch(t1 + m * MIN)
    assert.equal(said, 1)
    assert.equal(again.leftOn(s, t1 + 121 * MIN).min, 61)
  }
  // off within the few minutes of a restart: up to then is its own
  const use = useStep({ start: t0, at: t0 + 5 * MIN }, { start: null, off: t0 + 8 * MIN }, t0 + 9 * MIN)
  assert.equal(use.at, t0 + 8 * MIN)
})

it('a freezer isn\'t called quiet in the first minute after Homebridge was off for hours', () => {
  const t = 1e12
  const q = {
    from: t - 30 * DAY,
    seen: t - 8 * HOUR,
    off: t - 8 * HOUR - 10 * MIN,
    gaps: Array.from({ length: 50 }).fill(2400),
  }
  assert.equal(restState(q, true, t).state, 'unknown')
  assert.equal(restState({ ...q }, true, t - 8 * HOUR + 5 * MIN).state, 'ok')
  // once it has been looked at, its rest is counted from then
  const next = restStep(q, { start: null, off: q.off, known: true }, t)
  assert.equal(restState(next, true, t).state, 'ok')
})
