//! Persistance de `data.json` : écriture atomique et copies quotidiennes.
//! Ce module ne dépend pas de Tauri, ce qui permet de le tester seul.

use std::fs::{self, File};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::Local;
use serde_json::Value;

const BACKUP_KEEP: usize = 14;

pub struct Storage {
    dir: PathBuf,
    /// Sérialise les accès au fichier.
    lock: Mutex<()>,
}

impl Storage {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            lock: Mutex::new(()),
        }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn data_file(&self) -> PathBuf {
        self.dir.join("data.json")
    }

    fn backup_dir(&self) -> PathBuf {
        self.dir.join("backups")
    }

    /// `None` au premier lancement. Un fichier illisible est une erreur, jamais un état vide :
    /// l'interface l'enregistrerait ensuite par-dessus les données.
    pub fn load(&self) -> Result<Option<String>, String> {
        let _guard = self.guard();
        let content = match fs::read_to_string(self.data_file()) {
            Ok(content) => content,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(format!("Lecture de data.json impossible : {e}")),
        };
        validate(&content).map_err(|e| format!("data.json illisible : {e}"))?;
        Ok(Some(content))
    }

    pub fn save(&self, json: &str) -> Result<(), String> {
        validate(json)?;
        let _guard = self.guard();
        // Une copie quotidienne manquée ne doit pas empêcher l'enregistrement.
        if let Err(e) = self.rotate_backup(&Local::now().format("%Y-%m-%d").to_string()) {
            eprintln!("Copie quotidienne impossible : {e}");
        }
        fs::create_dir_all(&self.dir)
            .and_then(|()| write_atomic(&self.data_file(), json.as_bytes()))
            .map_err(|e| format!("Écriture de data.json impossible : {e}"))
    }

    /// Copie ponctuelle avant une restauration.
    pub fn backup_now(&self) -> Result<(), String> {
        let _guard = self.guard();
        let stamp = Local::now().format("%Y-%m-%dT%H-%M-%S%.3f");
        self.copy_to_backup(&format!("data-avant-restauration-{stamp}.json"))
            .map_err(|e| format!("Copie de sécurité impossible : {e}"))
    }

    /// Une copie par jour, avant la première écriture du jour.
    fn rotate_backup(&self, day: &str) -> io::Result<()> {
        let name = format!("data-{day}.json");
        if self.backup_dir().join(&name).exists() {
            return Ok(());
        }
        self.copy_to_backup(&name)?;
        if !self.backup_dir().exists() {
            return Ok(());
        }
        let mut daily: Vec<PathBuf> = fs::read_dir(self.backup_dir())?
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(is_daily_backup)
            })
            .collect();
        daily.sort();
        let excess = daily.len().saturating_sub(BACKUP_KEEP);
        for old in &daily[..excess] {
            fs::remove_file(old)?;
        }
        Ok(())
    }

    fn copy_to_backup(&self, name: &str) -> io::Result<()> {
        if !self.data_file().exists() {
            return Ok(());
        }
        fs::create_dir_all(self.backup_dir())?;
        fs::copy(self.data_file(), self.backup_dir().join(name)).map(|_| ())
    }

    fn guard(&self) -> std::sync::MutexGuard<'_, ()> {
        // Le verrou ne protège aucune donnée en mémoire : un « poison » est sans conséquence.
        self.lock.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// Fichier temporaire puis renommage : pas de JSON tronqué en cas d'arrêt brutal.
fn write_atomic(target: &Path, content: &[u8]) -> io::Result<()> {
    let tmp = target.with_extension("json.tmp");
    let mut file = File::create(&tmp)?;
    file.write_all(content)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&tmp, target)
}

fn validate(json: &str) -> Result<(), String> {
    let value: Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let sessions_ok = value.get("sessions").is_none_or(Value::is_array);
    if value.get("tasks").is_some_and(Value::is_array) && sessions_ok {
        Ok(())
    } else {
        Err("état invalide".into())
    }
}

/// `data-AAAA-MM-JJ.json`, à l'exclusion des copies « avant restauration ».
fn is_daily_backup(name: &str) -> bool {
    name.strip_prefix("data-")
        .and_then(|n| n.strip_suffix(".json"))
        .is_some_and(|day| day.len() == 10 && day.chars().all(|c| c.is_ascii_digit() || c == '-'))
}

#[cfg(test)]
mod tests {
    use super::*;

    const EMPTY: &str = r#"{"version":2,"tasks":[],"sessions":[]}"#;
    const ONE_TASK: &str = r#"{"version":2,"tasks":[{"id":"a"}],"sessions":[]}"#;

    fn storage() -> (tempfile::TempDir, Storage) {
        let tmp = tempfile::tempdir().unwrap();
        let storage = Storage::new(tmp.path().join("donnees"));
        (tmp, storage)
    }

    fn backups(s: &Storage) -> Vec<String> {
        let Ok(entries) = fs::read_dir(s.backup_dir()) else {
            return vec![];
        };
        let mut names: Vec<_> = entries
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn premier_lancement() {
        let (_tmp, s) = storage();
        assert_eq!(s.load(), Ok(None));
        s.backup_now().unwrap();
        assert!(backups(&s).is_empty());
    }

    #[test]
    fn sauvegarde_puis_relecture() {
        let (_tmp, s) = storage();
        s.save(EMPTY).unwrap();
        s.save(ONE_TASK).unwrap();
        assert_eq!(s.load().unwrap().as_deref(), Some(ONE_TASK));
        assert_eq!(backups(&s).len(), 1, "une seule copie quotidienne");
        assert!(!s.dir().join("data.json.tmp").exists());
    }

    #[test]
    fn etat_invalide_refuse() {
        let (_tmp, s) = storage();
        s.save(ONE_TASK).unwrap();
        for bad in [r#"{"foo":1}"#, "[]", "{", r#"{"tasks":[],"sessions":{}}"#] {
            assert!(s.save(bad).is_err(), "{bad}");
        }
        assert_eq!(s.load().unwrap().as_deref(), Some(ONE_TASK));
    }

    #[test]
    fn fichier_corrompu_signale() {
        let (_tmp, s) = storage();
        s.save(EMPTY).unwrap();
        fs::write(s.data_file(), r#"{"tasks":["#).unwrap();
        assert!(s.load().is_err());
    }

    #[test]
    fn rotation_conserve_quatorze_jours_et_les_copies_manuelles() {
        let (_tmp, s) = storage();
        s.save(EMPTY).unwrap();
        s.backup_now().unwrap();
        for day in 1..=20 {
            s.rotate_backup(&format!("2026-11-{day:02}")).unwrap();
        }
        let names = backups(&s);
        assert_eq!(
            names.iter().filter(|n| is_daily_backup(n)).count(),
            BACKUP_KEEP
        );
        assert!(names.contains(&"data-2026-11-20.json".to_string()));
        assert!(!names.contains(&"data-2026-11-06.json".to_string()));
        assert_eq!(
            names
                .iter()
                .filter(|n| n.starts_with("data-avant-restauration-"))
                .count(),
            1
        );
    }
}
