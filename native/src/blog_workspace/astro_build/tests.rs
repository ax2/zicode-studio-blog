use super::*;
use std::time::Duration;

fn owned_site(root: &Path) -> PathBuf {
    let root = root.join("blog");
    for path in ["src/pages", "src/content/blog", "public/assets"] {
        fs::create_dir_all(root.join(path)).unwrap();
    }
    fs::write(
        root.join(CONFIG_NAME),
        "export default { output: 'static' };",
    )
    .unwrap();
    fs::write(
        root.join("src/content/blog/entry.md"),
        "---\ntitle: Owned post\n---\nOwned original Markdown.",
    )
    .unwrap();
    fs::write(
        root.join("src/content.config.ts"),
        r#"
import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
export const collections = { blog: defineCollection({
    loader: glob({ pattern: '**/*.md', base: './src/content/blog' })
}) };
"#,
    )
    .unwrap();
    fs::write(
        root.join("src/pages/index.astro"),
        "<main>Owned homepage</main><script>const n: number = 1; console.info(n);</script>",
    )
    .unwrap();
    fs::write(
        root.join("src/pages/entry.astro"),
        r#"
---
import { getCollection, render } from 'astro:content';
const [entry] = await getCollection('blog');
const { Content } = await render(entry);
---
<article><Content /></article>
"#,
    )
    .unwrap();
    fs::write(root.join("public/assets/theme.css"), "body{color:#123}\n").unwrap();
    root.canonicalize().unwrap()
}

#[test]
fn astro_review_snapshots_static_source_without_copying_root_credentials_or_outputs() {
    let temp = tempfile::tempdir().unwrap();
    let root = owned_site(temp.path());
    fs::write(root.join(".env"), b"not part of an Astro snapshot").unwrap();
    fs::create_dir(root.join("dist")).unwrap();
    fs::write(root.join("dist/index.html"), b"existing output").unwrap();
    let approved = Inputs::inspect(&root).unwrap();
    assert!(!approved
        .names()
        .iter()
        .any(|path| path.starts_with("dist/") || path.ends_with(".env")));
    assert!(approved
        .names()
        .contains(&"src/content/blog/entry.md".to_string()));
    assert_eq!(
        approved.tsconfig,
        br#"{"extends":"astro/tsconfigs/strict"}"#
    );

    fs::write(root.join("src/.env"), b"hidden credential").unwrap();
    assert_eq!(Inputs::inspect(&root).err(), Some(CONFIG));
    fs::remove_file(root.join("src/.env")).unwrap();
    fs::write(root.join("tsconfig.json"), br#"{"extends":"../outside"}"#).unwrap();
    assert_eq!(Inputs::inspect(&root).err(), Some(CONFIG));
}

#[test]
fn astro_toolchain_rejects_unverified_bun_and_tools_inside_the_site() {
    let temp = tempfile::tempdir().unwrap();
    let root = owned_site(temp.path());
    let tools = temp.path().join("tools");
    fs::create_dir(&tools).unwrap();
    fs::write(tools.join("bun.exe"), b"unverified").unwrap();
    assert_eq!(Toolchain::inspect(&tools, &root).err(), Some(TOOL));
    assert_eq!(Toolchain::inspect(&root, &root).err(), Some(TOOL));
}

async fn wait_for_terminal(
    limit: Duration,
    mut poll: impl FnMut() -> Result<serde_json::Value, String>,
) -> Result<serde_json::Value, String> {
    let deadline = tokio::time::Instant::now() + limit;
    loop {
        let status = poll()?;
        if matches!(
            status["state"].as_str(),
            Some("completed" | "failed" | "cancelled")
        ) {
            return Ok(status);
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(format!("timed out; last status: {status}"));
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
}

#[tokio::test]
async fn wait_for_terminal_preserves_failure_diagnostics_and_timeout_status() {
    let mut calls = 0;
    let status = wait_for_terminal(Duration::from_secs(1), || {
        calls += 1;
        Ok(if calls == 1 {
            serde_json::json!({"state":"running"})
        } else {
            serde_json::json!({"state":"failed", "diagnostics":"synthetic-error"})
        })
    })
    .await
    .unwrap();
    assert_eq!(status["diagnostics"], "synthetic-error");
    let timeout = wait_for_terminal(Duration::ZERO, || {
        Ok(serde_json::json!({"state":"running"}))
    })
    .await
    .unwrap_err();
    assert!(timeout.contains("running"));
}
