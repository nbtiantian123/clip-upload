//! Manual check against a real MP4:
//!   CLIP_TEST_MP4=/path/to/file.mp4 cargo test --test inspect_real -- --ignored --nocapture

#[test]
#[ignore]
fn inspect_real_mp4() {
    let path = std::env::var("CLIP_TEST_MP4").expect("set CLIP_TEST_MP4");
    let out = clip_upload_native::inspect_file(&path);
    println!("{}", serde_json::to_string_pretty(&out).unwrap());
    assert_eq!(out["ok"], true);
}
