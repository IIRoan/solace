//! Writes `packages/api-contracts/openapi.json` from the server's routes (no database) and regenerates the TypeScript types.

use std::path::Path;
use std::process::Command;

use anyhow::{Context, bail, ensure};

pub fn run(args: &[&str]) -> anyhow::Result<()> {
    let check = match args {
        [] => false,
        ["--check"] => true,
        _ => bail!("usage: cargo xtask openapi [--check]"),
    };
    let document = solace_server::openapi();
    let mut seen = std::collections::BTreeSet::new();
    for (path, item) in &document.paths.paths {
        let operations = [
            &item.get,
            &item.put,
            &item.post,
            &item.delete,
            &item.options,
            &item.head,
            &item.patch,
            &item.trace,
        ];
        for operation in operations.into_iter().flatten() {
            let id = operation.operation_id.clone().unwrap_or_default();
            // Duplicate ids become duplicate keys in the generated TypeScript `operations`.
            if !seen.insert(id.clone()) {
                bail!(
                    "operation id `{id}` of {path} is not unique; give the route an explicit `operation_id`"
                );
            }
        }
    }
    let json = format!("{}\n", document.to_pretty_json()?);
    generate(
        &crate::repo_root().join("packages/api-contracts"),
        &json,
        check,
    )
}

fn generate(package: &Path, json: &str, check: bool) -> anyhow::Result<()> {
    let schema = package.join("openapi.json");
    let mut bun = Command::new("bun");
    bun.current_dir(package)
        .args(["--no-env-file", "run", "generate"]);
    if check {
        check_file(&schema, json.as_bytes())?;
        bun.arg("--check");
    } else {
        std::fs::write(schema, json)?;
    }
    let status = bun.status().context("bun")?;
    ensure!(
        status.success(),
        "openapi-typescript failed; run `cargo xtask openapi` to regenerate the contract"
    );
    if check {
        println!("packages/api-contracts matches the server's routes");
    }
    Ok(())
}

fn check_file(path: &Path, expected: &[u8]) -> anyhow::Result<()> {
    ensure!(
        std::fs::read(path).is_ok_and(|actual| actual == expected),
        "{} is stale; run `cargo xtask openapi` and commit the result",
        path.display()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn stale_contract_checks_leave_the_working_copy_intact() -> anyhow::Result<()> {
        let package = crate::target_dir().join(format!("stale-contract-{}", std::process::id()));
        std::fs::create_dir_all(&package)?;
        let path = package.join("openapi.json");
        std::fs::write(&path, "local edits")?;
        assert!(super::generate(&package, "server schema", true).is_err());
        assert_eq!(std::fs::read_to_string(&path)?, "local edits");
        std::fs::remove_file(path)?;
        std::fs::remove_dir(package)?;
        Ok(())
    }
}
