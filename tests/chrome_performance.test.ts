import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderSidebar, resetSidebarCache } from "../src/components/sidebar";
import { initToolbar, syncToolbar } from "../src/components/toolbar";
import { state } from "../src/state";

function makeHandlers() {
  return {
    onOpenModal: vi.fn(),
    onTogglePlay: vi.fn(),
    onStep: vi.fn(),
    onSeekSentence: vi.fn(),
    onZoomStep: vi.fn(),
    onZoomReset: vi.fn(),
    onTogglePdfInvert: vi.fn(),
    onTogglePdfReflow: vi.fn(),
    onCcSizeStep: vi.fn(),
    onCcSizeReset: vi.fn(),
    onToggleSearch: vi.fn(),
    onToggleMarginsEdit: vi.fn(),
    onAddBookmark: vi.fn(),
  };
}

describe("chrome rendering caches", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    resetSidebarCache();
    state.bootstrap = null;
    state.activeBook = null;
    state.library = [];
    state.pronunciations = [];
    state.ignoreRules = [];
    state.voices = [];
    state.sentences = [];
    state.exportProgress = null;
    state.tts = {
      status: "idle",
      book_id: null,
      sentence_idx: 0,
      word_idx: 0,
      playback_ms: 0,
      sentence_duration_ms: 0,
      total_sentences: 0,
      elapsed_est_sec: 0,
      remaining_est_sec: 0,
      error: null,
    };
    state.settings = {
      ...state.settings,
      theme: "dark",
      sidebar_collapsed: false,
      ui_language: "en",
    };
  });

  it("reuses existing sidebar DOM nodes across unchanged renders and rebuilds when metadata changes", () => {
    const sidebar = document.createElement("aside");
    const handlers = { onOpenModal: vi.fn(), onCloseDrawer: vi.fn() };

    renderSidebar(sidebar, handlers);
    const firstNav = sidebar.querySelector(".sidebar-nav");
    const firstPill = sidebar.querySelector(".now-reading-pill");
    expect(firstNav).not.toBeNull();

    // Repeated call with identical state must preserve exact DOM element identity
    renderSidebar(sidebar, handlers);
    expect(sidebar.querySelector(".sidebar-nav")).toBe(firstNav);
    expect(sidebar.querySelector(".now-reading-pill")).toBe(firstPill);

    // Changing playback status must refresh the sidebar DOM
    state.tts = { ...state.tts, status: "playing" };
    renderSidebar(sidebar, handlers);
    expect(sidebar.querySelector(".sidebar-nav")).not.toBe(firstNav);
    expect(sidebar.querySelector(".eq-bars.active")).not.toBeNull();
  });

  it("preserves play and theme button SVG nodes in syncToolbar when play status and theme are unchanged", () => {
    const host = document.createElement("header");
    initToolbar(host, makeHandlers());

    const playBtn = host.querySelector("#btn-play-pause")!;
    const themeBtn = host.querySelector("#btn-theme-toggle")!;
    const initialPlaySvg = playBtn.firstElementChild;
    const initialThemeSvg = themeBtn.firstElementChild;
    expect(initialPlaySvg).not.toBeNull();
    expect(initialThemeSvg).not.toBeNull();

    // Unchanged play state and theme: SVG DOM nodes are NOT re-parsed
    state.tts = { ...state.tts, sentence_idx: 2, elapsed_est_sec: 12 };
    syncToolbar();
    expect(playBtn.firstElementChild).toBe(initialPlaySvg);
    expect(themeBtn.firstElementChild).toBe(initialThemeSvg);

    // Toggling playback or theme replaces only the changed icon SVG
    state.tts = { ...state.tts, status: "playing" };
    syncToolbar();
    expect(playBtn.firstElementChild).not.toBe(initialPlaySvg);
    expect(themeBtn.firstElementChild).toBe(initialThemeSvg);

    state.settings = { ...state.settings, theme: "light" };
    syncToolbar();
    expect(themeBtn.firstElementChild).not.toBe(initialThemeSvg);
  });
});
