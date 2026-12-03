/**
 * Phase 5: AI World Builder Translucent Ghost Preview Manager
 * Displays proposed Build Plan objects & zone bounds in Viewport WITHOUT
 * mutating WorldState or marking CommandManager dirty.
 */

export class AIBuilderPreview {
  constructor({ viewport, worldState }) {
    this.viewport = viewport;
    this.worldState = worldState;
    this.currentExpanded = null;
    this.currentPlan = null;
    this.currentPrompt = '';
    this.currentSource = 'mock';
  }

  show(expandedPlan, { prompt = '', source = 'ai' } = {}) {
    if (!expandedPlan || !expandedPlan.ok) {
      throw new Error('Không thể hiển thị Preview cho Build Plan không hợp lệ.');
    }
    this.currentExpanded = expandedPlan;
    this.currentPlan = expandedPlan.plan || null;
    this.currentPrompt = String(prompt || '').trim();
    this.currentSource = source;
    this.viewport.showAiPreview(expandedPlan);
    return this.currentExpanded;
  }

  refresh() {
    if (this.currentExpanded) {
      this.viewport.showAiPreview(this.currentExpanded);
    }
  }

  clear() {
    this.currentExpanded = null;
    this.currentPlan = null;
    this.currentPrompt = '';
    this.viewport.clearAiPreview();
  }

  hasPreview() {
    return Boolean(this.currentExpanded && this.currentExpanded.ok);
  }

  getExpandedPlan() {
    return this.currentExpanded;
  }

  getPlan() {
    return this.currentPlan;
  }

  getPrompt() {
    return this.currentPrompt;
  }
}
