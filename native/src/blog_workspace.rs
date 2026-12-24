//! Offline site builders from ZiCode Studio Desktop 47c8d521 (MIT).
//! One worker owns one site. The launcher, never the browser, supplies its executable and storage.
use super::site;
use serde_json::{json, Value};
use std::path::Path;

mod astro_build;
mod hugo_build;
mod local_publish;
mod site_preview;

const OWNER: &str = "standalone";

pub(super) fn command(
    root: &Path,
    tool: &Path,
    storage: &Path,
    direct: bool,
    request: &Value,
) -> Result<Value, String> {
    let id = request["confirmationId"].as_str().unwrap_or_default();
    match request["action"].as_str() {
        Some("enginePrepare") => {
            let layout = site::Layout::at(root)?;
            let draft = if request["previewDraft"].as_bool() == Some(true) {
                Some(site_preview::Draft::inspect(
                    root,
                    request["path"].as_str(),
                    request["text"].as_str().map(str::to_owned),
                    request["expected"].as_str(),
                )?)
            } else {
                None
            };
            let tool = Some(tool.to_owned());
            let review = match layout {
                site::Layout::Astro => hugo_build::prepare_astro(OWNER, root, tool, draft, direct)?,
                site::Layout::Hugo(_) => hugo_build::prepare(OWNER, root, tool, draft)?,
            };
            Ok(json!(review))
        }
        Some("engineDiscard") => {
            hugo_build::discard(OWNER, root, id)?;
            Ok(json!(true))
        }
        Some("engineStart") => Ok(json!(hugo_build::start(OWNER, root, id, storage)?)),
        Some("engineStatus") => Ok(json!(hugo_build::status(OWNER, root)?)),
        Some("engineCancel") => Ok(json!(hugo_build::cancel(OWNER, root, id)?)),
        Some("engineOutput") => {
            let output = if request["previewDraft"].as_bool() == Some(true) {
                hugo_build::preview_output(OWNER, root, id)?
            } else {
                hugo_build::output(OWNER, root, id)?
            };
            Ok(json!(crate::process_command::working_directory(
                &output.path().join("public")
            )))
        }
        _ => Err("blog_invalid_request".into()),
    }
}

pub(super) fn shutdown() {
    hugo_build::detach(OWNER);
    hugo_build::shutdown();
}
