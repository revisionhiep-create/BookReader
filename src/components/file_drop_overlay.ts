import { tr } from "../i18n";
import { Icons } from "../icons";
import { invoke, onDragDropEvent, type DragDropPayload } from "../tauri_bridge";
import type { BatchImportResult } from "../types";
import { escapeHtml } from "./sidebar";

export interface FileDropOverlayOptions {
  isEnabled: () => boolean;
  getTargetFolder: () => { id: string; name: string } | null;
  onBusyChange: (msg: string | null) => void;
  onBooksImported: (
    result: BatchImportResult,
    targetFolder: { id: string; name: string } | null,
  ) => Promise<void> | void;
  onToast: (msg: string) => void;
}

export interface FileDropOverlayHandle {
  isVisible: () => boolean;
  hide: () => void;
  cleanup: () => void;
}

function isOsFileDrag(event: DragEvent): boolean {
  const dt = event.dataTransfer;
  if (!dt || !dt.types) return false;
  const types = Array.from(dt.types);
  return types.includes("Files") && !types.includes("application/x-bookreader-books");
}

export async function initFileDropOverlay(
  host: HTMLElement,
  options: FileDropOverlayOptions,
): Promise<FileDropOverlayHandle> {
  host.innerHTML = `
    <div id="file-drop-overlay" class="file-drop-overlay" role="status" aria-live="polite" aria-hidden="true">
      <div class="file-drop-card">
        <div class="file-drop-icon" aria-hidden="true">${Icons.folderPlus(72)}</div>
        <div class="file-drop-title">${escapeHtml(tr("drop_overlay_title"))}</div>
        <div class="file-drop-subtitle">${escapeHtml(tr("drop_overlay_subtitle"))}</div>
      </div>
    </div>
  `;

  const overlayEl = host.querySelector<HTMLElement>("#file-drop-overlay")!;
  const titleEl = overlayEl.querySelector<HTMLElement>(".file-drop-title")!;
  const subtitleEl = overlayEl.querySelector<HTMLElement>(".file-drop-subtitle")!;

  let visible = false;
  let importing = false;
  let cleanedUp = false;

  const syncCopy = (): void => {
    const folder = options.getTargetFolder();
    titleEl.textContent = folder
      ? tr("drop_overlay_title_folder", { folder: folder.name })
      : tr("drop_overlay_title");
    subtitleEl.textContent = tr("drop_overlay_subtitle");
  };

  const show = (): void => {
    if (cleanedUp) return;
    syncCopy();
    if (!visible) {
      visible = true;
      overlayEl.classList.add("visible");
      overlayEl.setAttribute("aria-hidden", "false");
    }
  };

  const hide = (): void => {
    if (!visible) return;
    visible = false;
    overlayEl.classList.remove("visible");
    overlayEl.setAttribute("aria-hidden", "true");
  };

  const handleDragDrop = async (payload: DragDropPayload): Promise<void> => {
    if (cleanedUp) return;
    switch (payload.type) {
      case "enter": {
        if (!options.isEnabled() || !payload.paths || payload.paths.length === 0) {
          return;
        }
        show();
        break;
      }
      case "over": {
        if (!options.isEnabled()) {
          hide();
          return;
        }
        if (visible) {
          syncCopy();
        }
        break;
      }
      case "leave": {
        hide();
        break;
      }
      case "drop": {
        hide();
        if (!options.isEnabled() || !payload.paths || payload.paths.length === 0) {
          return;
        }
        if (importing) {
          options.onToast(tr("drop_toast_busy"));
          return;
        }
        importing = true;
        const targetFolder = options.getTargetFolder();
        options.onBusyChange(tr("drop_importing"));
        try {
          const result = await invoke<BatchImportResult>("import_book_paths", {
            paths: payload.paths,
            folderId: targetFolder?.id ?? null,
          });
          await options.onBooksImported(result, targetFolder);
        } catch (err) {
          options.onToast(tr("toast_import_failed", { error: String(err) }));
        } finally {
          options.onBusyChange(null);
          importing = false;
        }
        break;
      }
    }
  };

  const onWindowBlur = (): void => {
    hide();
  };

  const onDomDragGuard = (e: DragEvent): void => {
    if (isOsFileDrag(e)) {
      e.preventDefault();
    }
  };

  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("dragover", onDomDragGuard);
  window.addEventListener("drop", onDomDragGuard);

  const unlisten = await onDragDropEvent((payload) => {
    void handleDragDrop(payload);
  });

  if (cleanedUp) {
    unlisten();
  }

  return {
    isVisible: () => visible,
    hide,
    cleanup: () => {
      if (cleanedUp) return;
      cleanedUp = true;
      hide();
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("dragover", onDomDragGuard);
      window.removeEventListener("drop", onDomDragGuard);
      unlisten();
      host.innerHTML = "";
    },
  };
}
