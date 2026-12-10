import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initFileDropOverlay, type FileDropOverlayHandle } from "../src/components/file_drop_overlay";
import { setActiveUiLanguage } from "../src/i18n";
import type { DragDropPayload } from "../src/tauri_bridge";
import type { BatchImportResult, BookMeta } from "../src/types";

function makeBook(id: string, title: string): BookMeta {
  return {
    id,
    title,
    format: "epub",
    stored_filename: `${id}.epub`,
    original_filename: `${title}.epub`,
    added_at: 100,
    last_opened_at: 100,
    current_sentence_idx: 0,
    current_page: 1,
    scroll_y: 0,
    total_sentences: 10,
    total_words: 120,
    pdf_header_ignore_pct: 0.06,
    pdf_footer_ignore_pct: 0.06,
    bookmarks: [],
    folder_id: null,
  };
}

describe("file_drop_overlay", () => {
  let host: HTMLElement;
  let emitDragDrop: ((payload: DragDropPayload) => void) | null;
  let handle: FileDropOverlayHandle | null;
  let invokeSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = `<div id="host"></div>`;
    host = document.getElementById("host")!;
    setActiveUiLanguage("en");
    emitDragDrop = null;
    handle = null;
    invokeSpy = vi.fn();

    window.__BOOKREADER_MOCK__ = {
      invoke: invokeSpy as <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>,
      listen: async () => () => {},
      openDialog: async () => null,
      saveDialog: async () => null,
      onDragDropEvent: async (handler) => {
        emitDragDrop = handler;
        return () => {
          emitDragDrop = null;
        };
      },
    };
  });

  afterEach(() => {
    handle?.cleanup();
    delete window.__BOOKREADER_MOCK__;
  });

  it("shows dark/grey folder-plus overlay on enter, keeps on over, and hides on leave", async () => {
    handle = await initFileDropOverlay(host, {
      isEnabled: () => true,
      getTargetFolder: () => null,
      onBusyChange: vi.fn(),
      onBooksImported: vi.fn(),
      onToast: vi.fn(),
    });

    const overlay = host.querySelector<HTMLElement>("#file-drop-overlay")!;
    expect(overlay.classList.contains("visible")).toBe(false);
    expect(overlay.querySelector(".file-drop-icon svg")).not.toBeNull();

    emitDragDrop?.({ type: "enter", paths: ["C:\\Books\\novel.epub"] });
    expect(handle.isVisible()).toBe(true);
    expect(overlay.classList.contains("visible")).toBe(true);
    expect(overlay.getAttribute("aria-hidden")).toBe("false");
    expect(overlay.querySelector(".file-drop-title")?.textContent).toBe(
      "Drop files to add to your library",
    );
    expect(overlay.querySelector(".file-drop-subtitle")?.textContent).toContain("PDF");

    emitDragDrop?.({ type: "over" });
    expect(handle.isVisible()).toBe(true);

    emitDragDrop?.({ type: "leave" });
    expect(handle.isVisible()).toBe(false);
    expect(overlay.classList.contains("visible")).toBe(false);
    expect(overlay.getAttribute("aria-hidden")).toBe("true");
  });

  it("displays active library folder name in drop prompt when inside a folder", async () => {
    handle = await initFileDropOverlay(host, {
      isEnabled: () => true,
      getTargetFolder: () => ({ id: "f1", name: "Sci-Fi" }),
      onBusyChange: vi.fn(),
      onBooksImported: vi.fn(),
      onToast: vi.fn(),
    });

    emitDragDrop?.({ type: "enter", paths: ["/Users/me/dune.epub"] });
    expect(host.querySelector(".file-drop-title")?.textContent).toBe(
      'Drop files to add to "Sci-Fi"',
    );
  });

  it("does not show overlay on enter with empty paths", async () => {
    handle = await initFileDropOverlay(host, {
      isEnabled: () => true,
      getTargetFolder: () => null,
      onBusyChange: vi.fn(),
      onBooksImported: vi.fn(),
      onToast: vi.fn(),
    });

    emitDragDrop?.({ type: "enter", paths: [] });
    expect(handle.isVisible()).toBe(false);
  });

  it("hides overlay safely on window blur and explicit hide()", async () => {
    handle = await initFileDropOverlay(host, {
      isEnabled: () => true,
      getTargetFolder: () => null,
      onBusyChange: vi.fn(),
      onBooksImported: vi.fn(),
      onToast: vi.fn(),
    });

    emitDragDrop?.({ type: "enter", paths: ["a.txt"] });
    expect(handle.isVisible()).toBe(true);

    window.dispatchEvent(new Event("blur"));
    expect(handle.isVisible()).toBe(false);

    emitDragDrop?.({ type: "enter", paths: ["a.txt"] });
    expect(handle.isVisible()).toBe(true);
    handle.hide();
    expect(handle.isVisible()).toBe(false);
  });

  it("hides overlay, invokes import_book_paths with folderId, toggles busy state, and delivers result on drop", async () => {
    const busyStates: Array<string | null> = [];
    const importedCalls: Array<{
      result: BatchImportResult;
      folder: { id: string; name: string } | null;
    }> = [];
    const expectedResult: BatchImportResult = {
      imported: [makeBook("b1", "Dune")],
      skipped_unsupported: 0,
      failed: [],
      truncated: false,
    };
    invokeSpy.mockResolvedValueOnce(expectedResult);

    handle = await initFileDropOverlay(host, {
      isEnabled: () => true,
      getTargetFolder: () => ({ id: "f-sci", name: "Sci-Fi" }),
      onBusyChange: (msg) => busyStates.push(msg),
      onBooksImported: (result, folder) => {
        importedCalls.push({ result, folder });
      },
      onToast: vi.fn(),
    });

    emitDragDrop?.({ type: "enter", paths: ["C:\\Books\\Dune.epub"] });
    expect(handle.isVisible()).toBe(true);

    emitDragDrop?.({ type: "drop", paths: ["C:\\Books\\Dune.epub"] });
    expect(handle.isVisible()).toBe(false);

    await vi.waitFor(() => expect(importedCalls).toHaveLength(1));
    expect(invokeSpy).toHaveBeenCalledWith("import_book_paths", {
      paths: ["C:\\Books\\Dune.epub"],
      folderId: "f-sci",
    });
    expect(busyStates).toEqual(["Importing dropped books...", null]);
    expect(importedCalls[0]).toEqual({
      result: expectedResult,
      folder: { id: "f-sci", name: "Sci-Fi" },
    });
  });

  it("shows busy toast and ignores overlapping drop while an import is already running", async () => {
    let resolveFirst!: (val: BatchImportResult) => void;
    invokeSpy.mockImplementationOnce(
      () =>
        new Promise<BatchImportResult>((resolve) => {
          resolveFirst = resolve;
        }),
    );
    const toastSpy = vi.fn();

    handle = await initFileDropOverlay(host, {
      isEnabled: () => true,
      getTargetFolder: () => null,
      onBusyChange: vi.fn(),
      onBooksImported: vi.fn(),
      onToast: toastSpy,
    });

    emitDragDrop?.({ type: "drop", paths: ["first.epub"] });
    emitDragDrop?.({ type: "drop", paths: ["second.epub"] });

    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(toastSpy).toHaveBeenCalledWith("Already importing books — please wait a moment.");

    resolveFirst({
      imported: [makeBook("b1", "First")],
      skipped_unsupported: 0,
      failed: [],
      truncated: false,
    });
    await Promise.resolve();
    await Promise.resolve();
  });

  it("ignores enter and drop when disabled (e.g. Android or setup locked)", async () => {
    handle = await initFileDropOverlay(host, {
      isEnabled: () => false,
      getTargetFolder: () => null,
      onBusyChange: vi.fn(),
      onBooksImported: vi.fn(),
      onToast: vi.fn(),
    });

    emitDragDrop?.({ type: "enter", paths: ["book.pdf"] });
    expect(handle.isVisible()).toBe(false);

    emitDragDrop?.({ type: "drop", paths: ["book.pdf"] });
    expect(invokeSpy).not.toHaveBeenCalled();
  });

  it("prevents browser navigation only for OS file drags and leaves internal library drags untouched", async () => {
    handle = await initFileDropOverlay(host, {
      isEnabled: () => true,
      getTargetFolder: () => null,
      onBusyChange: vi.fn(),
      onBooksImported: vi.fn(),
      onToast: vi.fn(),
    });

    const osDragOver = new Event("dragover", { cancelable: true });
    Object.defineProperty(osDragOver, "dataTransfer", {
      value: { types: ["Files"] },
    });
    window.dispatchEvent(osDragOver);
    expect(osDragOver.defaultPrevented).toBe(true);

    const osDrop = new Event("drop", { cancelable: true });
    Object.defineProperty(osDrop, "dataTransfer", {
      value: { types: ["Files"] },
    });
    window.dispatchEvent(osDrop);
    expect(osDrop.defaultPrevented).toBe(true);

    const internalDragOver = new Event("dragover", { cancelable: true });
    Object.defineProperty(internalDragOver, "dataTransfer", {
      value: { types: ["application/x-bookreader-books", "Files"] },
    });
    window.dispatchEvent(internalDragOver);
    expect(internalDragOver.defaultPrevented).toBe(false);
  });
});
