/**
 * Phase 5 — AI Settings Panel Controller
 * Manages Gemini/Mock provider toggle, API key masking & session/opt-in storage,
 * connection testing, dynamic model dropdowns, parameters, and session counters.
 */

import { DEFAULT_PLAN_MODEL, DEFAULT_VISION_MODEL, sanitizeSecretText } from '../ai/llmClient.js';

const CURATED_FALLBACK_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
];

export class AISettingsController {
  constructor({ ui }) {
    this.ui = ui;
    this._keyVisible = false;
  }

  get client() {
    return this.ui.aiClient;
  }

  init() {
    this._cacheElements();
    this._bindEvents();
    this.syncFromClient();
  }

  _cacheElements() {
    this.el = {
      card: document.getElementById('ai-settings-card'),
      statusBadge: document.getElementById('ai-settings-status-badge'),
      providerSelect: document.getElementById('ai-provider-select'),
      geminiFields: document.getElementById('ai-gemini-settings-fields'),
      secretInput: document.getElementById('ai-settings-secret-input'),
      btnToggleKey: document.getElementById('btn-ai-toggle-key'),
      btnClearKey: document.getElementById('btn-ai-clear-key'),
      maskedHint: document.getElementById('ai-key-masked-hint'),
      rememberCheckbox: document.getElementById('ai-remember-key-checkbox'),
      btnTestConn: document.getElementById('btn-ai-test-conn'),
      btnRefreshModels: document.getElementById('btn-ai-refresh-models'),
      connResult: document.getElementById('ai-conn-result'),
      modelPlan: document.getElementById('ai-model-plan'),
      modelVision: document.getElementById('ai-model-vision'),
      tempInput: document.getElementById('ai-temp-input'),
      maxTokensInput: document.getElementById('ai-max-tokens-input'),
      visionDelayInput: document.getElementById('ai-vision-delay-input'),
      sessionStats: document.getElementById('ai-session-stats'),
      visionPausedRow: document.getElementById('ai-vision-paused-row'),
      btnResumeVision: document.getElementById('btn-ai-resume-vision'),
      providerNotice: document.getElementById('ai-provider-notice'),
    };
  }

  openPanel() {
    if (this.el.card) {
      this.el.card.open = true;
    }
  }

  _bindEvents() {
    this.el.providerSelect?.addEventListener('change', () => {
      const val = this.el.providerSelect.value === 'mock' ? 'mock' : 'gemini';
      if (this.client) {
        this.client.provider = val;
      }
      this.syncFromClient();
    });

    this.el.secretInput?.addEventListener('input', () => {
      if (!this.client) return;
      const val = this.el.secretInput.value.trim();
      const remember = Boolean(this.el.rememberCheckbox?.checked);
      this.client.setApiKey?.(val, { remember });
      this.syncFromClient({ skipInputOverwrite: true });
    });

    this.el.btnToggleKey?.addEventListener('click', () => {
      this._keyVisible = !this._keyVisible;
      if (this.el.secretInput) {
        this.el.secretInput.type = this._keyVisible ? 'text' : 'password';
      }
      if (this.el.btnToggleKey) {
        this.el.btnToggleKey.textContent = this._keyVisible ? 'Ẩn' : 'Hiện';
      }
    });

    this.el.btnClearKey?.addEventListener('click', () => {
      if (this.el.secretInput) {
        this.el.secretInput.value = '';
        this._keyVisible = false;
        this.el.secretInput.type = 'password';
      }
      if (this.el.btnToggleKey) this.el.btnToggleKey.textContent = 'Hiện';
      this.client?.clearApiKey?.();
      if (this.el.connResult) {
        this.el.connResult.hidden = true;
      }
      this.syncFromClient();
      this.ui.showToast('Đã xóa API key khỏi phiên và bộ nhớ.');
    });

    this.el.rememberCheckbox?.addEventListener('change', () => {
      const remember = Boolean(this.el.rememberCheckbox.checked);
      this.client?.updateSettings?.({ rememberKey: remember });
      this.syncFromClient();
    });

    this.el.btnTestConn?.addEventListener('click', () => {
      this.runTestConnection();
    });

    this.el.btnRefreshModels?.addEventListener('click', () => {
      this.refreshModels();
    });

    this.el.modelPlan?.addEventListener('change', () => {
      this.client?.updateSettings?.({ modelPlan: this.el.modelPlan.value });
      this.syncFromClient();
    });

    this.el.modelVision?.addEventListener('change', () => {
      this.client?.updateSettings?.({ modelVision: this.el.modelVision.value });
      this.syncFromClient();
    });

    this.el.tempInput?.addEventListener('change', () => {
      this.client?.updateSettings?.({ temperature: Number(this.el.tempInput.value) });
      this.syncFromClient();
    });

    this.el.maxTokensInput?.addEventListener('change', () => {
      this.client?.updateSettings?.({ maxOutputTokens: Number(this.el.maxTokensInput.value) });
      this.syncFromClient();
    });

    this.el.visionDelayInput?.addEventListener('change', () => {
      this.client?.updateSettings?.({ visionDelayMs: Number(this.el.visionDelayInput.value) });
      this.syncFromClient();
    });

    this.el.btnResumeVision?.addEventListener('click', () => {
      this.client?.resumeVisionQueue?.();
      this.syncFromClient();
    });
  }

  async runTestConnection() {
    if (!this.client?.testConnection) return null;
    if (this.el.btnTestConn) {
      this.el.btnTestConn.disabled = true;
      this.el.btnTestConn.textContent = 'Đang kiểm tra...';
    }
    try {
      const res = await this.client.testConnection();
      this.renderModelOptions();
      this.syncFromClient();
      if (this.el.connResult) {
        this.el.connResult.hidden = false;
        this.el.connResult.className = `ai-conn-result ${res.ok ? 'ok' : 'err'}`;
        this.el.connResult.textContent = res.ok
          ? `✓ ${res.message} (${res.latencyMs} ms)`
          : `✗ ${sanitizeSecretText(res.message, this.client.getApiKey?.())}`;
      }
      if (res.ok) {
        this.ui.logConsole('info', `Gemini AI Settings: ${res.message} (${res.latencyMs} ms)`);
      } else {
        this.ui.logConsole('error', `Gemini AI Settings: ${res.message}`);
      }
      return res;
    } finally {
      if (this.el.btnTestConn) {
        this.el.btnTestConn.disabled = false;
        this.el.btnTestConn.textContent = 'Test kết nối';
      }
    }
  }

  async refreshModels() {
    if (!this.client?.listModels) return [];
    if (this.el.btnRefreshModels) {
      this.el.btnRefreshModels.disabled = true;
      this.el.btnRefreshModels.textContent = 'Đang tải...';
    }
    try {
      const models = await this.client.listModels();
      this.renderModelOptions();
      this.syncFromClient();
      if (this.el.connResult) {
        this.el.connResult.hidden = false;
        this.el.connResult.className = 'ai-conn-result ok';
        this.el.connResult.textContent = `✓ Đã nạp ${models.length} model khả dụng.`;
      }
      this.ui.showToast(`Đã làm mới ${models.length} model Gemini.`);
      return models;
    } catch (err) {
      const msg = sanitizeSecretText(err?.message || 'Không tải được danh sách model.', this.client.getApiKey?.());
      if (this.el.connResult) {
        this.el.connResult.hidden = false;
        this.el.connResult.className = 'ai-conn-result err';
        this.el.connResult.textContent = `✗ ${msg}`;
      }
      this.ui.showToast(msg, true);
      return [];
    } finally {
      if (this.el.btnRefreshModels) {
        this.el.btnRefreshModels.disabled = false;
        this.el.btnRefreshModels.textContent = 'Làm mới Model';
      }
    }
  }

  renderModelOptions() {
    const client = this.client;
    if (!client) return;

    const dynamic = Array.isArray(client.availableModels) ? client.availableModels : [];
    const options =
      dynamic.length > 0
        ? dynamic
        : CURATED_FALLBACK_MODELS.map((id) => ({
            id,
            displayName: id,
            supportsVision: true,
          }));

    const fillSelect = (selectEl, selectedId, visionOnly = false) => {
      if (!selectEl) return;
      const list = visionOnly ? options.filter((m) => m.supportsVision !== false) : options;
      const finalList = list.length > 0 ? list : options;
      selectEl.innerHTML = '';

      let hasSelected = false;
      for (const m of finalList) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent =
          m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id;
        if (m.id === selectedId) hasSelected = true;
        selectEl.appendChild(opt);
      }

      if (selectedId && !hasSelected) {
        const customOpt = document.createElement('option');
        customOpt.value = selectedId;
        customOpt.textContent = selectedId;
        selectEl.appendChild(customOpt);
      }

      selectEl.value = selectedId || finalList[0]?.id || DEFAULT_PLAN_MODEL;
    };

    fillSelect(this.el.modelPlan, client.modelPlan || DEFAULT_PLAN_MODEL, false);
    fillSelect(this.el.modelVision, client.modelVision || DEFAULT_VISION_MODEL, true);
  }

  syncFromClient({ skipInputOverwrite = false } = {}) {
    const client = this.client;
    if (!client || !this.el) return;

    const provider = client.provider === 'mock' ? 'mock' : 'gemini';
    if (this.el.providerSelect) {
      this.el.providerSelect.value = provider;
    }
    if (this.el.geminiFields) {
      this.el.geminiFields.style.display = provider === 'mock' ? 'none' : '';
    }

    const badge = client.getStatusBadge
      ? client.getStatusBadge()
      : { state: 'ready', label: 'Sẵn sàng' };
    if (this.el.statusBadge) {
      this.el.statusBadge.dataset.state = badge.state;
      this.el.statusBadge.textContent = badge.label;
    }

    const masked = client.getMaskedKey ? client.getMaskedKey() : '';
    const keySource = client.getKeySource ? client.getKeySource() : 'none';
    if (this.el.secretInput && !skipInputOverwrite && document.activeElement !== this.el.secretInput) {
      const currentKey = client.getApiKey ? client.getApiKey() : '';
      this.el.secretInput.value = keySource === 'env' ? '' : currentKey;
    }

    if (this.el.maskedHint) {
      if (keySource === 'env') {
        this.el.maskedHint.textContent = `Key từ môi trường: ${masked}`;
      } else if (masked) {
        const modeNote = client.rememberKey ? 'lưu localStorage' : 'chỉ trong phiên';
        this.el.maskedHint.textContent = `Key đang dùng: ${masked} (${modeNote})`;
      } else {
        this.el.maskedHint.textContent = 'Chưa nhập khóa. Key không lưu ra file world.json.';
      }
    }

    if (this.el.rememberCheckbox) {
      this.el.rememberCheckbox.checked = Boolean(client.rememberKey);
    }
    if (this.el.tempInput && document.activeElement !== this.el.tempInput) {
      this.el.tempInput.value = String(client.temperature ?? 0.2);
    }
    if (this.el.maxTokensInput && document.activeElement !== this.el.maxTokensInput) {
      this.el.maxTokensInput.value = String(client.maxOutputTokens ?? 8192);
    }
    if (this.el.visionDelayInput && document.activeElement !== this.el.visionDelayInput) {
      this.el.visionDelayInput.value = String(client.visionDelayMs ?? 4000);
    }

    this.renderModelOptions();

    const stats = client.stats || {};
    if (this.el.sessionStats) {
      this.el.sessionStats.textContent =
        `Requests: ${stats.requests || 0} • Tokens: ${stats.promptTokens || 0} in / ` +
        `${stats.candidateTokens || 0} out • Lỗi: ${stats.errors || 0}`;
    }

    if (this.el.visionPausedRow) {
      this.el.visionPausedRow.hidden = !client.visionQueuePaused;
    }

    if (this.el.providerNotice) {
      this.el.providerNotice.innerHTML = '';
      if (provider === 'mock') {
        this.el.providerNotice.dataset.state = 'mock';
        const span = document.createElement('span');
        span.textContent = 'Đang ở chế độ Mock (offline, dùng Plan mẫu).';
        this.el.providerNotice.appendChild(span);
      } else if (!client.hasApiKey?.()) {
        this.el.providerNotice.dataset.state = 'warning';
        const span = document.createElement('span');
        span.textContent = 'Chưa có API Key Gemini — bấm mở AI Settings để nhập.';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip-btn';
        btn.textContent = 'Mở AI Settings';
        btn.addEventListener('click', () => {
          this.openPanel();
          this.el.secretInput?.focus();
        });
        this.el.providerNotice.append(span, btn);
      } else {
        this.el.providerNotice.dataset.state = 'ready';
        const span = document.createElement('span');
        span.textContent = `Gemini (${client.modelPlan || DEFAULT_PLAN_MODEL}) • ${masked}`;
        this.el.providerNotice.appendChild(span);
      }
    }
  }
}
