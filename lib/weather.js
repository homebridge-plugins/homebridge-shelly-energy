// Daily temperatures from Open-Meteo (https://open-meteo.com, CC BY 4.0, free for non-commercial use, no account or key), for
// the week-ahead forecast, and with a solar clamp the sunshine too. Off unless switched on. All it sends is a town name when the user looks one up, and that town's
// position rounded to 0.1 degree (about 10 km). "Would solar pay off?" (lib/solar-plan.js) asks for a past year's sunshine too, only when
// it's switched on: that also sends the roof's slope and direction.
import { sunByDay } from './solar-plan.js'

const FIND = 'https://geocoding-api.open-meteo.com/v1/search'
const DAILY = 'https://api.open-meteo.com/v1/forecast'
const PAST = 'https://archive-api.open-meteo.com/v1/archive'
const YEARS_KEPT = 3 // the most roofs there can be (lib/solar-plan.js)
const YEAR_KEEP = 7 * 864e5 // ms a year's sunshine is used for
const YEAR_LAG = 6 // days: the newest ones aren't all in yet
const YEAR_PARTS = 4 // a reply each, to stay well under MAX_BYTES
const KEEP = 3 * 3600e3 // ms a reply is used for
const RETRY = 10 * 60e3 // ms before asking again after a failure, and twice as long after each more
const RETRY_SOON = 60e3 // the same for a year's sunshine when there was no answer at all: somebody is waiting for it
const RETRY_MOST = 12 * 3600e3
const MAX_BYTES = 200_000

/** What to remember of a failure: when, for what, how many in a row, and how long to leave it. */
function failure(was, where, error, now, first = RETRY) {
  const n = was?.where === where
    ? was.n + 1
    : 1
  return {
    at: now,
    where,
    message: error.message,
    error,
    n,
    wait: Math.min(RETRY_MOST, first * 2 ** (n - 1)),
  }
}
const tooSoon = (failed, where, now) => failed?.where === where && now - failed.at < failed.wait
// it answered, and said no (4xx): asking again won't help, and after a 429 it makes things worse
const refused = e => e.status >= 400 && e.status < 500

const ALL = '' // not for one roof: for every one
/** The newest few only, so trying one roof after another doesn't add up. */
function keep(map, key, value, most) {
  map.delete(key)
  map.set(key, value)
  while (map.size > most) {
    map.delete(map.keys().next().value)
  }
}

const roundPosition = v => Math.round(v * 10) / 10
const DATE = /^\d{4}-\d\d-\d\d/
function reply(held, error) {
  return {
    temps: held?.temps ?? {},
    error,
    ...(held?.sky
      ? { sky: held.sky }
      : {}),
  }
}

function skyOf(d) {
  const day = {}
  for (const [i, t] of (d?.daily?.time ?? []).entries()) {
    const v = d.daily.shortwave_radiation_sum?.[i]
    if (DATE.test(t) && Number.isFinite(v)) {
      day[t] = v
    }
  }
  // each value is the average of the hour before its time: 12:00 is the hour from 11, and 00:00 belongs to the day before
  const hour = {}
  for (const [i, t] of (d?.hourly?.time ?? []).entries()) {
    const v = d.hourly.shortwave_radiation?.[i]
    if (!DATE.test(t) || !Number.isFinite(v)) {
      continue
    }
    const end = new Date(`${t.slice(0, 13)}:00:00Z`)
    end.setUTCHours(end.getUTCHours() - 1)
    const from = end.toISOString()
    ;(hour[from.slice(0, 10)] ??= Array.from({ length: 24 }).fill(0))[+from.slice(11, 13)] = v
  }
  return { day, hour }
}

export class Weather {
  constructor({ fetcher = (...a) => fetch(...a) } = {}) {
    this.fetcher = fetcher
    this.cache = null // { at, where, temps }
    this.failed = null // see failure()
    this.asking = null // { where, promise }
    this.years = new Map() // where -> { at, sun }: one for each roof with panels
    this.yearFailed = new Map() // where -> failure(), and ALL -> the last 429: too many for one roof is too many for any
    this.yearAsking = new Map() // where -> promise
  }

  /**
   * The last year's sunshine on panels at this slope and direction: { 'YYYY-MM-DD': [kWh/m² for 24 hours] }. Kept for a week.
   * azimuth as Open-Meteo counts it: 0 south, 180 north, -90 east, 90 west.
   */
  async sunYear(lat, lon, tilt, azimuth, now = Date.now()) {
    const where = [lat, lon, tilt, azimuth].join()
    const had = this.years.get(where)
    if (had && now - had.at < YEAR_KEEP) {
      keep(this.years, where, had, YEARS_KEPT) // in use, so a roof that was turned another way is the one to go
      return had.sun
    }
    for (const key of [ALL, where]) {
      const failed = this.yearFailed.get(key)
      if (tooSoon(failed, key, now)) {
        const { message, status, gone } = failed.error
        throw Object.assign(new Error(message), { status, gone, sun: had?.sun ?? null })
      }
    }
    if (!this.yearAsking.has(where)) {
      this.yearAsking.set(where, this.askYear(where, {
        latitude: lat,
        longitude: lon,
        tilt,
        azimuth,
      }, now).finally(() => this.yearAsking.delete(where)))
    }
    return this.yearAsking.get(where)
  }

  async askYear(where, spot, now) {
    const day = back => new Date(now - back * 864e5).toISOString().slice(0, 10)
    const size = Math.ceil(366 / YEAR_PARTS)
    const ask = async (i) => {
      const url = `${PAST}?${new URLSearchParams({
        ...Object.fromEntries(Object.entries(spot).map(([k, v]) => [
          k,
          String(v),
        ])),
        hourly: 'global_tilted_irradiance',
        start_date: day(YEAR_LAG + (i + 1) * size - 1),
        end_date: day(YEAR_LAG + i * size),
        timeformat: 'unixtime',
        timezone: 'GMT',
      })}`
      return this.get(url).catch((e) => {
        if (refused(e)) {
          throw e
        }
        return this.get(url) // it's a big question, and sometimes the first try times out
      })
    }
    try {
      const parts = await Promise.all(Array.from({ length: YEAR_PARTS }, (_, i) => ask(YEAR_PARTS - 1 - i)))
      const list = k => parts.flatMap(p => (Array.isArray(p?.hourly?.[k])
        ? p.hourly[k]
        : []))
      const sun = sunByDay(list('time'), list('global_tilted_irradiance'))
      if (Object.keys(sun).length < 330) {
        throw Object.assign(new Error('Open-Meteo didn\'t send a whole year of sunshine'), { gone: true })
      }
      keep(this.years, where, { at: now, sun }, YEARS_KEPT)
      this.yearFailed.delete(where)
      this.yearFailed.delete(ALL)
      return sun
    } catch (e) {
      // gone: it answered, but no longer with this. The last good year is still worth showing
      const error = Object.assign(e, {
        sun: this.years.get(where)?.sun ?? null,
      })
      const key = e.status === 429
        ? ALL
        : where
      keep(this.yearFailed, key, failure(this.yearFailed.get(key), key, error, now, refused(e)
        ? RETRY
        : RETRY_SOON), YEARS_KEPT + 1)
      throw error
    }
  }

  async get(url) {
    const res = await this.fetcher(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    }).catch(() => {
      throw new Error('Open-Meteo couldn\'t be reached: is the Homebridge computer on the internet?')
    })
    if (!res.ok) {
      throw Object.assign(new Error(`Open-Meteo answered ${res.status}`), { status: res.status, gone: res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status) })
    }
    const text = await res.text()
    if (text.length > MAX_BYTES) {
      throw new Error('Open-Meteo\'s answer was too large')
    }
    return JSON.parse(text)
  }

  /** Towns matching a name, for the user to choose from. */
  async find(name) {
    const q = String(name ?? '').trim().slice(0, 60)
    if (q.length < 2) {
      throw new Error('Type at least two letters of your town.')
    }
    const d = await this.get(`${FIND}?${new URLSearchParams({
      name: q,
      count: '6',
      language: 'en',
      format: 'json',
    })}`)
    return (Array.isArray(d?.results)
      ? d.results
      : [])
      .filter(r => Number.isFinite(r?.latitude) && Number.isFinite(r?.longitude))
      .slice(0, 6)
      .map(r => ({
        place: [r.name, r.admin1, r.country].filter(x => typeof x === 'string' && x).join(', ').slice(0, 80),
        lat: roundPosition(r.latitude),
        lon: roundPosition(r.longitude),
      }))
  }

  /**
   * { temps: { 'YYYY-MM-DD': mean °C }, error } for the weeks past and the week ahead. Keeps the last good reply. With `solar`,
   * also sky: { day: { date: MJ/m² }, hour: { date: [W/m² for each of 24 hours] } } — the sunshine.
   */
  async temps(lat, lon, now = Date.now(), solar = false) {
    const where = `${lat},${lon}${solar ? ',sun' : ''}`
    const held = this.cache?.where === where
      ? this.cache
      : null
    if (held && now - held.at < KEEP) {
      return reply(held, null)
    }
    if (tooSoon(this.failed, where, now)) {
      return reply(held, this.failed.message)
    }
    if (this.asking?.where !== where) {
      this.asking = {
        where,
        promise: this.ask(lat, lon, where, now).finally(() => (this.asking = null)),
      }
    }
    return this.asking.promise
  }

  async ask(lat, lon, where, now) {
    try {
      const q = new URLSearchParams({
        latitude: String(lat),
        longitude: String(lon),
        daily: where.endsWith(',sun')
          ? 'temperature_2m_mean,shortwave_radiation_sum'
          : 'temperature_2m_mean',
        ...(where.endsWith(',sun')
          ? { hourly: 'shortwave_radiation' }
          : {}),
        timezone: 'auto',
        past_days: '66',
        forecast_days: '8',
      })
      const d = await this.get(`${DAILY}?${q}`)
      const temps = {}
      for (const [i, day] of (d?.daily?.time ?? []).entries()) {
        const t = d.daily.temperature_2m_mean?.[i]
        if (/^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(t)) {
          temps[day] = t
        }
      }
      if (!Object.keys(temps).length) {
        throw new Error('Open-Meteo sent no temperatures')
      }
      this.cache = {
        at: now,
        where,
        temps,
        sky: where.endsWith(',sun')
          ? skyOf(d)
          : null,
      }
      this.failed = null
      return reply(this.cache, null)
    } catch (e) {
      this.failed = failure(this.failed, where, e, now)
      return reply(this.cache?.where === where
        ? this.cache
        : null, e.message)
    }
  }
}
