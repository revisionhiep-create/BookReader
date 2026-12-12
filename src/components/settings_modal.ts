import {
  type AppLanguage,
  getActiveUiLanguage,
  getLanguageMeta,
  SUPPORTED_LANGUAGES,
  tr,
} from "../i18n";
import { Icons } from "../icons";
import { isAndroidPlatform, persistSettings, state, syncServerSettings } from "../state";
import { invoke } from "../tauri_bridge";
import type {
  AudioInterruptionSettings,
  BracketMode,
  LanguageModelStatus,
  NotificationAudioBehavior,
  OtherMediaAudioBehavior,
  SetTtsLanguageResponse,
  TransientAudioBehavior,
  VoiceInfo,
} from "../types";
import { escapeAttr, escapeHtml } from "./sidebar";

export type SettingsTab = "general" | "languages" | "pauses" | "cleanup" | "reading";

export interface SettingsModalHandlers {
  onClose: () => void;
  onTypographyChanged: () => void;
  onLanguageChanged?: () => void;
  onTtsModelsUpdated?: () => void;
  onToast?: (msg: string) => void;
  onCheckForUpdates?: () => void;
  onOpenExternalUrl?: (url: string) => void;
}

let activeTab: SettingsTab = "general";
let lastRenderedTab: SettingsTab | null = null;
let downloadingLang: AppLanguage | null = null;
let switchingLang: AppLanguage | null = null;
let modelActionError = "";
let savedPillTimer: number | undefined;

export function getActiveSettingsTab(): SettingsTab {
  return activeTab;
}

export function setActiveSettingsTab(tab: SettingsTab): void {
  activeTab = tab;
}

export function resetSettingsUiState(): void {
  activeTab = "general";
  lastRenderedTab = null;
  downloadingLang = null;
  switchingLang = null;
  modelActionError = "";
  if (savedPillTimer !== undefined) {
    window.clearTimeout(savedPillTimer);
    savedPillTimer = undefined;
  }
}

export function syncSettingsDownloadProgress(container: HTMLElement): void {
  const dp = state.downloadProgress;
  if (!dp || dp.kind !== "model") return;
  const pct =
    dp.bytes_total && dp.bytes_total > 0
      ? Math.min(100, (dp.bytes_done / dp.bytes_total) * 100).toFixed(1)
      : dp.files_total > 0
        ? Math.min(100, (dp.files_done / dp.files_total) * 100).toFixed(1)
        : "0";
  const fileEl = container.querySelector("#settings-dl-file");
  const pctEl = container.querySelector("#settings-dl-pct");
  const fillEl = container.querySelector<HTMLElement>("#settings-dl-fill");
  if (fileEl) fileEl.textContent = dp.current_file || tr("setup_connecting");
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (fillEl) fillEl.style.width = `${pct}%`;
}

function rerenderIfOpen(container: HTMLElement, handlers: SettingsModalHandlers): void {
  if (state.activeModal === "settings") {
    renderSettingsModal(container, handlers);
  }
}

function flashSavedPill(container: HTMLElement): void {
  const pill = container.querySelector<HTMLElement>("#settings-saved-pill");
  if (!pill) return;
  pill.classList.add("visible");
  if (savedPillTimer !== undefined) window.clearTimeout(savedPillTimer);
  savedPillTimer = window.setTimeout(() => {
    pill.classList.remove("visible");
  }, 1600);
}

function computeRangePct(val: number, min: number, max: number): string {
  if (max <= min) return "0%";
  const pct = Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100));
  return `${pct.toFixed(1)}%`;
}

function resolvePlatformLabel(): string {
  const plat = state.bootstrap?.platform;
  const arch = state.bootstrap?.arch ?? "";
  if (plat === "android" || isAndroidPlatform()) {
    return tr("settings_platform_android");
  }
  if (plat === "macos" || (!plat && /Mac/i.test(navigator.platform))) {
    return arch === "aarch64" ? tr("settings_platform_mac_arm") : tr("settings_platform_mac_intel");
  }
  if (plat === "linux") {
    return tr("settings_platform_linux");
  }
  return tr("settings_platform_windows");
}

function renderToggleRow(
  id: string,
  label: string,
  checked: boolean,
  desc?: string,
): string {
  return `
    <label class="br-toggle-row" for="${escapeAttr(id)}">
      <div class="br-toggle-copy">
        <span class="br-toggle-label">${escapeHtml(label)}</span>
        ${desc ? `<span class="br-toggle-desc">${escapeHtml(desc)}</span>` : ""}
      </div>
      <span class="br-toggle">
        <input type="checkbox" class="br-toggle-input" id="${escapeAttr(id)}" ${checked ? "checked" : ""}/>
        <span class="br-toggle-track" aria-hidden="true"></span>
      </span>
    </label>
  `;
}

function renderSliderRow(opts: {
  id: string;
  label: string;
  valueText: string;
  min: number;
  max: number;
  step: number;
  value: number;
}): string {
  const pct = computeRangePct(opts.value, opts.min, opts.max);
  return `
    <div class="setting-slider-row">
      <label class="setting-slider-label" for="${escapeAttr(opts.id)}">${escapeHtml(opts.label)}</label>
      <input
        type="range"
        class="br-range"
        id="${escapeAttr(opts.id)}"
        min="${opts.min}"
        max="${opts.max}"
        step="${opts.step}"
        value="${opts.value}"
        style="--range-pct:${pct};"
      />
      <strong class="setting-slider-val">${escapeHtml(opts.valueText)}</strong>
    </div>
  `;
}

function renderUpdateStatusArea(appVersion: string): string {
  const status = state.updateStatus;
  const info = state.updateInfo;

  if (status === "checking") {
    return `
      <div class="settings-update-status">
        <span class="loading-spinner" aria-hidden="true"></span>
        <span>${escapeHtml(tr("settings_updates_checking"))}</span>
      </div>
    `;
  }

  if (status === "available" && info?.update_available) {
    const assetBadge = info.asset_name
      ? `<span class="flag-tag">${escapeHtml(info.asset_name)}</span>`
      : "";
    return `
      <div class="settings-update-callout available">
        <div class="settings-update-callout-head">
          <strong>${escapeHtml(tr("settings_updates_available", { version: info.latest_version }))}</strong>
          ${assetBadge}
        </div>
        ${
          info.release_notes
            ? `<div class="settings-update-notes">${escapeHtml(info.release_notes)}</div>`
            : ""
        }
        <div class="settings-update-actions">
          <button type="button" class="btn-primary" id="btn-update-download">
            ${Icons.downloadTray()}
            <span>${escapeHtml(tr("settings_updates_download_btn", { version: info.latest_version }))}</span>
          </button>
          <button type="button" class="btn-secondary" id="btn-update-notes">
            <span>${escapeHtml(tr("settings_updates_notes_btn"))}</span>
            ${Icons.externalLink()}
          </button>
        </div>
      </div>
    `;
  }

  if (status === "up_to_date") {
    const ver = info?.current_version || appVersion;
    return `
      <div class="settings-update-status ok">
        ${Icons.check()}
        <span>${escapeHtml(tr("settings_updates_up_to_date", { version: ver }))}</span>
      </div>
    `;
  }

  if (status === "error" && state.updateError) {
    return `
      <div class="error-text">
        ${escapeHtml(tr("settings_updates_error", { error: state.updateError }))}
      </div>
    `;
  }

  return `
    <div class="settings-update-status muted">
      <span>${escapeHtml(tr("settings_updates_idle_desc"))}</span>
    </div>
  `;
}

function renderGeneralTab(isAndroid: boolean): string {
  const s = state.settings;
  const uiLang = getActiveUiLanguage();
  const activeTtsLang: AppLanguage = s.tts_language ?? "en";
  const activeMeta = getLanguageMeta(activeTtsLang);
  const langModels = state.bootstrap?.language_models ?? [];
  const activeLangStatus =
    langModels.find((m) => m.language === activeTtsLang) ?? {
      language: activeTtsLang,
      engine: activeTtsLang === "en" ? "phonon" : "pocket",
      model_id: activeTtsLang === "en" ? "phonon-31m-en" : `pocket-tts-${activeTtsLang}`,
      ready: activeTtsLang === "en" ? Boolean(state.bootstrap?.model_ready) : false,
      loaded: activeTtsLang === "en" ? Boolean(state.bootstrap?.engine_loaded) : false,
      estimated_size_mb: activeMeta.sizeMb,
      default_voice_id: "",
    };
  const activeLangVoices = state.voices.filter(
    (v) => !v.is_cloned && v.language === activeTtsLang,
  );
  const cachedLangVoicesCount = activeLangVoices.filter((v) => v.downloaded).length;
  const bookNoun =
    state.library.length === 1 ? tr("common_book_singular") : tr("common_book_plural");

  const isMac =
    state.bootstrap?.platform === "macos" || /Mac/i.test(navigator.platform);
  const settingsDirLabel = isMac ? tr("settings_dir_mac") : tr("settings_dir_appdata");
  const openSettingsBtnLabel = isMac ? tr("settings_btn_open_mac") : tr("settings_btn_open_appdata");

  const appVersion = state.bootstrap?.app_version || "1.5.1";
  const platformLabel = resolvePlatformLabel();
  const isChecking = state.updateStatus === "checking";
  const ai: AudioInterruptionSettings = s.audio_interruptions ?? {
    notifications: "duck",
    calls_and_alarms: "pause_resume",
    other_media: "pause_stay",
  };

  return `
    <div class="setting-group">
      <strong>${escapeHtml(tr("settings_ui_lang_label"))}</strong>
      <div class="setting-row">
        <span class="setting-row-desc">${escapeHtml(tr("settings_ui_lang_desc"))}</span>
        <select id="set-ui-language">
          ${SUPPORTED_LANGUAGES.map(
            (item) =>
              `<option value="${item.code}" ${item.code === uiLang ? "selected" : ""}>${escapeHtml(
                `${item.nativeName} (${item.englishName})`,
              )}</option>`,
          ).join("")}
        </select>
      </div>
    </div>

    <div class="setting-group">
      <div class="settings-card-head">
        <div class="settings-app-ident">
          <strong>${escapeHtml(tr("settings_updates_title"))}</strong>
          <div class="settings-version-row">
            <span class="flag-tag">${escapeHtml(tr("settings_updates_version", { version: appVersion }))}</span>
            <span class="flag-tag">${escapeHtml(platformLabel)}</span>
          </div>
        </div>
        <button type="button" class="btn-secondary" id="btn-check-updates" ${isChecking ? "disabled" : ""}>
          ${Icons.refresh()}
          <span>${escapeHtml(isChecking ? tr("settings_updates_checking") : tr("settings_updates_check_btn"))}</span>
        </button>
      </div>
      ${renderUpdateStatusArea(appVersion)}
      ${renderToggleRow(
        "set-auto-updates",
        tr("settings_updates_auto_check"),
        s.check_updates_on_startup ?? true,
        tr("settings_updates_auto_desc"),
      )}
    </div>

    ${
      isAndroid
        ? `
      <div class="setting-group" id="settings-audio-interruptions">
        <div class="setting-section-intro">
          <strong>${escapeHtml(tr("settings_audio_interruptions_title"))}</strong>
          <span class="setting-row-desc">${escapeHtml(tr("settings_audio_interruptions_desc"))}</span>
        </div>
        <div class="setting-row">
          <div class="br-toggle-copy">
            <label for="set-audio-notif">${escapeHtml(tr("settings_audio_notif_label"))}</label>
            <span class="setting-row-desc">${escapeHtml(tr("settings_audio_notif_desc"))}</span>
          </div>
          <select id="set-audio-notif">
            <option value="duck" ${ai.notifications === "duck" ? "selected" : ""}>${escapeHtml(tr("settings_audio_opt_duck"))}</option>
            <option value="pause_resume" ${ai.notifications === "pause_resume" ? "selected" : ""}>${escapeHtml(tr("settings_audio_opt_pause_resume"))}</option>
            <option value="pause_stay" ${ai.notifications === "pause_stay" ? "selected" : ""}>${escapeHtml(tr("settings_audio_opt_pause_stay"))}</option>
          </select>
        </div>
        <div class="setting-row">
          <div class="br-toggle-copy">
            <label for="set-audio-transient">${escapeHtml(tr("settings_audio_transient_label"))}</label>
            <span class="setting-row-desc">${escapeHtml(tr("settings_audio_transient_desc"))}</span>
          </div>
          <select id="set-audio-transient">
            <option value="pause_resume" ${ai.calls_and_alarms === "pause_resume" ? "selected" : ""}>${escapeHtml(tr("settings_audio_opt_pause_resume"))}</option>
            <option value="pause_stay" ${ai.calls_and_alarms === "pause_stay" ? "selected" : ""}>${escapeHtml(tr("settings_audio_opt_pause_stay"))}</option>
          </select>
        </div>
        <div class="setting-row">
          <div class="br-toggle-copy">
            <label for="set-audio-other-media">${escapeHtml(tr("settings_audio_other_media_label"))}</label>
            <span class="setting-row-desc">${escapeHtml(tr("settings_audio_other_media_desc"))}</span>
          </div>
          <select id="set-audio-other-media">
            <option value="pause_stay" ${ai.other_media === "pause_stay" ? "selected" : ""}>${escapeHtml(tr("settings_audio_opt_pause_stay"))}</option>
            <option value="keep_playing" ${ai.other_media === "keep_playing" ? "selected" : ""}>${escapeHtml(tr("settings_audio_opt_keep_playing"))}</option>
          </select>
        </div>
      </div>

      <div class="setting-group">
        <strong>${escapeHtml(tr("settings_storage_cache_title"))}</strong>
        <div class="storage-summary-grid">
          <div class="storage-summary-item">
            <span>${escapeHtml(`${tr("settings_active_tts_engine")} (${activeMeta.modelName} · ${activeMeta.nativeName})`)}</span>
            <strong>${escapeHtml(
              activeLangStatus.ready
                ? tr("settings_engine_status_ready", { size: activeLangStatus.estimated_size_mb })
                : tr("settings_model_not_downloaded"),
            )}</strong>
          </div>
          <div class="storage-summary-item">
            <span>${escapeHtml(`${tr("settings_cached_voices")} (${activeMeta.nativeName})`)}</span>
            <strong>${cachedLangVoicesCount} / ${activeLangVoices.length}</strong>
          </div>
          <div class="storage-summary-item">
            <span>${escapeHtml(tr("settings_library_books"))}</span>
            <strong>${escapeHtml(tr("settings_book_count", { count: state.library.length, noun: bookNoun }))}</strong>
          </div>
        </div>
        <div class="setting-row-desc">${escapeHtml(tr("settings_android_storage_note"))}</div>
      </div>
    `
        : `
      <div class="setting-group">
        <strong>${escapeHtml(tr("settings_storage_folders_title"))}</strong>
        <div class="settings-paths-box">
          <div><strong>${escapeHtml(settingsDirLabel)}:</strong> ${escapeHtml(state.bootstrap?.appdata_dir ?? "")}</div>
          <div><strong>${escapeHtml(tr("settings_portable_data"))}:</strong> ${escapeHtml(state.bootstrap?.data_dir ?? "")}</div>
        </div>
        <div class="settings-folder-actions">
          <button type="button" class="btn-secondary" id="btn-open-appdata">${escapeHtml(openSettingsBtnLabel)}</button>
          <button type="button" class="btn-secondary" id="btn-open-portable">${escapeHtml(tr("settings_btn_open_portable"))}</button>
        </div>
      </div>
    `
    }
  `;
}

function renderLanguagesTab(): string {
  const s = state.settings;
  const activeTtsLang: AppLanguage = s.tts_language ?? "en";
  const langModels = state.bootstrap?.language_models ?? [];
  const busyModels = downloadingLang !== null || switchingLang !== null;
  const dp = state.downloadProgress;
  const dlModelPct =
    dp && dp.kind === "model" && dp.bytes_total && dp.bytes_total > 0
      ? Math.min(100, (dp.bytes_done / dp.bytes_total) * 100).toFixed(1)
      : dp && dp?.kind === "model" && dp.files_total > 0
        ? Math.min(100, (dp.files_done / dp.files_total) * 100).toFixed(1)
        : "0";

  const getModelStatus = (lang: AppLanguage): LanguageModelStatus => {
    const found = langModels.find((m) => m.language === lang);
    if (found) return found;
    const meta = getLanguageMeta(lang);
    return {
      language: lang,
      engine: lang === "en" ? "phonon" : "pocket",
      model_id: lang === "en" ? "phonon-31m-en" : `pocket-tts-${lang}`,
      ready: lang === "en" ? Boolean(state.bootstrap?.model_ready) : false,
      loaded: lang === "en" ? Boolean(state.bootstrap?.engine_loaded) : false,
      estimated_size_mb: meta.sizeMb,
      default_voice_id: "",
    };
  };

  const rows = SUPPORTED_LANGUAGES.map((meta) => ({
    meta,
    st: getModelStatus(meta.code),
  }));

  const installed = rows
    .filter((r) => r.st.ready)
    .sort((a, b) => {
      if (a.meta.code === activeTtsLang) return -1;
      if (b.meta.code === activeTtsLang) return 1;
      return 0;
    });
  const available = rows.filter((r) => !r.st.ready);

  const renderRow = (meta: (typeof SUPPORTED_LANGUAGES)[number], st: LanguageModelStatus) => {
    const isActive = activeTtsLang === meta.code && st.ready;
    const isThisDownloading = downloadingLang === meta.code;
    const isThisSwitching = switchingLang === meta.code;

    return `
      <div class="lang-model-row ${isActive ? "active" : ""}">
        <div class="lang-model-meta">
          <div class="lang-model-title-line">
            <strong class="lang-model-title">${escapeHtml(`${meta.nativeName} (${meta.englishName})`)}</strong>
            ${isActive ? `<span class="status-pill ready">${escapeHtml(tr("settings_model_active"))}</span>` : ""}
          </div>
          <span class="lang-model-sub">
            ${escapeHtml(
              tr("settings_lang_row_meta", {
                engine: meta.modelName,
                voice: meta.defaultVoiceName,
                size: st.estimated_size_mb,
              }),
            )}
          </span>
          ${
            isThisDownloading
              ? `
                <div class="lang-dl-progress">
                  <div class="lang-dl-progress-head">
                    <span id="settings-dl-file">${escapeHtml(dp?.kind === "model" && dp.current_file ? dp.current_file : tr("setup_connecting"))}</span>
                    <span id="settings-dl-pct">${dlModelPct}%</span>
                  </div>
                  <div class="progress-big" style="height:7px;">
                    <div id="settings-dl-fill" class="progress-big-fill" style="width:${dlModelPct}%"></div>
                  </div>
                </div>
              `
              : ""
          }
        </div>
        <div class="lang-model-actions">
          ${
            !st.ready
              ? `<button type="button" class="btn-secondary" data-dl-lang-model="${meta.code}" ${busyModels ? "disabled" : ""}>
                   ${escapeHtml(isThisDownloading ? tr("settings_model_downloading") : tr("settings_model_download"))}
                 </button>`
              : isActive
                ? ""
                : `<button type="button" class="btn-primary" style="padding:6px 12px;font-size:12px;" data-use-lang-model="${meta.code}" ${busyModels ? "disabled" : ""}>
                     ${escapeHtml(isThisSwitching ? tr("common_loading") : tr("settings_model_use"))}
                   </button>`
          }
        </div>
      </div>
    `;
  };

  return `
    <div class="setting-group">
      <div class="setting-section-intro">
        <strong>${escapeHtml(tr("settings_tts_models_label"))}</strong>
        <span class="setting-row-desc">${escapeHtml(tr("settings_tts_models_desc"))}</span>
      </div>

      ${
        installed.length > 0
          ? `
            <div class="lang-subgroup-label">${escapeHtml(tr("settings_lang_installed"))}</div>
            <div class="lang-models-list">
              ${installed.map((r) => renderRow(r.meta, r.st)).join("")}
            </div>
          `
          : ""
      }

      ${
        available.length > 0
          ? `
            <div class="lang-subgroup-label">${escapeHtml(tr("settings_lang_available"))}</div>
            <div class="lang-models-list">
              ${available.map((r) => renderRow(r.meta, r.st)).join("")}
            </div>
          `
          : ""
      }

      ${modelActionError ? `<div class="error-text">${escapeHtml(modelActionError)}</div>` : ""}
    </div>
  `;
}

function renderPausesTab(): string {
  const p = state.settings.pauses;
  return `
    <div class="setting-group">
      <strong>${escapeHtml(tr("settings_pauses_preset_label"))}</strong>
      <div class="settings-segmented" role="group" aria-label="${escapeAttr(tr("settings_pauses_preset_label"))}">
        <button type="button" class="settings-seg-btn ${p.preset === "fast_webnovel" ? "active" : ""}" data-preset="fast_webnovel">${escapeHtml(tr("settings_preset_fast"))}</button>
        <button type="button" class="settings-seg-btn ${p.preset === "natural" ? "active" : ""}" data-preset="natural">${escapeHtml(tr("settings_preset_natural"))}</button>
        <button type="button" class="settings-seg-btn ${p.preset === "audiobook" ? "active" : ""}" data-preset="audiobook">${escapeHtml(tr("settings_preset_audiobook"))}</button>
      </div>
    </div>

    <div class="setting-group">
      <strong>${escapeHtml(tr("settings_pauses_fine_tune"))}</strong>
      ${renderSliderRow({
        id: "set-sent-ms",
        label: tr("settings_pause_sentence"),
        valueText: tr("settings_unit_ms", { ms: p.sentence_ms }),
        min: 150,
        max: 1500,
        step: 25,
        value: p.sentence_ms,
      })}
      ${renderSliderRow({
        id: "set-para-ms",
        label: tr("settings_pause_paragraph"),
        valueText: tr("settings_unit_ms", { ms: p.paragraph_ms }),
        min: 300,
        max: 2500,
        step: 50,
        value: p.paragraph_ms,
      })}
      ${renderSliderRow({
        id: "set-sec-ms",
        label: tr("settings_pause_section"),
        valueText: tr("settings_unit_ms", { ms: p.section_ms }),
        min: 500,
        max: 3500,
        step: 50,
        value: p.section_ms,
      })}
      ${renderSliderRow({
        id: "set-comma-ms",
        label: tr("settings_pause_comma"),
        valueText: tr("settings_unit_ms", { ms: p.comma_extra_ms }),
        min: 0,
        max: 300,
        step: 20,
        value: p.comma_extra_ms,
      })}
      ${renderSliderRow({
        id: "set-semi-ms",
        label: tr("settings_pause_semi"),
        valueText: tr("settings_unit_ms", { ms: p.semicolon_extra_ms }),
        min: 0,
        max: 450,
        step: 25,
        value: p.semicolon_extra_ms,
      })}
      ${renderToggleRow(
        "set-adaptive-pause",
        tr("settings_adaptive_pauses"),
        p.adaptive_speed_scaling,
      )}
    </div>
  `;
}

function renderCleanupTab(): string {
  const san = state.settings.sanitizer;
  return `
    <div class="setting-group">
      <strong>${escapeHtml(tr("settings_sanitizer_title"))}</strong>
      ${renderToggleRow("set-kaomoji", tr("settings_strip_kaomoji"), san.strip_kaomoji_emotes)}
      ${renderToggleRow("set-dividers", tr("settings_strip_dividers"), san.strip_decorative_dividers)}
      ${renderToggleRow("set-emojis", tr("settings_strip_emojis"), san.strip_emojis_symbols)}
      ${renderToggleRow("set-citations", tr("settings_skip_citations"), san.skip_citation_brackets)}
      <div class="setting-row">
        <span>${escapeHtml(tr("settings_bracket_handling"))}</span>
        <select id="set-bracket-mode">
          <option value="strip_brackets_read_inner" ${san.bracket_mode === "strip_brackets_read_inner" ? "selected" : ""}>${escapeHtml(tr("settings_bracket_strip_inner"))}</option>
          <option value="skip_bracketed_content" ${san.bracket_mode === "skip_bracketed_content" ? "selected" : ""}>${escapeHtml(tr("settings_bracket_skip_all"))}</option>
          <option value="keep" ${san.bracket_mode === "keep" ? "selected" : ""}>${escapeHtml(tr("settings_bracket_keep"))}</option>
        </select>
      </div>
    </div>
  `;
}

function renderReadingTab(): string {
  const typ = state.settings.typography;
  return `
    <div class="setting-group">
      <strong>${escapeHtml(tr("settings_preview_title"))}</strong>
      <div class="settings-live-preview">
        <p id="settings-typ-preview" class="settings-typ-preview" style="font-size:${typ.font_size}px;line-height:${typ.line_height};">
          ${escapeHtml(tr("settings_preview_sample"))}
        </p>
        <div id="settings-cc-preview" class="settings-cc-preview" style="font-size:${typ.cc_font_size}px;">
          ${escapeHtml(tr("settings_preview_cc_sample"))}
        </div>
      </div>
    </div>

    <div class="setting-group">
      <strong>${escapeHtml(tr("settings_typography_title"))}</strong>
      ${renderSliderRow({
        id: "set-font-size",
        label: tr("settings_font_size"),
        valueText: tr("settings_unit_px", { px: typ.font_size }),
        min: 13,
        max: 30,
        step: 1,
        value: typ.font_size,
      })}
      ${renderSliderRow({
        id: "set-line-height",
        label: tr("settings_line_height"),
        valueText: typ.line_height.toFixed(2),
        min: 1.3,
        max: 2.3,
        step: 0.05,
        value: typ.line_height,
      })}
      ${renderSliderRow({
        id: "set-cc-font-size",
        label: tr("settings_cc_font_size"),
        valueText: tr("settings_unit_px", { px: typ.cc_font_size }),
        min: 14,
        max: 48,
        step: 1,
        value: typ.cc_font_size,
      })}
    </div>
  `;
}

export function renderSettingsModal(
  container: HTMLElement,
  handlers: SettingsModalHandlers,
): void {
  const existingBody = container.querySelector<HTMLElement>(".settings-content");
  const prevScrollTop = lastRenderedTab === activeTab && existingBody ? existingBody.scrollTop : 0;
  const isAndroid = isAndroidPlatform();
  const hasUpdateDot = Boolean(
    state.updateInfo?.update_available &&
      state.settings.dismissed_update_version !== state.updateInfo.latest_version,
  );

  const tabs: Array<{ id: SettingsTab; label: string; icon: string; dot?: boolean }> = [
    { id: "general", label: tr("settings_tab_general"), icon: Icons.settings(), dot: hasUpdateDot },
    { id: "languages", label: tr("settings_tab_languages"), icon: Icons.globe() },
    { id: "pauses", label: tr("settings_tab_pauses"), icon: Icons.sliders() },
    { id: "cleanup", label: tr("settings_tab_cleanup"), icon: Icons.filter() },
    { id: "reading", label: tr("settings_tab_reading"), icon: Icons.textAa() },
  ];

  const activeBodyHtml =
    activeTab === "languages"
      ? renderLanguagesTab()
      : activeTab === "pauses"
        ? renderPausesTab()
        : activeTab === "cleanup"
          ? renderCleanupTab()
          : activeTab === "reading"
            ? renderReadingTab()
            : renderGeneralTab(isAndroid);

  container.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card wide settings-modal-card mobile-page" role="dialog" aria-label="${escapeAttr(tr("settings_aria_label"))}">
        <div class="modal-header">
          <div class="settings-header-title">
            <span class="modal-title">${escapeHtml(tr("settings_title_clean"))}</span>
            <span id="settings-saved-pill" class="settings-saved-pill" aria-live="polite">${escapeHtml(tr("settings_saved_badge"))}</span>
          </div>
          <button class="icon-btn" id="btn-modal-close" title="${escapeAttr(tr("common_close"))}">${Icons.close()}</button>
        </div>

        <div class="settings-layout">
          <nav class="settings-nav" role="tablist" data-no-swipe-dismiss aria-label="${escapeAttr(tr("settings_aria_label"))}">
            ${tabs
              .map(
                (tab) => `
                  <button
                    type="button"
                    role="tab"
                    aria-selected="${activeTab === tab.id ? "true" : "false"}"
                    class="settings-nav-btn ${activeTab === tab.id ? "active" : ""}"
                    data-settings-tab="${tab.id}"
                  >
                    ${tab.icon}
                    <span>${escapeHtml(tab.label)}</span>
                    ${tab.dot ? '<span class="nav-update-dot" aria-hidden="true"></span>' : ""}
                  </button>
                `,
              )
              .join("")}
          </nav>

          <div class="modal-body settings-content">
            ${activeBodyHtml}
          </div>
        </div>
      </div>
    </div>
  `;

  lastRenderedTab = activeTab;
  const newBody = container.querySelector<HTMLElement>(".settings-content");
  if (newBody && prevScrollTop > 0) {
    newBody.scrollTop = prevScrollTop;
  }

  container.querySelector("#modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target === e.currentTarget) handlers.onClose();
  });
  container.querySelector("#btn-modal-close")?.addEventListener("click", handlers.onClose);

  container.querySelectorAll<HTMLButtonElement>("[data-settings-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.settingsTab as SettingsTab;
      if (next && next !== activeTab) {
        activeTab = next;
        renderSettingsModal(container, handlers);
      }
    });
  });

  bindGeneralTabEvents(container, handlers);
  bindLanguagesTabEvents(container, handlers);
  bindPausesTabEvents(container, handlers);
  bindCleanupTabEvents(container);
  bindReadingTabEvents(container, handlers);
}

function bindGeneralTabEvents(
  container: HTMLElement,
  handlers: SettingsModalHandlers,
): void {
  container.querySelector<HTMLSelectElement>("#set-ui-language")?.addEventListener("change", async (e) => {
    const nextLang = (e.target as HTMLSelectElement).value as AppLanguage;
    await persistSettings({ ui_language: nextLang });
    handlers.onLanguageChanged?.();
    rerenderIfOpen(container, handlers);
    flashSavedPill(container);
  });

  container.querySelector("#btn-check-updates")?.addEventListener("click", () => {
    handlers.onCheckForUpdates?.();
  });

  container.querySelector("#btn-update-download")?.addEventListener("click", () => {
    if (state.updateInfo?.download_url) {
      handlers.onOpenExternalUrl?.(state.updateInfo.download_url);
    }
  });

  container.querySelector("#btn-update-notes")?.addEventListener("click", () => {
    if (state.updateInfo?.release_url) {
      handlers.onOpenExternalUrl?.(state.updateInfo.release_url);
    }
  });

  container.querySelector<HTMLInputElement>("#set-auto-updates")?.addEventListener("change", (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    void persistSettings({ check_updates_on_startup: checked });
    flashSavedPill(container);
  });

  const persistAudioInterruption = (patch: Partial<AudioInterruptionSettings>) => {
    const current: AudioInterruptionSettings = state.settings.audio_interruptions ?? {
      notifications: "duck",
      calls_and_alarms: "pause_resume",
      other_media: "pause_stay",
    };
    void persistSettings({ audio_interruptions: { ...current, ...patch } });
    flashSavedPill(container);
  };

  container.querySelector<HTMLSelectElement>("#set-audio-notif")?.addEventListener("change", (e) => {
    persistAudioInterruption({
      notifications: (e.target as HTMLSelectElement).value as NotificationAudioBehavior,
    });
  });

  container.querySelector<HTMLSelectElement>("#set-audio-transient")?.addEventListener("change", (e) => {
    persistAudioInterruption({
      calls_and_alarms: (e.target as HTMLSelectElement).value as TransientAudioBehavior,
    });
  });

  container.querySelector<HTMLSelectElement>("#set-audio-other-media")?.addEventListener("change", (e) => {
    persistAudioInterruption({
      other_media: (e.target as HTMLSelectElement).value as OtherMediaAudioBehavior,
    });
  });

  container.querySelector("#btn-open-appdata")?.addEventListener("click", async () => {
    if (state.bootstrap?.appdata_dir) {
      try {
        await invoke("open_folder_in_explorer", { path: state.bootstrap.appdata_dir });
      } catch (err) {
        handlers.onToast?.(String(err));
      }
    }
  });

  container.querySelector("#btn-open-portable")?.addEventListener("click", async () => {
    if (state.bootstrap?.data_dir) {
      try {
        await invoke("open_folder_in_explorer", { path: state.bootstrap.data_dir });
      } catch (err) {
        handlers.onToast?.(String(err));
      }
    }
  });
}

function bindLanguagesTabEvents(
  container: HTMLElement,
  handlers: SettingsModalHandlers,
): void {
  const busyModels = downloadingLang !== null || switchingLang !== null;

  container.querySelectorAll<HTMLButtonElement>("[data-dl-lang-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetLang = btn.dataset.dlLangModel as AppLanguage;
      if (busyModels) return;
      downloadingLang = targetLang;
      modelActionError = "";
      if (state.downloadProgress?.kind === "model") {
        state.downloadProgress = null;
      }
      rerenderIfOpen(container, handlers);
      try {
        const models = await invoke<LanguageModelStatus[]>("download_language_model", {
          language: targetLang,
        });
        const voices = await invoke<VoiceInfo[]>("list_voices");
        state.voices = voices;
        if (state.bootstrap) {
          state.bootstrap.language_models = models;
          state.bootstrap.model_ready = models.some((m) => m.ready);
        }
        downloadingLang = null;
        const meta = getLanguageMeta(targetLang);
        handlers.onTtsModelsUpdated?.();
        handlers.onToast?.(
          tr("toast_model_ready", { model: `${meta.modelName} · ${meta.nativeName}` }),
        );
        rerenderIfOpen(container, handlers);
        flashSavedPill(container);
      } catch (err) {
        downloadingLang = null;
        modelActionError = String(err);
        rerenderIfOpen(container, handlers);
      }
    });
  });

  container.querySelectorAll<HTMLButtonElement>("[data-use-lang-model]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetLang = btn.dataset.useLangModel as AppLanguage;
      if (busyModels) return;
      switchingLang = targetLang;
      modelActionError = "";
      rerenderIfOpen(container, handlers);
      try {
        const res = await invoke<SetTtsLanguageResponse>("set_tts_language", {
          language: targetLang,
        });
        syncServerSettings(res.settings);
        state.voices = res.voices;
        if (state.bootstrap) {
          state.bootstrap.language_models = res.language_models;
        }
        switchingLang = null;
        handlers.onTtsModelsUpdated?.();
        rerenderIfOpen(container, handlers);
        flashSavedPill(container);
      } catch (err) {
        switchingLang = null;
        modelActionError = String(err);
        rerenderIfOpen(container, handlers);
      }
    });
  });
}

function bindSlider(
  container: HTMLElement,
  id: string,
  fmt: (val: number) => string,
  onInput: ((val: number) => void) | null,
  onCommit: (val: number) => void,
): void {
  const input = container.querySelector<HTMLInputElement>(id);
  if (!input) return;
  const min = parseFloat(input.min || "0");
  const max = parseFloat(input.max || "100");

  input.addEventListener("input", () => {
    const val = parseFloat(input.value);
    input.style.setProperty("--range-pct", computeRangePct(val, min, max));
    const readout = input.closest(".setting-slider-row")?.querySelector(".setting-slider-val");
    if (readout) readout.textContent = fmt(val);
    onInput?.(val);
  });

  input.addEventListener("change", () => {
    onCommit(parseFloat(input.value));
    flashSavedPill(container);
  });
}

function bindPausesTabEvents(
  container: HTMLElement,
  handlers: SettingsModalHandlers,
): void {
  container.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const preset = btn.dataset.preset!;
      const curPauses = state.settings.pauses;
      const nextP =
        preset === "fast_webnovel"
          ? {
              ...curPauses,
              preset,
              sentence_ms: 300,
              paragraph_ms: 550,
              section_ms: 950,
              comma_extra_ms: 0,
              semicolon_extra_ms: 0,
            }
          : preset === "audiobook"
            ? {
                ...curPauses,
                preset,
                sentence_ms: 550,
                paragraph_ms: 1050,
                section_ms: 1500,
                comma_extra_ms: 40,
                semicolon_extra_ms: 80,
              }
            : {
                ...curPauses,
                preset: "natural",
                sentence_ms: 450,
                paragraph_ms: 850,
                section_ms: 1300,
                comma_extra_ms: 0,
                semicolon_extra_ms: 0,
              };
      await persistSettings({ pauses: nextP });
      rerenderIfOpen(container, handlers);
      flashSavedPill(container);
    });
  });

  const clearPresetChips = () => {
    container.querySelectorAll<HTMLButtonElement>("[data-preset]").forEach((el) => {
      el.classList.remove("active");
    });
  };

  const unitMs = (v: number) => tr("settings_unit_ms", { ms: Math.round(v) });
  bindSlider(container, "#set-sent-ms", unitMs, null, (v) => {
    clearPresetChips();
    void persistSettings({ pauses: { ...state.settings.pauses, sentence_ms: v, preset: "custom" } });
  });
  bindSlider(container, "#set-para-ms", unitMs, null, (v) => {
    clearPresetChips();
    void persistSettings({ pauses: { ...state.settings.pauses, paragraph_ms: v, preset: "custom" } });
  });
  bindSlider(container, "#set-sec-ms", unitMs, null, (v) => {
    clearPresetChips();
    void persistSettings({ pauses: { ...state.settings.pauses, section_ms: v, preset: "custom" } });
  });
  bindSlider(container, "#set-comma-ms", unitMs, null, (v) => {
    clearPresetChips();
    void persistSettings({
      pauses: { ...state.settings.pauses, comma_extra_ms: v, preset: "custom" },
    });
  });
  bindSlider(container, "#set-semi-ms", unitMs, null, (v) => {
    clearPresetChips();
    void persistSettings({
      pauses: { ...state.settings.pauses, semicolon_extra_ms: v, preset: "custom" },
    });
  });

  container
    .querySelector<HTMLInputElement>("#set-adaptive-pause")
    ?.addEventListener("change", (e) => {
      void persistSettings({
        pauses: {
          ...state.settings.pauses,
          adaptive_speed_scaling: (e.target as HTMLInputElement).checked,
        },
      });
      flashSavedPill(container);
    });
}

function bindCleanupTabEvents(container: HTMLElement): void {
  const san = state.settings.sanitizer;
  const bindSan = (id: string, key: keyof typeof san) => {
    container.querySelector<HTMLInputElement>(id)?.addEventListener("change", (e) => {
      void persistSettings({
        sanitizer: {
          ...state.settings.sanitizer,
          [key]: (e.target as HTMLInputElement).checked,
        },
      });
      flashSavedPill(container);
    });
  };
  bindSan("#set-kaomoji", "strip_kaomoji_emotes");
  bindSan("#set-dividers", "strip_decorative_dividers");
  bindSan("#set-emojis", "strip_emojis_symbols");
  bindSan("#set-citations", "skip_citation_brackets");

  container.querySelector<HTMLSelectElement>("#set-bracket-mode")?.addEventListener("change", (e) => {
    void persistSettings({
      sanitizer: {
        ...state.settings.sanitizer,
        bracket_mode: (e.target as HTMLSelectElement).value as BracketMode,
      },
    });
    flashSavedPill(container);
  });
}

function bindReadingTabEvents(
  container: HTMLElement,
  handlers: SettingsModalHandlers,
): void {
  const typPreview = container.querySelector<HTMLElement>("#settings-typ-preview");
  const ccPreview = container.querySelector<HTMLElement>("#settings-cc-preview");

  bindSlider(
    container,
    "#set-font-size",
    (v) => tr("settings_unit_px", { px: Math.round(v) }),
    (v) => {
      if (typPreview) typPreview.style.fontSize = `${Math.round(v)}px`;
    },
    (v) => {
      void persistSettings({
        typography: { ...state.settings.typography, font_size: Math.round(v) },
      }).then(() => handlers.onTypographyChanged());
    },
  );

  bindSlider(
    container,
    "#set-line-height",
    (v) => v.toFixed(2),
    (v) => {
      if (typPreview) typPreview.style.lineHeight = String(v);
    },
    (v) => {
      void persistSettings({
        typography: { ...state.settings.typography, line_height: v },
      }).then(() => handlers.onTypographyChanged());
    },
  );

  bindSlider(
    container,
    "#set-cc-font-size",
    (v) => tr("settings_unit_px", { px: Math.round(v) }),
    (v) => {
      if (ccPreview) ccPreview.style.fontSize = `${Math.round(v)}px`;
    },
    (v) => {
      void persistSettings({
        typography: { ...state.settings.typography, cc_font_size: Math.round(v) },
      });
    },
  );
}
