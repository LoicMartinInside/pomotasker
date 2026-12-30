//! États des sessions Claude Code, écrits par `hooks/claude_code.py` (un fichier JSON par session).

use std::fs;
use std::path::Path;

use serde_json::Value;

const MAX_BYTES: u64 = 16 * 1024;

/// Un fichier illisible est ignoré : il sera relu à la seconde suivante.
pub fn read(data_dir: &Path) -> Vec<Value> {
    let Ok(entries) = fs::read_dir(data_dir.join("claude")) else {
        return Vec::new();
    };
    let mut paths: Vec<_> = entries
        .filter_map(|entry| entry.ok())
        .filter(|e| {
            e.metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES)
        })
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    paths.sort();
    paths
        .iter()
        .filter_map(|p| serde_json::from_str(&fs::read_to_string(p).ok()?).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lit_les_sessions_et_ignore_le_reste() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(read(tmp.path()).is_empty(), "hooks non installés");
        let dir = tmp.path().join("claude");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("b.json"), r#"{"id":"b"}"#).unwrap();
        fs::write(dir.join("a.json"), r#"{"id":"a"}"#).unwrap();
        fs::write(dir.join("c.json"), "{tronqué").unwrap();
        fs::write(dir.join("a.json.12.tmp"), r#"{"id":"tmp"}"#).unwrap();
        let ids: Vec<_> = read(tmp.path())
            .iter()
            .map(|v| v["id"].as_str().unwrap().to_owned())
            .collect();
        assert_eq!(ids, ["a", "b"]);
    }
}
