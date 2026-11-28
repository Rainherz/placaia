//! Review of #1 (#8): the registry is "every article the engine applies"; beam and predim were missing.

use placa_core::articles::{for_module, registry};

#[test]
fn registry_includes_every_module_with_articles() {
    let codes: Vec<String> = registry().iter().map(|a| a.code.to_string()).collect();
    for a in placa_core::beam::ARTICLES.iter().chain(placa_core::predim::ARTICLES.iter()) {
        assert!(codes.contains(&a.code.to_string()), "registry is missing {}", a.code);
    }
    let unique: std::collections::HashSet<&String> = codes.iter().collect();
    assert_eq!(unique.len(), codes.len(), "no article is listed twice");
}

#[test]
fn modules_with_their_own_articles_are_queryable() {
    assert_eq!(for_module("beam").len(), placa_core::beam::ARTICLES.len());
    assert_eq!(for_module("predim").len(), placa_core::predim::ARTICLES.len());
    assert!(for_module("no_such_module").is_empty());
}
