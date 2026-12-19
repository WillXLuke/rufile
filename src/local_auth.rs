use headers::HeaderMap;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use uuid::Uuid;

const SHADOW_PATH: &str = "/etc/shadow";
const SESSION_TTL: Duration = Duration::from_secs(SESSION_TTL_SECS);
const MAX_SESSIONS: usize = 1024;
const MAX_USERNAME_LEN: usize = 256;

pub const SESSION_COOKIE_NAME: &str = "rufile_admin_session";
pub const SESSION_TTL_SECS: u64 = 24 * 60 * 60;

struct Session {
    username: String,
    expires: Instant,
}

fn sessions() -> &'static Mutex<HashMap<String, Session>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Create a new random session token for an authenticated local user.
pub fn create_session(username: &str) -> String {
    let token = format!(
        "{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    );
    let now = Instant::now();
    let mut map = sessions().lock().unwrap_or_else(|e| e.into_inner());
    map.retain(|_, session| session.expires > now);
    if map.len() >= MAX_SESSIONS {
        map.clear();
    }
    map.insert(
        token.clone(),
        Session {
            username: username.to_string(),
            expires: now + SESSION_TTL,
        },
    );
    token
}

/// Return the username for a valid session token and extend its lifetime.
pub fn session_user(token: &str) -> Option<String> {
    let now = Instant::now();
    let mut map = sessions().lock().unwrap_or_else(|e| e.into_inner());
    match map.get_mut(token) {
        Some(session) if session.expires > now => {
            session.expires = now + SESSION_TTL;
            Some(session.username.clone())
        }
        Some(_) => {
            map.remove(token);
            None
        }
        None => None,
    }
}

pub fn destroy_session(token: &str) {
    sessions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(token);
}

/// Extract the admin session token from the request Cookie header(s).
pub fn extract_session_token(headers: &HeaderMap) -> Option<String> {
    for value in headers.get_all(hyper::header::COOKIE) {
        let Ok(value) = value.to_str() else {
            continue;
        };
        for part in value.split(';') {
            let part = part.trim();
            let Some((name, raw_value)) = part.split_once('=') else {
                continue;
            };
            if name.trim() == SESSION_COOKIE_NAME {
                let token = raw_value.trim().trim_matches('"');
                if !token.is_empty() {
                    return Some(token.to_string());
                }
            }
        }
    }
    None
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
        || username.len() > MAX_USERNAME_LEN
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

#[cfg(test)]
mod tests {
    use super::*;
    use headers::HeaderValue;

    #[test]
    fn test_constant_time_eq() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"ab"));
    }

    #[test]
    fn test_extract_session_token() {
        let mut headers = HeaderMap::new();
        headers.insert(
            hyper::header::COOKIE,
            HeaderValue::from_static("other=1; rufile_admin_session=abc123; foo=bar"),
        );
        assert_eq!(
            extract_session_token(&headers),
            Some("abc123".to_string())
        );

        let mut headers = HeaderMap::new();
        headers.insert(
            hyper::header::COOKIE,
            HeaderValue::from_static("other=1"),
        );
        assert_eq!(extract_session_token(&headers), None);
    }

    #[test]
    fn test_session_lifecycle() {
        let token = create_session("__rufile_test_user__");
        assert_eq!(
            session_user(&token),
            Some("__rufile_test_user__".to_string())
        );
        destroy_session(&token);
        assert_eq!(session_user(&token), None);
    }
}
