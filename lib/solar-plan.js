// "Would solar pay off?": what panels of a few sizes would have made over the last year's real sunshine, set beside this home's
// own use hour by hour, and what that would have saved. For homes without panels. Pure functions; lib/weather.js asks for the
// sunshine, and only when this is switched on.
import { dayKey } from './engine-util.js'
import { hasPlan, priceAt } from './tariff.js'

export const SIZES = [3, 5, 8] // kW of panels
const TURN = {
  N: 180,
  NE: -135,
  E: -90,
  SE: -45,
  S: 0,
  SW: 45,
  W: 90,
  NW: 135,
} // as Open-Meteo counts it: 0 is south, 180 north
// What's left of the sunshine on the panels after heat, wiring, dirt and the inverter. Calculators such as PVGIS come to about 0.77;
// this is lower because Open-Meteo's sunshine ran bright beside published yields for Auckland, Sydney and London (checked on 2026).
const KEEPS = { lo: 0.62, mid: 0.72, hi: 0.82 }
// Appliances run in bursts, so less solar is used on the spot than hourly sums say. Measured second by second on 40 made-up
// homes of real appliance recordings: 0.79 to 0.96 of the hourly sum.
const BURSTS = { lo: 0.8, mid: 0.9, hi: 0.95 }
// A home battery: how much of its size can be used, what comes back of what's put in, and the kW it can take or give per kWh of size
const BATTERY = { usable: 0.9, back: 0.9, rate: 0.5 }
const EITHER_WAY = 0.15 // real ones differ in all three, and wear: what one is worth is given this much either way
const WAYS = Object.keys(KEEPS)
const USED = 0.05 // kWh: less than this in a day means the meter wasn't being read
export const NEED_DAYS = 7
const MAX_ROOFS = 3
const LONG = 3 * 864e5 // ms without an answer before it's called stopped rather than a short fault
export const FULL_DAYS = 330 // with fewer days of readings than this, the answer is called rough

function within(v, lo, hi, other) {
  return v != null && v !== '' && +v >= lo && +v <= hi
    ? +v
    : other
}

const empty = () => Array.from({ length: 24 }).fill(0)
const total = a => a.reduce((x, v) => x + v, 0)

/** Two or three roofs with panels on: [{ facing, tilt, kw }]. Fewer than two with a size: [], and the one facing and slope are used. */
function cleanRoofs(roofs) {
  const list = (Array.isArray(roofs)
    ? roofs
    : [])
    .map(r => ({
      facing: Object.hasOwn(TURN, r?.facing ?? '')
        ? r.facing
        : '',
      tilt: Math.round(within(r?.tilt, 0, 90, 25)),
      kw: within(r?.kw, 0.1, 100, 0),
    }))
    .filter(r => r.kw)
    .slice(0, MAX_ROOFS)
  return list.length > 1
    ? list
    : []
}

/** The roofs to ask for sunshine on: the two or three there are, or the one. */
export function roofsOf(plan) {
  return plan.roofs.length
    ? plan.roofs
    : [
        { facing: plan.facing, tilt: plan.tilt, kw: 1 },
      ]
}

/** One year's sunshine for panels on several roofs: each hour shared out by how many kW are on each. Days not known for all are left out. */
export function mixSun(suns, kws) {
  const all = total(kws)
  return Object.fromEntries(Object.keys(suns[0])
    .filter(key => suns.every(s => s[key]))
    .map(key => [
      key,
      empty().map((_, h) => suns.reduce((x, s, i) => x + (s[key][h] * kws[i]) / all, 0)),
    ]))
}

/** The way panels should face when nobody has said: towards the equator. */
export function bestFacing(lat) {
  return lat < 0
    ? 'N'
    : 'S'
}
export const azimuthOf = facing => TURN[facing]

/** What's wrong when the sunshine can't be had: 'changed' (it answers, but not with this), 'stopped' (for days) or 'short'. */
export function sunTrouble(error, since, now = Date.now()) {
  if (error.gone) {
    return 'changed'
  }
  return now - since >= LONG
    ? 'stopped'
    : 'short'
}

/** The card's settings, as saved. Off, with nothing asked for, unless there's a place. facing '' is the best one for the place. */
export function cleanSolarPlan(s) {
  const at = (v, max) => {
    const n = within(v, -max, max, null)
    return n == null
      ? null
      : Math.round(n * 10) / 10 // about 10 km
  }
  const lat = at(s?.lat, 90)
  const lon = at(s?.lon, 180)
  const known = lat != null && lon != null
  const roofs = cleanRoofs(s?.roofs)
  return {
    on: s?.on === true && known,
    place: known
      ? String(s.place ?? '').replace(/[\p{Cc}<>]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 80)
      : '',
    lat: known ? lat : null,
    lon: known ? lon : null,
    tilt: Math.round(within(s?.tilt, 0, 90, 25)),
    facing: Object.hasOwn(TURN, s?.facing ?? '')
      ? s.facing
      : '',
    roofs,
    sell: within(s?.sell, 0, 100, 0),
    net: s?.net === true,
    size: roofs.length // what's on the roofs, added up
      ? Math.min(100, Math.round(total(roofs.map(r => r.kw)) * 100) / 100)
      : within(s?.size, 0.5, 100, 0),
    price: within(s?.price, 0, 1e9, 0),
    rebate: within(s?.rebate, 0, 1e9, 0),
    watts: Math.round(within(s?.watts, 50, 2000, 0)), // of one panel, when the page counts panels instead of kW
    inverter: within(s?.inverter, 0.5, 100, 0), // kW: the most it can give at once
    battery: Math.round(within(s?.battery, 1, 200, 0) * 100) / 100, // kWh, all of them together
    batteries: Math.round(within(s?.batteries, 1, 50, 1)), // how many that is, for the page
    batteryPrice: within(s?.batteryPrice, 0, 1e9, 0),
    together: within(s?.together, 0, 1e9, 0), // one price for panels and battery, for a quote that doesn't split it
    tax: within(s?.tax, 0, 50, 0), // % to add to the three prices; 0 when they include it
    since: within(s?.since, 1, 1e14, 0), // when the sunshine stopped coming; 0 while it does
  }
}

/**
 * Sunshine on the panels by day and hour of this computer's clock: { 'YYYY-MM-DD': [kWh/m² for 24 hours] }, from Open-Meteo's
 * hourly W/m², where each value is the average of the hour before its time. Days not all there are left out.
 */
export function sunByDay(times, watts) {
  const days = {}
  const got = {}
  times.forEach((t, i) => {
    const w = watts[i]
    if (!Number.isFinite(t) || !Number.isFinite(w)) {
      return
    }
    // in halves, for the places whose clock is half an hour out
    for (const back of [45, 15]) {
      const d = new Date((t - back * 60) * 1000)
      const key = dayKey(d.getTime())
      ;(days[key] ??= empty())[d.getHours()] += Math.max(0, w) / 2000
      got[key] = (got[key] || 0) + 1
    }
  })
  for (const key of Object.keys(days)) {
    if (got[key] < 46) { // 48 halves, or two fewer: the clocks go forward, or one hour is missing
      delete days[key]
    }
  }
  return days
}

// the pictures' figures: an average day over the year, and in the sunniest and the dullest month, hour by hour
function averageDays(months) {
  const mean = (list) => {
    const n = list.reduce((x, m) => x + m.n, 0)
    const of = k => empty().map((_, h) => list.reduce((x, m) => x + m[k][h], 0) / n)
    return {
      made: of('made'),
      self: of('self'),
      stored: of('stored'),
      back: of('back'),
      use: of('use'),
    }
  }
  const whole = Object.entries(months)
    .filter(([, m]) => m.n >= 20)
    .map(([key, m]) => ({
      month: +key.slice(5),
      ...mean([m]),
    }))
    .sort((a, b) => total(b.made) - total(a.made))
  return {
    year: mean(Object.values(months)),
    ...(whole.length > 1
      ? {
          high: whole[0],
          low: whole.at(-1),
        }
      : {}),
  }
}

// the home's use in each hour of a day: that day's own when it's known, and otherwise as on its average day
function useByDay(energy, keys) {
  const sum = empty()
  let days = 0
  let kwh = 0
  for (const d of Object.values(energy)) {
    if (d?.total > USED && d.h?.length === 24) {
      days++
      kwh += d.total
      d.h.forEach((v, h) => (sum[h] += v))
    }
  }
  const usual = sum.map(v => v / Math.max(1, days))
  const mean = kwh / Math.max(1, days)
  return {
    days,
    own: keys.filter(k => energy[k]?.total > USED).length,
    of(key) {
      const d = energy[key]
      if (!(d?.total > USED)) {
        return usual
      }
      return d.h?.length === 24
        ? d.h
        : usual.map(v => (v * d.total) / mean)
    },
  }
}

/**
 * What panels would have done over the days in `sun`, made up to a whole year. plan: the saved settings; tariff: the home's own.
 * { days, rough, use, sizes: [{ kw, quoted, made, self, saved, years }] }: made, self (used at home) and saved are
 * { lo, mid, hi } a year; years is { lo, hi } for the size in the quote. show is the middle estimate for one size, the one in the
 * quote or else 5 kW, for the pictures: { kw, made, self, stored, back, bought, saved, kept, earned, days }. battery is what one adds for
 * that size: { kwh, stored, extra: { lo, mid, hi }, years } a year, null without one. whole: { cost, years } for the panels and battery
 * of the quote as one, when both can be priced. trim: the part, { mid, hi } of 1, that the quote's inverter can't pass on; null without
 * one. clock: false when the sun is highest at an odd
 * hour, so this computer's time zone isn't the town's. { days, need } with too few readings.
 */
export function solarWorth({ sun, energy, plan, tariff }) {
  const keys = Object.keys(sun).sort()
  const use = useByDay(energy, keys)
  if (use.days < NEED_DAYS || !keys.length) {
    return { days: use.days, need: NEED_DAYS }
  }
  const year = 365 / keys.length
  const priced = hasPlan(tariff)
  const sizes = [
    ...new Set([
      ...SIZES,
      ...(plan.size
        ? [plan.size]
        : []),
    ]),
  ].sort((a, b) => a - b)
  const blank = () => Object.fromEntries(WAYS.map(w => [
    w,
    {
      made: 0,
      trim: 0, // more than the inverter could give
      self: 0,
      stored: 0,
      back: 0,
      saved: 0,
      kept: 0, // the part of saved that came out of the battery
      months: {},
    },
  ]))
  const sums = sizes.map(blank)
  const withBattery = plan.battery
    ? blank()
    : null
  const charge = { lo: 0, mid: 0, hi: 0 } // kWh in the battery
  const shown = sizes.indexOf(plan.size || 5)
  const months = {}
  let used = 0
  for (const key of keys) {
    const [y, m, d] = key.split('-').map(Number)
    const month = key.slice(0, 7)
    const at = use.of(key)
    const pic = (months[month] ??= {
      n: 0,
      made: empty(),
      self: empty(),
      stored: empty(),
      back: empty(),
      use: empty(),
    })
    pic.n++
    for (let h = 0; h < 24; h++) {
      const price = priced
        ? priceAt(tariff, new Date(y, m - 1, d, h, 30))
        : 0
      used += at[h]
      pic.use[h] += at[h]
      sizes.forEach((kw, i) => {
        for (const w of WAYS) {
          const s = sums[i][w]
          const could = sun[key][h] * kw * KEEPS[w]
          // the quote's own inverter: the other sizes would come with one to suit them
          const made = plan.inverter && kw === plan.size
            ? Math.min(could, plan.inverter)
            : could
          s.trim += could - made
          const self = Math.min(made, at[h]) * BURSTS[w]
          const add = (to, stored, put) => {
            const spare = made - self - put
            const left = Math.max(0, at[h] - self - stored)
            to.made += made
            to.self += self
            to.stored += stored
            to.back += spare
            to.saved += (self + stored) * price
            to.kept += stored * price
            const M = (to.months[month] ??= { imp: 0, cost: 0, exp: 0 })
            M.imp += left
            M.cost += left * price
            M.exp += spare
            return spare
          }
          let sent = add(s, 0, 0)
          if (i !== shown) {
            continue
          }
          let stored = 0
          if (withBattery) {
            // it takes what's spare, and gives it back as soon as the home needs it
            const most = plan.battery * BATTERY.rate
            const put = Math.max(0, Math.min(made - self, most, (plan.battery * BATTERY.usable - charge[w]) / BATTERY.back))
            charge[w] += put * BATTERY.back
            stored = Math.min(at[h] - self, most, charge[w])
            charge[w] -= stored
            sent = add(withBattery[w], stored, put)
          }
          if (w === 'mid') {
            pic.made[h] += made
            pic.self[h] += self
            pic.stored[h] += stored
            pic.back[h] += sent
          }
        }
      })
    }
  }
  // what goes back: at the buy-back rate, or with net metering taken off what was bought that month
  const back = s => Object.values(s.months).reduce((sum, { imp, cost, exp }) => {
    const off = plan.net && imp > 0
      ? Math.min(exp, imp)
      : 0
    return sum + (off
      ? (off * cost) / imp
      : 0) + (exp - off) * plan.sell
  }, 0)
  const M = (withBattery || sums[shown]).mid
  const taxed = 1 + (plan.tax || 0) / 100
  const [panelPrice, ownPrice, together] = [plan.price, plan.batteryPrice, plan.together].map(v => (v || 0) * taxed)
  const pays = panelPrice - plan.rebate
  // a quote with one price for both, and a price for the panels: the rest is the battery's
  const batteryPrice = ownPrice || (panelPrice > 0
    ? Math.max(0, together - panelPrice)
    : 0)
  const batteryWorth = () => {
    const extra = priced
      ? WAYS.map((w) => {
          const [a, b] = [sums[shown][w], withBattery[w]]
          return Math.max(0, b.saved + back(b) - a.saved - back(a)) * year
        })
      : null
    // more sun isn't always more for a battery to do, so the range is put in order
    const ends = extra && [...extra].sort((a, b) => a - b)
    return {
      kwh: plan.battery,
      stored: withBattery.mid.stored * year,
      extra: extra && { lo: ends[0] * (1 - EITHER_WAY), mid: extra[1], hi: ends[2] * (1 + EITHER_WAY) },
      years: batteryPrice > 0 && ends?.[0] >= 1
        ? { lo: batteryPrice / (ends[2] * (1 + EITHER_WAY)), hi: batteryPrice / (ends[0] * (1 - EITHER_WAY)) }
        : null,
    }
  }
  const days = averageDays(months)
  const battery = withBattery && batteryWorth()
  const wholeCost = (together || (panelPrice > 0 && batteryPrice > 0
    ? panelPrice + batteryPrice
    : 0)) - plan.rebate
  const rows = sizes.map((kw, i) => {
    const all = pick => Object.fromEntries(WAYS.map(w => [w, pick(sums[i][w]) * year]))
    const quoted = kw === plan.size
    const saved = priced
      ? all(s => s.saved + back(s))
      : null
    return {
      kw,
      quoted,
      made: all(s => s.made),
      self: all(s => s.self),
      saved,
      years: quoted && pays > 0 && saved?.lo > 0
        ? { lo: pays / saved.hi, hi: pays / saved.lo }
        : null,
    }
  })
  const panels = rows[shown].saved
  const whole = plan.size && battery?.extra && wholeCost > 0 && panels.lo > 0
    ? {
        cost: wholeCost,
        years: { lo: wholeCost / (panels.hi + battery.extra.hi), hi: wholeCost / (panels.lo + battery.extra.lo) },
      }
    : null
  const trimmed = w => sums[shown][w].trim / ((sums[shown][w].made + sums[shown][w].trim) || 1)
  const noon = days.year.made.indexOf(Math.max(...days.year.made))
  return {
    days: use.own,
    rough: use.own < FULL_DAYS,
    clock: noon >= 8 && noon <= 16,
    use: used * year,
    battery,
    trim: plan.inverter && plan.size
      ? {
          mid: trimmed('mid'),
          hi: trimmed('hi'),
        }
      : null,
    show: {
      kw: sizes[shown],
      made: M.made * year,
      self: M.self * year,
      stored: M.stored * year,
      back: M.back * year,
      bought: (used - M.self - M.stored) * year,
      saved: priced
        ? (M.saved - M.kept) * year
        : null,
      kept: priced
        ? M.kept * year
        : null,
      earned: priced
        ? back(M) * year
        : null,
      days,
    },
    sizes: rows,
    whole,
  }
}
