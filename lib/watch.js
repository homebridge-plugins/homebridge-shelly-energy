// Two things worth an alert: an appliance left on past a time its owner set, and a fridge or freezer on its own plug that hasn't
// run for far longer than it ever rests. Looked at once a minute (lib/platform.js); the tiles are in lib/hap-tiles.js. The step
// functions are pure; the rest is installed on Engine.prototype by lib/engine.js.
import { kindOf } from './phases.js'

const MIN = 60e3
const HOUR = 3600e3
const DAY = 24 * HOUR
const REST = 10 * MIN // an iron or oven off for less than this is its thermostat: still the same use
const LEARN = 7 * DAY // how long a fridge is watched before it's known how long it rests
const LEAST = 3 * HOUR // never said sooner: a defrost, or a door that stayed shut all night
const MOST = DAY
const GAPS = 400 // rests kept: about a week of them
const BLIND = 10 * MIN // not read for this long: what it did meanwhile isn't known

export const LEFT_MAX = 24 * 60 // minutes

/** Minutes an appliance may run before "left on" is said, as typed; 0 = never. */
export function cleanLeft(v) {
  const n = Math.round(+v)
  return Number.isFinite(n) && n > 0
    ? Math.min(LEFT_MAX, n)
    : 0
}

/**
 * How long it's been in use: { start, at, away }, or null once it has been off for longer than a thermostat's pause. start: when
 * this run began, or null; off: when the last one ended, or null. at: when it was last on. away: ms within that when nothing was
 * looking (Homebridge was off), so whether it was on isn't known.
 */
export function useStep(was, { start, off }, now) {
  if (start) {
    if (!was || start - was.at > REST) {
      return { start, at: now }
    }
    return start <= was.at && now - was.at > BLIND
      ? { ...was, at: now, away: (was.away || 0) + now - was.at }
      : { ...was, at: now }
  }
  if (!was) {
    return null
  }
  // a switch-off seen only after a long gap says nothing about when it really went off: up to the last look is all that's known
  const at = off && off - was.at <= BLIND
    ? Math.max(was.at, off)
    : was.at
  return now - at > REST
    ? null
    : { ...was, at }
}

/**
 * A fridge's rests. q: { from: when watching began, seen: the last look, off: when it stopped (null = running), gaps: [s] }.
 * known: whether its plug can be read now.
 */
export function restStep(q, { start, off, known }, now) {
  q = q && Number.isFinite(q.from) && q.from <= now
    ? { ...q, gaps: q.gaps || [] }
    : {
        from: now,
        seen: now,
        off: null,
        gaps: [],
      }
  if (!known) {
    return q
  }
  const blind = now - q.seen > BLIND
  q.seen = now
  if (start) {
    if (q.off != null && !blind) {
      q.gaps = [
        ...q.gaps,
        Math.max(0, Math.round((start - q.off) / 1000)),
      ].slice(-GAPS)
    }
    q.off = null
  } else if (q.off == null) {
    q.off = blind || !off
      ? now
      : Math.max(off, q.from)
  } else if (blind) {
    q.off = now // it may have run meanwhile
  }
  return q
}

/** What to say about a fridge: { state: 'learning' | 'unknown' | 'ok' | 'quiet', … }. */
export function restState(q, known, now) {
  if (!q) {
    return { state: 'learning', days: 0 }
  }
  if (!known || now - q.seen > BLIND) { // the second: just started, and not looked at yet
    return { state: 'unknown' }
  }
  if (now - q.from < LEARN) {
    return {
      state: 'learning',
      days: Math.floor((now - q.from) / DAY),
    }
  }
  const limit = Math.min(MOST, Math.max(LEAST, 3000 * Math.max(0, ...q.gaps)))
  const quiet = q.off == null
    ? 0
    : now - q.off
  return {
    state: quiet > limit
      ? 'quiet'
      : 'ok',
    limit: Math.round(limit / 1000),
    quiet: Math.round(quiet / 1000),
  }
}

export const watchMethods = {
  // only a fridge or freezer whose own plug is read all the time: nothing else says for sure that it hasn't run
  canRest(s) {
    return !!s.metered && !s.estimated && kindOf(s) === 'fridge'
  },
  plugRead(s) {
    const ids = this.devsOf(s)
    return ids.length > 0 && ids.every((id) => {
      const d = this.device(id)
      return !!d && d.reachable !== false
    })
  },
  /** Once a minute. Says so once: 'left' and 'quiet' events, for the log. */
  watch(now = Date.now()) {
    for (const s of this.sigs) {
      const run = { start: this.running[s.id] || null, off: this.lastOffAt[s.id] || null }
      if (s.leftMin) {
        const said = s.use?.said
        const use = useStep(s.use, run, now)
        if (use) {
          s.use = use
          if (!said && this.leftOn(s, now)) {
            use.said = true
            this.emit('left', s, this.leftOn(s, now))
          }
        } else {
          delete s.use
        }
      }
      if (this.canRest(s)) {
        const known = this.plugRead(s)
        s.rest = restStep(s.rest, { ...run, known }, now)
        const quiet = s.alertQuiet && restState(s.rest, known, now).state === 'quiet'
        if (quiet && !s.rest.said) {
          this.emit('quiet', s, restState(s.rest, known, now))
        }
        s.rest.said = !!quiet
      } else if (s.rest) {
        delete s.rest
      }
    }
    this.dataDirty = true
  },
  /** On for longer than its owner's limit: { min } it's been in use, or null. */
  leftOn(s, now = Date.now()) {
    if (!s.leftMin) {
      return null
    }
    const use = useStep(s.use, { start: this.running[s.id] || null, off: this.lastOffAt[s.id] || null }, now)
    const min = use
      ? (use.at - use.start - (use.away || 0)) / MIN // up to when it was last on: a pause isn't more use
      : 0
    return min >= s.leftMin
      ? {
          min: Math.floor(min),
        }
      : null
  },
  /** For the page and the tile: null when it isn't a fridge or freezer on its own plug. */
  restNow(s, now = Date.now()) {
    return this.canRest(s)
      ? restState(s.rest, this.plugRead(s), now)
      : null
  },
}
