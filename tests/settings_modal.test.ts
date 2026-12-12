import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getActiveSettingsTab,
  renderSettingsModal,
  resetSettingsUiState,
  setActiveSettingsTab,
  type SettingsModalHandlers,
} from "../src/components/settings_modal";
import { setActiveUiLanguage } from "../src/i18n";
import { hasActiveUpdateNotice, state } from "../src/state";
import type { AppBootstrap, LanguageModelStatus, Settings, UpdateCheckResult } from "../src/types";

function makeBootstrap(overrides: Partial<AppBootstrap> = {}): AppBootstrap {
  const models: LanguageModelStatus[] = [
    {
      language: "en",
      engine: "phonon",
      model_id: "phonon-31m-en",
      ready: true,
      loaded: true,
      estimated_size_mb: 65,
      default_voice_id: "LMDIYE0Oa377Qh6Z",
    },
    {
      language: "fr",
      engine: "pocket",
      model_id: "pocket-tts-fr",
      ready: false,
      loaded: false,
      estimated_size_mb: 209,
      default_voice_id: "pocket:fr:estelle",
    },
    {
      language: "es",
      engine: "pocket",
      model_id: "pocket-tts-es",
      ready: true,
      loaded: false,
      estimated_size_mb: 209,
      default_voice_id: "pocket:es:lola",
    },
  ];
  return {
    model_ready: true,
    engine_loaded: true,
    language_models: models,
    qwen_model_variant: "1.7b",
    qwen_model_ready: false,
    qwen_device_label: "CPU",
    appdata_dir: "C:\\Users\\Test\\AppData\\Roaming\\Bookreader",
    data_dir: "C:\\BookReader\\BookReader_Data",
    media_base_url: "http://bookmedia.localhost",
    platform: "windows",
    arch: "x86_64",
    app_version: "1.4.0",
    voice_cloning_enabled: true,
    settings: structuredClone(state.settings),
    library: [],
    folders: [],
    pronunciations: [],
    ignore_rules: [],
    voices: [],
    mp3_native_available: true,
    ffmpeg_available: false,
    ...overrides,
  };
}

function makeUpdateResult(overrides: Partial<UpdateCheckResult> = {}): UpdateCheckResult {
  return {
    current_version: "1.4.0",
    latest_version: "1.5.0",
    update_available: true,
    release_url: "https://github.com/revisionhiep-create/BookReader/releases/tag/v1.5.0",
    download_url:
      "https://github.com/revisionhiep-create/BookReader/releases/download/v1.5.0/BookReader.exe",
    asset_name: "BookReader.exe",
    release_notes: "Redesigned Settings modal\nAdded quiet startup update checks",
    published_at: "2026-12-10T22:00:00Z",
    ...overrides,
  };
}

function makeHandlers(overrides: Partial<SettingsModalHandlers> = {}): SettingsModalHandlers {
  return {
    onClose: vi.fn(),
    onTypographyChanged: vi.fn(),
    onLanguageChanged: vi.fn(),
    onTtsModelsUpdated: vi.fn(),
    onToast: vi.fn(),
    onCheckForUpdates: vi.fn(),
    onOpenExternalUrl: vi.fn(),
    ...overrides,
  };
}

describe("redesigned settings modal & path 1 update UI", () => {
  let host: HTMLElement;
  let invokeSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = "";
    host = document.createElement("div");
    document.body.appendChild(host);
    resetSettingsUiState();
    setActiveUiLanguage("en");

    state.activeModal = "settings";
    state.downloadProgress = null;
    state.updateStatus = "idle";
    state.updateInfo = null;
    state.updateError = null;
    state.settings = {
      ...state.settings,
      theme: "dark",
      ui_language: "en",
      tts_language: "en",
      check_updates_on_startup: true,
      dismissed_update_version: null,
      audio_interruptions: {
        notifications: "duck",
        calls_and_alarms: "pause_resume",
        other_media: "pause_stay",
      },
      pauses: {
        sentence_ms: 450,
        paragraph_ms: 850,
        section_ms: 1300,
        comma_extra_ms: 0,
        semicolon_extra_ms: 0,
        adaptive_speed_scaling: true,
        preset: "natural",
      },
      sanitizer: {
        strip_kaomoji_emotes: true,
        strip_decorative_dividers: true,
        strip_emojis_symbols: true,
        skip_citation_brackets: true,
        bracket_mode: "strip_brackets_read_inner",
      },
      typography: {
        font_size: 18,
        line_height: 1.75,
        max_width: 780,
        pdf_zoom: 1.0,
        reader_zoom: 1.0,
        cc_font_size: 21,
      },
    };
    state.bootstrap = makeBootstrap();

    invokeSpy = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "update_settings") {
        return args?.settings as Settings;
      }
      return undefined;
    });

    window.__BOOKREADER_MOCK__ = {
      invoke: invokeSpy as <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>,
      listen: async () => () => {},
      openDialog: async () => null,
      saveDialog: async () => null,
    };
  });

  afterEach(() => {
    delete window.__BOOKREADER_MOCK__;
    vi.restoreAllMocks();
  });

  it("renders 5 tabs, switches sections cleanly, and honors preset active tab", () => {
    const handlers = makeHandlers();
    renderSettingsModal(host, handlers);

    const tabs = host.querySelectorAll<HTMLButtonElement>("[data-settings-tab]");
    expect(tabs).toHaveLength(5);
    expect(getActiveSettingsTab()).toBe("general");
    expect(host.querySelector("#set-ui-language")).not.toBeNull();
    expect(host.querySelector("#btn-check-updates")).not.toBeNull();

    // Switch to Pauses tab
    host.querySelector<HTMLButtonElement>('[data-settings-tab="pauses"]')?.click();
    expect(getActiveSettingsTab()).toBe("pauses");
    expect(host.querySelector("#set-sent-ms")).not.toBeNull();
    expect(host.querySelector("#set-ui-language")).toBeNull();

    // Opening directly to Languages (e.g., from "+ Languages" in Voice Picker)
    setActiveSettingsTab("languages");
    renderSettingsModal(host, handlers);
    expect(getActiveSettingsTab()).toBe("languages");
    expect(host.querySelectorAll(".lang-model-row")).toHaveLength(7);
  });

  it("groups installed voice languages above available ones without redundant badges", () => {
    setActiveSettingsTab("languages");
    renderSettingsModal(host, makeHandlers());

    const subgroups = Array.from(host.querySelectorAll(".lang-subgroup-label")).map((el) =>
      el.textContent?.trim(),
    );
    expect(subgroups).toEqual(["Installed", "Available to Download"]);

    const lists = host.querySelectorAll(".lang-models-list");
    expect(lists).toHaveLength(2);
    // Installed: English (Active) + Spanish (Ready -> Use)
    expect(lists[0].querySelectorAll(".lang-model-row")).toHaveLength(2);
    expect(lists[0].querySelector(".status-pill")?.textContent?.trim()).toBe("Active");
    expect(lists[0].querySelector('[data-use-lang-model="es"]')).not.toBeNull();
    // Available: remaining 5 languages
    expect(lists[1].querySelectorAll(".lang-model-row")).toHaveLength(5);
    expect(lists[1].querySelector('[data-dl-lang-model="fr"]')).not.toBeNull();
  });

  it("updates live reading preview on slider input and persists typography on change", async () => {
    setActiveSettingsTab("reading");
    const handlers = makeHandlers();
    renderSettingsModal(host, handlers);

    const fontSlider = host.querySelector<HTMLInputElement>("#set-font-size")!;
    const ccSlider = host.querySelector<HTMLInputElement>("#set-cc-font-size")!;
    const typPreview = host.querySelector<HTMLElement>("#settings-typ-preview")!;
    const ccPreview = host.querySelector<HTMLElement>("#settings-cc-preview")!;

    fontSlider.value = "24";
    fontSlider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(typPreview.style.fontSize).toBe("24px");

    ccSlider.value = "32";
    ccSlider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(ccPreview.style.fontSize).toBe("32px");

    fontSlider.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(handlers.onTypographyChanged).toHaveBeenCalledTimes(1);
    });
    expect(state.settings.typography.font_size).toBe(24);
  });

  it("displays update statuses (checking, up-to-date, available, error) and wires Download + What's new", () => {
    const handlers = makeHandlers();

    // Checking state disables button
    state.updateStatus = "checking";
    renderSettingsModal(host, handlers);
    expect(host.querySelector<HTMLButtonElement>("#btn-check-updates")?.disabled).toBe(true);

    // Up to date state
    state.updateStatus = "up_to_date";
    state.updateInfo = makeUpdateResult({ update_available: false, latest_version: "1.4.0" });
    renderSettingsModal(host, handlers);
    expect(host.textContent).toContain("You're up to date (v1.4.0)");

    // Available state wires Download and Release Notes buttons + indicator dot
    state.updateStatus = "available";
    state.updateInfo = makeUpdateResult();
    renderSettingsModal(host, handlers);
    expect(host.textContent).toContain("BookReader v1.5.0 is available");
    expect(host.querySelector('[data-settings-tab="general"] .nav-update-dot')).not.toBeNull();

    host.querySelector<HTMLButtonElement>("#btn-update-download")?.click();
    expect(handlers.onOpenExternalUrl).toHaveBeenCalledWith(
      "https://github.com/revisionhiep-create/BookReader/releases/download/v1.5.0/BookReader.exe",
    );

    host.querySelector<HTMLButtonElement>("#btn-update-notes")?.click();
    expect(handlers.onOpenExternalUrl).toHaveBeenCalledWith(
      "https://github.com/revisionhiep-create/BookReader/releases/tag/v1.5.0",
    );

    // Manual check button callback
    host.querySelector<HTMLButtonElement>("#btn-check-updates")?.click();
    expect(handlers.onCheckForUpdates).toHaveBeenCalledTimes(1);

    // Error state
    state.updateStatus = "error";
    state.updateInfo = null;
    state.updateError = "Network offline";
    renderSettingsModal(host, handlers);
    expect(host.querySelector(".error-text")?.textContent).toContain("Network offline");
  });

  it("persists startup auto-check toggle and suppresses dismissed update version notice", async () => {
    state.updateStatus = "available";
    state.updateInfo = makeUpdateResult({ latest_version: "1.5.0" });
    expect(hasActiveUpdateNotice()).toBe(true);

    state.settings.dismissed_update_version = "1.5.0";
    expect(hasActiveUpdateNotice()).toBe(false);

    state.updateInfo = makeUpdateResult({ latest_version: "1.6.0" });
    expect(hasActiveUpdateNotice()).toBe(true);

    renderSettingsModal(host, makeHandlers());
    const toggle = host.querySelector<HTMLInputElement>("#set-auto-updates")!;
    expect(toggle.checked).toBe(true);
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change", { bubbles: true }));

    await vi.waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        "update_settings",
        expect.objectContaining({
          settings: expect.objectContaining({ check_updates_on_startup: false }),
        }),
      );
    });
  });

  it("renders Android-only Audio Interruptions controls under General and persists changes", async () => {
    state.bootstrap = makeBootstrap({ platform: "windows" });
    renderSettingsModal(host, makeHandlers());
    expect(host.querySelector("#settings-audio-interruptions")).toBeNull();

    state.bootstrap = makeBootstrap({ platform: "android" });
    renderSettingsModal(host, makeHandlers());
    expect(host.querySelector("#settings-audio-interruptions")).not.toBeNull();

    const notifSelect = host.querySelector<HTMLSelectElement>("#set-audio-notif")!;
    const transientSelect = host.querySelector<HTMLSelectElement>("#set-audio-transient")!;
    const otherSelect = host.querySelector<HTMLSelectElement>("#set-audio-other-media")!;

    expect(notifSelect.value).toBe("duck");
    expect(transientSelect.value).toBe("pause_resume");
    expect(otherSelect.value).toBe("pause_stay");

    notifSelect.value = "pause_resume";
    notifSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        "update_settings",
        expect.objectContaining({
          settings: expect.objectContaining({
            audio_interruptions: {
              notifications: "pause_resume",
              calls_and_alarms: "pause_resume",
              other_media: "pause_stay",
            },
          }),
        }),
      );
    });

    transientSelect.value = "pause_stay";
    transientSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        "update_settings",
        expect.objectContaining({
          settings: expect.objectContaining({
            audio_interruptions: {
              notifications: "pause_resume",
              calls_and_alarms: "pause_stay",
              other_media: "pause_stay",
            },
          }),
        }),
      );
    });

    otherSelect.value = "keep_playing";
    otherSelect.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        "update_settings",
        expect.objectContaining({
          settings: expect.objectContaining({
            audio_interruptions: {
              notifications: "pause_resume",
              calls_and_alarms: "pause_stay",
              other_media: "keep_playing",
            },
          }),
        }),
      );
    });
  });
});
