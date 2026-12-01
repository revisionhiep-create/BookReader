import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanupLibraryModal,
  clearLibrarySelection,
  filterLibraryBooks,
  hasLibrarySelection,
  renderLibraryModal,
  resetLibrarySearch,
  sortLibraryByRecent,
} from "../src/components/library_modal";
import { state } from "../src/state";
import type { BookMeta } from "../src/types";

function makeBook(overrides: Partial<BookMeta> & { id: string; title: string }): BookMeta {
  return {
    format: "epub",
    stored_filename: `${overrides.id}.epub`,
    original_filename: `${overrides.id}.epub`,
    added_at: 100,
    last_opened_at: 0,
    current_sentence_idx: 0,
    current_page: 1,
    scroll_y: 0,
    total_sentences: 10,
    total_words: 100,
    pdf_header_ignore_pct: 0.06,
    pdf_footer_ignore_pct: 0.06,
    bookmarks: [],
    ...overrides,
  };
}

describe("library_modal helpers", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    state.bootstrap = null;
    state.activeModal = null;
    state.library = [];
    resetLibrarySearch();
  });

  afterEach(() => {
    cleanupLibraryModal();
  });

  it("sorts by last_opened_at descending, falls back to added_at when unopened, and does not mutate input", () => {
    const unopenedOld = makeBook({ id: "u1", title: "Old Unopened", added_at: 10, last_opened_at: 0 });
    const unopenedNew = makeBook({ id: "u2", title: "New Unopened", added_at: 50, last_opened_at: 0 });
    const openedOld = makeBook({ id: "o1", title: "Opened Earlier", added_at: 5, last_opened_at: 200 });
    const openedNew = makeBook({ id: "o2", title: "Opened Latest", added_at: 1, last_opened_at: 500 });

    const input = [unopenedOld, openedOld, unopenedNew, openedNew];
    const sorted = sortLibraryByRecent(input);

    expect(sorted.map((b) => b.id)).toEqual(["o2", "o1", "u2", "u1"]);
    expect(input.map((b) => b.id)).toEqual(["u1", "o1", "u2", "o2"]);
  });

  it("filters books using case-insensitive multi-token matching across title, filename, and format", () => {
    const books = [
      makeBook({
        id: "1",
        title: "Deep Work",
        original_filename: "cal-newport-deep-work.pdf",
        format: "pdf",
      }),
      makeBook({
        id: "2",
        title: "Dune",
        original_filename: "frank-herbert-dune.epub",
        format: "epub",
      }),
    ];

    expect(filterLibraryBooks(books, "   ")).toEqual(books);
    expect(filterLibraryBooks(books, "deep pdf").map((b) => b.id)).toEqual(["1"]);
    expect(filterLibraryBooks(books, "herbert epub").map((b) => b.id)).toEqual(["2"]);
    expect(filterLibraryBooks(books, "deep epub")).toEqual([]);
  });

  it("tracks and resets desktop multi-selection state", () => {
    const b1 = makeBook({ id: "b1", title: "Alpha" });
    const b2 = makeBook({ id: "b2", title: "Beta" });
    state.library = [b1, b2];
    state.activeModal = "library";

    const host = document.createElement("div");
    document.body.appendChild(host);
    renderLibraryModal(host, {
      onOpenBook: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
      onLibraryChanged: vi.fn(),
    });

    expect(hasLibrarySelection()).toBe(false);

    const checkbox = host.querySelector<HTMLInputElement>(".library-book-checkbox[data-select-book='b1']");
    expect(checkbox).not.toBeNull();
    checkbox!.checked = true;
    checkbox!.dispatchEvent(new Event("change", { bubbles: true }));

    expect(hasLibrarySelection()).toBe(true);

    clearLibrarySelection();
    expect(hasLibrarySelection()).toBe(false);

    const checkboxAfterClear = host.querySelector<HTMLInputElement>(".library-book-checkbox[data-select-book='b1']");
    expect(checkboxAfterClear).not.toBeNull();
    checkboxAfterClear!.checked = true;
    checkboxAfterClear!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(hasLibrarySelection()).toBe(true);

    resetLibrarySearch();
    expect(hasLibrarySelection()).toBe(false);
  });
});
