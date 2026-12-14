/**
 * WorldClock — Standalone cyclic 24-hour world clock (Phase 7B).
 * Reusable in editor preview & game runtime.
 * Never mutates WorldState or CommandManager when playing.
 */

export function wrapTime24(hours) {
  const n = Number(hours);
  if (!Number.isFinite(n)) return 12;
  const wrapped = ((n % 24) + 24) % 24;
  return wrapped >= 24 ? 0 : wrapped;
}

export class WorldClock {
  constructor({
    timeOfDay = 12,
    dayOfYear = 172,
    dayLengthSec = 600,
    playing = false,
    speed = 1.0,
    loop = true,
    sunriseHour = 6,
    sunsetHour = 18,
  } = {}) {
    this._time = wrapTime24(timeOfDay);
    this._dayOfYear = Math.max(1, Math.min(366, Math.round(Number(dayOfYear) || 172)));
    this._dayLengthSec = Math.max(0.1, Number(dayLengthSec) || 600);
    this._playing = Boolean(playing);
    this._speed = Number.isFinite(Number(speed)) && Number(speed) >= 0 ? Number(speed) : 1.0;
    this._loop = loop !== false;
    this._sunriseHour = wrapTime24(sunriseHour);
    this._sunsetHour = wrapTime24(sunsetHour);
    this._listeners = {
      sunrise: new Set(),
      sunset: new Set(),
      noon: new Set(),
      midnight: new Set(),
      hour: new Set(),
    };
    this._armedThresholds = new Map();
    this._lastEmittedHour = Math.floor(this._time);
  }

  get timeOfDay() {
    return this._time;
  }

  get dayOfYear() {
    return this._dayOfYear;
  }

  get dayLengthSec() {
    return this._dayLengthSec;
  }

  set dayLengthSec(val) {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) this._dayLengthSec = n;
  }

  get speed() {
    return this._speed;
  }

  set speed(val) {
    const n = Number(val);
    if (Number.isFinite(n) && n >= 0) this._speed = n;
  }

  get playing() {
    return this._playing;
  }

  get loop() {
    return this._loop;
  }

  set loop(val) {
    this._loop = Boolean(val);
  }

  getTime() {
    return this._time;
  }

  setSolarThresholds(sunriseHour = 6, sunsetHour = 18) {
    this._sunriseHour = Number.isFinite(Number(sunriseHour)) ? wrapTime24(sunriseHour) : null;
    this._sunsetHour = Number.isFinite(Number(sunsetHour)) ? wrapTime24(sunsetHour) : null;
  }

  configure(opts = {}) {
    if (!opts || typeof opts !== 'object') return;
    if (opts.dayLengthSec !== undefined) this.dayLengthSec = opts.dayLengthSec;
    if (opts.speed !== undefined) this.speed = opts.speed;
    if (opts.loop !== undefined) this._loop = Boolean(opts.loop);
    if (opts.playing !== undefined) this._playing = Boolean(opts.playing);
    if (opts.dayOfYear !== undefined && Number.isFinite(Number(opts.dayOfYear))) {
      this._dayOfYear = Math.max(1, Math.min(366, Math.round(Number(opts.dayOfYear))));
    }
    if (opts.timeOfDay !== undefined && Number.isFinite(Number(opts.timeOfDay))) {
      this.setTime(opts.timeOfDay);
    }
  }

  /**
   * Sets time directly (slider scrub or command apply).
   * Does not spam crossing events while scrubbing back and forth.
   */
  setTime(hours) {
    const next = wrapTime24(hours);
    this._time = next;
    this._lastEmittedHour = Math.floor(next);
    return this._time;
  }

  play() {
    this._playing = true;
  }

  pause() {
    this._playing = false;
  }

  togglePlay() {
    this._playing = !this._playing;
    return this._playing;
  }

  onSunrise(fn) { return this._addListener('sunrise', fn); }
  onSunset(fn) { return this._addListener('sunset', fn); }
  onNoon(fn) { return this._addListener('noon', fn); }
  onMidnight(fn) { return this._addListener('midnight', fn); }
  onHour(fn) { return this._addListener('hour', fn); }

  _addListener(name, fn) {
    if (typeof fn !== 'function') return () => {};
    this._listeners[name].add(fn);
    return () => this._listeners[name].delete(fn);
  }

  _emit(name, payload) {
    for (const fn of this._listeners[name]) {
      try {
        fn(payload);
      } catch (err) {
        console.warn(`[WorldClock] Listener "${name}" error:`, err);
      }
    }
  }

  /**
   * Advances the clock by `dtSeconds` real seconds when playing (or forced).
   * Fires crossing events strictly once per forward threshold crossing.
   */
  advance(dtSeconds, { force = false } = {}) {
    if (!force && !this._playing) return this._time;
    const dt = Number(dtSeconds);
    if (!Number.isFinite(dt) || dt <= 0) return this._time;

    const deltaHours = (dt * this._speed * 24) / this._dayLengthSec;
    if (deltaHours <= 0) return this._time;

    const startTime = this._time;
    const rawEnd = startTime + deltaHours;

    if (!this._loop && rawEnd >= 24) {
      this._processCrossings(startTime, 23.999999);
      this._time = 23.999999;
      this._playing = false;
      return this._time;
    }

    const stepCount = Math.max(1, Math.ceil(deltaHours / 24));
    let cursor = startTime;
    let remaining = deltaHours;
    while (remaining > 0) {
      const chunk = Math.min(remaining, 23.9999);
      const nextRaw = cursor + chunk;
      this._processCrossings(cursor, nextRaw);
      cursor = wrapTime24(nextRaw);
      if (nextRaw >= 24) {
        this._dayOfYear = (this._dayOfYear % 365) + 1;
      }
      remaining -= chunk;
      if (stepCount > 100) break;
    }

    this._time = wrapTime24(rawEnd);
    return this._time;
  }

  _crossedForward(startTime, rawEnd, threshold) {
    if (!Number.isFinite(threshold)) return false;
    // Direct forward crossing in [startTime, rawEnd] or wrapped [startTime, rawEnd]
    const t0 = threshold;
    const tWrap = threshold + 24;
    return (startTime < t0 && rawEnd >= t0) || (startTime < tWrap && rawEnd >= tWrap);
  }

  _processCrossings(startTime, rawEnd) {
    const hysteresis = 0.05;
    const checkNamed = (eventName, threshold) => {
      if (!Number.isFinite(threshold)) return;
      const armed = this._armedThresholds.get(eventName) ?? true;
      const crossed = this._crossedForward(startTime, rawEnd, threshold);
      const wrappedEnd = wrapTime24(rawEnd);
      const distAfter = ((wrappedEnd - threshold) + 24) % 24;
      if (crossed && armed) {
        this._armedThresholds.set(eventName, false);
        this._emit(eventName, { time: wrappedEnd, dayOfYear: this._dayOfYear });
      } else if (!armed && distAfter > hysteresis && distAfter < 24 - hysteresis) {
        this._armedThresholds.set(eventName, true);
      }
    };

    checkNamed('sunrise', this._sunriseHour);
    checkNamed('sunset', this._sunsetHour);
    checkNamed('noon', 12);
    checkNamed('midnight', 0);

    // Hourly events (at most once per integer hour crossed)
    const startFloor = Math.floor(startTime);
    const endFloor = Math.floor(rawEnd);
    for (let h = startFloor + 1; h <= endFloor; h += 1) {
      const hourMod = ((h % 24) + 24) % 24;
      if (hourMod !== this._lastEmittedHour) {
        this._lastEmittedHour = hourMod;
        this._emit('hour', { hour: hourMod, time: wrapTime24(rawEnd), dayOfYear: this._dayOfYear });
      }
    }
  }
}
