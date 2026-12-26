#[cfg(windows)]
fn main() {
    use std::{env, fs, path::PathBuf};

    println!("cargo:rerun-if-changed=assets/brand/yopo.ico");
    println!("cargo:rerun-if-changed=build.rs");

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

#[cfg(not(windows))]
fn main() {}
