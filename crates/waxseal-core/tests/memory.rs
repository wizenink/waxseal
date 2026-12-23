//! Peak heap budget of the pipeline. WASM linear memory never shrinks, so whatever the
//! pipeline needs at its peak stays reserved in the worker until the worker is dropped.
//! On phones that memory competes with the camera app; keep the peak small and fixed.
//!
//! A counting global allocator measures the peak bytes allocated *inside* `mark` and
//! `analyze_image`, on top of the caller's RGBA buffer.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::Mutex;

use waxseal_core::{analyze_image, mark, Options, LEGACY_LAYOUT};

struct Counting;
static CURRENT: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = System.alloc(l);
        if !p.is_null() {
            let now = CURRENT.fetch_add(l.size(), SeqCst) + l.size();
            PEAK.fetch_max(now, SeqCst);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        System.dealloc(p, l);
        CURRENT.fetch_sub(l.size(), SeqCst);
    }
}

#[global_allocator]
static A: Counting = Counting;

/// Tests in this file run on parallel threads by default; the counters are global.
static SERIAL: Mutex<()> = Mutex::new(());

/// Peak bytes allocated while `f` runs, above what was live when it started.
fn peak_during(f: impl FnOnce()) -> usize {
    let base = CURRENT.load(SeqCst);
    PEAK.store(base, SeqCst);
    f();
    PEAK.load(SeqCst) - base
}

fn card(w: usize, h: usize) -> Vec<u8> {
    (0..w * h).flat_map(|i| [(i % 251) as u8, (i % 241) as u8, (i % 239) as u8, 255]).collect()
}

const MIB: usize = 1 << 20;

#[test]
fn mark_peak_is_two_planes() {
    let _g = SERIAL.lock().unwrap();
    // The export size: a 2000 px wide ID-1 card.
    let (w, h) = (2000, 1261);
    let mut px = card(w, h);
    let opts = Options { grayscale: false, ..Options::default() };
    let peak = peak_during(|| {
        mark(
            &mut px,
            w,
            h,
            "Inmobiliaria Sol | 23/12/2026 | ABCD-EFGH",
            7,
            9,
            LEGACY_LAYOUT,
            &[[0.1, 0.1, 0.2, 0.2]],
            &[],
            &opts,
        )
        .unwrap();
    });
    // Text mask + line mask (f32 each) = 8 bytes per pixel; the blur reuses one of them.
    let budget = w * h * 8 + 2 * MIB;
    assert!(
        peak <= budget,
        "mark peaked at {:.1} MiB, budget {:.1} MiB",
        peak as f64 / MIB as f64,
        budget as f64 / MIB as f64
    );
}

#[test]
fn analyze_peak_is_small() {
    let _g = SERIAL.lock().unwrap();
    let (w, h) = (2000, 1261);
    let px = card(w, h);
    let peak = peak_during(|| {
        analyze_image(&px, w, h, &[LEGACY_LAYOUT, 42]).unwrap();
    });
    // Works on downsampled luma planes, never on a full-size copy.
    assert!(peak <= 4 * MIB, "analyze peaked at {:.1} MiB", peak as f64 / MIB as f64);
}
