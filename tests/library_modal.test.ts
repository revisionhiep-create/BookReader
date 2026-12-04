import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanupLibraryModal,
  clearLibrarySelection,
  closeLibrarySubdialog,
  filterLibraryBooks,
  filterLibraryFolders,
  getBookCoverUrl,
  hasLibrarySelection,
  hasLibrarySubdialog,
  renderLibraryModal,
  resetCoverBackfillCache,
  resetLibrarySearch,
  sortFoldersAlpha,
  sortLibraryBooks,
  sortLibraryByRecent,
} from "../src/components/library_modal";
import { state } from "../src/state";
import type { BookMeta, LibraryFolder } from "../src/types";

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
    folder_id: null,
    ...overrides,
  };
}

function makeFolder(overrides: Partial<LibraryFolder> & { id: string; name: string }): LibraryFolder {
  return {
    created_at: 100,
    ...overrides,
  };
}

describe("library_modal helpers and UI", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    delete window.__BOOKREADER_MOCK__;
    window.history.replaceState({}, "", "/");
    state.bootstrap = null;
    state.activeModal = null;
    state.activeBook = null;
    state.library = [];
    state.folders = [];
    state.settings = {
      ...state.settings,
      library_view_mode: "gallery",
      library_sort_by: "recent",
    };
    resetLibrarySearch();
    resetCoverBackfillCache();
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

  it("supports title A-Z and date_added sorting and alphabetical folder sorting", () => {
    const b1 = makeBook({ id: "1", title: "Zeta", added_at: 300, last_opened_at: 100 });
    const b2 = makeBook({ id: "2", title: "alpha", added_at: 100, last_opened_at: 500 });
    const b3 = makeBook({ id: "3", title: "Beta", added_at: 200, last_opened_at: 300 });

    expect(sortLibraryBooks([b1, b2, b3], "recent").map((b) => b.id)).toEqual(["2", "3", "1"]);
    expect(sortLibraryBooks([b1, b2, b3], "title").map((b) => b.id)).toEqual(["2", "3", "1"]);
    expect(sortLibraryBooks([b1, b2, b3], "date_added").map((b) => b.id)).toEqual(["1", "3", "2"]);

    const f1 = makeFolder({ id: "f1", name: "Work" });
    const f2 = makeFolder({ id: "f2", name: "anime" });
    expect(sortFoldersAlpha([f1, f2]).map((f) => f.id)).toEqual(["f2", "f1"]);
  });

  it("filters books and folders using case-insensitive multi-token matching", () => {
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
    const folders = [
      makeFolder({ id: "f1", name: "Sci-Fi Classics" }),
      makeFolder({ id: "f2", name: "Research Papers" }),
    ];

    expect(filterLibraryBooks(books, "   ")).toEqual(books);
    expect(filterLibraryBooks(books, "deep pdf").map((b) => b.id)).toEqual(["1"]);
    expect(filterLibraryBooks(books, "herbert epub").map((b) => b.id)).toEqual(["2"]);
    expect(filterLibraryBooks(books, "deep epub")).toEqual([]);

    expect(filterLibraryFolders(folders, "sci classic").map((f) => f.id)).toEqual(["f1"]);
    expect(filterLibraryFolders(folders, "paper").map((f) => f.id)).toEqual(["f2"]);
  });

  it("builds cover URLs when cover_filename is present", () => {
    const withCover = makeBook({ id: "b1", title: "Covered", cover_filename: "b1.jpg" });
    const withoutCover = makeBook({ id: "b2", title: "Plain", cover_filename: null });

    expect(getBookCoverUrl(withCover, "http://bookmedia.localhost")).toBe(
      "http://bookmedia.localhost/cover/b1/b1.jpg",
    );
    expect(getBookCoverUrl(withCover, "bookmedia://localhost/")).toBe(
      "bookmedia://localhost/cover/b1/b1.jpg",
    );
    expect(getBookCoverUrl(withoutCover)).toBeNull();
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

  it("defaults to Gallery mode with cover previews and toggles to List mode while persisting settings", async () => {
    const invokeMock = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "update_settings") {
        return args?.settings;
      }
      return undefined;
    });
    window.__BOOKREADER_MOCK__ = {
      invoke: invokeMock as NonNullable<typeof window.__BOOKREADER_MOCK__>["invoke"],
      listen: vi.fn().mockResolvedValue(() => {}),
      openDialog: vi.fn().mockResolvedValue(null),
      saveDialog: vi.fn().mockResolvedValue(null),
    };

    const folder = makeFolder({ id: "f1", name: "Sci-Fi" });
    const b1 = makeBook({ id: "b1", title: "Dune", cover_filename: "b1.jpg", folder_id: "f1" });
    const b2 = makeBook({ id: "b2", title: "Notes", format: "txt", folder_id: null });
    state.folders = [folder];
    state.library = [b1, b2];
    state.activeModal = "library";

    const host = document.createElement("div");
    document.body.appendChild(host);
    renderLibraryModal(host, {
      onOpenBook: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
      onLibraryChanged: vi.fn(),
    });

    // Gallery renders folder card with stacked cover and unfiled book card with typographic fallback
    expect(host.querySelectorAll(".folder-card")).toHaveLength(1);
    expect(host.querySelector(".folder-card-badge")?.textContent).toBe("1");
    expect(host.querySelector(".folder-card .book-cover-img")?.getAttribute("src")).toContain(
      "/cover/b1/b1.jpg",
    );
    expect(host.querySelectorAll(".book-card")).toHaveLength(1);
    expect(host.querySelector(".book-card[data-book-id='b2'] .book-cover-fallback-title")?.textContent).toBe("Notes");

    // Toggle to List mode
    host.querySelector<HTMLButtonElement>("#btn-view-list")!.click();
    expect(state.settings.library_view_mode).toBe("list");
    expect(host.querySelectorAll(".folder-row")).toHaveLength(1);
    expect(host.querySelectorAll(".book-row")).toHaveLength(1);
    expect(host.querySelector(".book-row .book-row-thumb")).not.toBeNull();
    await vi.waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        "update_settings",
        expect.objectContaining({
          settings: expect.objectContaining({ library_view_mode: "list" }),
        }),
      ),
    );
  });

  it("navigates Folders -> folder drill-down -> All Books tab and searches globally", () => {
    const f1 = makeFolder({ id: "f1", name: "Fantasy" });
    const f2 = makeFolder({ id: "f2", name: "Work" });
    const b1 = makeBook({ id: "b1", title: "Mistborn", folder_id: "f1" });
    const b2 = makeBook({ id: "b2", title: "Q4 Report", folder_id: "f2" });
    const b3 = makeBook({ id: "b3", title: "Loose Note", folder_id: null });

    state.folders = [f1, f2];
    state.library = [b1, b2, b3];
    state.activeModal = "library";

    const host = document.createElement("div");
    document.body.appendChild(host);
    renderLibraryModal(host, {
      onOpenBook: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
      onLibraryChanged: vi.fn(),
    });

    // Root Folders tab shows 2 folders + 1 unfiled book
    expect(host.querySelectorAll(".folder-card")).toHaveLength(2);
    expect(host.querySelectorAll(".book-card")).toHaveLength(1);
    expect(host.querySelector(".book-card")!.getAttribute("data-book-id")).toBe("b3");

    // Drill into Fantasy folder
    host.querySelector<HTMLElement>(".folder-card[data-folder-id='f1']")!.click();
    expect(host.querySelector("#btn-library-crumb-root")).not.toBeNull();
    expect(host.querySelectorAll(".folder-card")).toHaveLength(0);
    expect(host.querySelectorAll(".book-card")).toHaveLength(1);
    expect(host.querySelector(".book-card")!.getAttribute("data-book-id")).toBe("b1");

    // Global search inside folder finds matching book from Work folder AND Work folder itself
    const searchInput = host.querySelector<HTMLInputElement>("#library-search-input")!;
    searchInput.value = "work";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(host.querySelectorAll(".folder-card")).toHaveLength(1);
    expect(host.querySelector(".folder-card")!.getAttribute("data-folder-id")).toBe("f2");

    searchInput.value = "report";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(host.querySelectorAll(".book-card")).toHaveLength(1);
    expect(host.querySelector(".book-card")!.getAttribute("data-book-id")).toBe("b2");
    expect(host.querySelector(".book-card .book-card-sub.is-folder")?.textContent).toContain("Work");

    // Clear search and switch to All Books tab
    host.querySelector<HTMLButtonElement>("#btn-library-search-clear")!.click();
    host.querySelector<HTMLButtonElement>("[data-library-tab='all']")!.click();
    expect(host.querySelectorAll(".book-card")).toHaveLength(3);
  });

  it("supports creating, renaming, deleting non-empty folders (keep vs delete books), and moving books", async () => {
    const f1 = makeFolder({ id: "f1", name: "Old Name" });
    const b1 = makeBook({ id: "b1", title: "Book One", folder_id: "f1" });
    const b2 = makeBook({ id: "b2", title: "Book Two", folder_id: null });
    state.folders = [f1];
    state.library = [b1, b2];
    state.activeModal = "library";

    const invokeMock = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "create_folder") {
        return makeFolder({ id: "f-new", name: String(args?.name ?? "").trim() });
      }
      if (cmd === "rename_folder") {
        return state.folders.map((f) =>
          f.id === args?.folderId ? { ...f, name: String(args?.name ?? "") } : f,
        );
      }
      if (cmd === "move_books_to_folder") {
        const ids = new Set((args?.bookIds as string[]) ?? []);
        const dest = (args?.folderId as string | null) ?? null;
        return state.library.map((b) => (ids.has(b.id) ? { ...b, folder_id: dest } : b));
      }
      if (cmd === "delete_folder") {
        const fid = String(args?.folderId ?? "");
        const delBooks = Boolean(args?.deleteBooks);
        return {
          folders: state.folders.filter((f) => f.id !== fid),
          library: delBooks
            ? state.library.filter((b) => b.folder_id !== fid)
            : state.library.map((b) => (b.folder_id === fid ? { ...b, folder_id: null } : b)),
        };
      }
      return undefined;
    });

    window.__BOOKREADER_MOCK__ = {
      invoke: invokeMock as NonNullable<typeof window.__BOOKREADER_MOCK__>["invoke"],
      listen: vi.fn().mockResolvedValue(() => {}),
      openDialog: vi.fn().mockResolvedValue(null),
      saveDialog: vi.fn().mockResolvedValue(null),
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    renderLibraryModal(host, {
      onOpenBook: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
      onLibraryChanged: vi.fn(),
      onToast: vi.fn(),
    });

    // Create folder inline (even starting from All Books switches back to Folders root so new folder is visible)
    host.querySelector<HTMLButtonElement>("[data-library-tab='all']")!.click();
    host.querySelector<HTMLButtonElement>("#btn-new-folder")!.click();
    expect(hasLibrarySubdialog()).toBe(true);
    const nameInput = host.querySelector<HTMLInputElement>("#library-folder-name-input")!;
    nameInput.value = "Sci-Fi";
    host.querySelector<HTMLFormElement>("#library-folder-form")!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(state.folders).toHaveLength(2));
    expect(host.querySelector(".folder-card[data-folder-id='f-new']")).not.toBeNull();

    // Select unfiled book b2 and batch move into f-new
    const chk = host.querySelector<HTMLInputElement>(".library-book-checkbox[data-select-book='b2']")!;
    chk.checked = true;
    chk.dispatchEvent(new Event("change", { bubbles: true }));
    host.querySelector<HTMLButtonElement>("#btn-library-move-sel")!.click();
    expect(hasLibrarySubdialog()).toBe(true);
    host.querySelector<HTMLButtonElement>("[data-move-dest='f-new']")!.click();
    await vi.waitFor(() =>
      expect(state.library.find((b) => b.id === "b2")?.folder_id).toBe("f-new"),
    );

    // Deleting non-empty folder f1 prompts for Keep Books vs Delete Books
    host.querySelector<HTMLButtonElement>("[data-folder-menu='f1']")!.click();
    host.querySelector<HTMLButtonElement>("[data-overlay-delete-folder='f1']")!.click();
    expect(host.querySelector("#btn-folder-del-keep")).not.toBeNull();
    expect(host.querySelector("#btn-folder-del-books")).not.toBeNull();

    // Choose Keep Books -> f1 deleted, b1 moves to root (folder_id = null)
    host.querySelector<HTMLButtonElement>("#btn-folder-del-keep")!.click();
    await vi.waitFor(() => expect(state.folders.some((f) => f.id === "f1")).toBe(false));
    expect(state.library.find((b) => b.id === "b1")?.folder_id).toBeNull();

    // Delete f-new WITH books -> removes b2
    host.querySelector<HTMLButtonElement>("[data-folder-menu='f-new']")!.click();
    host.querySelector<HTMLButtonElement>("[data-overlay-delete-folder='f-new']")!.click();
    host.querySelector<HTMLButtonElement>("#btn-folder-del-books")!.click();
    await vi.waitFor(() => expect(state.library.some((b) => b.id === "b2")).toBe(false));

    closeLibrarySubdialog();
    expect(hasLibrarySubdialog()).toBe(false);
  });

  it("renders compact Android header, hides checkboxes, and places Clear All at bottom", () => {
    window.history.replaceState({}, "", "/?preview=android");
    state.library = [makeBook({ id: "b1", title: "Mobile Book" })];
    state.activeModal = "library";

    const host = document.createElement("div");
    document.body.appendChild(host);
    renderLibraryModal(host, {
      onOpenBook: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
      onLibraryChanged: vi.fn(),
    });

    expect(host.querySelectorAll(".library-book-checkbox")).toHaveLength(0);
    expect(host.querySelector("#btn-import-book")?.textContent?.trim()).toBe("Import");
    expect(host.querySelector("#library-list-host #btn-library-clear-all")).not.toBeNull();
    expect(host.querySelector("#library-action-host #btn-library-clear-all")).toBeNull();
  });

  it("backfills missing EPUB covers in-place without losing scroll position or re-requesting checked books", async () => {
    const legacyWithCover = makeBook({
      id: "legacy-1",
      title: "Older Book With Cover",
      format: "epub",
      cover_filename: null,
    });
    const legacyNoCover = makeBook({
      id: "legacy-2",
      title: "Older Book Without Cover",
      format: "epub",
      cover_filename: null,
    });
    state.library = [legacyWithCover, legacyNoCover];
    state.activeModal = "library";

    const invokeMock = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "update_settings") {
        return args?.settings;
      }
      if (cmd === "ensure_epub_covers") {
        const ids = (args?.bookIds as string[]) ?? [];
        if (ids.includes("legacy-1")) {
          return [{ ...legacyWithCover, cover_filename: "legacy-1.jpg" }];
        }
        return [];
      }
      return undefined;
    });

    window.__BOOKREADER_MOCK__ = {
      invoke: invokeMock as NonNullable<typeof window.__BOOKREADER_MOCK__>["invoke"],
      listen: vi.fn().mockResolvedValue(() => {}),
      openDialog: vi.fn().mockResolvedValue(null),
      saveDialog: vi.fn().mockResolvedValue(null),
    };

    const host = document.createElement("div");
    document.body.appendChild(host);
    renderLibraryModal(host, {
      onOpenBook: vi.fn().mockResolvedValue(undefined),
      onClose: vi.fn(),
      onLibraryChanged: vi.fn(),
    });

    const listHost = host.querySelector<HTMLElement>("#library-list-host")!;
    listHost.scrollTop = 240;

    await vi.waitFor(() =>
      expect(
        host.querySelector(".book-card[data-book-id='legacy-1'] img.book-cover-img"),
      ).not.toBeNull(),
    );

    expect(
      host
        .querySelector(".book-card[data-book-id='legacy-1'] img.book-cover-img")!
        .getAttribute("src"),
    ).toBe("http://bookmedia.localhost/cover/legacy-1/legacy-1.jpg");
    expect(
      host.querySelector(".book-card[data-book-id='legacy-2'] img.book-cover-img"),
    ).toBeNull();
    expect(listHost.scrollTop).toBe(240);
    expect(state.library.find((b) => b.id === "legacy-1")?.cover_filename).toBe("legacy-1.jpg");

    const callsAfterFirstPass = invokeMock.mock.calls.filter(
      ([cmd]) => cmd === "ensure_epub_covers",
    ).length;
    expect(callsAfterFirstPass).toBe(1);

    // Re-rendering (e.g. toggling to List mode) should not re-probe legacy-2
    host.querySelector<HTMLButtonElement>("#btn-view-list")!.click();
    await new Promise((r) => setTimeout(r, 20));
    const callsAfterSwitch = invokeMock.mock.calls.filter(
      ([cmd]) => cmd === "ensure_epub_covers",
    ).length;
    expect(callsAfterSwitch).toBe(1);
    expect(
      host.querySelector(".book-row[data-book-id='legacy-1'] img.book-cover-img"),
    ).not.toBeNull();
  });
});
