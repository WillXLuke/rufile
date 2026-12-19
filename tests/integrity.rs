mod fixtures;
mod utils;

use fixtures::{server, Error, TestServer};
use reqwest::blocking::Client;
use rstest::rstest;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::Read;

fn sha256(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

fn sample_files() -> Vec<(String, Vec<u8>)> {
    let mut files = Vec::new();
    files.push(("integrity/empty.bin".to_string(), Vec::new()));
    files.push((
        "integrity/hello.txt".to_string(),
        b"hello from the integrity test\n".to_vec(),
    ));
    files.push((
        "integrity/nested/deep/notes.md".to_string(),
        "# Integrity\n\nUploaded, downloaded and zipped.\n"
            .as_bytes()
            .to_vec(),
    ));
    files.push((
        "integrity/中文 文件.txt".to_string(),
        "你好，Rufile 文件完整性测试\n".as_bytes().to_vec(),
    ));
    files.push((
        "integrity/raw.dat".to_string(),
        vec![0u8, 1, 2, 3, 0, 255, 254, 253, 128, 127],
    ));

    // Deterministic pseudo-random payload large enough to span many chunks
    // during upload and ZIP compression.
    let mut state = 0x1234_5678u32;
    let mut large = Vec::with_capacity(512 * 1024);
    for _ in 0..512 * 1024 {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        large.push((state >> 24) as u8);
    }
    files.push(("integrity/large.bin".to_string(), large));
    files
}

fn zip_entries(data: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, Error> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(data))?;
    let mut entries = BTreeMap::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name()?.to_string();
        let mut content = Vec::new();
        entry.read_to_end(&mut content)?;
        entries.insert(name, content);
    }
    Ok(entries)
}

#[rstest]
fn upload_download_and_zip_integrity(
    #[with(&["-A", "--allow-archive"])] server: TestServer,
) -> Result<(), Error> {
    let client = Client::new();
    let files = sample_files();

    // Upload a batch of files.
    for (path, content) in &files {
        let url = format!("{}{}", server.url(), utils::encode_uri(path));
        let resp = client.put(&url).body(content.clone()).send()?;
        assert!(
            resp.status().is_success(),
            "upload failed for {path}: {}",
            resp.status()
        );
    }

    // Download each file individually and compare hashes and bytes.
    for (path, expected) in &files {
        let url = format!("{}{}", server.url(), utils::encode_uri(path));
        let resp = client.get(&url).send()?;
        assert_eq!(resp.status(), 200, "download failed for {path}");
        let downloaded = resp.bytes()?.to_vec();
        assert_eq!(
            sha256(&downloaded),
            sha256(expected),
            "hash mismatch for {path}"
        );
        assert_eq!(&downloaded, expected, "content mismatch for {path}");
    }

    // Download the uploaded folder as a ZIP streamed from the server, track
    // zipping progress, then unzip and verify every file on the client side.
    let zid = "integritytest0123456789";
    let zip_url = format!("{}integrity/?zip&zid={}", server.url(), zid);
    let resp = client.get(&zip_url).send()?;
    assert_eq!(resp.status(), 200);
    assert_eq!(
        resp.headers().get("content-type").unwrap(),
        "application/zip"
    );
    let zip_bytes = resp.bytes()?.to_vec();

    let progress_url = format!("{}__rufile__/zip-progress/{}", server.url(), zid);
    let progress_text = client.get(&progress_url).send()?.text()?;
    let progress: serde_json::Value = serde_json::from_str(&progress_text)?;
    assert_eq!(progress["finished"], true);
    assert_eq!(progress["failed"], false);
    assert_eq!(progress["percent"], 100);
    assert_eq!(progress["files_done"], files.len());
    assert_eq!(progress["files_total"], files.len());
    let expected_total: u64 = files.iter().map(|(_, content)| content.len() as u64).sum();
    assert_eq!(progress["total_bytes"], expected_total);

    let unzipped = zip_entries(&zip_bytes)?;
    assert_eq!(
        unzipped.len(),
        files.len(),
        "unexpected ZIP entry count: {:?}",
        unzipped.keys().collect::<Vec<_>>()
    );
    for (path, expected) in &files {
        let relative = path.strip_prefix("integrity/").unwrap();
        let extracted = unzipped
            .get(relative)
            .unwrap_or_else(|| panic!("ZIP is missing {relative}"));
        assert_eq!(
            sha256(extracted),
            sha256(expected),
            "ZIP content hash mismatch for {relative}"
        );
        assert_eq!(extracted, expected, "ZIP content mismatch for {relative}");
    }

    Ok(())
}
