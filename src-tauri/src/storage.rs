//! Immediate, atomic JSON persistence in `%APPDATA%\Bookreader\`.

use crate::models::{
    BookMeta, Bookmark, ClonedVoiceMeta, IgnoreRule, LibraryFolder, PronunciationRule, Settings,
    WindowState,
};
use crate::paths::AppPaths;
use serde::{Serialize, de::DeserializeOwned};
use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::Path;
use std::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone)]
pub struct DeleteFolderOutcome {
    pub folders: Vec<LibraryFolder>,
    pub library: Vec<BookMeta>,
    pub removed_book_files: Vec<String>,
    pub removed_cover_files: Vec<String>,
}

#[derive(Debug)]
struct StoreData {
    settings: Settings,
    pronunciations: Vec<PronunciationRule>,
    ignore_rules: Vec<IgnoreRule>,
    library: Vec<BookMeta>,
    folders: Vec<LibraryFolder>,
    cloned_voices: Vec<ClonedVoiceMeta>,
    window_state: Option<WindowState>,
}

/// Thread-safe persistence layer backed by atomic JSON files in AppData.
pub struct Storage {
    paths: AppPaths,
    data: RwLock<StoreData>,
}

impl Storage {
    /// Loads existing settings/rules/library from disk or initializes clean defaults.
    pub fn load(paths: AppPaths) -> Result<Self, String> {
        let mut settings: Settings = load_or_init(&paths.settings_file(), Settings::default)?;
        settings.sanitize();

        let pronunciations: Vec<PronunciationRule> =
            load_or_init(&paths.pronunciations_file(), Vec::new)?;
        let ignore_rules: Vec<IgnoreRule> = load_or_init(&paths.ignore_rules_file(), Vec::new)?;
        let mut library: Vec<BookMeta> = load_or_init(&paths.library_file(), Vec::new)?;
        sort_library_mru(&mut library);
        let mut folders: Vec<LibraryFolder> = load_or_init(&paths.folders_file(), Vec::new)?;
        sort_folders_alpha(&mut folders);

        let valid_folder_ids: HashSet<&str> = folders.iter().map(|f| f.id.as_str()).collect();
        let mut library_dirty = false;
        for book in &mut library {
            if let Some(ref fid) = book.folder_id
                && !valid_folder_ids.contains(fid.as_str())
            {
                book.folder_id = None;
                library_dirty = true;
            }
        }
        if library_dirty {
            write_atomic(&paths.library_file(), &library)?;
        }

        let cloned_voices: Vec<ClonedVoiceMeta> =
            load_or_init(&paths.cloned_voices_file(), Vec::new)?;
        let window_state: Option<WindowState> = load_optional(&paths.window_state_file())?;

        Ok(Self {
            paths,
            data: RwLock::new(StoreData {
                settings,
                pronunciations,
                ignore_rules,
                library,
                folders,
                cloned_voices,
                window_state,
            }),
        })
    }

    fn read_data(&self) -> RwLockReadGuard<'_, StoreData> {
        self.data.read().unwrap_or_else(|e| e.into_inner())
    }

    fn write_data(&self) -> RwLockWriteGuard<'_, StoreData> {
        self.data.write().unwrap_or_else(|e| e.into_inner())
    }

    pub fn paths(&self) -> &AppPaths {
        &self.paths
    }

    pub fn settings(&self) -> Settings {
        self.read_data().settings.clone()
    }

    pub fn save_settings(&self, mut next: Settings) -> Result<Settings, String> {
        next.sanitize();
        let mut guard = self.write_data();
        write_atomic(&self.paths.settings_file(), &next)?;
        guard.settings = next.clone();
        Ok(next)
    }

    pub fn window_state(&self) -> Option<WindowState> {
        self.read_data().window_state.clone()
    }

    pub fn save_window_state(&self, next: WindowState) -> Result<(), String> {
        let mut guard = self.write_data();
        if guard.window_state.as_ref() == Some(&next) {
            return Ok(());
        }
        write_atomic(&self.paths.window_state_file(), &next)?;
        guard.window_state = Some(next);
        Ok(())
    }

    pub fn pronunciations(&self) -> Vec<PronunciationRule> {
        self.read_data().pronunciations.clone()
    }

    pub fn save_pronunciations(&self, rules: Vec<PronunciationRule>) -> Result<Vec<PronunciationRule>, String> {
        let mut guard = self.write_data();
        write_atomic(&self.paths.pronunciations_file(), &rules)?;
        guard.pronunciations = rules.clone();
        Ok(rules)
    }

    pub fn ignore_rules(&self) -> Vec<IgnoreRule> {
        self.read_data().ignore_rules.clone()
    }

    pub fn save_ignore_rules(&self, rules: Vec<IgnoreRule>) -> Result<Vec<IgnoreRule>, String> {
        let mut guard = self.write_data();
        write_atomic(&self.paths.ignore_rules_file(), &rules)?;
        guard.ignore_rules = rules.clone();
        Ok(rules)
    }

    pub fn cloned_voices(&self) -> Vec<ClonedVoiceMeta> {
        self.read_data().cloned_voices.clone()
    }

    pub fn get_cloned_voice(&self, voice_id: &str) -> Option<ClonedVoiceMeta> {
        self.read_data()
            .cloned_voices
            .iter()
            .find(|v| v.voice_id == voice_id)
            .cloned()
    }

    pub fn add_cloned_voice(&self, voice: ClonedVoiceMeta) -> Result<Vec<ClonedVoiceMeta>, String> {
        let mut guard = self.write_data();
        let mut next = guard.cloned_voices.clone();
        next.retain(|v| v.voice_id != voice.voice_id);
        next.insert(0, voice);
        write_atomic(&self.paths.cloned_voices_file(), &next)?;
        guard.cloned_voices = next.clone();
        Ok(next)
    }

    pub fn delete_cloned_voice(&self, voice_id: &str) -> Result<Vec<ClonedVoiceMeta>, String> {
        let mut guard = self.write_data();
        let mut next = guard.cloned_voices.clone();
        next.retain(|v| v.voice_id != voice_id);
        write_atomic(&self.paths.cloned_voices_file(), &next)?;
        guard.cloned_voices = next.clone();
        Ok(next)
    }

    pub fn library(&self) -> Vec<BookMeta> {
        self.read_data().library.clone()
    }

    pub fn get_book(&self, book_id: &str) -> Option<BookMeta> {
        self.read_data()
            .library
            .iter()
            .find(|b| b.id == book_id)
            .cloned()
    }

    pub fn upsert_book(&self, book: BookMeta) -> Result<BookMeta, String> {
        let mut guard = self.write_data();
        let mut next = guard.library.clone();
        next.retain(|b| b.id != book.id);
        next.insert(0, book.clone());
        sort_library_mru(&mut next);
        write_atomic(&self.paths.library_file(), &next)?;
        guard.library = next;
        Ok(book)
    }

    pub fn update_book_progress(
        &self,
        book_id: &str,
        sentence_idx: usize,
        page: Option<usize>,
        scroll_y: Option<f64>,
        total_sentences: Option<usize>,
        total_words: Option<usize>,
    ) -> Result<(), String> {
        let mut guard = self.write_data();
        let Some(pos) = guard.library.iter().position(|b| b.id == book_id) else {
            return Ok(());
        };
        let mut next = guard.library.clone();
        {
            let book = &mut next[pos];
            book.current_sentence_idx = sentence_idx;
            if let Some(p) = page {
                book.current_page = p;
            }
            if let Some(y) = scroll_y {
                book.scroll_y = y;
            }
            if let Some(ts) = total_sentences {
                book.total_sentences = ts;
            }
            if let Some(tw) = total_words {
                book.total_words = tw;
            }
            book.last_opened_at = now_unix_secs();
        }
        if pos > 0 {
            let book = next.remove(pos);
            next.insert(0, book);
        }
        sort_library_mru(&mut next);
        write_atomic(&self.paths.library_file(), &next)?;
        guard.library = next;
        Ok(())
    }

    pub fn update_pdf_margins(
        &self,
        book_id: &str,
        header_pct: f32,
        footer_pct: f32,
    ) -> Result<BookMeta, String> {
        let mut guard = self.write_data();
        let mut next = guard.library.clone();
        let book = next
            .iter_mut()
            .find(|b| b.id == book_id)
            .ok_or_else(|| format!("Book not found: {book_id}"))?;
        book.pdf_header_ignore_pct = header_pct.clamp(0.0, 0.45);
        book.pdf_footer_ignore_pct = footer_pct.clamp(0.0, 0.45);
        let updated = book.clone();
        write_atomic(&self.paths.library_file(), &next)?;
        guard.library = next;
        Ok(updated)
    }

    pub fn add_bookmark(&self, book_id: &str, bookmark: Bookmark) -> Result<BookMeta, String> {
        let mut guard = self.write_data();
        let mut next = guard.library.clone();
        let book = next
            .iter_mut()
            .find(|b| b.id == book_id)
            .ok_or_else(|| format!("Book not found: {book_id}"))?;
        book.bookmarks.push(bookmark);
        let updated = book.clone();
        write_atomic(&self.paths.library_file(), &next)?;
        guard.library = next;
        Ok(updated)
    }

    pub fn remove_bookmark(&self, book_id: &str, bookmark_id: &str) -> Result<BookMeta, String> {
        let mut guard = self.write_data();
        let mut next = guard.library.clone();
        let book = next
            .iter_mut()
            .find(|b| b.id == book_id)
            .ok_or_else(|| format!("Book not found: {book_id}"))?;
        book.bookmarks.retain(|bm| bm.id != bookmark_id);
        let updated = book.clone();
        write_atomic(&self.paths.library_file(), &next)?;
        guard.library = next;
        Ok(updated)
    }

    pub fn set_book_cover_filename(
        &self,
        book_id: &str,
        cover_filename: Option<String>,
    ) -> Result<BookMeta, String> {
        let mut guard = self.write_data();
        let mut next = guard.library.clone();
        let book = next
            .iter_mut()
            .find(|b| b.id == book_id)
            .ok_or_else(|| format!("Book not found: {book_id}"))?;
        book.cover_filename = cover_filename;
        let updated = book.clone();
        write_atomic(&self.paths.library_file(), &next)?;
        guard.library = next;
        Ok(updated)
    }

    pub fn delete_book(&self, book_id: &str) -> Result<Option<String>, String> {
        let mut guard = self.write_data();
        let mut next = guard.library.clone();
        let idx = next.iter().position(|b| b.id == book_id);
        let removed_file = idx.map(|i| next.remove(i).stored_filename);
        write_atomic(&self.paths.library_file(), &next)?;
        guard.library = next;
        if guard.settings.last_book_id.as_deref() == Some(book_id) {
            let mut next_settings = guard.settings.clone();
            next_settings.last_book_id = None;
            if let Err(err) = write_atomic(&self.paths.settings_file(), &next_settings) {
                tracing::warn!(error = %err, "Failed clearing last_book_id after deleting book");
            } else {
                guard.settings = next_settings;
            }
        }
        Ok(removed_file)
    }

    pub fn delete_books(&self, book_ids: &[String]) -> Result<Vec<String>, String> {
        if book_ids.is_empty() {
            return Ok(Vec::new());
        }
        let target_ids: HashSet<&str> = book_ids.iter().map(String::as_str).collect();
        let mut guard = self.write_data();
        let mut removed_files = Vec::new();
        let mut next = Vec::with_capacity(guard.library.len());
        for book in &guard.library {
            if target_ids.contains(book.id.as_str()) {
                removed_files.push(book.stored_filename.clone());
            } else {
                next.push(book.clone());
            }
        }
        if removed_files.is_empty() {
            return Ok(removed_files);
        }
        write_atomic(&self.paths.library_file(), &next)?;
        guard.library = next;
        if let Some(last_id) = guard.settings.last_book_id.as_deref()
            && target_ids.contains(last_id)
        {
            let mut next_settings = guard.settings.clone();
            next_settings.last_book_id = None;
            if let Err(err) = write_atomic(&self.paths.settings_file(), &next_settings) {
                tracing::warn!(error = %err, "Failed clearing last_book_id after deleting books");
            } else {
                guard.settings = next_settings;
            }
        }
        Ok(removed_files)
    }

    pub fn clear_library(&self) -> Result<Vec<String>, String> {
        let mut guard = self.write_data();
        let removed_files: Vec<String> = guard
            .library
            .iter()
            .map(|b| b.stored_filename.clone())
            .collect();
        let empty: Vec<BookMeta> = Vec::new();
        write_atomic(&self.paths.library_file(), &empty)?;
        guard.library = empty;
        if guard.settings.last_book_id.is_some() {
            let mut next_settings = guard.settings.clone();
            next_settings.last_book_id = None;
            if let Err(err) = write_atomic(&self.paths.settings_file(), &next_settings) {
                tracing::warn!(error = %err, "Failed clearing last_book_id after clearing library");
            } else {
                guard.settings = next_settings;
            }
        }
        Ok(removed_files)
    }

    pub fn folders(&self) -> Vec<LibraryFolder> {
        self.read_data().folders.clone()
    }

    pub fn create_folder(&self, name: &str) -> Result<LibraryFolder, String> {
        let trimmed = validate_folder_name(name)?;
        let lower = trimmed.to_lowercase();
        let mut guard = self.write_data();
        if guard.folders.iter().any(|f| f.name.to_lowercase() == lower) {
            return Err(format!("A folder named \"{trimmed}\" already exists"));
        }
        let folder = LibraryFolder {
            id: uuid::Uuid::new_v4().to_string(),
            name: trimmed,
            created_at: now_unix_secs(),
        };
        let mut next = guard.folders.clone();
        next.push(folder.clone());
        sort_folders_alpha(&mut next);
        write_atomic(&self.paths.folders_file(), &next)?;
        guard.folders = next;
        Ok(folder)
    }

    pub fn rename_folder(&self, folder_id: &str, new_name: &str) -> Result<Vec<LibraryFolder>, String> {
        let trimmed = validate_folder_name(new_name)?;
        let lower = trimmed.to_lowercase();
        let mut guard = self.write_data();
        if !guard.folders.iter().any(|f| f.id == folder_id) {
            return Err(format!("Folder not found: {folder_id}"));
        }
        if guard
            .folders
            .iter()
            .any(|f| f.id != folder_id && f.name.to_lowercase() == lower)
        {
            return Err(format!("A folder named \"{trimmed}\" already exists"));
        }
        let mut next = guard.folders.clone();
        if let Some(target) = next.iter_mut().find(|f| f.id == folder_id) {
            target.name = trimmed;
        }
        sort_folders_alpha(&mut next);
        write_atomic(&self.paths.folders_file(), &next)?;
        guard.folders = next.clone();
        Ok(next)
    }

    pub fn move_books_to_folder(
        &self,
        book_ids: &[String],
        folder_id: Option<&str>,
    ) -> Result<Vec<BookMeta>, String> {
        let target_folder = folder_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let mut guard = self.write_data();
        if let Some(ref fid) = target_folder
            && !guard.folders.iter().any(|f| f.id == *fid)
        {
            return Err(format!("Folder not found: {fid}"));
        }
        if book_ids.is_empty() {
            return Ok(guard.library.clone());
        }
        let target_ids: HashSet<&str> = book_ids.iter().map(String::as_str).collect();
        let mut next = guard.library.clone();
        let mut changed = false;
        for book in &mut next {
            if target_ids.contains(book.id.as_str()) && book.folder_id != target_folder {
                book.folder_id = target_folder.clone();
                changed = true;
            }
        }
        if changed {
            write_atomic(&self.paths.library_file(), &next)?;
            guard.library = next.clone();
        }
        Ok(next)
    }

    pub fn delete_folder(
        &self,
        folder_id: &str,
        delete_books: bool,
    ) -> Result<DeleteFolderOutcome, String> {
        let mut guard = self.write_data();
        if !guard.folders.iter().any(|f| f.id == folder_id) {
            return Err(format!("Folder not found: {folder_id}"));
        }
        let mut next_folders = guard.folders.clone();
        next_folders.retain(|f| f.id != folder_id);
        write_atomic(&self.paths.folders_file(), &next_folders)?;
        guard.folders = next_folders.clone();

        let mut removed_book_files = Vec::new();
        let mut removed_cover_files = Vec::new();
        let mut removed_book_ids: HashSet<String> = HashSet::new();
        let mut next_library = Vec::with_capacity(guard.library.len());
        let mut library_changed = false;

        for book in &guard.library {
            if book.folder_id.as_deref() == Some(folder_id) {
                library_changed = true;
                if delete_books {
                    removed_book_ids.insert(book.id.clone());
                    removed_book_files.push(book.stored_filename.clone());
                    if let Some(ref cover) = book.cover_filename {
                        removed_cover_files.push(cover.clone());
                    }
                } else {
                    let mut unfiled = book.clone();
                    unfiled.folder_id = None;
                    next_library.push(unfiled);
                }
            } else {
                next_library.push(book.clone());
            }
        }

        if library_changed {
            write_atomic(&self.paths.library_file(), &next_library)?;
            guard.library = next_library.clone();
        } else {
            next_library = guard.library.clone();
        }

        if delete_books
            && let Some(last_id) = guard.settings.last_book_id.as_deref()
            && removed_book_ids.contains(last_id)
        {
            let mut next_settings = guard.settings.clone();
            next_settings.last_book_id = None;
            if let Err(err) = write_atomic(&self.paths.settings_file(), &next_settings) {
                tracing::warn!(error = %err, "Failed clearing last_book_id after deleting folder");
            } else {
                guard.settings = next_settings;
            }
        }

        Ok(DeleteFolderOutcome {
            folders: next_folders,
            library: next_library,
            removed_book_files,
            removed_cover_files,
        })
    }
}

fn validate_folder_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Folder name cannot be empty".to_string());
    }
    if trimmed.chars().count() > 80 {
        return Err("Folder name must be 80 characters or fewer".to_string());
    }
    Ok(trimmed.to_string())
}

fn sort_folders_alpha(folders: &mut [LibraryFolder]) {
    folders.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.created_at.cmp(&b.created_at))
    });
}

fn sort_library_mru(library: &mut [BookMeta]) {
    library.sort_by(|a, b| {
        b.last_opened_at.cmp(&a.last_opened_at).then_with(|| {
            if a.last_opened_at == 0 && b.last_opened_at == 0 {
                b.added_at.cmp(&a.added_at)
            } else {
                std::cmp::Ordering::Equal
            }
        })
    });
}

pub fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn load_or_init<T, F>(path: &Path, default_fn: F) -> Result<T, String>
where
    T: Serialize + DeserializeOwned,
    F: FnOnce() -> T,
{
    if !path.is_file() {
        let val = default_fn();
        write_atomic(path, &val)?;
        return Ok(val);
    }

    let raw = fs::read_to_string(path)
        .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    match serde_json::from_str::<T>(&raw) {
        Ok(val) => Ok(val),
        Err(e) => {
            tracing::warn!(
                path = %path.display(),
                error = %e,
                "Corrupt JSON file found; backing up and resetting to defaults"
            );
            let backup = path.with_extension("json.bak");
            let _ = fs::copy(path, backup);
            let val = default_fn();
            write_atomic(path, &val)?;
            Ok(val)
        }
    }
}

fn load_optional<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, String> {
    if !path.is_file() {
        return Ok(None);
    }

    let raw = fs::read_to_string(path)
        .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
    match serde_json::from_str::<T>(&raw) {
        Ok(val) => Ok(Some(val)),
        Err(e) => {
            tracing::warn!(
                path = %path.display(),
                error = %e,
                "Corrupt JSON file found; backing up and resetting to none"
            );
            let backup = path.with_extension("json.bak");
            let _ = fs::copy(path, backup);
            let _ = fs::remove_file(path);
            Ok(None)
        }
    }
}

/// Atomically writes `value` as pretty JSON via a unique sibling `.tmp` file.
pub fn write_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create parent directory {}: {e}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(value)
        .map_err(|e| format!("Failed to serialize {}: {e}", path.display()))?;
    let base_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data.json");
    let tmp = path.with_file_name(format!("{base_name}.{}.tmp", uuid::Uuid::new_v4()));
    {
        let mut file = fs::File::create(&tmp)
            .map_err(|e| format!("Failed to create temp file {}: {e}", tmp.display()))?;
        if let Err(e) = file.write_all(json.as_bytes()).and_then(|()| file.sync_all()) {
            drop(file);
            let _ = fs::remove_file(&tmp);
            return Err(format!("Failed to write temp file {}: {e}", tmp.display()));
        }
    }

    let mut last_err = None;
    for attempt in 0..5 {
        match fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied && attempt < 4 => {
                last_err = Some(e);
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                return Err(format!("Failed to persist {}: {e}", path.display()));
            }
        }
    }
    let _ = fs::remove_file(&tmp);
    Err(format!(
        "Failed to persist {}: {}",
        path.display(),
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "unknown rename error".to_string())
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::QwenModelVariant;

    #[test]
    fn settings_and_rules_round_trip() {
        let root = std::env::temp_dir().join(format!("bookreader_store_test_{}", uuid::Uuid::new_v4()));
        let paths = AppPaths::from_roots(root.join("appdata"), root.join("data")).unwrap();
        let store = Storage::load(paths.clone()).unwrap();
        assert!(store.window_state().is_none());

        let mut s = store.settings();
        s.speed = 1.38;
        s.theme = "light".to_string();
        s.qwen_model_variant = QwenModelVariant::Fast0_6B;
        s.typography.reader_zoom = 1.4;
        s.typography.cc_font_size = 34;
        s.pdf_invert_dark = false;
        store.save_settings(s).unwrap();

        let ws = WindowState {
            x: 1960,
            y: 80,
            width: 1440,
            height: 920,
            maximized: true,
            scale_factor: 1.5,
            monitor_x: Some(1920),
            monitor_y: Some(0),
            monitor_width: Some(2560),
            monitor_height: Some(1400),
        };
        store.save_window_state(ws.clone()).unwrap();

        let cv = ClonedVoiceMeta {
            voice_id: "clone_abc123".to_string(),
            name: "My Narrator".to_string(),
            description: "Cloned · 6.5s · ICL".to_string(),
            ref_text: Some("Sample line".to_string()),
            icl_mode: true,
            duration_sec: 6.5,
            created_at: 1700000000,
        };
        store.add_cloned_voice(cv.clone()).unwrap();

        store
            .save_ignore_rules(vec![IgnoreRule {
                id: "1".to_string(),
                pattern: "[SFX]".to_string(),
                match_case: true,
                ignore_word_boundary: true,
                is_regex: false,
                enabled: true,
            }])
            .unwrap();

        let reloaded = Storage::load(paths).unwrap();
        assert!((reloaded.settings().speed - 1.38).abs() < 1e-4);
        assert_eq!(reloaded.settings().theme, "light");
        assert_eq!(
            reloaded.settings().qwen_model_variant,
            QwenModelVariant::Fast0_6B
        );
        assert!((reloaded.settings().typography.reader_zoom - 1.4).abs() < 1e-4);
        assert_eq!(reloaded.settings().typography.cc_font_size, 34);
        assert!(!reloaded.settings().pdf_invert_dark);
        assert_eq!(reloaded.window_state(), Some(ws));
        assert_eq!(reloaded.cloned_voices(), vec![cv]);
        assert_eq!(reloaded.ignore_rules().len(), 1);
        assert_eq!(reloaded.ignore_rules()[0].pattern, "[SFX]");

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn library_sorts_by_most_recently_opened_and_promotes_on_reopen() {
        let root = std::env::temp_dir().join(format!("bookreader_mru_test_{}", uuid::Uuid::new_v4()));
        let paths = AppPaths::from_roots(root.join("appdata"), root.join("data")).unwrap();

        let make_book = |id: &str, added_at: u64, last_opened_at: u64| BookMeta {
            id: id.to_string(),
            title: id.to_string(),
            format: crate::models::BookFormat::Txt,
            stored_filename: format!("{id}.txt"),
            original_filename: format!("{id}.txt"),
            added_at,
            last_opened_at,
            current_sentence_idx: 0,
            current_page: 1,
            scroll_y: 0.0,
            total_sentences: 10,
            total_words: 100,
            pdf_header_ignore_pct: 0.06,
            pdf_footer_ignore_pct: 0.06,
            bookmarks: Vec::new(),
            cover_filename: None,
            folder_id: None,
        };

        // Seed unsorted library on disk before Storage::load
        write_atomic(
            &paths.library_file(),
            &vec![
                make_book("oldest", 100, 100),
                make_book("newest", 300, 300),
                make_book("middle", 200, 200),
                make_book("never_b", 50, 0),
                make_book("never_a", 75, 0),
            ],
        )
        .unwrap();

        let store = Storage::load(paths.clone()).unwrap();
        let initial_ids: Vec<String> = store.library().into_iter().map(|b| b.id).collect();
        assert_eq!(
            initial_ids,
            vec!["newest", "middle", "oldest", "never_a", "never_b"]
        );

        // Re-opening an older book with the same timestamp as "newest" promotes it to index 0
        let mut reopened = store.get_book("oldest").unwrap();
        reopened.last_opened_at = 300;
        store.upsert_book(reopened).unwrap();
        let after_same_sec: Vec<String> = store.library().into_iter().map(|b| b.id).collect();
        assert_eq!(after_same_sec[0], "oldest");

        // Updating progress on an older book promotes it to the top and persists across reload
        store
            .update_book_progress("middle", 4, None, None, None, None)
            .unwrap();
        let reloaded = Storage::load(paths).unwrap();
        let after_progress: Vec<String> = reloaded.library().into_iter().map(|b| b.id).collect();
        assert_eq!(after_progress[0], "middle");

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn batch_delete_books_and_clear_library_update_library_and_last_book() {
        let root = std::env::temp_dir().join(format!(
            "bookreader_batch_del_test_{}",
            uuid::Uuid::new_v4()
        ));
        let paths = AppPaths::from_roots(root.join("appdata"), root.join("data")).unwrap();
        let store = Storage::load(paths.clone()).unwrap();

        let make_book = |id: &str, ts: u64| BookMeta {
            id: id.to_string(),
            title: id.to_string(),
            format: crate::models::BookFormat::Txt,
            stored_filename: format!("{id}.txt"),
            original_filename: format!("{id}.txt"),
            added_at: ts,
            last_opened_at: ts,
            current_sentence_idx: 0,
            current_page: 1,
            scroll_y: 0.0,
            total_sentences: 5,
            total_words: 50,
            pdf_header_ignore_pct: 0.06,
            pdf_footer_ignore_pct: 0.06,
            bookmarks: Vec::new(),
            cover_filename: None,
            folder_id: None,
        };

        for (id, ts) in [("b1", 100), ("b2", 200), ("b3", 300)] {
            store.upsert_book(make_book(id, ts)).unwrap();
        }
        let mut s = store.settings();
        s.last_book_id = Some("b2".to_string());
        store.save_settings(s).unwrap();

        let removed = store
            .delete_books(&["b1".to_string(), "b2".to_string()])
            .unwrap();
        assert_eq!(removed.len(), 2);
        assert!(removed.contains(&"b1.txt".to_string()));
        assert!(removed.contains(&"b2.txt".to_string()));
        assert_eq!(store.library().len(), 1);
        assert_eq!(store.library()[0].id, "b3");
        assert_eq!(store.settings().last_book_id, None);

        let mut s2 = store.settings();
        s2.last_book_id = Some("b3".to_string());
        store.save_settings(s2).unwrap();

        let cleared = store.clear_library().unwrap();
        assert_eq!(cleared, vec!["b3.txt".to_string()]);
        assert!(store.library().is_empty());
        assert_eq!(store.settings().last_book_id, None);

        let reloaded = Storage::load(paths).unwrap();
        assert!(reloaded.library().is_empty());
        assert_eq!(reloaded.settings().last_book_id, None);

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn set_book_cover_filename_preserves_reading_progress_and_bookmarks() {
        let root = std::env::temp_dir().join(format!(
            "bookreader_cover_persist_test_{}",
            uuid::Uuid::new_v4()
        ));
        let paths = AppPaths::from_roots(root.join("appdata"), root.join("data")).unwrap();
        let store = Storage::load(paths.clone()).unwrap();

        let book = BookMeta {
            id: "pdf1".to_string(),
            title: "Paper".to_string(),
            format: crate::models::BookFormat::Pdf,
            stored_filename: "pdf1.pdf".to_string(),
            original_filename: "paper.pdf".to_string(),
            added_at: 100,
            last_opened_at: 200,
            current_sentence_idx: 42,
            current_page: 7,
            scroll_y: 345.5,
            total_sentences: 120,
            total_words: 1800,
            pdf_header_ignore_pct: 0.08,
            pdf_footer_ignore_pct: 0.05,
            bookmarks: vec![Bookmark {
                id: "bm1".to_string(),
                label: "Page 7".to_string(),
                sentence_idx: 42,
                page: Some(7),
                created_at: 210,
            }],
            cover_filename: None,
            folder_id: None,
        };
        store.upsert_book(book).unwrap();

        let updated = store
            .set_book_cover_filename("pdf1", Some("pdf1.jpg".to_string()))
            .unwrap();
        assert_eq!(updated.cover_filename.as_deref(), Some("pdf1.jpg"));
        assert_eq!(updated.current_sentence_idx, 42);
        assert_eq!(updated.current_page, 7);
        assert!((updated.scroll_y - 345.5).abs() < 1e-6);
        assert_eq!(updated.bookmarks.len(), 1);

        let reloaded = Storage::load(paths).unwrap();
        let persisted = reloaded.get_book("pdf1").unwrap();
        assert_eq!(persisted.cover_filename.as_deref(), Some("pdf1.jpg"));
        assert_eq!(persisted.current_sentence_idx, 42);
        assert_eq!(persisted.bookmarks.len(), 1);

        assert!(store.set_book_cover_filename("missing", None).is_err());

        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn folders_crud_move_delete_and_orphan_cleanup_persist() {
        let root = std::env::temp_dir().join(format!(
            "bookreader_folders_test_{}",
            uuid::Uuid::new_v4()
        ));
        let paths = AppPaths::from_roots(root.join("appdata"), root.join("data")).unwrap();
        let store = Storage::load(paths.clone()).unwrap();

        let make_book = |id: &str, ts: u64, cover: Option<&str>| BookMeta {
            id: id.to_string(),
            title: id.to_string(),
            format: crate::models::BookFormat::Epub,
            stored_filename: format!("{id}.epub"),
            original_filename: format!("{id}.epub"),
            added_at: ts,
            last_opened_at: ts,
            current_sentence_idx: 0,
            current_page: 1,
            scroll_y: 0.0,
            total_sentences: 10,
            total_words: 100,
            pdf_header_ignore_pct: 0.06,
            pdf_footer_ignore_pct: 0.06,
            bookmarks: Vec::new(),
            cover_filename: cover.map(str::to_string),
            folder_id: None,
        };

        for (id, ts, cov) in [
            ("b1", 100, Some("b1.jpg")),
            ("b2", 200, None),
            ("b3", 300, Some("b3.png")),
        ] {
            store.upsert_book(make_book(id, ts, cov)).unwrap();
        }

        // Create folders and check alphabetical sorting + duplicate/validation guards
        assert!(store.create_folder("   ").is_err());
        assert!(store.create_folder(&"x".repeat(81)).is_err());
        let sci = store.create_folder("  Sci-Fi  ").unwrap();
        assert_eq!(sci.name, "Sci-Fi");
        let fantasy = store.create_folder("Fantasy").unwrap();
        assert!(store.create_folder("sci-fi").is_err());

        let names: Vec<String> = store.folders().into_iter().map(|f| f.name).collect();
        assert_eq!(names, vec!["Fantasy", "Sci-Fi"]);

        // Rename folder + reject case-insensitive collision
        assert!(store.rename_folder(&fantasy.id, "SCI-FI").is_err());
        assert!(store.rename_folder("missing", "Other").is_err());
        let renamed = store.rename_folder(&fantasy.id, "Adventure").unwrap();
        assert_eq!(
            renamed.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
            vec!["Adventure", "Sci-Fi"]
        );

        // Move books into folders & unfile
        assert!(store.move_books_to_folder(&["b1".to_string()], Some("missing")).is_err());
        store
            .move_books_to_folder(&["b1".to_string(), "b2".to_string()], Some(&sci.id))
            .unwrap();
        store
            .move_books_to_folder(&["b3".to_string()], Some(&fantasy.id))
            .unwrap();
        assert_eq!(store.get_book("b1").unwrap().folder_id.as_deref(), Some(sci.id.as_str()));
        assert_eq!(store.get_book("b2").unwrap().folder_id.as_deref(), Some(sci.id.as_str()));
        assert_eq!(store.get_book("b3").unwrap().folder_id.as_deref(), Some(fantasy.id.as_str()));

        store
            .move_books_to_folder(&["b2".to_string()], None)
            .unwrap();
        assert_eq!(store.get_book("b2").unwrap().folder_id, None);

        // Delete folder keeping books -> unfiles b3
        let unfile_outcome = store.delete_folder(&fantasy.id, false).unwrap();
        assert_eq!(unfile_outcome.folders.len(), 1);
        assert!(unfile_outcome.removed_book_files.is_empty());
        assert!(unfile_outcome.removed_cover_files.is_empty());
        assert_eq!(
            unfile_outcome
                .library
                .iter()
                .find(|b| b.id == "b3")
                .unwrap()
                .folder_id,
            None
        );

        // Delete folder WITH books -> deletes b1, preserves b2 & b3, clears last_book_id
        let mut s = store.settings();
        s.last_book_id = Some("b1".to_string());
        store.save_settings(s).unwrap();

        let del_outcome = store.delete_folder(&sci.id, true).unwrap();
        assert!(del_outcome.folders.is_empty());
        assert_eq!(del_outcome.removed_book_files, vec!["b1.epub".to_string()]);
        assert_eq!(del_outcome.removed_cover_files, vec!["b1.jpg".to_string()]);
        assert_eq!(del_outcome.library.len(), 2);
        assert!(del_outcome.library.iter().all(|b| b.id != "b1"));
        assert_eq!(store.settings().last_book_id, None);

        // Orphan folder_id on disk is sanitized on reload
        let mut orphan_book = make_book("b_orphan", 400, None);
        orphan_book.folder_id = Some("deleted-folder-id".to_string());
        store.upsert_book(orphan_book).unwrap();
        let reloaded = Storage::load(paths).unwrap();
        assert_eq!(reloaded.get_book("b_orphan").unwrap().folder_id, None);

        let _ = fs::remove_dir_all(root);
    }
}
