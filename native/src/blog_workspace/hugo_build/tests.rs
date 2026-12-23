use super::*;

fn test_site(temp: &Path) -> PathBuf {
    let site = temp.join("owned-hugo");
    for folder in ["content/posts", "layouts", "static/assets"] {
        fs::create_dir_all(site.join(folder)).unwrap();
    }
    fs::write(site.join("hugo.toml"), "title = 'Owned Hugo proof'").unwrap();
    fs::write(
        site.join("content/posts/entry.md"),
        "---\ntitle: Owned entry\nurl: /blog/entry/\n---\nOwned article body.",
    )
    .unwrap();
    fs::write(site.join("layouts/home.html"), "<h1>{{ .Site.Title }}</h1>").unwrap();
    fs::write(
        site.join("layouts/single.html"),
        "<article>{{ .Content }}</article>",
    )
    .unwrap();
    fs::write(site.join("static/assets/theme.css"), "p { color:green }").unwrap();
    site.canonicalize().unwrap()
}

#[test]
fn accepts_regular_site_files_and_rejects_configuration_that_broadens_scope() {
    let temp = tempfile::tempdir().unwrap();
    let root = test_site(temp.path());
    let reviewed = Inputs::inspect(&root).ok().unwrap();
    assert_eq!(reviewed.files.names().count(), 4);
    assert_eq!(reviewed.config, br#"{"title":"Owned Hugo proof"}"#);
    for extra in [
        "\n[module]\n",
        "\ntheme='some-theme'",
        "\ncontentDir = '../other'",
        "\n[security]\n",
    ] {
        fs::write(
            root.join("hugo.toml"),
            format!("title = 'Owned Hugo proof'{extra}"),
        )
        .unwrap();
        assert_eq!(
            Inputs::inspect(&root).err(),
            Some("blog_build_unsupported_config")
        );
    }
    fs::write(root.join("hugo.toml"), "title='Owned Hugo proof'").unwrap();
    fs::create_dir(root.join("config")).unwrap();
    assert_eq!(
        Inputs::inspect(&root).err(),
        Some("blog_build_unsupported_config")
    );
    assert!(!root.join("public").exists());
}

#[test]
fn rejects_a_changed_staged_executable_on_the_held_handle() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("hugo.exe");
    fs::write(&exe, b"unreviewed replacement").unwrap();
    let held = local_publish::open_regular(&exe).unwrap();
    assert!(runner::engine_image(&held).is_err());
    assert!(fs::write(&exe, b"another replacement").is_err());
}
