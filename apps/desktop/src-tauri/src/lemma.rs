//! 辞典とのつなぎ（語の印）。表を受け取る口と、押された語を返す口。
//!
//! どちらもルート直下の `.md-business/` に置く。外のサービスへは何も送らない。
//! - 表: `.md-business/lemmas.json`（`{ "語": "見出し語" }`）。辞典側が書き、ここでは読むだけ
//! - 辞典へ渡す語: `.md-business/lemma-picks.jsonl`。印を押す・注記の語を送るたびに 1 行足し、辞典側が読む

use std::io::Write;
use std::path::{Path, PathBuf};

const DIR: &str = ".md-business";
const TABLE_FILE: &str = "lemmas.json";
const PICKS_FILE: &str = "lemma-picks.jsonl";
/// 表の上限。大きな辞典でも語の数は数十万なので、これを超えるのは壊れた入力とみなす。
const MAX_TABLE_BYTES: u64 = 32 * 1024 * 1024;
/// 押された語 1 行の上限。見出し語と綴りと文書の位置しか載せない。
const MAX_PICK_BYTES: usize = 4 * 1024;

/// `.md-business` の実体がルートの中にあるかを確かめて返す（リンクでの脱出を封じる）。
fn dir_in_root(root: &Path, create: bool) -> Result<Option<PathBuf>, String> {
    let canon_root = std::fs::canonicalize(root).map_err(|e| format!("ルート解決失敗: {}", e))?;
    let dir = canon_root.join(DIR);
    if create {
        std::fs::create_dir_all(&dir).map_err(|e| format!("置き場所を作れません: {}", e))?;
    } else if !dir.exists() {
        return Ok(None);
    }
    let canon_dir = std::fs::canonicalize(&dir).map_err(|e| format!("置き場所解決失敗: {}", e))?;
    if !canon_dir.starts_with(&canon_root) {
        return Err("ルート外へのアクセスは拒否されます".to_string());
    }
    Ok(Some(canon_dir))
}

/// 表を読む。置かれていなければ None（Tauri 非依存の実体）。
pub fn read_lemmas_impl(root: &Path) -> Result<Option<String>, String> {
    let Some(dir) = dir_in_root(root, false)? else {
        return Ok(None);
    };
    let path = dir.join(TABLE_FILE);
    match std::fs::metadata(&path) {
        Ok(meta) if meta.len() > MAX_TABLE_BYTES => return Err("語の表が大きすぎます".to_string()),
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("語の表を読めません: {}", e)),
    }
    std::fs::read_to_string(&path)
        .map(Some)
        .map_err(|e| format!("語の表を読めません: {}", e))
}

/// 押された語を 1 行足す（Tauri 非依存の実体）。行は 1 行の JSON に限る。
pub fn append_lemma_pick_impl(root: &Path, line: &str) -> Result<(), String> {
    if line.len() > MAX_PICK_BYTES {
        return Err("押された語の記録が大きすぎます".to_string());
    }
    if line.contains('\n') || line.contains('\r') {
        return Err("押された語の記録は 1 行にしてください".to_string());
    }
    serde_json::from_str::<serde_json::Value>(line)
        .ok()
        .filter(|v| v.is_object())
        .ok_or_else(|| "押された語の記録が JSON ではありません".to_string())?;
    let dir = dir_in_root(root, true)?.ok_or_else(|| "置き場所を作れません".to_string())?;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(PICKS_FILE))
        .map_err(|e| format!("押された語を書けません: {}", e))?;
    writeln!(file, "{}", line).map_err(|e| format!("押された語を書けません: {}", e))
}

/// フロントから `invoke("read_lemmas", { root })` で呼ぶ薄いラッパ。
#[tauri::command]
pub async fn read_lemmas(root: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || read_lemmas_impl(Path::new(&root)))
        .await
        .map_err(|e| format!("処理を実行できませんでした: {}", e))?
}

/// フロントから `invoke("append_lemma_pick", { root, line })` で呼ぶ薄いラッパ。
#[tauri::command]
pub async fn append_lemma_pick(root: String, line: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || append_lemma_pick_impl(Path::new(&root), &line))
        .await
        .map_err(|e| format!("処理を実行できませんでした: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    struct TempRoot {
        path: PathBuf,
    }

    impl TempRoot {
        fn new(tag: &str) -> Self {
            static N: AtomicU32 = AtomicU32::new(0);
            let n = N.fetch_add(1, Ordering::SeqCst);
            let path = std::env::temp_dir().join(format!(
                "mdbiz_lemma_{}_{}_{}",
                tag,
                std::process::id(),
                n
            ));
            std::fs::create_dir_all(&path).expect("temp ルート作成");
            TempRoot { path }
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn 表が無ければ空() {
        let root = TempRoot::new("none");
        assert_eq!(read_lemmas_impl(&root.path).expect("読込"), None);
        std::fs::create_dir_all(root.path.join(DIR)).unwrap();
        assert_eq!(read_lemmas_impl(&root.path).expect("読込"), None);
    }

    #[test]
    fn 置かれた表を読む() {
        let root = TempRoot::new("read");
        std::fs::create_dir_all(root.path.join(DIR)).unwrap();
        std::fs::write(root.path.join(DIR).join(TABLE_FILE), "{\"ran\":\"run\"}").unwrap();
        assert_eq!(
            read_lemmas_impl(&root.path).expect("読込"),
            Some("{\"ran\":\"run\"}".to_string())
        );
    }

    #[test]
    fn 押された語は行として足していく() {
        let root = TempRoot::new("append");
        append_lemma_pick_impl(&root.path, "{\"lemma\":\"run\"}").expect("1 行目");
        append_lemma_pick_impl(&root.path, "{\"lemma\":\"child\"}").expect("2 行目");
        assert_eq!(
            std::fs::read_to_string(root.path.join(DIR).join(PICKS_FILE)).unwrap(),
            "{\"lemma\":\"run\"}\n{\"lemma\":\"child\"}\n"
        );
    }

    #[test]
    fn 複数行_json以外_大きすぎる記録は書かない() {
        let root = TempRoot::new("guard");
        assert!(append_lemma_pick_impl(&root.path, "{}\n{}").is_err());
        assert!(append_lemma_pick_impl(&root.path, "run").is_err());
        assert!(append_lemma_pick_impl(&root.path, "[1]").is_err());
        let big = format!("{{\"w\":\"{}\"}}", "x".repeat(MAX_PICK_BYTES));
        assert!(append_lemma_pick_impl(&root.path, &big).is_err());
        assert!(!root.path.join(DIR).join(PICKS_FILE).exists());
    }
}
