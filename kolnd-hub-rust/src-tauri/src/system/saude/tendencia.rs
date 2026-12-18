//! Tendência e alertas de saúde (Meu PC → Saúde).
//!
//! Persistência própria em `%APPDATA%\kolnd-hub\saude\`:
//! - `history.json` — último histórico normalizado (cap 500 amostras / 30 dias);
//! - `alertas.json` — preferências e estados de alerta (`SaudeAlertasPrefs`);
//! - `windows-last.json` — último resultado de DISM/SFC (usado por `windows.rs`).
//!
//! Fora do `ConfigStore` de 11 chaves (mesmo padrão do Organizador/ram-auto):
//! escrita atômica (temporário + flush/sync_all + rename), leitura tolerante
//! (ausente/corrompido → estado seguro) e nenhum dado pessoal.

#![allow(dead_code)]

use super::alertas::{avaliar_saude_alertas, hoje_local_from_ms};
use super::discos::{SaudeDiscoValor, SaudeDiscosOrigem, SaudeDiscosSnapshot};
use crate::logger;
use crate::store_schema::{
    normalize_saude_alertas, normalize_saude_amostra, normalize_saude_history, now_ms,
    parse_iso_timestamp_ms, SaudeAlertaEstado, SaudeAlertasPrefs, SaudeAmostra, SaudeAmostraDisco,
    SaudeAmostraVolume, SaudeNivel, SAUDE_ALERTA_TIPOS,
};
use serde::Serialize;
use serde_json::Value;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};

pub const SAUDE_HISTORY_FILE: &str = "history.json";
pub const SAUDE_ALERTAS_FILE: &str = "alertas.json";
pub const SAUDE_WINDOWS_LAST_FILE: &str = "windows-last.json";
pub const SAUDE_ALERTA_MAX_AGE_MS: i64 = 60 * 60_000;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Pasta de dados da saúde dentro de uma raiz `%APPDATA%` (`kolnd-hub\saude`).
pub fn saude_data_dir_in(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("kolnd-hub").join("saude")
}

/// `%APPDATA%\kolnd-hub\saude` (best-effort; `None` sem `%APPDATA%`).
pub fn default_saude_data_dir() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    if appdata.is_empty() {
        return None;
    }
    Some(saude_data_dir_in(Path::new(&appdata)))
}

pub fn history_path_in(dir: &Path) -> PathBuf {
    dir.join(SAUDE_HISTORY_FILE)
}

pub fn alertas_path_in(dir: &Path) -> PathBuf {
    dir.join(SAUDE_ALERTAS_FILE)
}

pub fn windows_last_path_in(dir: &Path) -> PathBuf {
    dir.join(SAUDE_WINDOWS_LAST_FILE)
}

fn temp_path_for(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("saude-tmp.json");
    let unique = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!("{file_name}.tmp-{}-{unique}", std::process::id());
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join(temp_name),
        _ => PathBuf::from(temp_name),
    }
}

/// Grava JSON formatado via temporário + rename atômico; em falha remove o
/// temporário e mantém o destino anterior intacto.
pub fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    let mut bytes = serde_json::to_vec_pretty(value).map_err(io::Error::other)?;
    bytes.push(b'\n');
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let temp_path = temp_path_for(path);
    let write_result = (|| -> io::Result<()> {
        let mut file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&temp_path)?;
        file.write_all(&bytes)?;
        file.flush()?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }
    if let Err(err) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(err);
    }
    Ok(())
}

fn normalize_history_value(entries: Vec<SaudeAmostra>, now_ms_value: i64) -> Vec<SaudeAmostra> {
    let value = serde_json::to_value(&entries).unwrap_or(Value::Null);
    normalize_saude_history(&value, now_ms_value)
}

/// Lê o histórico do arquivo com tolerância (ausente/corrompido → vazio).
pub fn load_history_file(path: &Path, now_ms_value: i64) -> Vec<SaudeAmostra> {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(value) => normalize_saude_history(&value, now_ms_value),
            Err(err) => {
                logger::warn(
                    "saude",
                    &format!("history.json corrompido; usando histórico vazio: {err}"),
                );
                Vec::new()
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(_) => {
            logger::warn("saude", "falha ao ler o histórico de saúde; usando vazio");
            Vec::new()
        }
    }
}

/// Lê as preferências de alerta do arquivo (default seguro quando ausente/inválido).
pub fn load_alertas_file(path: &Path) -> SaudeAlertasPrefs {
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(value) => normalize_saude_alertas(&value),
            Err(err) => {
                logger::warn(
                    "saude",
                    &format!("alertas.json corrompido; usando preferências padrão: {err}"),
                );
                SaudeAlertasPrefs::default()
            }
        },
        Err(err) if err.kind() == io::ErrorKind::NotFound => SaudeAlertasPrefs::default(),
        Err(_) => {
            logger::warn(
                "saude",
                "falha ao ler as preferências de alerta; usando padrão",
            );
            SaudeAlertasPrefs::default()
        }
    }
}

struct TendenciaInner {
    history: Vec<SaudeAmostra>,
    alertas: SaudeAlertasPrefs,
}

/// Store local do histórico e das preferências de alerta de saúde.
pub struct SaudeTendenciaState {
    dir: Option<PathBuf>,
    inner: Mutex<TendenciaInner>,
}

impl SaudeTendenciaState {
    /// Abre no diretório indicado, carregando e normalizando os arquivos.
    pub fn at(dir: impl Into<PathBuf>) -> Self {
        let dir = dir.into();
        let now = now_ms();
        let history = load_history_file(&history_path_in(&dir), now);
        let alertas = load_alertas_file(&alertas_path_in(&dir));
        Self {
            dir: Some(dir),
            inner: Mutex::new(TendenciaInner { history, alertas }),
        }
    }

    /// Store padrão em `%APPDATA%\kolnd-hub\saude`; sem `%APPDATA%` degrada
    /// para memória (escritas retornam `false`).
    pub fn open_default() -> Self {
        match default_saude_data_dir() {
            Some(dir) => Self::at(dir),
            None => {
                logger::warn(
                    "saude",
                    "APPDATA indisponível; histórico e alertas de saúde só em memória (sem persistência)",
                );
                Self {
                    dir: None,
                    inner: Mutex::new(TendenciaInner {
                        history: Vec::new(),
                        alertas: SaudeAlertasPrefs::default(),
                    }),
                }
            }
        }
    }

    pub fn in_memory() -> Self {
        Self {
            dir: None,
            inner: Mutex::new(TendenciaInner {
                history: Vec::new(),
                alertas: SaudeAlertasPrefs::default(),
            }),
        }
    }

    pub fn dir(&self) -> Option<&Path> {
        self.dir.as_deref()
    }

    fn lock(&self) -> MutexGuard<'_, TendenciaInner> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// Histórico normalizado e podado para o instante informado.
    pub fn history_at(&self, now_ms_value: i64) -> Vec<SaudeAmostra> {
        let inner = self.lock();
        normalize_history_value(inner.history.clone(), now_ms_value)
    }

    pub fn history(&self) -> Vec<SaudeAmostra> {
        self.history_at(now_ms())
    }

    /// Insere uma amostra (mais recente primeiro, cap/poda aplicados na escrita).
    pub fn append_sample(&self, sample: SaudeAmostra, now_ms_value: i64) -> bool {
        let Some(dir) = self.dir.clone() else {
            return false;
        };
        let sample_value = serde_json::to_value(&sample).unwrap_or(Value::Null);
        let Some(normalized_sample) = normalize_saude_amostra(&sample_value) else {
            return false;
        };
        let next = {
            let inner = self.lock();
            let current = normalize_history_value(inner.history.clone(), now_ms_value);
            let mut items = Vec::with_capacity(current.len() + 1);
            items.push(normalized_sample);
            items.extend(current);
            let value = serde_json::to_value(&items).unwrap_or(Value::Null);
            normalize_saude_history(&value, now_ms_value)
        };
        if write_json_atomic(&history_path_in(&dir), &next).is_err() {
            logger::error("saude", "não foi possível salvar o histórico de saúde");
            return false;
        }
        self.lock().history = next;
        true
    }

    /// Apaga o histórico local (não mexe nas preferências de alerta).
    pub fn clear_history(&self) -> bool {
        let Some(dir) = self.dir.clone() else {
            return false;
        };
        let empty: Vec<SaudeAmostra> = Vec::new();
        if write_json_atomic(&history_path_in(&dir), &empty).is_err() {
            logger::error("saude", "não foi possível apagar o histórico de saúde");
            return false;
        }
        self.lock().history.clear();
        logger::info("saude", "histórico de saúde apagado");
        true
    }

    pub fn alertas(&self) -> SaudeAlertasPrefs {
        self.lock().alertas.clone()
    }

    /// Persiste as preferências normalizadas (uso interno da avaliação).
    pub fn save_alertas_prefs(&self, prefs: &SaudeAlertasPrefs) -> bool {
        let Some(dir) = self.dir.clone() else {
            return false;
        };
        let value = serde_json::to_value(prefs).unwrap_or(Value::Null);
        let normalized = normalize_saude_alertas(&value);
        if write_json_atomic(&alertas_path_in(&dir), &normalized).is_err() {
            logger::error("saude", "não foi possível salvar as preferências de alerta");
            return false;
        }
        self.lock().alertas = normalized;
        true
    }

    /// Liga/desliga os alertas. Ao ligar, cada estado tem `ativo` zerado
    /// (preservando `ultimoEnvio`); ao desligar, o estado é mantido.
    pub fn set_alertas_habilitado(&self, value: bool) -> SaudeAlertasSetResult {
        let Some(dir) = self.dir.clone() else {
            return SaudeAlertasSetResult {
                success: false,
                error: Some("Armazenamento local indisponível.".to_owned()),
            };
        };
        let prefs = {
            let current = self.lock().alertas.clone();
            let mut estados = std::collections::BTreeMap::new();
            for tipo in SAUDE_ALERTA_TIPOS {
                if let Some(estado) = current.estados.get(tipo) {
                    estados.insert(
                        tipo.to_owned(),
                        SaudeAlertaEstado {
                            ativo: if value { false } else { estado.ativo },
                            ultimo_envio: estado.ultimo_envio.clone(),
                        },
                    );
                }
            }
            SaudeAlertasPrefs {
                habilitado: value,
                estados,
            }
        };
        if write_json_atomic(&alertas_path_in(&dir), &prefs).is_err() {
            logger::error("saude", "não foi possível salvar saudeAlertas.habilitado");
            return SaudeAlertasSetResult {
                success: false,
                error: Some("Não foi possível salvar as preferências de alerta.".to_owned()),
            };
        }
        self.lock().alertas = prefs;
        logger::info(
            "saude",
            &format!(
                "alertas de saúde {}",
                if value { "ativados" } else { "desativados" }
            ),
        );
        SaudeAlertasSetResult {
            success: true,
            error: None,
        }
    }

    /// Avaliação imediata ao ligar os alertas: usa a amostra mais recente se
    /// ela tiver até 60 minutos. O aviso só cita os tipos (nunca valores).
    pub fn avaliar_alertas_agora(&self, now_ms_value: i64) -> bool {
        let prefs = self.alertas();
        if !prefs.habilitado {
            return false;
        }
        let recente = {
            let inner = self.lock();
            normalize_history_value(inner.history.clone(), now_ms_value)
                .into_iter()
                .next()
        };
        let Some(recente) = recente else {
            return false;
        };
        let Some(at) = parse_iso_timestamp_ms(&recente.at) else {
            return false;
        };
        let idade = now_ms_value.saturating_sub(at);
        if !(-SAUDE_ALERTA_MAX_AGE_MS..=SAUDE_ALERTA_MAX_AGE_MS).contains(&idade) {
            return false;
        }
        let prefs_value = serde_json::to_value(&prefs).unwrap_or(Value::Null);
        let avaliacao = avaliar_saude_alertas(&recente, &prefs_value, now_ms_value);
        if !self.save_alertas_prefs(&avaliacao.prefs) {
            return false;
        }
        if avaliacao.notificar.is_empty() {
            return true;
        }
        logger::info(
            "saude",
            &format!(
                "alertas de saúde (imediato): tipos={}",
                avaliacao.notificar.join(",")
            ),
        );
        true
    }

    /// Registra UMA amostra a partir de uma leitura elevada de discos
    /// (captura explícita do usuário). Nunca grava basic/erro.
    pub fn registrar_snapshot_admin(
        &self,
        snapshot: &SaudeDiscosSnapshot,
        now_ms_value: i64,
    ) -> bool {
        if !snapshot.supported
            || snapshot.source != SaudeDiscosOrigem::Admin
            || snapshot.error.is_some()
        {
            return false;
        }
        let Some(raw_at) = snapshot.at.clone() else {
            return false;
        };
        let at = match parse_iso_timestamp_ms(&raw_at) {
            Some(ms) => crate::system::iso8601_utc(
                std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms.max(0) as u64),
            ),
            None => crate::system::iso8601_utc(
                std::time::UNIX_EPOCH
                    + std::time::Duration::from_millis(now_ms_value.max(0) as u64),
            ),
        };
        let discos = snapshot
            .disks
            .iter()
            .map(|disco| SaudeAmostraDisco {
                id: disco.id.clone(),
                saude: saude_nivel_from(disco.saude),
                desgaste: if snapshot.source == SaudeDiscosOrigem::Admin {
                    valor_numero(&disco.desgaste)
                } else {
                    None
                },
                temperatura_c: if snapshot.source == SaudeDiscosOrigem::Admin {
                    valor_numero(&disco.temperatura_c)
                } else {
                    None
                },
                volumes: disco
                    .volumes
                    .iter()
                    .filter_map(|volume| {
                        let letra = volume.letra.clone()?;
                        Some(SaudeAmostraVolume {
                            letra,
                            livre_percent: valor_numero(&volume.livre_percent),
                        })
                    })
                    .collect(),
            })
            .collect();
        let sample = SaudeAmostra {
            at,
            cpu_temp_c: None,
            gpu_temp_c: None,
            ram_used_percent: None,
            discos,
        };
        self.append_sample(sample, now_ms_value)
    }
}

fn saude_nivel_from(nivel: super::discos::SaudeDiscoNivel) -> SaudeNivel {
    match nivel {
        super::discos::SaudeDiscoNivel::Ok => SaudeNivel::Ok,
        super::discos::SaudeDiscoNivel::Atencao => SaudeNivel::Atencao,
        super::discos::SaudeDiscoNivel::Critico => SaudeNivel::Critico,
        super::discos::SaudeDiscoNivel::Desconhecido => SaudeNivel::Desconhecido,
    }
}

fn valor_numero(valor: &SaudeDiscoValor<f64>) -> Option<f64> {
    valor.valor.filter(|number| number.is_finite())
}

/// Resultado de `saude_tendencia_set_alertas` (mesmo contrato do Electron).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaudeAlertasSetResult {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Data local (`AAAA-MM-DD`) de um instante em epoch ms (exposta para testes).
pub fn hoje_local_ms(now_ms_value: i64) -> String {
    hoje_local_from_ms(now_ms_value)
}

#[cfg(test)]
#[path = "tendencia.test.rs"]
mod tests;
