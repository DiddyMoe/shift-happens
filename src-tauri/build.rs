macro_rules! desktop_commands {
    ($($name:ident $(($request:ty) -> $response:ty => $service:path $([$clock:ident])?)?,)*) => {
        const COMMANDS: &[&str] = &[$(stringify!($name)),*];
    };
}

include!("command_list.rs");

fn main() {
    println!("cargo:rerun-if-changed=migrations");
    println!("cargo:rerun-if-changed=command_list.rs");
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("Could not build the Shift Happens desktop configuration");
}
