use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct NpuStats {
    pub usage: f64,
    pub memory_used: f64,
    pub memory_total: f64,
}

#[cfg(windows)]
pub fn get_npu_stats() -> Result<NpuStats, String> {
    use std::{mem::size_of, ptr::null_mut};
    use windows_sys::{core::w, Win32::System::Performance::*};
    // PDH returns an array and trailing strings in a single caller-owned buffer.
    fn maximum(counter: PDH_HCOUNTER) -> f64 {
        let (mut bytes, mut count) = (0, 0);
        // SAFETY: the handle belongs to the open query below. Allocate the requested
        // byte count with item alignment and only read valid double samples.
        unsafe {
            if PdhGetFormattedCounterArrayW(
                counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                null_mut(),
            ) != PDH_MORE_DATA
            {
                return 0.;
            }
            let mut items = vec![
                PDH_FMT_COUNTERVALUE_ITEM_W::default();
                (bytes as usize).div_ceil(size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>())
            ];
            if PdhGetFormattedCounterArrayW(
                counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                items.as_mut_ptr(),
            ) != 0
            {
                return 0.;
            }
            items
                .iter()
                .take(count as usize)
                .filter(|v| v.FmtValue.CStatus <= 1)
                .map(|v| v.FmtValue.Anonymous.doubleValue)
                .fold(0., f64::max)
        }
    }
    let (mut query, mut engine, mut memory) = (null_mut(), null_mut(), null_mut());
    // SAFETY: paths are static UTF-16 strings. Counter handles live until query close.
    unsafe {
        if PdhOpenQueryW(null_mut(), 0, &mut query) != 0 {
            return Err("Cannot open PDH query".into());
        }
        let has_engine = PdhAddEnglishCounterW(
            query,
            w!(r"\GPU Engine(*)\Utilization Percentage"),
            0,
            &mut engine,
        ) == 0;
        let has_memory = PdhAddEnglishCounterW(
            query,
            w!(r"\GPU Adapter Memory(*)\Dedicated Usage"),
            0,
            &mut memory,
        ) == 0;
        PdhCollectQueryData(query);
        std::thread::sleep(std::time::Duration::from_millis(250));
        PdhCollectQueryData(query);
        let usage = if has_engine {
            maximum(engine).min(100.)
        } else {
            0.
        };
        let memory_used = if has_memory {
            maximum(memory) / 1073741824.
        } else {
            0.
        };
        PdhCloseQuery(query);
        Ok(NpuStats {
            usage,
            memory_used,
            memory_total: 0.,
        })
    }
}

#[cfg(not(windows))]
pub fn get_npu_stats() -> Result<NpuStats, String> {
    Err("NPU stats only available on Windows".to_string())
}

#[tauri::command]
pub async fn get_npu_info() -> Result<NpuStats, String> {
    tauri::async_runtime::spawn_blocking(get_npu_stats)
        .await
        .map_err(|e| e.to_string())?
}
