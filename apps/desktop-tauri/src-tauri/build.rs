fn main() {
    tauri_build::build();
    embed_test_windows_manifest();
}

/// 测试二进制也要能加载：直调 tauri 命令层（tauri::test::mock_app → Builder/tao/muda/rfd）
/// 会拉进 comctl32 的 v6-only 导入（TaskDialogIndirect / SetWindowSubclass /
/// RemoveWindowSubclass / DefSubclassProc——v5.82 全都没有），而无 manifest 的测试 exe
/// 会解析到 comctl32 5.82 → STATUS_ENTRYPOINT_NOT_FOUND 进程起不来。
/// tauri-build 的 Common-Controls v6 manifest 只经 `rustc-link-arg-bins` 嵌进主程序，
/// 测试目标收不到——这里用 `rustc-link-arg-tests` 给测试目标补嵌同一份依赖声明
/// （实测 rustc 对 MSVC 目标默认已传 /MANIFEST:EMBED，/MANIFESTINPUT 即并入合并清单）。
fn embed_test_windows_manifest() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    // 与 tauri-build 2.7.4 windows-app-manifest.xml 同内容（Common-Controls v6 依赖声明）
    const MANIFEST_XML: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
</assembly>
"#;
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR");
    let manifest_path = std::path::Path::new(&out_dir).join("test-common-controls.manifest");
    std::fs::write(&manifest_path, MANIFEST_XML).expect("write test manifest");
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
    println!("cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}", manifest_path.display());
}
