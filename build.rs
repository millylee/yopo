fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    for key in [
        "GITHUB_ACTIONS",
        "GITHUB_SHA",
        "GITHUB_REF",
        "GITHUB_REPOSITORY",
        "YOPO_RELEASE_TAG",
    ] {
        println!("cargo:rerun-if-env-changed={key}");
    }
    let var = |key| std::env::var(key).unwrap_or_default();
    let official = var("GITHUB_ACTIONS") == "true"
        && var("GITHUB_REPOSITORY").eq_ignore_ascii_case("millylee/yopo");
    let tag = format!("v{}", env!("CARGO_PKG_VERSION"));
    // A dry run can stamp the same version on a branch. Only an exact stable
    // tag built by the release workflow is a release, never a rehearsal or RC.
    let channel = if !official {
        "local"
    } else if var("GITHUB_REF") == format!("refs/tags/{tag}") && var("YOPO_RELEASE_TAG") == tag {
        "release"
    } else {
        "preview"
    };
    println!("cargo:rustc-env=YOPO_BUILD_CHANNEL={channel}");
    let commit = if official {
        var("GITHUB_SHA")
    } else {
        local_commit().unwrap_or_default()
    };
    let id = if matches!(commit.len(), 40 | 64) && commit.bytes().all(|c| c.is_ascii_hexdigit()) {
        &commit[..8]
    } else {
        ""
    };
    println!("cargo:rustc-env=YOPO_BUILD_ID={id}");
    #[cfg(windows)]
    embed_icon();
}

// Offline source archives do not require a checkout or an installed Git.
fn local_commit() -> Option<String> {
    if !std::path::Path::new(".git").exists() {
        return None;
    }
    fn git(args: &[&str]) -> Option<String> {
        let out = std::process::Command::new("git").args(args).output().ok()?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
    }
    let branch = git(&["symbolic-ref", "--quiet", "HEAD"]);
    for name in std::iter::once("HEAD").chain(branch.as_deref()) {
        if let Some(path) = git(&["rev-parse", "--git-path", name]) {
            println!("cargo:rerun-if-changed={path}");
        }
    }
    git(&["rev-parse", "--verify", "HEAD"])
}

#[cfg(windows)]
fn embed_icon() {
    use std::{env, fs, path::PathBuf};

    println!("cargo:rerun-if-changed=assets/brand/yopo.ico");

    // Cargo runs build scripts from the package root. The resource compiler
    // resolves this path relative to its current working directory.
    let resource_script =
        PathBuf::from(env::var_os("OUT_DIR").expect("Cargo sets OUT_DIR")).join("yopo.rc");
    fs::write(&resource_script, "1 ICON \"assets/brand/yopo.ico\"\n")
        .expect("write Yopo icon resource script");
    embed_resource::compile_for(&resource_script, ["yopo"], embed_resource::NONE)
        .manifest_required()
        .expect("embed Yopo Windows icon");
}
