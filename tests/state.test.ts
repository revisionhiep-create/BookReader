import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isAndroidPlatform,
  isVoiceCloningEnabled,
  notify,
  state,
  subscribe,
} from "../src/state";
import type { AppBootstrap } from "../src/types";

function makeBootstrap(overrides: Partial<AppBootstrap> = {}): AppBootstrap {
  return {
    model_ready: true,
    engine_loaded: true,
    language_models: [],
    qwen_model_variant: "1.7b",
    qwen_model_ready: false,
    qwen_device_label: "CPU",
    appdata_dir: "/tmp/app",
    data_dir: "/tmp/data",
    media_base_url: "http://bookmedia.localhost",
    platform: "windows",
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

describe("client state helpers", () => {
  beforeEach(() => {
    state.bootstrap = null;
    window.history.replaceState({}, "", "/");
  });

  it("detects Android platform from bootstrap or preview query string", () => {
    expect(isAndroidPlatform()).toBe(false);

    state.bootstrap = makeBootstrap({ platform: "android" });
    expect(isAndroidPlatform()).toBe(true);

    state.bootstrap = makeBootstrap({ platform: "windows" });
    window.history.replaceState({}, "", "/?preview=android");
    expect(isAndroidPlatform()).toBe(true);
  });

  it("controls voice cloning availability by platform and explicit bootstrap flag", () => {
    state.bootstrap = makeBootstrap({ platform: "windows" });
    expect(isVoiceCloningEnabled()).toBe(true);

    state.bootstrap = makeBootstrap({ platform: "android" });
    expect(isVoiceCloningEnabled()).toBe(false);

    state.bootstrap = makeBootstrap({ platform: "android", voice_cloning_enabled: true });
    expect(isVoiceCloningEnabled()).toBe(true);
  });

  it("notifies subscribers and stops calling them after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribe(listener);

    notify();
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    notify();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
