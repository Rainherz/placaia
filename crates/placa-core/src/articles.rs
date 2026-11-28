//! Registry of the code articles implemented by this crate (rules: every article is reported
//! with its verification state, and none is marked verified until it has been checked line by
//! line against the official text).
//!
//! The registry only describes what the engine applies; it never computes anything. Doc
//! comments in the other modules cite articles as "E.060 <number>", and the tests below keep
//! those citations and this table in sync. The spectrum, biaxial, beam and predimensioning
//! articles are owned by their modules' `ARTICLES` and are reused here as they are (a test
//! scans `src/` so a new module exposing `ARTICLES` cannot be left out of the registry).

pub use crate::spectrum::Article;

/// One registered E.060 article and the module that implements it.
struct Entry {
    module: &'static str,
    article: Article,
}

const fn e060(
    module: &'static str,
    code: &'static str,
    description: &'static str,
    reference: &'static str,
) -> Entry {
    Entry {
        module,
        article: Article {
            code,
            description,
            verified: false,
            reference,
        },
    }
}

/// Article table, in a fixed order so that the output is deterministic.
const ENTRIES: [Entry; 11] = [
    e060(
        "interaction",
        "E060_2009.9.3.2",
        "Factor de reducción φ de resistencia en elementos con estribos (0.70 a 0.90)",
        "E.060-2009, art. 9.3.2 (por contrastar con el texto oficial)",
    ),
    e060(
        "section",
        "E060_2009.10.2.7.3",
        "Factor β1 del bloque rectangular equivalente de esfuerzos",
        "E.060-2009, art. 10.2.7.3 (por contrastar con el texto oficial)",
    ),
    e060(
        "shear",
        "E060_2009.11.10",
        "Resistencia al corte de muros: Vc, Vs y cuantía horizontal",
        "E.060-2009, art. 11.10 (por contrastar con el texto oficial)",
    ),
    e060(
        "shear",
        "E060_2009.21.9.5",
        "Diseño por corte de muros estructurales de concreto armado",
        "E.060-2009, art. 21.9.5 (por contrastar con el texto oficial)",
    ),
    e060(
        "shear",
        "E060_2009.21.9.5.3",
        "Altura crítica y amplificación del cortante por Mn/Mua",
        "E.060-2009, art. 21.9.5.3 (por contrastar con el texto oficial)",
    ),
    e060(
        "boundary",
        "E060_2009.21.9.7",
        "Necesidad y longitud de elementos de borde especiales en muros",
        "E.060-2009, art. 21.9.7 (por contrastar con el texto oficial)",
    ),
    e060(
        "confinement",
        "E060_2009.21.9.7.6",
        "Refuerzo transversal en extremos de muro: bordes especiales, y estribos ordinarios (s ≤ 20 cm) donde no se requieren y ρ extremo > 2.8/fy",
        "E.060-2009, art. 21.9.7.6 (por contrastar con el texto oficial)",
    ),
    e060(
        "confinement",
        "E060_2009.21.6.4",
        "Refuerzo transversal de confinamiento (Ash, espaciamiento so)",
        "E.060-2009, art. 21.6.4 (por contrastar con el texto oficial)",
    ),
    e060(
        "web",
        "E060_2009.11.10.7",
        "Cuantía mínima de refuerzo horizontal y vertical del alma (0.0025) si Vu > 0.27·√f'c·Acw; espaciamiento máximo",
        "E.060-2009, art. 11.10.7 (por contrastar con el texto oficial)",
    ),
    e060(
        "web",
        "E060_2009.21.9.4",
        "Refuerzo distribuido mínimo del alma de muros estructurales (ρh y ρv ≥ 0.0025 si Vu > 0.27·√f'c·Acw)",
        "E.060-2009, art. 21.9.4 (por contrastar con el texto oficial)",
    ),
    e060(
        "web",
        "E060_2009.11.10.10",
        "Cuantía mínima del alma con cortante bajo: ρh ≥ 0.0020 y ρv ≥ 0.0015",
        "E.060-2009, art. 11.10.10 (por contrastar con el texto oficial)",
    ),
];


/// Every article the engine applies, across all modules (each code once: 9.3.2, for instance,
/// is shared by the uniaxial and biaxial diagrams).
pub fn registry() -> Vec<Article> {
    let mut all: Vec<Article> = ENTRIES.iter().map(|e| e.article.clone()).collect();
    all.extend(crate::spectrum::ARTICLES.iter().cloned());
    all.extend(crate::seismic::ARTICLES.iter().cloned());
    // Modules that own their article lists; a code already registered (9.3.2 is shared with the
    // uniaxial diagram) is not repeated.
    for list in [
        &crate::biaxial::ARTICLES[..],
        &crate::beam::ARTICLES[..],
        &crate::predim::ARTICLES[..],
        &crate::drift::ARTICLES[..],
    ] {
        for a in list {
            if !all.iter().any(|x| x.code == a.code) {
                all.push(a.clone());
            }
        }
    }
    all
}

/// Articles applied by one module (its file name without extension, e.g. "shear").
/// Unknown modules and modules without cited articles return an empty list.
pub fn for_module(name: &str) -> Vec<Article> {
    if name == "spectrum" {
        return crate::spectrum::ARTICLES.to_vec();
    }
    if name == "drift" {
        return crate::drift::ARTICLES.to_vec();
    }
    if name == "seismic" {
        return crate::seismic::ARTICLES.to_vec();
    }
    if name == "biaxial" {
        return crate::biaxial::ARTICLES.to_vec();
    }
    if name == "beam" {
        return crate::beam::ARTICLES.to_vec();
    }
    if name == "predim" {
        return crate::predim::ARTICLES.to_vec();
    }
    ENTRIES
        .iter()
        .filter(|e| e.module == name)
        .map(|e| e.article.clone())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    const SOURCES: [(&str, &str); 8] = [
        ("boundary", include_str!("boundary.rs")),
        ("check", include_str!("check.rs")),
        ("confinement", include_str!("confinement.rs")),
        ("interaction", include_str!("interaction.rs")),
        ("rebar", include_str!("rebar.rs")),
        ("section", include_str!("section.rs")),
        ("shear", include_str!("shear.rs")),
        ("web", include_str!("web.rs")),
    ];

    fn is_article_number(token: &str) -> bool {
        token.split('.').count() >= 2
            && token
                .split('.')
                .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    }

    /// Article numbers cited as "E.060 <n>" (also "<n> / <m>" and "<n> and <m>") in comments.
    fn cited_e060(source: &str) -> HashSet<String> {
        let mut found = HashSet::new();
        for line in source.lines().filter(|l| l.trim_start().starts_with("//")) {
            let Some(pos) = line.find("E.060 ") else {
                continue;
            };
            let mut expect_number = true;
            for raw in line[pos + "E.060 ".len()..].split_whitespace() {
                if !expect_number {
                    if raw == "/" || raw == "and" {
                        expect_number = true;
                        continue;
                    }
                    break;
                }
                let token = raw.trim_end_matches(|c: char| ",:;).".contains(c));
                if !is_article_number(token) {
                    break;
                }
                found.insert(format!("E060_2009.{token}"));
                expect_number = false;
                if raw.ends_with([',', ':', ';', ')']) {
                    break;
                }
            }
        }
        found
    }

    #[test]
    fn parser_reads_the_citation_shapes_used_in_the_sources() {
        let got = cited_e060(
            "//! x, E.060 11.10 and 21.9.5.\n//! y (E.060 21.9.7.6 / 21.6.4), per\n/// z E.060 9.3.2: 0.70 in",
        );
        let want: HashSet<String> = [
            "E060_2009.11.10",
            "E060_2009.21.9.5",
            "E060_2009.21.9.7.6",
            "E060_2009.21.6.4",
            "E060_2009.9.3.2",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        assert_eq!(got, want);
    }

    #[test]
    fn sources_cite_every_expected_article() {
        let all: HashSet<String> = SOURCES.iter().flat_map(|(_, s)| cited_e060(s)).collect();
        assert_eq!(all.len(), 11, "{all:?}");
    }

    #[test]
    fn every_cited_article_is_registered_for_its_module() {
        for (module, source) in SOURCES {
            let registered: HashSet<&str> = for_module(module).iter().map(|a| a.code).collect();
            for code in cited_e060(source) {
                assert!(
                    registered.contains(code.as_str()),
                    "{module} cites {code}, not in registry"
                );
            }
        }
    }

    #[test]
    fn every_registered_e060_article_is_cited_by_its_module() {
        for (module, source) in SOURCES {
            let cited = cited_e060(source);
            for a in for_module(module) {
                assert!(
                    cited.contains(a.code),
                    "{module} registers {} but never cites it",
                    a.code
                );
            }
        }
    }

    #[test]
    fn codes_are_unique_and_well_formed() {
        let all = registry();
        let codes: HashSet<&str> = all.iter().map(|a| a.code).collect();
        assert_eq!(codes.len(), all.len());
        for a in &all {
            assert!(
                a.code.starts_with("E060_2009.") || a.code.starts_with("E030_2018."),
                "{}",
                a.code
            );
            assert!(!a.description.is_empty());
            assert!(a.reference.contains("por contrastar"), "{}", a.code);
        }
    }

    #[test]
    fn no_article_is_verified_yet() {
        assert!(registry().iter().all(|a| !a.verified));
    }

    #[test]
    fn registry_contains_every_module_article_and_the_spectrum_ones() {
        let all = registry();
        for module in [
            "interaction",
            "section",
            "shear",
            "boundary",
            "confinement",
            "web",
            "spectrum",
            "seismic",
        ] {
            let articles = for_module(module);
            assert!(!articles.is_empty(), "{module}");
            for a in articles {
                assert!(all.contains(&a), "{module}: {}", a.code);
            }
        }
        assert_eq!(for_module("spectrum"), crate::spectrum::ARTICLES.to_vec());
    }

    /// Every `src/*.rs` that declares `pub const ARTICLES` must be reachable through the registry
    /// (`for_module(<file stem>)`) with all of its articles, so a new module cannot be forgotten.
    #[test]
    fn every_module_exposing_articles_is_in_the_registry() {
        let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let all = registry();
        let mut seen = Vec::new();
        for entry in std::fs::read_dir(src).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                continue;
            }
            let module = path.file_stem().unwrap().to_str().unwrap().to_string();
            let text = std::fs::read_to_string(&path).unwrap();
            if module == "articles" || !text.contains("pub const ARTICLES") {
                continue; // this file quotes the declaration in its own test
            }
            let own = for_module(&module);
            assert!(!own.is_empty(), "{module} exposes ARTICLES but for_module is empty");
            for a in &own {
                // by code: 9.3.2 is shared with the uniaxial diagram and registered once
                assert!(
                    all.iter().any(|x| x.code == a.code),
                    "{module}: {} missing from registry()",
                    a.code
                );
            }
            seen.push(module);
        }
        seen.sort();
        assert_eq!(seen, ["beam", "biaxial", "drift", "predim", "seismic", "spectrum"]);
    }

    #[test]
    fn beam_and_predimensioning_articles_are_registered_unverified_with_references() {
        for (module, codes) in [
            ("beam", vec!["E060_2009.8.5.5"]),
            (
                "predim",
                vec![
                    "E060_2009.9.6.3",
                    "E060_2009.9.6.2",
                    "E060_2009.21.5.1",
                    "E060_2009.21.9.3",
                    "E030_2018.16",
                    "E060_2009.10.3.6",
                ],
            ),
        ] {
            let got = for_module(module);
            assert_eq!(got.iter().map(|a| a.code).collect::<Vec<_>>(), codes, "{module}");
            assert!(got.iter().all(|a| !a.verified && a.reference.contains("por contrastar")));
        }
    }

    #[test]
    fn modules_without_citations_and_unknown_modules_are_empty() {
        assert!(for_module("check").is_empty());
        assert!(for_module("rebar").is_empty());
        assert!(for_module("nope").is_empty());
    }

    #[test]
    fn registry_is_deterministic() {
        assert_eq!(registry(), registry());
    }

    #[test]
    fn critical_height_article_is_registered() {
        let shear: Vec<&str> = for_module("shear").iter().map(|a| a.code).collect();
        assert!(shear.contains(&"E060_2009.21.9.5.3"));
    }

    #[test]
    fn web_articles_are_registered_and_unverified() {
        let web = for_module("web");
        let codes: Vec<&str> = web.iter().map(|a| a.code).collect();
        assert_eq!(
            codes,
            [
                "E060_2009.11.10.7",
                "E060_2009.21.9.4",
                "E060_2009.11.10.10"
            ]
        );
        assert!(
            web.iter()
                .all(|a| !a.verified && a.reference.contains("por contrastar"))
        );
    }
}
