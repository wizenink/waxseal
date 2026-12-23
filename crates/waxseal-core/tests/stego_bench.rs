//! Payload robustness benchmark on real card content. Ignored by default:
//! `WAXSEAL_CARDS=front.jpg,back.jpg cargo test --release --test stego_bench -- --ignored --nocapture`

use image::codecs::jpeg::{JpegDecoder, JpegEncoder};
use image::{imageops, DynamicImage, RgbaImage};
use waxseal_core::{__extract_with_clip, derive, hamming, mark, Options, LEGACY_LAYOUT};

fn jpeg(px: &[u8], w: usize, h: usize, q: u8) -> Vec<u8> {
    let img = RgbaImage::from_raw(w as u32, h as u32, px.to_vec()).unwrap();
    let mut buf = Vec::new();
    JpegEncoder::new_with_quality(&mut buf, q).encode_image(&DynamicImage::ImageRgba8(img).to_rgb8()).unwrap();
    DynamicImage::from_decoder(JpegDecoder::new(std::io::Cursor::new(buf)).unwrap()).unwrap().to_rgba8().into_raw()
}

fn resize(px: &[u8], w: usize, h: usize, nw: usize, nh: usize) -> Vec<u8> {
    let img = RgbaImage::from_raw(w as u32, h as u32, px.to_vec()).unwrap();
    imageops::resize(&img, nw as u32, nh as u32, imageops::FilterType::Triangle).into_raw()
}

type Distortion = fn(&[u8], usize, usize) -> (Vec<u8>, usize, usize);

#[test]
#[ignore]
fn stego_bench() {
    let paths = std::env::var("WAXSEAL_CARDS").expect("WAXSEAL_CARDS=a.jpg,b.jpg");
    let clips = [6.0f32, 8.0, 12.0, 16.0, 24.0, 1e9];
    let distortions: [(&str, Distortion); 5] = [
        ("jpeg90", |p, w, h| (jpeg(p, w, h, 90), w, h)),
        ("jpeg70", |p, w, h| (jpeg(p, w, h, 70), w, h)),
        ("jpeg50", |p, w, h| (jpeg(p, w, h, 50), w, h)),
        ("res50+j75", |p, w, h| {
            let (nw, nh) = (w / 2, h / 2);
            (jpeg(&resize(p, w, h, nw, nh), nw, nh, 75), nw, nh)
        }),
        ("res35+j60", |p, w, h| {
            let (nw, nh) = (w * 35 / 100, h * 35 / 100);
            (jpeg(&resize(p, w, h, nw, nh), nw, nh, 60), nw, nh)
        }),
    ];
    for path in paths.split(',') {
        let img = image::open(path).unwrap().to_rgba8();
        let (w, h) = (img.width() as usize, img.height() as usize);
        let base = img.into_raw();
        println!("\n{path} ({w}×{h})");
        for (dn, f) in &distortions {
            let mut errs = vec![0u32; clips.len()];
            let mut fails = vec![0u32; clips.len()];
            let mut conf = vec![0f32; clips.len()];
            let n = 24;
            for k in 0..n {
                let id = derive(&format!("recipient {k}"), 1_765_000_000_000 + k as u64, &[k as u8; 32]).unwrap();
                let mut px = base.clone();
                let opts = Options { grayscale: true, ..Options::default() };
                mark(
                    &mut px,
                    w,
                    h,
                    "RECIPIENT | 17/12/2026 | XXXX-XXXX",
                    id.seed,
                    id.payload,
                    LEGACY_LAYOUT,
                    &[],
                    &[],
                    &opts,
                )
                .unwrap();
                let (d, dw, dh) = f(&px, w, h);
                for (i, &c) in clips.iter().enumerate() {
                    let (p, cf) = __extract_with_clip(&d, dw, dh, LEGACY_LAYOUT, c);
                    let e = hamming(p, id.payload);
                    errs[i] += e;
                    fails[i] += (e > 6) as u32;
                    conf[i] += cf / n as f32;
                }
            }
            let row: Vec<String> = clips
                .iter()
                .enumerate()
                .map(|(i, c)| format!("clip {c:>4}: err {:>3} fail {:>2} conf {:.2}", errs[i], fails[i], conf[i]))
                .collect();
            println!("  {dn:>10} | {}", row.join(" | "));
        }
    }
}
