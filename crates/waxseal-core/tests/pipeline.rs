//! End-to-end: mark a synthetic card, push it through JPEG + resize, verify it's traceable.
//! Set `WAXSEAL_DUMP=/some/dir` to write the marked image for visual inspection.

use image::codecs::jpeg::{JpegDecoder, JpegEncoder};
use image::{imageops, DynamicImage, RgbaImage};
use waxseal_core::{analyze_image, derive, hamming, layout_key, mark, Options, LEGACY_LAYOUT};

const W: usize = 1000;
const H: usize = 631;

/// A busy, card-like synthetic scene: gradients, a "photo" blob, text-like bars, noise.
fn synthetic_card() -> Vec<u8> {
    let mut px = vec![0u8; W * H * 4];
    for y in 0..H {
        for x in 0..W {
            let (fx, fy) = (x as f32 / W as f32, y as f32 / H as f32);
            let mut v = 200.0 + 30.0 * (fx * 9.0).sin() * (fy * 6.0).cos();
            let (dx, dy) = (fx - 0.2, fy - 0.5);
            if dx * dx * 2.5 + dy * dy < 0.06 {
                v = 90.0 + 60.0 * (fx * 40.0).sin() * (fy * 33.0).sin();
            }
            if fx > 0.42 && (fy * 14.0).fract() < 0.35 && ((fx * 60.0).sin() > -0.3) {
                v -= 120.0;
            }
            v += ((x * 7919 + y * 104_729) % 17) as f32 - 8.0;
            let o = (y * W + x) * 4;
            px[o] = (v * 0.95).clamp(0.0, 255.0) as u8;
            px[o + 1] = (v * 0.9 + 10.0).clamp(0.0, 255.0) as u8;
            px[o + 2] = (v * 0.8 + 30.0).clamp(0.0, 255.0) as u8;
            px[o + 3] = 255;
        }
    }
    px
}

fn jpeg_roundtrip(px: &[u8], w: usize, h: usize, quality: u8) -> Vec<u8> {
    let rgb: Vec<u8> = px.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect();
    let mut buf = Vec::new();
    JpegEncoder::new_with_quality(&mut buf, quality)
        .encode(&rgb, w as u32, h as u32, image::ExtendedColorType::Rgb8)
        .unwrap();
    let dec = JpegDecoder::new(std::io::Cursor::new(buf)).unwrap();
    DynamicImage::from_decoder(dec).unwrap().to_rgba8().into_raw()
}

fn resize(px: &[u8], w: usize, h: usize, nw: usize, nh: usize) -> Vec<u8> {
    let img = RgbaImage::from_raw(w as u32, h as u32, px.to_vec()).unwrap();
    imageops::resize(&img, nw as u32, nh as u32, imageops::FilterType::Triangle).into_raw()
}

fn opts() -> Options {
    Options { grayscale: true, ..Options::default() }
}

const KEY: u64 = 0x1234_5678_9abc_def0;
const REDACT: [[f32; 4]; 1] = [[0.55, 0.78, 0.4, 0.15]];
const ANCHORS: [[f32; 4]; 2] = [[0.05, 0.25, 0.3, 0.5], [0.42, 0.1, 0.5, 0.6]];

#[test]
fn deterministic_for_same_seed_and_distinct_across_seeds() {
    let id = derive("ACME Bank", 1_765_000_000_000, &[3u8; 32]).unwrap();
    let text = format!("ACME BANK | 2026-12-17 | {}", id.short_id);
    let src = synthetic_card();
    let (mut a, mut b, mut c) = (src.clone(), src.clone(), src.clone());
    let ra = mark(&mut a, W, H, &text, id.seed, id.payload, KEY, &REDACT, &ANCHORS, &opts()).unwrap();
    let rb = mark(&mut b, W, H, &text, id.seed, id.payload, KEY, &REDACT, &ANCHORS, &opts()).unwrap();
    mark(&mut c, W, H, &text, id.seed ^ 1, id.payload, KEY, &REDACT, &ANCHORS, &opts()).unwrap();
    assert_eq!(a, b, "same inputs must give identical pixels");
    assert_eq!(ra, rb);
    let differing = a.iter().zip(&c).filter(|(x, y)| x != y).count();
    assert!(differing > a.len() / 10, "different seed should change geometry ({differing})");

    if let Ok(dir) = std::env::var("WAXSEAL_DUMP") {
        let rgb: Vec<u8> = a.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect();
        let f = std::fs::File::create(format!("{dir}/marked.jpg")).unwrap();
        JpegEncoder::new_with_quality(f, 90).encode(&rgb, W as u32, H as u32, image::ExtendedColorType::Rgb8).unwrap();
    }
}

#[test]
fn payload_and_phash_survive_jpeg_and_resize() {
    let id = derive("Inmobiliaria Sol", 1_765_123_456_789, &[9u8; 32]).unwrap();
    let mut px = synthetic_card();
    let report =
        mark(&mut px, W, H, "INMOBILIARIA SOL | 2026-12-17 | X", id.seed, id.payload, KEY, &REDACT, &ANCHORS, &opts())
            .unwrap();

    // Leak path: our JPEG export → recipient downsizes to 640 px → re-saves at q70.
    let exported = jpeg_roundtrip(&px, W, H, 90);
    let (nw, nh) = (640, 404);
    let leaked = jpeg_roundtrip(&resize(&exported, W, H, nw, nh), nw, nh, 70);

    let a = analyze_image(&leaked, nw, nh, &[KEY, LEGACY_LAYOUT]).unwrap();
    let bit_errors = hamming(a.payload, id.payload);
    assert!(bit_errors <= 2, "payload bit errors: {bit_errors}");
    assert!(a.payload_confidence > 0.5, "confidence {}", a.payload_confidence);
    assert!(hamming(a.phash, report.phash) <= 6, "phash drift {}", hamming(a.phash, report.phash));
    assert!(hamming(a.dhash, report.dhash) <= 8, "dhash drift {}", hamming(a.dhash, report.dhash));
}

#[test]
fn unmarked_image_reports_low_confidence() {
    let px = synthetic_card();
    let a = analyze_image(&px, W, H, &[KEY, LEGACY_LAYOUT]).unwrap();
    assert!(a.payload_confidence < 0.3, "confidence {}", a.payload_confidence);
}

#[test]
fn rejects_bad_buffers() {
    let mut px = vec![0u8; 10];
    assert!(mark(&mut px, 100, 100, "x", 1, 1, KEY, &[], &[], &Options::default()).is_err());
}

#[test]
#[ignore]
fn debug_stages() {
    let id = derive("Inmobiliaria Sol", 1_765_123_456_789, &[9u8; 32]).unwrap();
    let mut px = synthetic_card();
    mark(&mut px, W, H, "INMOBILIARIA SOL | 2026-12-17 | X", id.seed, id.payload, KEY, &REDACT, &ANCHORS, &opts())
        .unwrap();
    let show = |name: &str, p: &[u8], w, h| {
        let a = analyze_image(p, w, h, &[KEY, LEGACY_LAYOUT]).unwrap();
        println!("{name:>12}: errors {:2} conf {:.2}", hamming(a.payload, id.payload), a.payload_confidence);
    };
    show("raw", &px, W, H);
    let e = jpeg_roundtrip(&px, W, H, 90);
    show("jpeg90", &e, W, H);
    show("resize640", &resize(&e, W, H, 640, 404), 640, 404);
    show("resize1500", &resize(&e, W, H, 1500, 946), 1500, 946);
    show("jpeg70", &jpeg_roundtrip(&e, W, H, 70), W, H);
}

#[test]
fn malformed_rects_do_not_panic_and_negative_sizes_still_redact() {
    let mut px = synthetic_card();
    // Negative width/height: must cover the area to the left/above, not panic.
    let redact = [[0.6, 0.6, -0.2, -0.2], [2.0, 2.0, 1.0, 1.0], [-1.0, -1.0, 0.5, 0.5]];
    let anchors = [[f32::NAN, 0.0, 0.5, 0.5], [0.0, 0.0, f32::INFINITY, 1.0], [0.9, 0.9, -5.0, -5.0]];
    mark(
        &mut px,
        W,
        H,
        "TEST",
        1,
        2,
        KEY,
        &redact,
        &anchors,
        &Options { embed_payload: false, grain: false, ..opts() },
    )
    .unwrap();
    let (x, y) = ((0.5 * W as f32) as usize, (0.5 * H as f32) as usize);
    let p = &px[(y * W + x) * 4..(y * W + x) * 4 + 3];
    assert_eq!(p, [0x1c, 0x1c, 0x1c], "negative-size redaction must cover its area");
}

#[test]
fn non_finite_redaction_is_an_error_not_a_skip() {
    let mut px = synthetic_card();
    let err = mark(&mut px, W, H, "TEST", 1, 2, KEY, &[[f32::NAN, 0.1, 0.2, 0.2]], &ANCHORS, &opts());
    assert!(err.is_err());
}

#[test]
fn non_finite_options_fall_back_to_defaults() {
    let mut px = synthetic_card();
    let o = Options { intensity: f32::NAN, text_scale: f32::INFINITY, payload_strength: f32::NAN, ..opts() };
    mark(&mut px, W, H, "TEST", 1, 2, KEY, &REDACT, &ANCHORS, &o).unwrap();
    let mean = px.chunks_exact(4).map(|p| p[0] as f64).sum::<f64>() / (W * H) as f64;
    assert!(mean > 60.0, "image went dark (mean luma {mean:.1}): NaN leaked into the pixels");
}

#[test]
fn keyed_layout_needs_the_key() {
    let salt = [5u8; 32];
    let id = derive("Inmobiliaria Sol", 1_765_123_456_789, &salt).unwrap();
    let key = layout_key(&salt).unwrap();
    let mut px = synthetic_card();
    mark(&mut px, W, H, "INMOBILIARIA SOL | 17/12/2026 | X", id.seed, id.payload, key, &REDACT, &ANCHORS, &opts())
        .unwrap();
    let leaked = jpeg_roundtrip(&px, W, H, 80);

    let with_key = analyze_image(&leaked, W, H, &[key, LEGACY_LAYOUT]).unwrap();
    assert!(hamming(with_key.payload, id.payload) <= 2, "errors {}", hamming(with_key.payload, id.payload));
    assert!(with_key.payload_confidence > 0.5);

    // Without this vault's key (locked, or another vault) the mark reads as noise.
    for keys in [&[LEGACY_LAYOUT][..], &[layout_key(&[6u8; 32]).unwrap(), LEGACY_LAYOUT][..]] {
        let a = analyze_image(&leaked, W, H, keys).unwrap();
        assert!(a.payload_confidence < 0.3, "confidence without key {}", a.payload_confidence);
        assert!(hamming(a.payload, id.payload) > 12, "payload leaked without key");
    }
}

#[test]
fn legacy_layout_copies_still_read() {
    let id = derive("Inmobiliaria Sol", 1_765_123_456_789, &[5u8; 32]).unwrap();
    let mut px = synthetic_card();
    mark(&mut px, W, H, "X", id.seed, id.payload, LEGACY_LAYOUT, &REDACT, &ANCHORS, &opts()).unwrap();
    let leaked = jpeg_roundtrip(&px, W, H, 80);
    for keys in [&[LEGACY_LAYOUT][..], &[layout_key(&[5u8; 32]).unwrap(), LEGACY_LAYOUT][..]] {
        let a = analyze_image(&leaked, W, H, keys).unwrap();
        assert!(hamming(a.payload, id.payload) <= 2 && a.payload_confidence > 0.5);
    }
}
