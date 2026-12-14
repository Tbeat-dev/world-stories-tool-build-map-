/**
 * Phase 7B — Lighting & Time Dockable Panel
 * Allows live preview scrubbing/playback (zero WorldState mutation) and
 * Command-backed persistent configuration edits (Curves, Celestial, Weather, Bindings).
 * Popout-safe: queries inside this.hostEl and attaches drag listeners on ownerDocument.
 */

import { SetEnvironmentCommand } from '../commands.js';
import { computeSunriseSunsetHours } from '../environment/celestial.js';
import {
  COLOR_CURVE_CHANNELS,
  CURVE_CHANNELS,
  TOD_CURVE_PROFILES,
  ensurePeriodicKeys,
  evaluateColorCurve,
  evaluateScalarCurve,
  evaluateTodCurves,
  getDefaultCurvesForProfile,
} from '../environment/curves.js';
import {
  computeEnvironmentVariables,
  createDefaultPhase7bEnvironment,
} from '../environment/envVariables.js';
import {
  BINDING_SOURCE_VARS,
  BINDING_TARGET_TYPES,
  normalizeBinding,
} from '../environment/bindings.js';
import { isPhase7bEnvironment } from '../render/environment.js';

const CHANNEL_RANGES = {
  sunIntensity: { min: 0, max: 5, step: 0.05 },
  ambientIntensity: { min: 0, max: 2, step: 0.02 },
  fogDensity: { min: 0, max: 0.03, step: 0.0005 },
  exposure: { min: 0.2, max: 2.5, step: 0.02 },
  saturation: { min: 0.2, max: 2.0, step: 0.02 },
  bloomStrength: { min: 0, max: 1.5, step: 0.02 },
};

const QUICK_JUMP_HOURS = [
  { id: 'dawn', label: 'Dawn', hour: 5.75 },
  { id: 'morning', label: 'Morning', hour: 8.5 },
  { id: 'noon', label: 'Noon', hour: 12.0 },
  { id: 'afternoon', label: 'Afternoon', hour: 15.5 },
  { id: 'sunset', label: 'Sunset', hour: 18.0 },
  { id: 'dusk', label: 'Dusk', hour: 19.25 },
  { id: 'night', label: 'Night', hour: 21.5 },
  { id: 'midnight', label: 'Midnight', hour: 0.0 },
];

export function formatHoursHHMM(hours) {
  const hNorm = ((Number(hours) || 0) % 24 + 24) % 24;
  let hh = Math.floor(hNorm);
  let mm = Math.round((hNorm - hh) * 60);
  if (mm >= 60) {
    mm = 0;
    hh = (hh + 1) % 24;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export class LightingTimePanel {
  constructor({ ui, hostEl = null }) {
    this.ui = ui;
    this.hostEl = hostEl || document.getElementById('panel-lighting-time');
    this.activeTab = 'sky'; // 'sky' | 'curves' | 'vars' | 'bindings'
    this.selectedChannel = 'sunColor';
    this.selectedKeyIndex = 0;
    this._unsubEnv = null;
    this._unsubWorld = null;
    this._rendering = false;
    this._testScrubFlip = false;
  }

  init() {
    if (!this.hostEl) {
      this.hostEl = document.getElementById('panel-lighting-time');
    }
    if (!this.hostEl) return;

    const envRenderer = this.ui?.viewport?.environmentRenderer;
    if (envRenderer && !this._unsubEnv) {
      this._unsubEnv = envRenderer.onEnvUpdated((vars) => {
        this._syncLiveReadout(vars);
      });
    }
    if (this.ui?.worldState && !this._unsubWorld) {
      this._unsubWorld = this.ui.worldState.subscribe((eventType) => {
        if (eventType === 'world:changed' || eventType === 'assets:changed' || eventType === 'regions:changed') {
          this.render();
        }
      });
    }
    this.render();
  }

  dispose() {
    this._unsubEnv?.();
    this._unsubEnv = null;
    this._unsubWorld?.();
    this._unsubWorld = null;
  }

  _getEnv() {
    return this.ui?.worldState?.getEnvironment?.() || null;
  }

  _getEnvRenderer() {
    return this.ui?.viewport?.environmentRenderer || null;
  }

  _commitEnvironment(nextEnv, label = 'Update Day/Night Settings') {
    const current = this._getEnv() || {};
    const merged = nextEnv ? structuredClone(nextEnv) : null;
    this.ui?.commandManager?.execute(
      new SetEnvironmentCommand({
        environment: merged,
        label,
      })
    );
  }

  _mutateEnv(label, mutator) {
    const base = this._getEnv();
    const draft = isPhase7bEnvironment(base)
      ? structuredClone(base)
      : createDefaultPhase7bEnvironment(base || {});
    mutator(draft);
    this._commitEnvironment(draft, label);
  }

  render() {
    if (!this.hostEl || this._rendering) return;
    this._rendering = true;
    try {
      const env = this._getEnv();
      const envRenderer = this._getEnvRenderer();
      const clock = envRenderer?.getClock?.();
      const currentHour = clock ? clock.getTime() : (env?.time?.timeOfDay ?? 10);

      if (!isPhase7bEnvironment(env)) {
        this._renderUpgradeShell(env);
        return;
      }

      const vars = envRenderer?.getEnvVars?.() || computeEnvironmentVariables({ environment: env, timeOfDay: currentHour });
      const solar = computeSunriseSunsetHours({
        mode: env.time?.mode || 'astronomical',
        dayOfYear: clock?.dayOfYear ?? env.time?.dayOfYear ?? 172,
        latitude: env.time?.latitude ?? 21,
        artistic: env.time?.artistic || {},
      });

      const solarText = solar.polarState === 'polar_day'
        ? 'Polar Day (24h)'
        : solar.polarState === 'polar_night'
          ? 'Polar Night (0h)'
          : `Rise ${formatHoursHHMM(solar.sunriseHour)} · Set ${formatHoursHHMM(solar.sunsetHour)}`;

      const phaseBadge = vars.night > 0.55
        ? 'Night'
        : vars.twilight > 0.35
          ? 'Twilight'
          : vars.goldenHour > 0.35
            ? 'Golden Hour'
            : 'Day';

      const arcOn = Boolean(this.ui?.viewport?.isCelestialArcVisible?.());
      const locked = Boolean(envRenderer?.lightingLocked);
      const isPlaying = Boolean(clock?.playing);
      const speedVal = Number(clock?.speed ?? env.time?.speed ?? 1);
      const dayLen = Number(env.time?.dayLengthSec ?? 600);

      this.hostEl.innerHTML = `
        <div class="panel-header lt-panel-header">
          <div class="panel-title-wrap">
            <span>Lighting &amp; Time</span>
            <span class="badge" id="lt-phase-badge">${phaseBadge}</span>
          </div>
          <div class="panel-actions">
            <button id="lt-btn-lock" class="icon-btn ${locked ? 'active-toggle' : ''}" type="button" data-tooltip="Lock Lighting Cycle" aria-label="Lock Lighting">${locked ? '🔒' : '🔓'}</button>
            <button id="lt-btn-close" class="icon-btn" type="button" data-tooltip="Close Panel" aria-label="Close Lighting & Time">✕</button>
          </div>
        </div>

        <div class="panel-body lt-body">
          <!-- 24h Sky Gradient Timeline -->
          <div class="lt-card">
            <div class="lt-time-row">
              <div class="lt-clock-readout">
                <strong id="lt-clock-hhmm">${formatHoursHHMM(currentHour)}</strong>
                <span id="lt-solar-readout" class="lt-muted">${solarText}</span>
              </div>
              <button id="lt-btn-commit-hour" class="chip-btn" type="button" data-tooltip="Save current hour to project (Undoable)">Save Hour</button>
            </div>

            <div class="lt-timeline-wrap" id="lt-timeline-wrap" data-tooltip="Drag to scrub 24h preview (no Undo dirty)">
              <div class="lt-timeline-gradient" id="lt-timeline-gradient"></div>
              <div class="lt-timeline-ticks">
                <span>00</span><span>06</span><span>12</span><span>18</span><span>24</span>
              </div>
              <div class="lt-timeline-handle" id="lt-timeline-handle" style="left:${(currentHour / 24) * 100}%"></div>
            </div>

            <div class="lt-transport-row">
              <button id="lt-btn-play" class="primary chip-btn ${isPlaying ? 'active-toggle' : ''}" type="button" data-tooltip="Preview Cycle Play/Pause (does not dirty project)">${isPlaying ? '⏸ Pause' : '▶ Play'}</button>
              <div class="lt-speed-pills">
                ${[1, 60, 600, 3600].map((sp) => `<button type="button" class="chip-btn lt-speed-btn ${Math.abs(speedVal - sp) < 0.01 ? 'active' : ''}" data-speed="${sp}">${sp}x</button>`).join('')}
              </div>
              <div class="input-prefix-wrap lt-daylen-wrap" data-tooltip="Seconds per 24h cycle at 1x">
                <span class="input-prefix">Day(s)</span>
                <input id="lt-input-daylen" type="number" min="10" max="86400" step="10" value="${dayLen}" aria-label="Day length seconds" />
              </div>
              <button id="lt-btn-arc-gizmo" class="chip-btn ${arcOn ? 'active' : ''}" type="button" data-tooltip="Show Sun/Moon Arc Gizmo in Viewport">Arc</button>
            </div>

            <div class="lt-presets-grid">
              ${QUICK_JUMP_HOURS.map((p) => `<button type="button" class="chip-btn lt-jump-btn" data-hour="${p.hour}">${p.label}</button>`).join('')}
            </div>
          </div>

          <!-- Sub-tabs -->
          <div class="lt-tabs" role="tablist">
            <button type="button" class="lt-tab-btn ${this.activeTab === 'sky' ? 'active' : ''}" data-lt-tab="sky">Sky &amp; Time</button>
            <button type="button" class="lt-tab-btn ${this.activeTab === 'curves' ? 'active' : ''}" data-lt-tab="curves">Curves</button>
            <button type="button" class="lt-tab-btn ${this.activeTab === 'vars' ? 'active' : ''}" data-lt-tab="vars">Variables</button>
            <button type="button" class="lt-tab-btn ${this.activeTab === 'bindings' ? 'active' : ''}" data-lt-tab="bindings">Bindings</button>
          </div>

          <div id="lt-tab-content" class="lt-tab-content">
            ${this._renderActiveTabHtml(env, vars)}
          </div>
        </div>
      `;

      this._paintTimelineGradient(env);
      this._bindChromeEvents(env);
      this._bindActiveTabEvents(env);
      if (this.activeTab === 'vars') {
        this._paintVarsSparkline(env, currentHour);
      }
    } finally {
      this._rendering = false;
    }
  }

  _renderUpgradeShell(legacyEnv) {
    const profileOpts = Object.entries(TOD_CURVE_PROFILES)
      .map(([key, def]) => `<option value="${key}">${def.label}</option>`)
      .join('');
    this.hostEl.innerHTML = `
      <div class="panel-header lt-panel-header">
        <div class="panel-title-wrap">
          <span>Lighting &amp; Time</span>
          <span class="badge">Static</span>
        </div>
        <div class="panel-actions">
          <button id="lt-btn-close" class="icon-btn" type="button" aria-label="Close Lighting & Time">✕</button>
        </div>
      </div>
      <div class="panel-body lt-body">
        <div class="lt-card">
          <p class="lt-desc">
            Enable the Phase 7B Day/Night Cycle to animate Stylized or Physical Sky, Phased Moon, Stars, Dynamic IBL, Time-of-Day Curves, and Night Light Bindings.
          </p>
          <div class="field-row">
            <div class="input-prefix-wrap">
              <span class="input-prefix">Sky</span>
              <select id="lt-init-style" aria-label="Initial Sky Style">
                <option value="stylized" selected>Stylized Dome (Default)</option>
                <option value="physical">Physical Preetham</option>
              </select>
            </div>
          </div>
          <div class="field-row">
            <div class="input-prefix-wrap">
              <span class="input-prefix">Profile</span>
              <select id="lt-init-profile" aria-label="Initial Curve Profile">
                ${profileOpts}
              </select>
            </div>
          </div>
          <button id="lt-btn-enable-7b" class="primary lt-full-btn" type="button">Enable Day/Night Cycle</button>
        </div>
      </div>
    `;

    this.hostEl.querySelector('#lt-btn-close')?.addEventListener('click', () => {
      this.ui?.setLightingPanelOpen?.(false);
    });
    this.hostEl.querySelector('#lt-btn-enable-7b')?.addEventListener('click', () => {
      const style = this.hostEl.querySelector('#lt-init-style')?.value || 'stylized';
      const profile = this.hostEl.querySelector('#lt-init-profile')?.value || 'stylized_fantasy';
      const nextEnv = createDefaultPhase7bEnvironment({
        ...(legacyEnv && typeof legacyEnv === 'object' ? legacyEnv : {}),
        sky: { ...(legacyEnv?.sky || {}), style, mode: 'procedural' },
        tod: { profile, interp: 'smoothstep', curves: {} },
      });
      this._commitEnvironment(nextEnv, 'Enable Day/Night Cycle');
    });
  }

  _paintTimelineGradient(env) {
    const bar = this.hostEl.querySelector('#lt-timeline-gradient');
    if (!bar) return;
    const stops = [];
    for (let h = 0; h <= 24; h += 2) {
      const c = evaluateTodCurves(env.tod || {}, h);
      const pct = ((h / 24) * 100).toFixed(1);
      stops.push(`${c.skyHorizon} ${pct}%`);
    }
    bar.style.background = `linear-gradient(90deg, ${stops.join(', ')})`;
  }

  _syncLiveReadout(vars) {
    if (!this.hostEl || !vars) return;
    const hhmmEl = this.hostEl.querySelector('#lt-clock-hhmm');
    if (hhmmEl) hhmmEl.textContent = formatHoursHHMM(vars.time);
    const handle = this.hostEl.querySelector('#lt-timeline-handle');
    if (handle) handle.style.left = `${(vars.time / 24) * 100}%`;
    const badge = this.hostEl.querySelector('#lt-phase-badge');
    if (badge) {
      badge.textContent = vars.night > 0.55
        ? 'Night'
        : vars.twilight > 0.35
          ? 'Twilight'
          : vars.goldenHour > 0.35
            ? 'Golden Hour'
            : 'Day';
    }
    if (this.activeTab === 'vars') {
      const vals = this.hostEl.querySelectorAll('[data-lt-var]');
      for (const el of vals) {
        const k = el.dataset.ltVar;
        const v = vars[k];
        if (typeof v === 'number') {
          el.textContent = k === 'fogDensity' ? v.toFixed(4) : v.toFixed(2);
        } else if (v !== undefined) {
          el.textContent = String(v);
        }
      }
      const env = this._getEnv();
      if (env) this._paintVarsSparkline(env, vars.time);
    }
    const marker = this.hostEl.querySelector('#lt-svg-time-marker');
    if (marker) {
      const x = ((vars.time / 24) * 280).toFixed(2);
      marker.setAttribute('x1', x);
      marker.setAttribute('x2', x);
    }
  }

  _bindChromeEvents(env) {
    this.hostEl.querySelector('#lt-btn-close')?.addEventListener('click', () => {
      this.ui?.setLightingPanelOpen?.(false);
    });
    this.hostEl.querySelector('#lt-btn-lock')?.addEventListener('click', () => {
      const er = this._getEnvRenderer();
      if (!er) return;
      er.lightingLocked = !er.lightingLocked;
      this.render();
    });
    this.hostEl.querySelector('#lt-btn-play')?.addEventListener('click', () => {
      const er = this._getEnvRenderer();
      const clock = er?.getClock?.();
      if (!clock) return;
      clock.togglePlay();
      if (this.ui?.viewport) this.ui.viewport._needsRender = true;
      this.render();
    });
    this.hostEl.querySelector('#lt-btn-arc-gizmo')?.addEventListener('click', () => {
      const vp = this.ui?.viewport;
      if (!vp?.setCelestialArcVisible) return;
      vp.setCelestialArcVisible(!vp.isCelestialArcVisible());
      this.render();
    });
    this.hostEl.querySelector('#lt-btn-commit-hour')?.addEventListener('click', () => {
      const er = this._getEnvRenderer();
      const hour = Number((er?.getClock?.()?.getTime?.() ?? env.time?.timeOfDay ?? 10).toFixed(3));
      this._mutateEnv('Set Time of Day', (d) => {
        d.time.timeOfDay = hour;
      });
    });

    for (const btn of this.hostEl.querySelectorAll('.lt-speed-btn')) {
      btn.addEventListener('click', () => {
        const sp = Number(btn.dataset.speed) || 1;
        this._mutateEnv('Change Cycle Speed', (d) => {
          d.time.speed = sp;
        });
      });
    }

    this.hostEl.querySelector('#lt-input-daylen')?.addEventListener('change', (e) => {
      const val = Math.max(10, Math.min(86400, Number(e.target.value) || 600));
      this._mutateEnv('Change Day Length', (d) => {
        d.time.dayLengthSec = val;
      });
    });

    for (const btn of this.hostEl.querySelectorAll('.lt-jump-btn')) {
      btn.addEventListener('click', () => {
        const h = Number(btn.dataset.hour);
        const er = this._getEnvRenderer();
        if (!er) return;
        er.setPreviewTime(h, {
          viewport: this.ui?.viewport,
          isUnlit: this.ui?.viewport?._shadingMode === 'unlit',
        });
        if (this.ui?.viewport) this.ui.viewport._needsRender = true;
      });
    }

    for (const tabBtn of this.hostEl.querySelectorAll('.lt-tab-btn')) {
      tabBtn.addEventListener('click', () => {
        this.activeTab = tabBtn.dataset.ltTab || 'sky';
        this.render();
      });
    }

    // Interactive timeline scrubbing (ownerDocument-safe for Dockview popouts)
    const timeline = this.hostEl.querySelector('#lt-timeline-wrap');
    if (timeline) {
      const scrubAtClientX = (clientX) => {
        const rect = timeline.getBoundingClientRect();
        if (!rect.width) return;
        const t = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        const h = Math.min(23.999, Math.max(0, t * 24));
        this._getEnvRenderer()?.setPreviewTime?.(h, {
          viewport: this.ui?.viewport,
          isUnlit: this.ui?.viewport?._shadingMode === 'unlit',
        });
        if (this.ui?.viewport) this.ui.viewport._needsRender = true;
      };

      timeline.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        scrubAtClientX(e.clientX);
        const doc = timeline.ownerDocument;
        const onMove = (ev) => scrubAtClientX(ev.clientX);
        const onUp = () => {
          doc.removeEventListener('pointermove', onMove);
          doc.removeEventListener('pointerup', onUp);
        };
        doc.addEventListener('pointermove', onMove);
        doc.addEventListener('pointerup', onUp);
      });
    }
  }

  _renderActiveTabHtml(env, vars) {
    if (this.activeTab === 'curves') return this._renderCurvesTabHtml(env, vars);
    if (this.activeTab === 'vars') return this._renderVarsTabHtml(vars);
    if (this.activeTab === 'bindings') return this._renderBindingsTabHtml(env);
    return this._renderSkyTabHtml(env);
  }

  _renderSkyTabHtml(env) {
    const t = env.time || {};
    const sky = env.sky || {};
    const w = env.weather || {};
    const moon = env.celestial?.moon || {};
    const stars = env.celestial?.stars || {};
    const textures = (this.ui?.worldState?.getAssets?.() || []).filter((a) => a.type === 'texture');

    return `
      <div class="lt-card">
        <div class="lt-sec-title">Sun &amp; Location</div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Mode</span>
            <select id="lt-time-mode">
              <option value="astronomical" ${t.mode === 'astronomical' ? 'selected' : ''}>Astronomical</option>
              <option value="artistic" ${t.mode === 'artistic' ? 'selected' : ''}>Artistic</option>
              <option value="manual" ${t.mode === 'manual' ? 'selected' : ''}>Manual</option>
            </select>
          </div>
          <div class="input-prefix-wrap">
            <span class="input-prefix">Lat°</span>
            <input id="lt-latitude" type="number" min="-90" max="90" step="1" value="${Number(t.latitude ?? 21)}" />
          </div>
        </div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">DOY</span>
            <input id="lt-doy" type="number" min="1" max="366" step="1" value="${Number(t.dayOfYear ?? 172)}" />
          </div>
          <div class="input-prefix-wrap">
            <span class="input-prefix">North°</span>
            <input id="lt-north" type="number" min="0" max="360" step="5" value="${Number(t.northOffset ?? 0)}" />
          </div>
        </div>
        ${t.mode === 'artistic' ? `
          <div class="form-grid-3 field-row">
            <div class="input-prefix-wrap"><span class="input-prefix">Rise</span><input id="lt-art-rise" type="number" min="0" max="12" step="0.25" value="${Number(t.artistic?.sunriseHour ?? 6)}" /></div>
            <div class="input-prefix-wrap"><span class="input-prefix">Set</span><input id="lt-art-set" type="number" min="12" max="24" step="0.25" value="${Number(t.artistic?.sunsetHour ?? 18)}" /></div>
            <div class="input-prefix-wrap"><span class="input-prefix">Max°</span><input id="lt-art-max" type="number" min="5" max="90" step="1" value="${Number(t.artistic?.maxElevation ?? 65)}" /></div>
          </div>
        ` : ''}
        ${t.mode === 'manual' ? `
          <div class="form-grid-2 field-row">
            <div class="input-prefix-wrap"><span class="input-prefix">El°</span><input id="lt-man-el" type="number" min="-90" max="90" step="1" value="${Number(t.manualElevation ?? 30)}" /></div>
            <div class="input-prefix-wrap"><span class="input-prefix">Az°</span><input id="lt-man-az" type="number" min="0" max="360" step="1" value="${Number(t.manualAzimuth ?? 140)}" /></div>
          </div>
        ` : ''}
      </div>

      <div class="lt-card">
        <div class="lt-sec-title">Sky, Quality &amp; Weather</div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Sky</span>
            <select id="lt-sky-style">
              <option value="stylized" ${(sky.style || 'stylized') === 'stylized' ? 'selected' : ''}>Stylized</option>
              <option value="physical" ${sky.style === 'physical' ? 'selected' : ''}>Physical</option>
              <option value="panorama" ${sky.style === 'panorama' ? 'selected' : ''}>Panorama</option>
            </select>
          </div>
          <div class="input-prefix-wrap">
            <span class="input-prefix">Qual</span>
            <select id="lt-quality">
              ${['auto', 'low', 'medium', 'high', 'ultra'].map((q) => `<option value="${q}" ${(env.quality || 'auto') === q ? 'selected' : ''}>${q}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="lt-check-row">
          <label><input id="lt-clouds-on" type="checkbox" ${env.clouds?.on !== false ? 'checked' : ''} /> Clouds</label>
          <label><input id="lt-ibl-on" type="checkbox" ${env.ambientSettings?.ibl !== false ? 'checked' : ''} /> Dynamic IBL</label>
        </div>
        <div class="lt-slider-row">
          <span>Cloud Cover</span>
          <input id="lt-cloud-cov" type="range" min="0" max="1" step="0.02" value="${Number(w.cloudCoverage ?? env.clouds?.coverage ?? 0.4)}" />
        </div>
        <div class="lt-slider-row">
          <span>Occlusion</span>
          <input id="lt-sun-occ" type="range" min="0" max="1" step="0.02" value="${Number(w.sunOcclusion ?? 0)}" />
        </div>
        <div class="lt-slider-row">
          <span>Fog Boost</span>
          <input id="lt-fog-boost" type="range" min="0" max="1" step="0.02" value="${Number(w.fogBoost ?? 0)}" />
        </div>
      </div>

      <div class="lt-card">
        <div class="lt-sec-title">Moon &amp; Stars</div>
        <div class="lt-check-row">
          <label><input id="lt-moon-on" type="checkbox" ${moon.enabled !== false ? 'checked' : ''} /> Moon</label>
          <label><input id="lt-stars-on" type="checkbox" ${stars.enabled !== false ? 'checked' : ''} /> Stars</label>
        </div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Phase</span>
            <select id="lt-moon-pmode">
              <option value="auto" ${moon.phaseMode !== 'manual' ? 'selected' : ''}>Auto</option>
              <option value="manual" ${moon.phaseMode === 'manual' ? 'selected' : ''}>Manual</option>
            </select>
          </div>
          <div class="input-prefix-wrap">
            <span class="input-prefix">MoonL</span>
            <input id="lt-moon-light" type="number" min="0" max="2" step="0.05" value="${Number(moon.lightIntensity ?? 0.25)}" />
          </div>
        </div>
        <div class="lt-slider-row">
          <span>Moon Phase</span>
          <input id="lt-moon-phase" type="range" min="0" max="1" step="0.01" value="${Number(moon.phase ?? 0.5)}" ${moon.phaseMode !== 'manual' ? 'disabled' : ''} />
        </div>
        <div class="lt-slider-row">
          <span>Star Bright</span>
          <input id="lt-star-bright" type="range" min="0" max="2" step="0.05" value="${Number(stars.brightness ?? 1.0)}" />
        </div>
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">MoonTx</span>
            <select id="lt-moon-tex">
              <option value="">Procedural</option>
              ${textures.map((a) => `<option value="${a.assetId}" ${moon.textureAssetId === a.assetId ? 'selected' : ''}>${a.name}</option>`).join('')}
            </select>
          </div>
          <div class="input-prefix-wrap">
            <span class="input-prefix">GalxTx</span>
            <select id="lt-milky-tex">
              <option value="">Procedural</option>
              ${textures.map((a) => `<option value="${a.assetId}" ${stars.milkyWayAssetId === a.assetId ? 'selected' : ''}>${a.name}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>
    `;
  }

  _getEditableKeysForChannel(env, channel) {
    const profileName = TOD_CURVE_PROFILES[env.tod?.profile] ? env.tod.profile : 'stylized_fantasy';
    const baseCurves = TOD_CURVE_PROFILES[profileName].curves;
    const raw = Array.isArray(env.tod?.curves?.[channel]) && env.tod.curves[channel].length > 0
      ? env.tod.curves[channel]
      : baseCurves[channel];
    return ensurePeriodicKeys(raw);
  }

  _renderCurvesTabHtml(env, vars) {
    const tod = env.tod || {};
    const profileName = TOD_CURVE_PROFILES[tod.profile] ? tod.profile : 'stylized_fantasy';
    const interp = tod.interp || 'smoothstep';
    const channel = CURVE_CHANNELS.includes(this.selectedChannel) ? this.selectedChannel : 'sunColor';
    const isColor = COLOR_CURVE_CHANNELS.has(channel);
    const keys = this._getEditableKeysForChannel(env, channel);
    if (this.selectedKeyIndex >= keys.length) this.selectedKeyIndex = 0;
    const range = CHANNEL_RANGES[channel] || { min: 0, max: 3, step: 0.05 };

    // Build SVG polyline & key circles
    const W = 280;
    const H = 120;
    const samples = 48;
    const pts = [];
    for (let i = 0; i <= samples; i += 1) {
      const h = (i / samples) * 24;
      const x = (h / 24) * W;
      let y;
      if (isColor) {
        const res = evaluateColorCurve(keys, h, interp);
        const lum = 0.2126 * res.linear[0] + 0.7152 * res.linear[1] + 0.0722 * res.linear[2];
        y = H - 10 - Math.max(0, Math.min(1, lum)) * (H - 20);
      } else {
        const val = evaluateScalarCurve(keys, h, interp, 1);
        const norm = (val - range.min) / Math.max(1e-5, range.max - range.min);
        y = H - 10 - Math.max(0, Math.min(1, norm)) * (H - 20);
      }
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }

    const circles = keys.map((k, idx) => {
      const cx = (k.t / 24) * W;
      let cy;
      let fill = 'var(--accent)';
      if (isColor) {
        const res = evaluateColorCurve([k], 0, 'linear');
        const lum = 0.2126 * res.linear[0] + 0.7152 * res.linear[1] + 0.0722 * res.linear[2];
        cy = H - 10 - Math.max(0, Math.min(1, lum)) * (H - 20);
        fill = String(k.v || '');
      } else {
        const norm = (Number(k.v) - range.min) / Math.max(1e-5, range.max - range.min);
        cy = H - 10 - Math.max(0, Math.min(1, norm)) * (H - 20);
      }
      const selectedClass = idx === this.selectedKeyIndex ? 'lt-svg-key selected' : 'lt-svg-key';
      return `<circle class="${selectedClass}" data-key-idx="${idx}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${idx === this.selectedKeyIndex ? 5.5 : 4}" style="fill:${fill};" />`;
    }).join('');

    const activeKey = keys[this.selectedKeyIndex] || keys[0];
    const timeX = (((vars?.time ?? 12) / 24) * W).toFixed(1);

    return `
      <div class="lt-card">
        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Prof</span>
            <select id="lt-curve-profile">
              ${Object.entries(TOD_CURVE_PROFILES).map(([k, p]) => `<option value="${k}" ${profileName === k ? 'selected' : ''}>${p.label}</option>`).join('')}
            </select>
          </div>
          <div class="input-prefix-wrap">
            <span class="input-prefix">Interp</span>
            <select id="lt-curve-interp">
              <option value="smoothstep" ${interp === 'smoothstep' ? 'selected' : ''}>Smoothstep</option>
              <option value="linear" ${interp === 'linear' ? 'selected' : ''}>Linear</option>
              <option value="catmull-rom" ${interp === 'catmull-rom' ? 'selected' : ''}>Catmull-Rom</option>
            </select>
          </div>
        </div>

        <div class="form-grid-2 field-row">
          <div class="input-prefix-wrap">
            <span class="input-prefix">Chan</span>
            <select id="lt-curve-channel">
              ${CURVE_CHANNELS.map((ch) => `<option value="${ch}" ${ch === channel ? 'selected' : ''}>${ch}</option>`).join('')}
            </select>
          </div>
          <button id="lt-curve-reset" class="chip-btn" type="button">Reset Channel</button>
        </div>

        <div class="lt-svg-wrap">
          <svg id="lt-curve-svg" viewBox="0 0 ${W} ${H}" class="lt-curve-svg">
            <line x1="70" y1="0" x2="70" y2="${H}" class="lt-svg-grid" />
            <line x1="140" y1="0" x2="140" y2="${H}" class="lt-svg-grid" />
            <line x1="210" y1="0" x2="210" y2="${H}" class="lt-svg-grid" />
            <line id="lt-svg-time-marker" x1="${timeX}" y1="0" x2="${timeX}" y2="${H}" class="lt-svg-marker" />
            <polyline points="${pts.join(' ')}" class="lt-svg-line" />
            ${circles}
          </svg>
        </div>

        ${activeKey ? `
          <div class="lt-key-editor">
            <div class="input-prefix-wrap">
              <span class="input-prefix">Hour</span>
              <input id="lt-key-t" type="number" min="0" max="24" step="0.25" value="${Number(activeKey.t).toFixed(2)}" />
            </div>
            ${isColor ? `
              <input id="lt-key-color" type="color" value="${String(activeKey.v)}" aria-label="Keyframe Color" />
            ` : `
              <div class="input-prefix-wrap">
                <span class="input-prefix">Val</span>
                <input id="lt-key-val" type="number" min="${range.min}" max="${range.max}" step="${range.step}" value="${Number(activeKey.v)}" />
              </div>
            `}
            <button id="lt-key-add" class="chip-btn" type="button">+Key</button>
            <button id="lt-key-del" class="chip-btn danger" type="button" ${keys.length <= 3 ? 'disabled' : ''}>Del</button>
          </div>
        ` : ''}
      </div>
    `;
  }

  _renderVarsTabHtml(vars) {
    const entries = [
      ['daylight', vars.daylight],
      ['twilight', vars.twilight],
      ['night', vars.night],
      ['goldenHour', vars.goldenHour],
      ['sunElevation', vars.sunElevation],
      ['sunAzimuth', vars.sunAzimuth],
      ['moonElevation', vars.moonElevation],
      ['moonPhase', vars.moonPhase],
      ['moonIllumination', vars.moonIllumination],
      ['dominantKey', vars.dominantKey],
      ['fogDensity', vars.fogDensity],
      ['exposure', vars.exposure],
      ['saturation', vars.saturation],
      ['bloomStrength', vars.bloomStrength],
    ];
    return `
      <div class="lt-card">
        <div class="lt-sec-title">Live Environment Variables</div>
        <canvas id="lt-vars-sparkline" width="260" height="70" class="lt-vars-sparkline"></canvas>
        <div class="lt-vars-grid">
          ${entries.map(([k, v]) => `
            <div class="lt-var-item">
              <span class="lt-var-name">${k}</span>
              <strong class="lt-var-val" data-lt-var="${k}">${typeof v === 'number' ? (k === 'fogDensity' ? v.toFixed(4) : v.toFixed(2)) : v}</strong>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }

  _paintVarsSparkline(env, currentHour = 12) {
    const canvas = this.hostEl.querySelector('#lt-vars-sparkline');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const drawSeries = (key, strokeCss) => {
      ctx.beginPath();
      ctx.strokeStyle = strokeCss;
      ctx.lineWidth = 1.6;
      for (let i = 0; i <= 48; i += 1) {
        const hr = (i / 48) * 24;
        const sample = computeEnvironmentVariables({ environment: env, timeOfDay: hr });
        const x = (hr / 24) * w;
        const y = h - 6 - (sample[key] || 0) * (h - 12);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    drawSeries('daylight', 'rgb(250, 204, 21)');
    drawSeries('twilight', 'rgb(249, 115, 22)');
    drawSeries('night', 'rgb(96, 165, 250)');

    const mx = ((((Number(currentHour) || 0) % 24) + 24) % 24) / 24 * w;
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 1;
    ctx.moveTo(mx, 0);
    ctx.lineTo(mx, h);
    ctx.stroke();
  }

  _renderBindingsTabHtml(env) {
    const bindings = Array.isArray(env.bindings) ? env.bindings : [];
    const ws = this.ui?.worldState;
    const lights = ws?.getLights?.() || [];
    const objects = ws?.getObjects?.() || [];
    const materials = ws?.getMaterials?.() || [];
    const regions = ws?.getRegions?.() || [];

    const optionsForType = (targetType, currentId) => {
      let list = [];
      if (targetType === 'light') list = lights.map((l) => ({ id: l.lightId, label: l.name || l.lightId }));
      else if (targetType === 'object') list = objects.slice(0, 80).map((o) => ({ id: o.objectId, label: o.name || o.objectId }));
      else if (targetType === 'material') list = materials.map((m) => ({ id: m.materialId, label: m.name || m.materialId }));
      else if (targetType === 'region') list = regions.map((r) => ({ id: r.regionId, label: r.name || r.regionId }));
      else list = objects.filter((o) => o.type === 'audio' || o.assetId?.includes('audio')).map((o) => ({ id: o.objectId, label: o.name || o.objectId }));
      const opts = list.map((item) => `<option value="${item.id}" ${item.id === currentId ? 'selected' : ''}>${item.label}</option>`);
      if (currentId && !list.some((item) => item.id === currentId)) {
        opts.unshift(`<option value="${currentId}" selected>${currentId}</option>`);
      }
      return `<option value="">-- Select Target --</option>${opts.join('')}`;
    };

    return `
      <div class="lt-card">
        <div class="lt-bindings-head">
          <button id="lt-bind-add" class="primary chip-btn" type="button">+ Add Binding</button>
          <button id="lt-bind-test" class="chip-btn" type="button" data-tooltip="Toggle Noon / Midnight preview">Test Day/Night</button>
        </div>

        ${bindings.length === 0 ? `<div class="lt-empty">No Environment Bindings yet.</div>` : ''}

        <div class="lt-bindings-list">
          ${bindings.map((raw, idx) => {
            const b = normalizeBinding(raw, idx);
            return `
              <div class="lt-binding-card" data-bind-idx="${idx}">
                <div class="lt-binding-top">
                  <label class="lt-bind-toggle"><input type="checkbox" class="lt-b-en" ${b.enabled ? 'checked' : ''} /> #${idx + 1}</label>
                  <select class="lt-b-type">
                    ${BINDING_TARGET_TYPES.map((t) => `<option value="${t}" ${t === b.targetType ? 'selected' : ''}>${t}</option>`).join('')}
                  </select>
                  <select class="lt-b-target">${optionsForType(b.targetType, b.targetId)}</select>
                  <button type="button" class="icon-btn danger lt-b-del" aria-label="Remove Binding">✕</button>
                </div>
                <div class="form-grid-2 field-row">
                  <div class="input-prefix-wrap">
                    <span class="input-prefix">Var</span>
                    <select class="lt-b-source">
                      ${BINDING_SOURCE_VARS.map((s) => `<option value="${s}" ${s === b.source ? 'selected' : ''}>${s}</option>`).join('')}
                    </select>
                  </div>
                  <div class="input-prefix-wrap">
                    <span class="input-prefix">Prop</span>
                    <select class="lt-b-prop">
                      ${['intensity', 'visible', 'emissiveIntensity', 'volume', 'enabled'].map((p) => `<option value="${p}" ${p === b.property ? 'selected' : ''}>${p}</option>`).join('')}
                    </select>
                  </div>
                </div>
                <div class="form-grid-3 field-row">
                  <div class="input-prefix-wrap"><span class="input-prefix">Thr</span><input class="lt-b-thr" type="number" step="0.05" value="${b.threshold}" /></div>
                  <div class="input-prefix-wrap"><span class="input-prefix">Min</span><input class="lt-b-min" type="number" step="0.1" value="${b.minVal}" /></div>
                  <div class="input-prefix-wrap"><span class="input-prefix">Max</span><input class="lt-b-max" type="number" step="0.1" value="${b.maxVal}" /></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  _bindActiveTabEvents(env) {
    if (this.activeTab === 'sky') this._bindSkyTabEvents();
    else if (this.activeTab === 'curves') this._bindCurvesTabEvents(env);
    else if (this.activeTab === 'bindings') this._bindBindingsTabEvents();
  }

  _bindSkyTabEvents() {
    const q = (sel) => this.hostEl.querySelector(sel);
    q('#lt-time-mode')?.addEventListener('change', (e) => this._mutateEnv('Change Time Mode', (d) => { d.time.mode = e.target.value; }));
    q('#lt-latitude')?.addEventListener('change', (e) => this._mutateEnv('Change Latitude', (d) => { d.time.latitude = Number(e.target.value); }));
    q('#lt-doy')?.addEventListener('change', (e) => this._mutateEnv('Change Day of Year', (d) => { d.time.dayOfYear = Number(e.target.value); }));
    q('#lt-north')?.addEventListener('change', (e) => this._mutateEnv('Change North Offset', (d) => { d.time.northOffset = Number(e.target.value); }));
    q('#lt-art-rise')?.addEventListener('change', (e) => this._mutateEnv('Change Artistic Sunrise', (d) => { d.time.artistic = { ...(d.time.artistic || {}), sunriseHour: Number(e.target.value) }; }));
    q('#lt-art-set')?.addEventListener('change', (e) => this._mutateEnv('Change Artistic Sunset', (d) => { d.time.artistic = { ...(d.time.artistic || {}), sunsetHour: Number(e.target.value) }; }));
    q('#lt-art-max')?.addEventListener('change', (e) => this._mutateEnv('Change Max Elevation', (d) => { d.time.artistic = { ...(d.time.artistic || {}), maxElevation: Number(e.target.value) }; }));
    q('#lt-man-el')?.addEventListener('change', (e) => this._mutateEnv('Change Manual Elevation', (d) => { d.time.manualElevation = Number(e.target.value); }));
    q('#lt-man-az')?.addEventListener('change', (e) => this._mutateEnv('Change Manual Azimuth', (d) => { d.time.manualAzimuth = Number(e.target.value); }));

    q('#lt-sky-style')?.addEventListener('change', (e) => this._mutateEnv('Change Sky Style', (d) => {
      d.sky.style = e.target.value;
      d.sky.mode = e.target.value === 'panorama' ? 'panorama' : 'procedural';
    }));
    q('#lt-quality')?.addEventListener('change', (e) => this._mutateEnv('Change Quality Tier', (d) => { d.quality = e.target.value; }));
    q('#lt-clouds-on')?.addEventListener('change', (e) => this._mutateEnv('Toggle Clouds', (d) => { d.clouds.on = e.target.checked; }));
    q('#lt-ibl-on')?.addEventListener('change', (e) => this._mutateEnv('Toggle Dynamic IBL', (d) => { d.ambientSettings.ibl = e.target.checked; }));
    q('#lt-cloud-cov')?.addEventListener('change', (e) => this._mutateEnv('Change Cloud Coverage', (d) => {
      const v = Number(e.target.value);
      d.weather.cloudCoverage = v;
      d.clouds.coverage = v;
    }));
    q('#lt-sun-occ')?.addEventListener('change', (e) => this._mutateEnv('Change Sun Occlusion', (d) => { d.weather.sunOcclusion = Number(e.target.value); }));
    q('#lt-fog-boost')?.addEventListener('change', (e) => this._mutateEnv('Change Fog Boost', (d) => { d.weather.fogBoost = Number(e.target.value); }));

    q('#lt-moon-on')?.addEventListener('change', (e) => this._mutateEnv('Toggle Moon', (d) => { d.celestial.moon.enabled = e.target.checked; }));
    q('#lt-stars-on')?.addEventListener('change', (e) => this._mutateEnv('Toggle Stars', (d) => { d.celestial.stars.enabled = e.target.checked; }));
    q('#lt-moon-pmode')?.addEventListener('change', (e) => this._mutateEnv('Change Moon Phase Mode', (d) => { d.celestial.moon.phaseMode = e.target.value; }));
    q('#lt-moon-phase')?.addEventListener('change', (e) => this._mutateEnv('Change Moon Phase', (d) => { d.celestial.moon.phase = Number(e.target.value); }));
    q('#lt-moon-light')?.addEventListener('change', (e) => this._mutateEnv('Change Moon Light Intensity', (d) => { d.celestial.moon.lightIntensity = Number(e.target.value); }));
    q('#lt-star-bright')?.addEventListener('change', (e) => this._mutateEnv('Change Star Brightness', (d) => { d.celestial.stars.brightness = Number(e.target.value); }));
    q('#lt-moon-tex')?.addEventListener('change', (e) => this._mutateEnv('Change Moon Texture', (d) => { d.celestial.moon.textureAssetId = e.target.value || null; }));
    q('#lt-milky-tex')?.addEventListener('change', (e) => this._mutateEnv('Change Milky Way Texture', (d) => { d.celestial.stars.milkyWayAssetId = e.target.value || null; }));
  }

  _bindCurvesTabEvents(env) {
    const q = (sel) => this.hostEl.querySelector(sel);
    const channel = CURVE_CHANNELS.includes(this.selectedChannel) ? this.selectedChannel : 'sunColor';
    const isColor = COLOR_CURVE_CHANNELS.has(channel);
    const range = CHANNEL_RANGES[channel] || { min: 0, max: 3, step: 0.05 };

    q('#lt-curve-profile')?.addEventListener('change', (e) => {
      const profile = e.target.value;
      this._mutateEnv('Apply Atmosphere Profile', (d) => {
        d.tod = { profile, interp: TOD_CURVE_PROFILES[profile]?.interp || 'smoothstep', curves: {} };
      });
    });
    q('#lt-curve-interp')?.addEventListener('change', (e) => {
      this._mutateEnv('Change Curve Interpolation', (d) => {
        d.tod.interp = e.target.value;
      });
    });
    q('#lt-curve-channel')?.addEventListener('change', (e) => {
      this.selectedChannel = e.target.value;
      this.selectedKeyIndex = 0;
      this.render();
    });
    q('#lt-curve-reset')?.addEventListener('click', () => {
      this._mutateEnv(`Reset Curve ${channel}`, (d) => {
        if (d.tod?.curves) delete d.tod.curves[channel];
      });
    });

    const updateCurveKeys = (nextKeys, label = `Edit Curve ${channel}`) => {
      const periodic = ensurePeriodicKeys(nextKeys);
      this._mutateEnv(label, (d) => {
        d.tod = d.tod || { profile: 'stylized_fantasy', interp: 'smoothstep', curves: {} };
        d.tod.curves = { ...(d.tod.curves || {}), [channel]: periodic };
      });
    };

    q('#lt-key-t')?.addEventListener('change', (e) => {
      const keys = this._getEditableKeysForChannel(env, channel);
      const nextT = Math.max(0, Math.min(24, Number(e.target.value) || 0));
      if (!keys[this.selectedKeyIndex]) return;
      if (this.selectedKeyIndex === 0 || this.selectedKeyIndex === keys.length - 1) return;
      keys[this.selectedKeyIndex] = { ...keys[this.selectedKeyIndex], t: nextT };
      updateCurveKeys(keys);
    });

    q('#lt-key-color')?.addEventListener('change', (e) => {
      const keys = this._getEditableKeysForChannel(env, channel);
      const idx = this.selectedKeyIndex;
      if (!keys[idx]) return;
      keys[idx] = { ...keys[idx], v: e.target.value };
      if (idx === 0) keys[keys.length - 1] = { ...keys[keys.length - 1], v: e.target.value };
      if (idx === keys.length - 1) keys[0] = { ...keys[0], v: e.target.value };
      updateCurveKeys(keys);
    });

    q('#lt-key-val')?.addEventListener('change', (e) => {
      const keys = this._getEditableKeysForChannel(env, channel);
      const idx = this.selectedKeyIndex;
      if (!keys[idx]) return;
      const v = Math.max(range.min, Math.min(range.max, Number(e.target.value) || 0));
      keys[idx] = { ...keys[idx], v };
      if (idx === 0) keys[keys.length - 1] = { ...keys[keys.length - 1], v };
      if (idx === keys.length - 1) keys[0] = { ...keys[0], v };
      updateCurveKeys(keys);
    });

    q('#lt-key-add')?.addEventListener('click', () => {
      const keys = this._getEditableKeysForChannel(env, channel);
      const er = this._getEnvRenderer();
      const t = Number(((er?.getClock?.()?.getTime?.() ?? 12)).toFixed(2));
      const v = isColor
        ? evaluateColorCurve(keys, t, env.tod?.interp || 'smoothstep').hex
        : Number(evaluateScalarCurve(keys, t, env.tod?.interp || 'smoothstep', 1).toFixed(4));
      keys.push({ t, v });
      updateCurveKeys(keys, `Add Curve Key ${channel}`);
    });

    q('#lt-key-del')?.addEventListener('click', () => {
      const keys = this._getEditableKeysForChannel(env, channel);
      if (keys.length <= 3) return;
      const idx = Math.max(1, Math.min(keys.length - 2, this.selectedKeyIndex));
      keys.splice(idx, 1);
      this.selectedKeyIndex = Math.max(0, idx - 1);
      updateCurveKeys(keys, `Delete Curve Key ${channel}`);
    });

    const svg = q('#lt-curve-svg');
    if (svg) {
      for (const circle of svg.querySelectorAll('.lt-svg-key')) {
        circle.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          e.preventDefault();
          const idx = Number(circle.dataset.keyIdx);
          this.selectedKeyIndex = idx;
          const keys = this._getEditableKeysForChannel(env, channel);
          const doc = svg.ownerDocument;
          let draftKeys = keys.map((k) => ({ ...k }));
          let moved = false;
          const onMove = (ev) => {
            moved = true;
            const rect = svg.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const nx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
            const ny = Math.max(0, Math.min(1, 1 - (ev.clientY - rect.top) / rect.height));
            if (idx > 0 && idx < draftKeys.length - 1) {
              draftKeys[idx].t = Number((nx * 24).toFixed(2));
            }
            if (!isColor) {
              const v = Number((range.min + ny * (range.max - range.min)).toFixed(4));
              draftKeys[idx].v = v;
              if (idx === 0) draftKeys[draftKeys.length - 1].v = v;
              if (idx === draftKeys.length - 1) draftKeys[0].v = v;
            }
            const nextX = (draftKeys[idx].t / 24) * 280;
            circle.setAttribute('cx', nextX.toFixed(1));
            if (!isColor) {
              const norm = (draftKeys[idx].v - range.min) / Math.max(1e-5, range.max - range.min);
              const nextY = 120 - 10 - Math.max(0, Math.min(1, norm)) * 100;
              circle.setAttribute('cy', nextY.toFixed(1));
            }
          };
          const onUp = () => {
            doc.removeEventListener('pointermove', onMove);
            doc.removeEventListener('pointerup', onUp);
            if (moved) {
              updateCurveKeys(draftKeys, `Drag Curve Key ${channel}`);
            } else {
              this.render();
            }
          };
          doc.addEventListener('pointermove', onMove);
          doc.addEventListener('pointerup', onUp);
        });
      }
    }
  }

  _bindBindingsTabEvents() {
    this.hostEl.querySelector('#lt-bind-add')?.addEventListener('click', () => {
      const firstLight = this.ui?.worldState?.getLights?.()[0]?.lightId || '';
      this._mutateEnv('Add Environment Binding', (d) => {
        d.bindings = Array.isArray(d.bindings) ? d.bindings : [];
        d.bindings.push(normalizeBinding({ targetType: 'light', targetId: firstLight, source: 'night', property: 'intensity', threshold: 0.45, minVal: 0, maxVal: 2.5 }, d.bindings.length));
      });
    });

    this.hostEl.querySelector('#lt-bind-test')?.addEventListener('click', () => {
      this._testScrubFlip = !this._testScrubFlip;
      const testHour = this._testScrubFlip ? 0.5 : 12.0;
      this._getEnvRenderer()?.setPreviewTime?.(testHour, {
        viewport: this.ui?.viewport,
        isUnlit: this.ui?.viewport?._shadingMode === 'unlit',
      });
      if (this.ui?.viewport) this.ui.viewport._needsRender = true;
    });

    for (const card of this.hostEl.querySelectorAll('.lt-binding-card')) {
      const idx = Number(card.dataset.bindIdx);
      const patchBinding = (patch, label = 'Update Environment Binding') => {
        this._mutateEnv(label, (d) => {
          d.bindings = Array.isArray(d.bindings) ? d.bindings : [];
          if (!d.bindings[idx]) return;
          d.bindings[idx] = normalizeBinding({ ...d.bindings[idx], ...patch }, idx);
        });
      };

      card.querySelector('.lt-b-en')?.addEventListener('change', (e) => patchBinding({ enabled: e.target.checked }));
      card.querySelector('.lt-b-type')?.addEventListener('change', (e) => patchBinding({ targetType: e.target.value, targetId: '' }));
      card.querySelector('.lt-b-target')?.addEventListener('change', (e) => patchBinding({ targetId: e.target.value }));
      card.querySelector('.lt-b-source')?.addEventListener('change', (e) => patchBinding({ source: e.target.value }));
      card.querySelector('.lt-b-prop')?.addEventListener('change', (e) => patchBinding({ property: e.target.value }));
      card.querySelector('.lt-b-thr')?.addEventListener('change', (e) => patchBinding({ threshold: Number(e.target.value) }));
      card.querySelector('.lt-b-min')?.addEventListener('change', (e) => patchBinding({ minVal: Number(e.target.value) }));
      card.querySelector('.lt-b-max')?.addEventListener('change', (e) => patchBinding({ maxVal: Number(e.target.value) }));
      card.querySelector('.lt-b-del')?.addEventListener('click', () => {
        this._mutateEnv('Remove Environment Binding', (d) => {
          d.bindings = Array.isArray(d.bindings) ? d.bindings : [];
          d.bindings.splice(idx, 1);
        });
      });
    }
  }
}
