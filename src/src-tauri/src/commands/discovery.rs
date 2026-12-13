use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Mutex,
};
use tauri::{AppHandle, Manager};

fn flm() -> Command {
    let mut cmd = Command::new(executable().unwrap_or_else(|| "flm".into()));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

fn executable() -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(if cfg!(windows) { "flm.exe" } else { "flm" }))
        .find(|p| p.is_file())
}

fn read(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn write(path: &Path, data: &Value) -> Result<(), String> {
    let tmp = path.with_extension("json.tmp");
    fs::create_dir_all(path.parent().unwrap())
        .and_then(|_| fs::write(&tmp, data.to_string()))
        .and_then(|_| fs::rename(tmp, path))
        .map_err(|e| e.to_string())
}

fn cache(app: &AppHandle, name: &str) -> PathBuf {
    app.path()
        .app_cache_dir()
        .expect("app cache directory")
        .join(name)
}

#[tauri::command]
pub fn startup_snapshot(app: AppHandle) -> Result<Value, String> {
    let path = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("config.json");
    let config = read(&path).filter(Value::is_object);
    Ok(json!({
        "readOnly":config.is_none() && path.try_exists().unwrap_or(true),
        "config":config,
        "installed":read(&cache(&app,"installed.json")),
        "hardware":read(&cache(&app,"hardware.json"))
    }))
}

#[tauri::command]
pub fn save_settings(app: AppHandle, config: Value) -> Result<(), String> {
    let path = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("config.json");
    write(&path, &config)
}

#[tauri::command]
pub async fn flm_version(app: AppHandle, force: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = cache(&app, "version.json");
        let exe = executable().ok_or("FLM missing")?;
        let stamp = json!([exe, exe.metadata().and_then(|m| m.modified()).ok()]);
        if !force {
            if let Some(old) = read(&path).filter(|v| v["stamp"] == stamp) {
                if let Some(version) = old["version"].as_str() {
                    return Ok(version.to_owned());
                }
            }
        }
        let output = flm().arg("--version").output().map_err(|e| e.to_string())?;
        let version = String::from_utf8_lossy(&output.stdout)
            .trim()
            .trim_start_matches("FLM ")
            .to_owned();
        if version.is_empty() {
            return Err("No FLM version".to_string());
        }
        let _ = write(&path, &json!({"stamp":stamp,"version":version}));
        Ok(version)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn names(output: &str) -> impl Iterator<Item = &str> {
    output
        .lines()
        .filter_map(|line| {
            line.trim_start_matches([' ', '\t', '-', '*', '+', '•', '>'])
                .split_whitespace()
                .next()
        })
        .filter(|s| {
            s.split_once(':')
                .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
        })
}

fn inventory(filter: &str) -> Result<Vec<String>, String> {
    let mut cmd = flm();
    cmd.args(["list", "--quiet"]);
    if filter != "all" {
        cmd.args(["--filter", filter]);
    }
    let out = cmd.output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).into_owned());
    }
    Ok(names(&String::from_utf8_lossy(&out.stdout))
        .map(str::to_owned)
        .collect())
}

static INVENTORY: Mutex<Option<(std::time::Instant, Vec<String>)>> = Mutex::new(None);

fn installed_models(force: bool) -> Result<Vec<String>, String> {
    let mut live = INVENTORY.lock().map_err(|e| e.to_string())?;
    // Share a startup probe with a simultaneous launch, but revalidate later launches.
    if !force {
        if let Some((at, models)) = live.as_ref() {
            if at.elapsed().as_secs() < 1 {
                return Ok(models.clone());
            }
        }
    }
    let models = inventory("installed")?;
    *live = Some((std::time::Instant::now(), models.clone()));
    Ok(models)
}

pub fn verify_model(model: &str) -> Result<(), String> {
    if model.is_empty() {
        return Ok(());
    }
    if !installed_models(false)?.iter().any(|m| m == model) {
        return Err(format!("Model is not installed: {model}"));
    }
    Ok(())
}

fn models(app: &AppHandle, filter: &str, directory: &str, force: bool) -> Result<Value, String> {
    if !matches!(filter, "installed" | "not-installed" | "all") {
        return Err("Invalid model filter".into());
    }
    let installed = filter == "installed";
    let items = if installed {
        installed_models(force)?
    } else {
        inventory(filter)?
    };
    let mut roots = Vec::new();
    let dir = Path::new(directory);
    if dir.is_absolute() && !directory.starts_with(r"\\") && dir.join("flm.exe").is_file() {
        roots.push(dir.to_owned());
    }
    if let Some(exe) = executable() {
        roots.push(exe.parent().unwrap().to_owned());
    }
    if let Ok(home) = app.path().home_dir() {
        roots.extend([home.join(".flm"), home.join(".config/flm")]);
    }
    roots.push(PathBuf::from(r"C:\Program Files\flm"));
    roots.dedup();
    let catalog = roots
        .iter()
        .find_map(|p| read(&p.join("model_list.json")))
        .unwrap_or_default();
    let mut result = Vec::new();
    for name in items {
        let (family, tag) = name.split_once(':').unwrap();
        let mut entry = catalog["models"][family][tag].clone();
        if let Some(fields) = entry.as_object_mut() {
            fields.retain(|key, _| {
                matches!(
                    key.as_str(),
                    "name"
                        | "url"
                        | "modified_at"
                        | "size"
                        | "footprint"
                        | "default_context_length"
                        | "max_context_length"
                        | "max_prefill_len"
                        | "vlm"
                        | "details"
                )
            });
        }
        if installed && entry["max_context_length"].is_null() {
            if let Some(folder) = entry["name"]
                .as_str()
                .filter(|s| !s.contains(['/', '\\', ':']) && *s != "..")
            {
                let limit = roots.iter().find_map(|p| {
                    let cfg = read(&p.join("models").join(folder).join("config.json"))?;
                    cfg["max_context_length"]
                        .as_u64()
                        .or_else(|| cfg["max_position_embeddings"].as_u64())
                });
                entry["max_context_length"] = json!(limit);
            }
        }
        result.push(json!({"name":name,"entry":entry}));
    }
    let result = Value::Array(result);
    if installed {
        let _ = write(&cache(app, "installed.json"), &result);
    }
    Ok(result)
}

#[tauri::command]
pub async fn list_models(
    app: AppHandle,
    filter: String,
    directory: String,
    force: bool,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || models(&app, &filter, &directory, force))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn memory_description(gb: f64) -> String {
    use windows_sys::Win32::System::SystemInformation::{GetSystemFirmwareTable, RSMB};
    let mut label = format!("{gb:.0} GB");
    // SAFETY: first query the required byte count, then supply that many bytes.
    let size = unsafe { GetSystemFirmwareTable(RSMB, 0, std::ptr::null_mut(), 0) };
    let mut data = vec![0u8; size as usize];
    if size < 8 || unsafe { GetSystemFirmwareTable(RSMB, 0, data.as_mut_ptr(), size) } != size {
        return label;
    }
    // Skip RawSMBIOSData header. Each formatted record ends with a NUL-pair terminated string table.
    let mut table = &data[8..];
    while table.len() >= 4 {
        let len = table[1] as usize;
        if len < 4 || len > table.len() {
            break;
        }
        if table[0] == 17 && len >= 23 && table[12..14] != [0, 0] {
            let mut speed = if len >= 34 {
                u16::from_le_bytes([table[32], table[33]])
            } else {
                0
            };
            if speed == 0 {
                speed = u16::from_le_bytes([table[21], table[22]]);
            }
            label.push_str(match table[18] {
                24 => " DDR3",
                26 => " DDR4",
                30 => " LPDDR4",
                31 => " LPDDR4X",
                34 => " DDR5",
                35 if speed >= 7500 => " LPDDR5X",
                35 => " LPDDR5",
                36 => " LPDDR5X",
                _ => "",
            });
            if speed != 0 && speed != u16::MAX {
                label.push_str(&format!(" @ {speed} MHz"));
            }
            break;
        }
        let Some(end) = table[len..].windows(2).position(|v| v == [0, 0]) else {
            break;
        };
        table = &table[len + end + 2..];
    }
    label
}

#[cfg(windows)]
fn hardware() -> Value {
    use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let cpu: String = hklm
        .open_subkey(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0")
        .ok()
        .and_then(|k| k.get_value("ProcessorNameString").ok())
        .unwrap_or_else(|| "Unknown".into());
    let (name, version) = hklm
        .open_subkey(
            r"SYSTEM\CurrentControlSet\Control\Class\{f01a9d53-3ff6-48d2-9f97-c8a7004be10c}",
        )
        .ok()
        .and_then(|class| {
            class.enum_keys().flatten().find_map(|id| {
                let key = class.open_subkey(id).ok()?;
                let name: String = key.get_value("DriverDesc").ok()?;
                let version: String = key.get_value("DriverVersion").ok()?;
                Some((name, version))
            })
        })
        .unwrap_or_default();
    let mut kb = 0;
    // SAFETY: Windows writes one u64 to this local variable.
    if unsafe {
        windows_sys::Win32::System::SystemInformation::GetPhysicallyInstalledSystemMemory(&mut kb)
    } == 0
    {
        let mut sys = sysinfo::System::new();
        sys.refresh_memory();
        kb = sys.total_memory() / 1024;
    }
    let gb = kb as f64 / 1048576.;
    json!({"cpu":cpu.trim(),"ram":memory_description(gb),"ramTotalBytes":kb*1024,
        "sharedMemory":format!("{:.1} GB (Max)",gb/2.),"sharedMemoryBytes":kb*512,
        "npuName":name,"npuDriver":version})
}

#[tauri::command]
pub async fn hardware_info(app: AppHandle) -> Result<Value, String> {
    #[cfg(windows)]
    {
        let info = hardware();
        let _ = write(&cache(&app, "hardware.json"), &info);
        Ok(info)
    }
    #[cfg(not(windows))]
    Err("Windows required".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn native_hardware() {
        let start = std::time::Instant::now();
        let info = hardware();
        println!(
            "Native hardware discovery {:?}, RAM {}, driver {}",
            start.elapsed(),
            info["ram"],
            info["npuDriver"]
        );
        assert!(info["ramTotalBytes"].as_u64().unwrap() > 0);
    }

    #[test]
    fn cache_roundtrip() {
        let path =
            std::env::temp_dir().join(format!("companion-cache-{}.json", std::process::id()));
        write(&path, &json!({"items":["old"]})).unwrap();
        write(&path, &json!({"items":["new"]})).unwrap();
        assert_eq!(read(&path).unwrap()["items"][0], "new");
        fs::remove_file(path).unwrap();
    }

    #[test]
    #[ignore = "requires installed FLM"]
    fn live_inventory() {
        let now = std::time::Instant::now();
        let models = inventory("installed").unwrap();
        println!("{} installed models in {:?}", models.len(), now.elapsed());
        assert!(models.iter().all(|name| name.contains(':')));
    }

    #[test]
    fn parse_inventory() {
        assert_eq!(
            names("Models:\r\n - test:e2b\r\n  - abc:1.7b  1GB").collect::<Vec<_>>(),
            ["test:e2b", "abc:1.7b"]
        );
    }
}
