//! Compatibilidade de jogos para "I CAN RUN?" — port da lógica pura do
//! `kolnd-hub/src/shared/compatibilidade.ts` e da base local
//! `kolnd-hub/src/renderer/src/data/jogosRequisitos.ts`.
//!
//! Regras (mesmas do Electron):
//! - a base é local e INDICATIVA (tiers de CPU/GPU de 1 a 10 derivados de
//!   palavras-chave do modelo; modelo desconhecido devolve `None` em vez de
//!   palpite);
//! - hardware desconhecido não vira "não roda": a linha fica `unknown` e o
//!   nível fica conservador com `indeterminate: true`;
//! - nada é consultado na internet nem persistido; a única entrada é o nome do
//!   jogo e o hardware local (já detectado em `can_run.rs`).

#![allow(dead_code)]

use serde::{Deserialize, Serialize};

/// Versão da base local (espelha `DB_VERSION` do Electron).
pub const DB_VERSION: u32 = 1;

/// Aviso exibido junto do resultado (dados aproximados, não oficiais).
pub const AVISO_REQUISITOS: &str = "Dados indicativos e aproximados, mantidos localmente pelo Kolnd Hub. Não substituem os requisitos oficiais do jogo — confira a loja ou o fabricante antes de comprar.";

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RequisitoCpu {
    pub tier: u8,
    pub cores: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequisitoGpu {
    pub tier: u8,
    pub vram_gb: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequisitosJogo {
    pub cpu: RequisitoCpu,
    pub gpu: RequisitoGpu,
    pub ram_gb: f64,
    pub storage_gb: f64,
}

/// Entrada curada da base local.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct JogoRequisitos {
    pub id: &'static str,
    pub nome: &'static str,
    pub aliases: &'static [&'static str],
    pub minimo: RequisitosJogo,
    pub recomendado: RequisitosJogo,
}

const fn cpu(tier: u8, cores: u32) -> RequisitoCpu {
    RequisitoCpu { tier, cores }
}

const fn gpu(tier: u8, vram_gb: f64) -> RequisitoGpu {
    RequisitoGpu { tier, vram_gb }
}

const fn req(cpu: RequisitoCpu, gpu: RequisitoGpu, ram_gb: f64, storage_gb: f64) -> RequisitosJogo {
    RequisitosJogo {
        cpu,
        gpu,
        ram_gb,
        storage_gb,
    }
}

macro_rules! jogo {
    ($id:expr, $nome:expr, [$($alias:expr),* $(,)?], $min:expr, $rec:expr) => {
        JogoRequisitos {
            id: $id,
            nome: $nome,
            aliases: &[$($alias),*],
            minimo: $min,
            recomendado: $rec,
        }
    };
}

/// Base local embutida de requisitos aproximados (mesmos 22 jogos do Electron).
pub const JOGOS_REQUISITOS: [JogoRequisitos; 22] = [
    jogo!(
        "counter-strike-2",
        "Counter-Strike 2",
        ["CS2", "CS 2", "Counter Strike 2"],
        req(cpu(4, 4), gpu(3, 1.0), 8.0, 85.0),
        req(cpu(6, 6), gpu(5, 4.0), 16.0, 85.0)
    ),
    jogo!(
        "fortnite",
        "Fortnite",
        ["Fortnite Battle Royale"],
        req(cpu(4, 4), gpu(3, 2.0), 8.0, 30.0),
        req(cpu(6, 8), gpu(5, 4.0), 16.0, 30.0)
    ),
    jogo!(
        "league-of-legends",
        "League of Legends",
        ["LoL", "League"],
        req(cpu(2, 2), gpu(1, 1.0), 4.0, 20.0),
        req(cpu(4, 4), gpu(3, 2.0), 8.0, 20.0)
    ),
    jogo!(
        "valorant",
        "Valorant",
        ["VALORANT"],
        req(cpu(3, 4), gpu(2, 1.0), 4.0, 30.0),
        req(cpu(5, 6), gpu(4, 4.0), 8.0, 30.0)
    ),
    jogo!(
        "minecraft",
        "Minecraft",
        ["Minecraft Java", "Minecraft Java Edition"],
        req(cpu(3, 4), gpu(2, 2.0), 4.0, 10.0),
        req(cpu(6, 8), gpu(4, 4.0), 8.0, 10.0)
    ),
    jogo!(
        "grand-theft-auto-v",
        "Grand Theft Auto V",
        ["GTA V", "GTA 5", "Grand Theft Auto 5"],
        req(cpu(4, 4), gpu(3, 2.0), 8.0, 100.0),
        req(cpu(6, 8), gpu(5, 4.0), 16.0, 100.0)
    ),
    jogo!(
        "red-dead-redemption-2",
        "Red Dead Redemption 2",
        ["RDR2", "Red Dead 2"],
        req(cpu(5, 4), gpu(5, 3.0), 8.0, 150.0),
        req(cpu(7, 8), gpu(7, 8.0), 16.0, 150.0)
    ),
    jogo!(
        "cyberpunk-2077",
        "Cyberpunk 2077",
        ["CP2077", "Cyberpunk"],
        req(cpu(5, 4), gpu(5, 6.0), 8.0, 70.0),
        req(cpu(7, 8), gpu(8, 8.0), 16.0, 70.0)
    ),
    jogo!(
        "elden-ring",
        "Elden Ring",
        ["Elden Ring Shadow of the Erdtree"],
        req(cpu(5, 6), gpu(5, 6.0), 12.0, 60.0),
        req(cpu(7, 8), gpu(7, 8.0), 16.0, 60.0)
    ),
    jogo!(
        "the-witcher-3",
        "The Witcher 3: Wild Hunt",
        ["The Witcher 3", "Witcher 3"],
        req(cpu(4, 4), gpu(4, 2.0), 8.0, 50.0),
        req(cpu(6, 8), gpu(6, 4.0), 16.0, 50.0)
    ),
    jogo!(
        "baldurs-gate-3",
        "Baldur's Gate 3",
        ["Baldurs Gate 3", "BG3"],
        req(cpu(5, 4), gpu(5, 4.0), 8.0, 150.0),
        req(cpu(7, 8), gpu(7, 8.0), 16.0, 150.0)
    ),
    jogo!(
        "hogwarts-legacy",
        "Hogwarts Legacy",
        ["Hogwarts"],
        req(cpu(5, 8), gpu(5, 6.0), 16.0, 85.0),
        req(cpu(7, 8), gpu(7, 8.0), 16.0, 85.0)
    ),
    jogo!(
        "starfield",
        "Starfield",
        [],
        req(cpu(6, 6), gpu(6, 8.0), 16.0, 125.0),
        req(cpu(8, 8), gpu(8, 12.0), 16.0, 125.0)
    ),
    jogo!(
        "forza-horizon-5",
        "Forza Horizon 5",
        ["FH5"],
        req(cpu(5, 4), gpu(5, 4.0), 8.0, 110.0),
        req(cpu(7, 8), gpu(7, 8.0), 16.0, 110.0)
    ),
    jogo!(
        "god-of-war",
        "God of War",
        ["God of War 2018", "GOW"],
        req(cpu(5, 4), gpu(5, 4.0), 8.0, 70.0),
        req(cpu(7, 8), gpu(7, 8.0), 16.0, 70.0)
    ),
    jogo!(
        "spider-man-remastered",
        "Marvel's Spider-Man Remastered",
        ["Spider Man", "Spider-Man Remastered", "Marvels Spider-Man"],
        req(cpu(5, 4), gpu(5, 4.0), 8.0, 75.0),
        req(cpu(7, 8), gpu(7, 8.0), 16.0, 75.0)
    ),
    jogo!(
        "apex-legends",
        "Apex Legends",
        ["Apex"],
        req(cpu(4, 4), gpu(4, 4.0), 6.0, 75.0),
        req(cpu(6, 8), gpu(6, 8.0), 16.0, 75.0)
    ),
    jogo!(
        "pubg",
        "PUBG: Battlegrounds",
        ["PUBG", "PlayerUnknown's Battlegrounds"],
        req(cpu(5, 4), gpu(5, 4.0), 8.0, 40.0),
        req(cpu(7, 8), gpu(7, 8.0), 16.0, 40.0)
    ),
    jogo!(
        "rainbow-six-siege",
        "Rainbow Six Siege",
        ["R6 Siege", "R6S", "Rainbow Six"],
        req(cpu(4, 4), gpu(4, 4.0), 8.0, 85.0),
        req(cpu(6, 8), gpu(6, 8.0), 16.0, 85.0)
    ),
    jogo!(
        "among-us",
        "Among Us",
        [],
        req(cpu(2, 2), gpu(1, 1.0), 4.0, 1.0),
        req(cpu(3, 4), gpu(2, 2.0), 8.0, 1.0)
    ),
    jogo!(
        "stardew-valley",
        "Stardew Valley",
        ["Stardew"],
        req(cpu(2, 2), gpu(1, 1.0), 4.0, 1.0),
        req(cpu(4, 4), gpu(2, 2.0), 8.0, 1.0)
    ),
    jogo!(
        "terraria",
        "Terraria",
        [],
        req(cpu(2, 2), gpu(1, 1.0), 4.0, 1.0),
        req(cpu(4, 4), gpu(2, 2.0), 8.0, 1.0)
    ),
];

/// Requisitos genéricos usados quando o jogo não está no catálogo (estimativa).
pub fn generic_game() -> JogoRequisitos {
    JogoRequisitos {
        id: "generic",
        nome: "Estimativa genérica",
        aliases: &[],
        minimo: req(cpu(4, 4), gpu(3, 2.0), 8.0, 20.0),
        recomendado: req(cpu(6, 6), gpu(5, 6.0), 16.0, 40.0),
    }
}

/// Nomes da base local (para sugestões no modal de "I CAN RUN?").
pub fn catalog_names() -> Vec<&'static str> {
    JOGOS_REQUISITOS.iter().map(|game| game.nome).collect()
}

// ── Normalização e busca ─────────────────────────────────────────────────

fn fold_ascii(ch: char) -> Option<char> {
    let lower = ch.to_lowercase().next().unwrap_or(ch);
    let mapped = match lower {
        'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' | 'ª' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' | 'º' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        'ý' | 'ÿ' => 'y',
        other => other,
    };
    if mapped.is_ascii_alphanumeric() {
        Some(mapped)
    } else {
        None
    }
}

/// Texto comparável: sem acentos, minúsculo, sem pontuação e com espaços
/// colapsados (mesma ideia de `normalizeGameName` do Electron).
pub fn normalize_game_name(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut pending_space = false;
    for ch in value.chars() {
        if let Some(folded) = fold_ascii(ch) {
            if pending_space && !out.is_empty() {
                out.push(' ');
            }
            out.push(folded);
            pending_space = false;
        } else {
            pending_space = true;
        }
    }
    out
}

fn normalize_model_name(value: Option<&str>) -> String {
    value.map(normalize_game_name).unwrap_or_default()
}

fn game_names(game: &JogoRequisitos) -> Vec<String> {
    let mut names = Vec::with_capacity(1 + game.aliases.len());
    let official = normalize_game_name(game.nome);
    if !official.is_empty() {
        names.push(official);
    }
    for alias in game.aliases {
        let normalized = normalize_game_name(alias);
        if !normalized.is_empty() && !names.contains(&normalized) {
            names.push(normalized);
        }
    }
    names
}

fn contains_all_tokens(query: &str, candidate: &str) -> bool {
    let query_tokens: Vec<&str> = query.split(' ').filter(|token| !token.is_empty()).collect();
    if query_tokens.len() < 2 {
        return false;
    }
    let candidate_tokens: Vec<&str> = candidate
        .split(' ')
        .filter(|token| !token.is_empty())
        .collect();
    query_tokens
        .iter()
        .all(|token| candidate_tokens.contains(token))
}

fn contains_query(candidate: &str, query: &str) -> bool {
    candidate.contains(query) || contains_all_tokens(query, candidate)
}

fn rank_game(game: &JogoRequisitos, query: &str) -> Option<(u8, usize)> {
    let names = game_names(game);
    let name = names.first()?;
    if name == query {
        return Some((0, 0));
    }
    if names.iter().skip(1).any(|alias| alias == query) {
        return Some((1, name.chars().count().abs_diff(query.chars().count())));
    }
    if names
        .iter()
        .any(|candidate| contains_query(candidate, query))
    {
        return Some((2, name.chars().count().abs_diff(query.chars().count())));
    }
    None
}

/// Busca jogos na base local (nome exato > alias exato > contém), no máximo 3.
pub fn match_games(query: &str) -> Vec<&'static JogoRequisitos> {
    let normalized = normalize_game_name(query);
    if normalized.is_empty() {
        return Vec::new();
    }
    let mut ranked: Vec<(u8, usize, &'static JogoRequisitos)> = JOGOS_REQUISITOS
        .iter()
        .filter_map(|game| {
            rank_game(game, &normalized).map(|(rank, distance)| (rank, distance, game))
        })
        .collect();
    ranked.sort_by(|left, right| {
        left.0
            .cmp(&right.0)
            .then_with(|| left.1.cmp(&right.1))
            .then_with(|| left.2.nome.to_lowercase().cmp(&right.2.nome.to_lowercase()))
    });
    ranked
        .into_iter()
        .take(3)
        .map(|(_, _, game)| game)
        .collect()
}

fn contains_phrase(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let padded_haystack = format!(" {haystack} ");
    let padded_needle = format!(" {needle} ");
    padded_haystack.contains(&padded_needle)
}

/// Encontra a entrada do catálogo para o TÍTULO de um jogo da biblioteca.
/// Aceita nome/alias exato; se não houver, aceita quando o título contém o
/// nome oficial/alias como frase (ex.: "Minecraft Launcher" → "Minecraft").
pub fn find_catalog_game_for_title(title: &str) -> Option<&'static JogoRequisitos> {
    let normalized = normalize_game_name(title);
    if normalized.is_empty() {
        return None;
    }
    for game in &JOGOS_REQUISITOS {
        if game_names(game).iter().any(|name| name == &normalized) {
            return Some(game);
        }
    }
    let mut best: Option<(usize, &'static JogoRequisitos)> = None;
    for game in &JOGOS_REQUISITOS {
        for name in game_names(game) {
            if contains_phrase(&normalized, &name) {
                let length = name.chars().count();
                if best.is_none_or(|(current, _)| length > current) {
                    best = Some((length, game));
                }
            }
        }
    }
    best.map(|(_, game)| game)
}

// ── Tiers de CPU/GPU (indicativos) ───────────────────────────────────────

/// Tabela de tiers de GPU por palavra-chave (ordem: mais específico primeiro).
/// Mesma tabela de `kolnd-hub/src/shared/compatibilidade.ts`.
const GPU_TIERS: &[(&str, u8)] = &[
    ("rtx 5090", 10),
    ("rtx 5080", 9),
    ("rtx 5070 ti", 9),
    ("rtx 5070", 8),
    ("rtx 5060 ti", 7),
    ("rtx 5060", 6),
    ("rtx 4090", 10),
    ("rtx 4080", 9),
    ("rtx 4070 ti", 8),
    ("rtx 4070", 8),
    ("rtx 4060 ti", 7),
    ("rtx 4060", 6),
    ("rtx 3090", 9),
    ("rtx 3080 ti", 9),
    ("rtx 3080", 8),
    ("rtx 3070 ti", 8),
    ("rtx 3070", 7),
    ("rtx 3060 ti", 7),
    ("rtx 3060", 6),
    ("rtx 3050", 4),
    ("rtx 2080 ti", 7),
    ("rtx 2080", 7),
    ("rtx 2070", 6),
    ("rtx 2060", 5),
    ("gtx 1080 ti", 6),
    ("gtx 1080", 5),
    ("gtx 1070 ti", 5),
    ("gtx 1070", 5),
    ("gtx 1060", 4),
    ("gtx 1650", 3),
    ("gtx 1050", 2),
    ("gt 1030", 1),
    ("gtx 970", 3),
    ("gtx 960", 2),
    ("rx 7900 xtx", 9),
    ("rx 7900 xt", 9),
    ("rx 7800 xt", 8),
    ("rx 7700 xt", 7),
    ("rx 7600", 6),
    ("rx 6950 xt", 9),
    ("rx 6900 xt", 8),
    ("rx 6800 xt", 8),
    ("rx 6800", 7),
    ("rx 6700 xt", 7),
    ("rx 6600 xt", 6),
    ("rx 6600", 5),
    ("rx 6500 xt", 4),
    ("rx 5700 xt", 5),
    ("rx 580", 3),
    ("rx 570", 2),
    ("radeon 780m", 3),
    ("radeon 680m", 2),
    ("vega 8", 1),
    ("radeon graphics", 1),
    ("arc a770", 6),
    ("arc a750", 5),
    ("arc a580", 5),
    ("arc a380", 4),
    ("intel arc", 4),
    ("iris xe", 2),
    ("iris plus", 1),
    ("uhd graphics", 1),
    ("hd graphics", 1),
];

/// Tier indicativo de GPU (1–10); modelo desconhecido → `None`.
pub fn gpu_tier(model: Option<&str>) -> Option<u8> {
    let text = normalize_model_name(model);
    if text.is_empty() {
        return None;
    }
    for (keyword, tier) in GPU_TIERS {
        if text.contains(keyword) {
            return Some(*tier);
        }
    }
    None
}

fn clamp_tier(value: i16) -> u8 {
    value.clamp(1, 10) as u8
}

fn leading_digits(token: &str) -> &str {
    let length = token
        .chars()
        .take_while(|ch| ch.is_ascii_digit())
        .map(char::len_utf8)
        .sum();
    &token[..length]
}

fn intel_core_tier(text: &str) -> Option<u8> {
    let tokens: Vec<&str> = text.split(' ').filter(|token| !token.is_empty()).collect();
    for (index, token) in tokens.iter().enumerate() {
        let is_core = token.len() == 2
            && token.starts_with('i')
            && matches!(token.as_bytes()[1], b'3' | b'5' | b'7' | b'9');
        if !is_core {
            continue;
        }
        let Some(next) = tokens.get(index + 1) else {
            continue;
        };
        let digits = leading_digits(next);
        if digits.len() != 4 && digits.len() != 5 {
            continue;
        }
        if next[digits.len()..]
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_digit())
        {
            continue;
        }
        let Ok(prefix) = digits[..if digits.len() == 5 { 2 } else { 1 }].parse::<u8>() else {
            continue;
        };
        let family = token.as_bytes()[1] - b'0';
        let base: i16 = match family {
            9 => 7,
            7 => 6,
            5 => 4,
            _ => 2,
        };
        let mut tier = base;
        if prefix >= 12 {
            tier += 2;
        } else if prefix >= 8 {
            tier += 1;
        } else if prefix <= 4 {
            tier -= 1;
        }
        return Some(clamp_tier(tier));
    }
    if text.contains("core i9") {
        Some(9)
    } else if text.contains("core i7") {
        Some(8)
    } else if text.contains("core i5") {
        Some(6)
    } else if text.contains("core i3") {
        Some(3)
    } else {
        None
    }
}

fn ryzen_tier(text: &str) -> Option<u8> {
    let tokens: Vec<&str> = text.split(' ').filter(|token| !token.is_empty()).collect();
    for index in 0..tokens.len() {
        if tokens.get(index) != Some(&"ryzen") {
            continue;
        }
        let Some(family_token) = tokens.get(index + 1) else {
            continue;
        };
        let Some(number_token) = tokens.get(index + 2) else {
            continue;
        };
        let family = family_token.as_bytes();
        if family.len() != 1 || !matches!(family[0], b'3' | b'5' | b'7' | b'9') {
            continue;
        }
        let digits = leading_digits(number_token);
        if digits.len() != 4 {
            continue;
        }
        if number_token[digits.len()..]
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_digit())
        {
            continue;
        }
        let series = digits.as_bytes()[0] - b'0';
        let base: i16 = match family[0] {
            b'9' => 9,
            b'7' => 8,
            b'5' => 6,
            _ => 4,
        };
        let mut tier = base;
        if series >= 7 {
            tier += 1;
        } else if series <= 2 {
            tier -= 1;
        }
        return Some(clamp_tier(tier));
    }
    if text.contains("ryzen 9") {
        Some(9)
    } else if text.contains("ryzen 7") {
        Some(8)
    } else if text.contains("ryzen 5") {
        Some(6)
    } else if text.contains("ryzen 3") {
        Some(4)
    } else {
        None
    }
}

fn refine_cpu_tier_by_cores(tier: u8, cores: Option<u32>) -> u8 {
    let Some(cores) = cores.filter(|value| *value > 0) else {
        return tier;
    };
    if cores >= 16 && tier <= 8 {
        return tier.saturating_add(1).min(10);
    }
    if cores >= 12 && tier <= 7 {
        return tier.saturating_add(1).min(10);
    }
    tier
}

/// Tier indicativo de CPU (1–10); modelo desconhecido → `None`.
pub fn cpu_tier(model: Option<&str>, cores: Option<u32>) -> Option<u8> {
    let text = normalize_model_name(model);
    if text.is_empty() {
        return None;
    }
    let mut tier = intel_core_tier(&text);
    if tier.is_none() {
        tier = ryzen_tier(&text);
    }
    if tier.is_none() {
        let tokens: Vec<&str> = text.split(' ').collect();
        if text.contains("threadripper") {
            tier = Some(9);
        } else if tokens.contains(&"fx") {
            tier = Some(3);
        } else if text.contains("athlon") || text.contains("pentium") {
            tier = Some(2);
        } else if text.contains("celeron") {
            tier = Some(1);
        }
    }
    tier.map(|value| refine_cpu_tier_by_cores(value, cores))
}

// ── Avaliação ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CompatibilityLevel {
    NaoRoda,
    Minimo,
    Recomendado,
    Ultra,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CompatibilityComponentId {
    Cpu,
    Gpu,
    Vram,
    Ram,
    Storage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CompatibilityConfidence {
    Alta,
    Media,
    Baixa,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatibilityComponent {
    pub id: CompatibilityComponentId,
    pub label: String,
    pub min: String,
    pub recommended: String,
    pub actual: String,
    pub meets_min: Option<bool>,
    pub meets_recommended: Option<bool>,
    pub unknown: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompatibilityResult {
    pub level: CompatibilityLevel,
    pub preset: String,
    pub bottleneck: Option<CompatibilityComponentId>,
    pub components: Vec<CompatibilityComponent>,
    pub indeterminate: bool,
    pub confidence: CompatibilityConfidence,
}

/// Hardware real lido do PC; campos ausentes são desconhecidos.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct CompatibilidadeHardware {
    pub cpu_model: Option<String>,
    pub cpu_cores: Option<u32>,
    pub gpu_model: Option<String>,
    pub vram_gb: Option<f64>,
    pub ram_gb: Option<f64>,
    pub storage_gb: Option<f64>,
}

pub fn preset_for(level: CompatibilityLevel) -> &'static str {
    match level {
        CompatibilityLevel::NaoRoda => "—",
        CompatibilityLevel::Minimo => "720p baixo",
        CompatibilityLevel::Recomendado => "1080p alto",
        CompatibilityLevel::Ultra => "1440p/4K alto",
    }
}

fn format_gb(value: f64) -> String {
    if (value.fract()).abs() < 1e-9 {
        format!("{} GB", value.round() as i64)
    } else {
        format!("{value:.1} GB")
    }
}

fn cpu_requirement_label(req: RequisitoCpu) -> String {
    format!("Tier {} · {} núcleos", req.tier, req.cores)
}

fn gpu_requirement_label(req: RequisitoGpu) -> String {
    format!("Tier {}", req.tier)
}

fn vram_requirement_label(req: RequisitoGpu) -> String {
    format_gb(req.vram_gb)
}

fn finite_non_negative(value: Option<f64>) -> Option<f64> {
    value.filter(|number| number.is_finite() && *number >= 0.0)
}

fn positive_integer(value: Option<u32>) -> Option<u32> {
    value.filter(|number| *number >= 1)
}

fn meets_cpu(tier: Option<u8>, cores: Option<u32>, req: RequisitoCpu) -> Option<bool> {
    let tier = tier?;
    if tier < req.tier {
        return Some(false);
    }
    if let Some(cores) = cores {
        if cores < req.cores {
            return Some(false);
        }
    }
    Some(true)
}

fn meets_gpu(tier: Option<u8>, req: RequisitoGpu) -> Option<bool> {
    Some(tier? >= req.tier)
}

fn meets_vram(vram_gb: Option<f64>, req: RequisitoGpu) -> Option<bool> {
    Some(vram_gb? >= req.vram_gb)
}

fn meets_ram(ram_gb: Option<f64>, req: f64) -> Option<bool> {
    Some(ram_gb? >= req)
}

fn meets_storage(storage_gb: Option<f64>, req: f64) -> Option<bool> {
    Some(storage_gb? >= req)
}

fn component(
    components: &[CompatibilityComponent],
    id: CompatibilityComponentId,
) -> Option<&CompatibilityComponent> {
    components.iter().find(|item| item.id == id)
}

const COMPONENT_ORDER: [CompatibilityComponentId; 5] = [
    CompatibilityComponentId::Cpu,
    CompatibilityComponentId::Gpu,
    CompatibilityComponentId::Vram,
    CompatibilityComponentId::Ram,
    CompatibilityComponentId::Storage,
];

fn first_failure(
    components: &[CompatibilityComponent],
    want_recommended: bool,
) -> Option<CompatibilityComponentId> {
    for id in COMPONENT_ORDER {
        let Some(item) = component(components, id) else {
            continue;
        };
        let value = if want_recommended {
            item.meets_recommended
        } else {
            item.meets_min
        };
        if value == Some(false) {
            return Some(id);
        }
        if value.is_none() && id != CompatibilityComponentId::Storage {
            return Some(id);
        }
    }
    None
}

fn tightest_component(
    components: &[CompatibilityComponent],
    metrics: &[(CompatibilityComponentId, f64, f64)],
) -> Option<CompatibilityComponentId> {
    let mut tightest = None;
    let mut best_margin = f64::INFINITY;
    for id in COMPONENT_ORDER {
        let Some(item) = component(components, id) else {
            continue;
        };
        if item.meets_recommended != Some(true) {
            continue;
        }
        let Some((_, actual, required)) = metrics
            .iter()
            .find(|(metric_id, _, _)| *metric_id == id)
            .copied()
        else {
            continue;
        };
        let margin = (actual - required) / required.max(1.0);
        if margin < best_margin {
            best_margin = margin;
            tightest = Some(id);
        }
    }
    tightest
}

/// Compara os requisitos do jogo com o hardware informado (função pura).
pub fn evaluate_compatibility(
    game: &JogoRequisitos,
    hardware: &CompatibilidadeHardware,
) -> CompatibilityResult {
    let cores = positive_integer(hardware.cpu_cores);
    let cpu_tier_value = cpu_tier(hardware.cpu_model.as_deref(), cores);
    let gpu_tier_value = gpu_tier(hardware.gpu_model.as_deref());
    let vram_gb = finite_non_negative(hardware.vram_gb);
    let ram_gb = finite_non_negative(hardware.ram_gb);
    let storage_gb = finite_non_negative(hardware.storage_gb);

    let min = game.minimo;
    let rec = game.recomendado;

    let cpu_label = hardware
        .cpu_model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let gpu_label = hardware
        .gpu_model
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let cores_label = cores
        .map(|value| format!(" · {value} núcleos"))
        .unwrap_or_default();

    let cpu_actual = match cpu_tier_value {
        None => format!(
            "{} · tier desconhecido",
            cpu_label.unwrap_or("CPU não identificada")
        ),
        Some(tier) => format!("{} · tier {tier}{cores_label}", cpu_label.unwrap_or("CPU")),
    };
    let gpu_actual = match gpu_tier_value {
        None => format!(
            "{} · tier desconhecido",
            gpu_label.unwrap_or("GPU não identificada")
        ),
        Some(tier) => format!("{} · tier {tier}", gpu_label.unwrap_or("GPU")),
    };

    let components = vec![
        CompatibilityComponent {
            id: CompatibilityComponentId::Cpu,
            label: "CPU".to_owned(),
            min: cpu_requirement_label(min.cpu),
            recommended: cpu_requirement_label(rec.cpu),
            actual: cpu_actual,
            meets_min: meets_cpu(cpu_tier_value, cores, min.cpu),
            meets_recommended: meets_cpu(cpu_tier_value, cores, rec.cpu),
            unknown: cpu_tier_value.is_none(),
        },
        CompatibilityComponent {
            id: CompatibilityComponentId::Gpu,
            label: "GPU".to_owned(),
            min: gpu_requirement_label(min.gpu),
            recommended: gpu_requirement_label(rec.gpu),
            actual: gpu_actual,
            meets_min: meets_gpu(gpu_tier_value, min.gpu),
            meets_recommended: meets_gpu(gpu_tier_value, rec.gpu),
            unknown: gpu_tier_value.is_none(),
        },
        CompatibilityComponent {
            id: CompatibilityComponentId::Vram,
            label: "VRAM".to_owned(),
            min: vram_requirement_label(min.gpu),
            recommended: vram_requirement_label(rec.gpu),
            actual: vram_gb
                .map(format_gb)
                .unwrap_or_else(|| "VRAM indisponível".to_owned()),
            meets_min: meets_vram(vram_gb, min.gpu),
            meets_recommended: meets_vram(vram_gb, rec.gpu),
            unknown: vram_gb.is_none(),
        },
        CompatibilityComponent {
            id: CompatibilityComponentId::Ram,
            label: "RAM".to_owned(),
            min: format_gb(min.ram_gb),
            recommended: format_gb(rec.ram_gb),
            actual: ram_gb
                .map(format_gb)
                .unwrap_or_else(|| "RAM indisponível".to_owned()),
            meets_min: meets_ram(ram_gb, min.ram_gb),
            meets_recommended: meets_ram(ram_gb, rec.ram_gb),
            unknown: ram_gb.is_none(),
        },
        CompatibilityComponent {
            id: CompatibilityComponentId::Storage,
            label: "Armazenamento".to_owned(),
            min: format_gb(min.storage_gb),
            recommended: format_gb(rec.storage_gb),
            actual: storage_gb
                .map(format_gb)
                .unwrap_or_else(|| "Não verificado".to_owned()),
            meets_min: meets_storage(storage_gb, min.storage_gb),
            meets_recommended: meets_storage(storage_gb, rec.storage_gb),
            unknown: storage_gb.is_none(),
        },
    ];

    let min_fails = components.iter().any(|item| item.meets_min == Some(false));
    let min_unknown = components
        .iter()
        .any(|item| item.meets_min.is_none() && item.id != CompatibilityComponentId::Storage);
    let rec_fails = components
        .iter()
        .any(|item| item.meets_recommended == Some(false));
    let rec_unknown = components.iter().any(|item| {
        item.meets_recommended.is_none() && item.id != CompatibilityComponentId::Storage
    });

    let mut indeterminate = false;
    let level = if min_fails {
        CompatibilityLevel::NaoRoda
    } else if min_unknown {
        indeterminate = true;
        CompatibilityLevel::Minimo
    } else if rec_fails {
        CompatibilityLevel::Minimo
    } else if rec_unknown {
        indeterminate = true;
        CompatibilityLevel::Minimo
    } else if gpu_tier_value.is_some_and(|tier| tier > rec.gpu.tier)
        && cpu_tier_value.is_some_and(|tier| tier >= rec.cpu.tier)
        && vram_gb.is_some_and(|vram| vram >= rec.gpu.vram_gb)
    {
        CompatibilityLevel::Ultra
    } else {
        CompatibilityLevel::Recomendado
    };

    let confidence = if indeterminate {
        CompatibilityConfidence::Baixa
    } else {
        CompatibilityConfidence::Alta
    };

    let mut metrics: Vec<(CompatibilityComponentId, f64, f64)> = Vec::new();
    if let Some(tier) = cpu_tier_value {
        metrics.push((
            CompatibilityComponentId::Cpu,
            f64::from(tier),
            f64::from(rec.cpu.tier),
        ));
    }
    if let Some(tier) = gpu_tier_value {
        metrics.push((
            CompatibilityComponentId::Gpu,
            f64::from(tier),
            f64::from(rec.gpu.tier),
        ));
    }
    if let Some(vram) = vram_gb {
        metrics.push((CompatibilityComponentId::Vram, vram, rec.gpu.vram_gb));
    }
    if let Some(ram) = ram_gb {
        metrics.push((CompatibilityComponentId::Ram, ram, rec.ram_gb));
    }
    if let Some(storage) = storage_gb {
        metrics.push((CompatibilityComponentId::Storage, storage, rec.storage_gb));
    }

    let bottleneck = if indeterminate {
        None
    } else if level == CompatibilityLevel::NaoRoda {
        first_failure(&components, false)
    } else if level == CompatibilityLevel::Minimo {
        first_failure(&components, true)
    } else {
        tightest_component(&components, &metrics)
    };

    CompatibilityResult {
        level,
        preset: preset_for(level).to_owned(),
        bottleneck,
        components,
        indeterminate,
        confidence,
    }
}

// Testes co-localizados (normalização, base, tiers, avaliação, serialização).
#[cfg(test)]
#[path = "compatibilidade.test.rs"]
mod tests;
