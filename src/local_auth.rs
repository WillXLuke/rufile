use anyhow::Result;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use headers::HeaderValue;
use hyper::{header::WWW_AUTHENTICATE, StatusCode};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::server::Response;

const SHADOW_PATH: &str = "/etc/shadow";
const CACHE_TTL: Duration = Duration::from_secs(300);
const MAX_CACHE_ENTRIES: usize = 256;
const BASIC_CHALLENGE: &str = "Basic realm=\"Dufs Admin\", charset=\"UTF-8\"";

/// Cached successful authentications. Only a SHA-256 digest of the credentials
/// is kept, never the password itself.
struct AuthCache {
    entries: HashMap<String, Instant>,
}

impl AuthCache {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
        }
    }
}

fn cache() -> &'static Mutex<AuthCache> {
    static CACHE: OnceLock<Mutex<AuthCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(AuthCache::new()))
}

fn cache_is_valid(key: &str) -> bool {
    let now = Instant::now();
    let mut cache = cache().lock().unwrap_or_else(|e| e.into_inner());
    match cache.entries.get(key) {
        Some(expires) if *expires > now => true,
        Some(_) => {
            cache.entries.remove(key);
            false
        }
        None => false,
    }
}

fn cache_store(key: String) {
    let now = Instant::now();
    let mut cache = cache().lock().unwrap_or_else(|e| e.into_inner());
    cache.entries.retain(|_, expires| *expires > now);
    if cache.entries.len() >= MAX_CACHE_ENTRIES {
        cache.entries.clear();
    }
    cache.entries.insert(key, now + CACHE_TTL);
}

fn cache_key(username: &str, password: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(username.as_bytes());
    hasher.update([0u8]);
    hasher.update(password.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn parse_basic_authorization(value: &str) -> Option<(String, String)> {
    let value = value.trim();
    let (scheme, rest) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("basic") {
        return None;
    }
    let decoded = STANDARD.decode(rest.trim()).ok()?;
    let decoded = String::from_utf8(decoded).ok()?;
    let (username, password) = decoded.split_once(':')?;
    Some((username.to_string(), password.to_string()))
}

fn parse_basic_header(header: &HeaderValue) -> Option<(String, String)> {
    parse_basic_authorization(header.to_str().ok()?)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(unix)]
fn crypt_password(password: &str, salt: &str) -> Option<String> {
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_char, c_void};

    type CryptFn = unsafe extern "C" fn(*const c_char, *const c_char) -> *const c_char;

    static CRYPT_FN: OnceLock<Option<CryptFn>> = OnceLock::new();
    static CRYPT_LOCK: Mutex<()> = Mutex::new(());

    // `crypt` returns a pointer to a static buffer and is not reentrant, so
    // serialize calls. The function pointer is resolved once via dlopen so the
    // binary does not need a build-time link dependency on libxcrypt.
    let crypt = *CRYPT_FN.get_or_init(|| unsafe {
        for lib in ["libcrypt.so.1", "libcrypt.so"] {
            let Ok(name) = CString::new(lib) else {
                continue;
            };
            let handle = libc::dlopen(name.as_ptr(), libc::RTLD_LAZY);
            if handle.is_null() {
                continue;
            }
            let Ok(sym) = CString::new("crypt") else {
                continue;
            };
            let ptr = libc::dlsym(handle, sym.as_ptr());
            if !ptr.is_null() {
                return Some(std::mem::transmute::<*mut c_void, CryptFn>(ptr));
            }
        }
        None
    });
    let crypt = crypt?;
    let pw = CString::new(password).ok()?;
    let salt = CString::new(salt).ok()?;
    let _guard = CRYPT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let out = unsafe { crypt(pw.as_ptr(), salt.as_ptr()) };
    if out.is_null() {
        return None;
    }
    let out = unsafe { CStr::from_ptr(out) };
    Some(out.to_string_lossy().into_owned())
}

#[cfg(not(unix))]
fn crypt_password(_password: &str, _salt: &str) -> Option<String> {
    None
}

fn current_days() -> Option<u64> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs() / 86400)
}

/// Read the password hash for `username` from /etc/shadow and reject locked,
/// empty, or expired entries.
fn shadow_hash(username: &str) -> Option<String> {
    if username.is_empty()
        || username.len() > 256
        || username.contains([':', '\n', '\r', '\0', '/'])
    {
        return None;
    }
    let contents = std::fs::read_to_string(SHADOW_PATH).ok()?;
    let prefix = format!("{username}:");
    for line in contents.lines() {
        let Some(rest) = line.strip_prefix(&prefix) else {
            continue;
        };
        let fields: Vec<&str> = rest.split(':').collect();
        let hash = *fields.first()?;
        if hash.is_empty() || hash.starts_with('!') || hash.starts_with('*') {
            return None;
        }
        // Fields after the hash: lastchg, min, max, warn, inactive, expire, reserved.
        let expire_field = fields.get(6).copied().unwrap_or("");
        if let Ok(expire) = expire_field.parse::<u64>() {
            if expire > 0 {
                if let Some(days) = current_days() {
                    if days >= expire {
                        return None;
                    }
                }
            }
        }
        return Some(hash.to_string());
    }
    None
}

pub fn verify_local_user(username: &str, password: &str) -> bool {
    let Some(hash) = shadow_hash(username) else {
        return false;
    };
    let Some(computed) = crypt_password(password, &hash) else {
        return false;
    };
    constant_time_eq(computed.as_bytes(), hash.as_bytes())
}

/// Validate HTTP Basic credentials against local system accounts.
/// Returns the authenticated username on success.
pub async fn authenticate(authorization: Option<&HeaderValue>) -> Option<String> {
    let header = authorization?;
    let (username, password) = parse_basic_header(header)?;
    if username.is_empty() || password.is_empty() {
        return None;
    }
    let key = cache_key(&username, &password);
    if cache_is_valid(&key) {
        return Some(username);
    }
    let check_user = username.clone();
    let ok = tokio::task::spawn_blocking(move || verify_local_user(&check_user, &password))
        .await
        .unwrap_or(false);
    if ok {
        cache_store(key);
        Some(username)
    } else {
        log::debug!("Local authentication failed for user `{username}`");
        None
    }
}

/// Answer 401 with an HTTP Basic challenge. Browsers show their native
/// credential dialog when this is returned for `/admin`.
pub fn challenge_basic(res: &mut Response) -> Result<()> {
    res.headers_mut().insert(
        WWW_AUTHENTICATE,
        HeaderValue::from_static(BASIC_CHALLENGE),
    );
    *res.status_mut() = StatusCode::UNAUTHORIZED;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_basic_authorization() {
        let token = STANDARD.encode("durian:DurianE1");
        assert_eq!(
            parse_basic_authorization(&format!("Basic {token}")),
            Some(("durian".to_string(), "DurianE1".to_string()))
        );
        assert!(parse_basic_authorization(&format!("basic {token}")).is_some());
        assert!(parse_basic_authorization("Bearer abc").is_none());
        assert!(parse_basic_authorization("Basic !!!").is_none());
        assert!(parse_basic_authorization("Basic").is_none());
        let no_colon = STANDARD.encode("durian");
        assert!(parse_basic_authorization(&format!("Basic {no_colon}")).is_none());
    }

    #[test]
    fn test_constant_time_eq() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
    }

    #[test]
    fn test_cache_key_does_not_leak_password() {
        let key = cache_key("durian", "secret");
        assert!(!key.contains("secret"));
        assert_eq!(key.len(), 64);
    }
}
