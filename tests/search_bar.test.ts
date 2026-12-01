import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderSearchBar } from "../src/components/search_bar";
import { state } from "../src/state";
import type { BookMeta, SentenceItem } from "../src/types";

const SAMPLE_BOOK: BookMeta = {
  id: "book-1",
  title: "Sample",
  format: "txt",
  stored_filename: "sample.txt",
  original_filename: "sample.txt",
  added_at: 1,
  last_opened_at: 1,
  current_sentence_idx: 0,
  current_page: 1,
  scroll_y: 0,
  total_sentences: 3,
  total_words: 12,
  pdf_header_ignore_pct: 0.06,
  pdf_footer_ignore_pct: 0.06,
  bookmarks: [],
};

const SAMPLE_SENTENCES: SentenceItem[] = [
  { id: 0, text: "First alpha sentence.", page: 1, paragraph_idx: 0, is_paragraph_end: false, is_section_break: false, chapter_idx: 0 },
  { id: 1, text: "Second beta sentence.", page: 1, paragraph_idx: 0, is_paragraph_end: false, is_section_break: false, chapter_idx: 0 },
  { id: 2, text: "Third alpha sentence.", page: 1, paragraph_idx: 0, is_paragraph_end: true, is_section_break: false, chapter_idx: 0 },
];

describe("search_bar component", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    document.body.innerHTML = "";
    container = document.createElement("div");
    document.body.appendChild(container);
    state.searchOpen = false;
    state.activeBook = null;
    state.sentences = [];
    state.searchQuery = "";
    state.searchHits = [];
    state.searchCursor = 0;
  });

  it("hides and clears container when search is closed or no book is active", () => {
    container.innerHTML = "<span>stale</span>";
    renderSearchBar(container, {
      onJumpToSentence: vi.fn(),
      onClose: vi.fn(),
    });
    expect(container.style.display).toBe("none");
    expect(container.innerHTML).toBe("");
  });

  it("computes hits, updates count, cycles matches with wrapping, and handles Escape/no-match", () => {
    const onJumpToSentence = vi.fn();
    const onClose = vi.fn();
    state.searchOpen = true;
    state.activeBook = SAMPLE_BOOK;
    state.sentences = SAMPLE_SENTENCES;

    renderSearchBar(container, { onJumpToSentence, onClose });
    const input = container.querySelector<HTMLInputElement>("#doc-search-input")!;
    const count = container.querySelector<HTMLElement>(".search-count")!;
    const nextBtn = container.querySelector<HTMLButtonElement>("#btn-search-next")!;
    const prevBtn = container.querySelector<HTMLButtonElement>("#btn-search-prev")!;

    expect(count.textContent).toBe("0 / 0");
    expect(nextBtn.disabled).toBe(true);

    input.value = "ALPHA";
    input.dispatchEvent(new Event("input", { bubbles: true }));

    expect(state.searchHits).toEqual([0, 2]);
    expect(count.textContent).toBe("1 / 2");
    expect(nextBtn.disabled).toBe(false);
    expect(onJumpToSentence).toHaveBeenLastCalledWith(0);

    nextBtn.click();
    expect(count.textContent).toBe("2 / 2");
    expect(onJumpToSentence).toHaveBeenLastCalledWith(2);

    // Wraps around from last match back to first
    nextBtn.click();
    expect(count.textContent).toBe("1 / 2");
    expect(onJumpToSentence).toHaveBeenLastCalledWith(0);

    // Wraps backward with prev
    prevBtn.click();
    expect(count.textContent).toBe("2 / 2");
    expect(onJumpToSentence).toHaveBeenLastCalledWith(2);

    // Enter / Shift+Enter keyboard navigation
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onJumpToSentence).toHaveBeenLastCalledWith(0);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
    expect(onJumpToSentence).toHaveBeenLastCalledWith(2);

    // Zero-match clears highlight via -1
    input.value = "nonexistent";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(count.textContent).toBe("0 / 0");
    expect(nextBtn.disabled).toBe(true);
    expect(onJumpToSentence).toHaveBeenLastCalledWith(-1);

    // Escape closes search bar
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
