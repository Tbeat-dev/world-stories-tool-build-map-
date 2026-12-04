/**
 * Global Custom Hover Tooltip Controller (~200ms delay)
 * Renders a single floating tooltip positioned cleanly inside viewport bounds.
 * Supports [data-tooltip] and gracefully upgrades native [title] attributes on hover
 * without breaking programmatic element.title checks (e.g. LAY-13 "Sắp có").
 */

const TOOLTIP_DELAY_MS = 200;

export class TooltipController {
  constructor() {
    this._el = null;
    this._timer = null;
    this._activeTarget = null;
  }

  init() {
    if (typeof document === 'undefined') return;
    if (!this._el) {
      this._el = document.createElement('div');
      this._el.id = 'tbeat-tooltip';
      this._el.className = 'tbeat-tooltip';
      this._el.setAttribute('role', 'tooltip');
      this._el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(this._el);
    }

    document.addEventListener(
      'mouseover',
      (e) => {
        const target = e.target?.closest?.('[data-tooltip], [title]');
        if (!target || target === this._activeTarget) return;
        this._handleEnter(target);
      },
      true
    );

    document.addEventListener(
      'mouseout',
      (e) => {
        if (!this._activeTarget) return;
        const related = e.relatedTarget;
        if (related && this._activeTarget.contains(related)) return;
        this.hide();
      },
      true
    );

    window.addEventListener('pointerdown', () => this.hide(), true);
    window.addEventListener('keydown', () => this.hide(), true);
    window.addEventListener('scroll', () => this.hide(), true);
    window.addEventListener('blur', () => this.hide());
  }

  _handleEnter(target) {
    this.hide();

    let rawText = target.dataset.tooltip || '';
    const nativeTitle = target.getAttribute('title');
    if (nativeTitle) {
      if (!rawText) rawText = nativeTitle;
      target.dataset._savedNativeTitle = nativeTitle;
      target.removeAttribute('title');
    }
    if (!rawText) return;

    this._activeTarget = target;
    const shortcut = target.dataset.shortcut || '';

    this._timer = setTimeout(() => {
      if (this._activeTarget !== target || !target.isConnected) return;
      this.show(target, rawText, shortcut);
    }, TOOLTIP_DELAY_MS);
  }

  show(target, rawText, explicitShortcut = '') {
    if (!this._el) return;

    let label = String(rawText).trim();
    let shortcut = String(explicitShortcut || '').trim();

    if (!shortcut) {
      const m = label.match(/^(.*?)\s*\(([^()]{1,18})\)\s*$/);
      if (m && m[1]) {
        label = m[1].trim();
        shortcut = m[2].trim();
      }
    }

    this._el.innerHTML = '';
    const textSpan = document.createElement('span');
    textSpan.className = 'tbeat-tooltip-text';
    textSpan.textContent = label;
    this._el.appendChild(textSpan);

    if (shortcut) {
      const kbd = document.createElement('kbd');
      kbd.className = 'tbeat-tooltip-kbd';
      kbd.textContent = shortcut;
      this._el.appendChild(kbd);
    }

    this._el.classList.add('visible');
    this._el.setAttribute('aria-hidden', 'false');

    const rect = target.getBoundingClientRect();
    const tipRect = this._el.getBoundingClientRect();
    const margin = 8;

    let left = rect.left + rect.width / 2 - tipRect.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));

    let top = rect.bottom + 6;
    if (top + tipRect.height + margin > window.innerHeight) {
      top = Math.max(margin, rect.top - tipRect.height - 6);
    }

    this._el.style.left = `${Math.round(left)}px`;
    this._el.style.top = `${Math.round(top)}px`;
  }

  hide() {
    clearTimeout(this._timer);
    this._timer = null;

    if (this._activeTarget) {
      const saved = this._activeTarget.dataset._savedNativeTitle;
      if (saved && !this._activeTarget.hasAttribute('title')) {
        this._activeTarget.setAttribute('title', saved);
      }
      delete this._activeTarget.dataset._savedNativeTitle;
      this._activeTarget = null;
    }

    if (this._el) {
      this._el.classList.remove('visible');
      this._el.setAttribute('aria-hidden', 'true');
    }
  }
}
