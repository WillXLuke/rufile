# Rufile

Rufile is a fork of [dufs](https://github.com/sigoden/dufs) — a distinctive
utility file server supporting static serving, uploading, searching, access
control, WebDAV and more, with a local-account admin panel and extra
file-management UI features.

| Public page (read-only) | Login page | Admin panel |
| --- | --- | --- |
| ![Public page](docs/screenshots/public-page.png) | ![Login page](docs/screenshots/login-page.png) | ![Admin panel](docs/screenshots/admin-panel.png) |

## Features

- **Read-only public site**: `GET /` lists files and allows downloads without
  authentication. Upload, delete, move and other write operations are rejected
  for anonymous visitors.
- **Separate login page**: `/admin` requires a session and redirects to
  `/admin/login`. Login validates credentials against local system accounts
  (`/etc/shadow` via system `libcrypt`, supporting yescrypt/SHA-crypt).
- **Session authentication**: successful login creates an in-memory session and
  sets an `HttpOnly; SameSite=Lax` cookie (`rufile_admin_session`, 24h sliding
  expiry). Logout (`POST /admin/logout`) invalidates the session and clears the
  cookie.
- **Admin panel**: supports multi-file and folder drag & drop uploads with
  percentage progress, creating folders, renaming/moving, deleting, checkbox
  selection with download/copy/cut/paste (recursive folder copy), copy-link
  buttons, parent-folder navigation and folder ZIP downloads with live zipping
  progress. File viewing and editing are intentionally omitted.
- **Responsive UI**: both the public page and admin panel work on mobile
  devices with a card-style file list.
- **Inherited features**: static file serving, download folders as ZIP,
  uploads, resumable/partial uploads/downloads, access control, HTTPS, WebDAV,
  search, custom assets and more.

## Install

### Debian packages (amd64 / arm64)

Prebuilt packages are published on the
[Releases page](https://github.com/WillXLuke/rufile/releases).

- `rufile_0.1.4_amd64.deb` (x86_64)
- `rufile_0.1.4_arm64.deb` (aarch64)

The package installs `/usr/bin/rufile`, the systemd unit `rufile.service`,
`/etc/default/rufile` and documentation. The postinst creates the `rufile`
system user/group and adds `rufile` to the `shadow` group so it can read
`/etc/shadow` for local-account login.

```sh
sudo dpkg -i rufile_0.1.4_<arch>.deb
sudo systemctl enable --now rufile
```

Default `/etc/default/rufile`:

```sh
RUFILE_SERVE_PATH=/downloads
RUFILE_BIND=0.0.0.0
RUFILE_PORT=5000
RUFILE_LOCAL_AUTH=true
```

### Build from source

Requires Rust (edition 2021):

```sh
cargo build --release
./target/release/rufile --version
```

### Docker

```sh
docker build -t rufile .
docker run -v "$PWD":/data -p 5000:5000 --rm rufile /data --local-auth
```

## Quick start

Enable the local-account admin panel with `--local-auth` (or
`RUFILE_LOCAL_AUTH=true`):

```sh
rufile /downloads --bind 0.0.0.0 --port 5000 --local-auth
```

- Public: `http://<host>:5000/` — read-only listing and downloads
- Admin login: `http://<host>:5000/admin/login` — sign in with a local Linux
  account
- Admin panel: `http://<host>:5000/admin`

The service account must be able to read `/etc/shadow`, for example by being a
member of the `shadow` group:

```sh
usermod -aG shadow rufile
```

> Credentials are sent unencrypted over plain HTTP. Use TLS
> (`--tls-cert`/`--tls-key`) or a trusted reverse proxy when serving over
> untrusted networks.

## Scripted uploads and deletes

Sign in once and reuse the session cookie:

```sh
curl -c cookies.txt -X POST \
  -d 'username=myuser&password=mypass' \
  http://localhost:5000/admin/login
curl -b cookies.txt -T file.bin http://localhost:5000/file.bin
curl -b cookies.txt -X DELETE http://localhost:5000/file.bin
```

Folder download as ZIP (with progress ID):

```sh
curl -o folder.zip "http://localhost:5000/myfolder/?zip&zid=myprogressid123"
curl "http://localhost:5000/__rufile__/zip-progress/myprogressid123"
```

## CLI

```
Rufile is a distinctive utility file server for the web - https://github.com/WillXLuke/rufile

Usage: rufile [OPTIONS] [serve-path]

Arguments:
  [serve-path]  Specific path to serve [default: .]

Options:
  -c, --config <file>             Specify configuration file
  -b, --bind <addrs>              Specify bind address or unix socket
  -p, --port <port>               Specify port to listen on [default: 5000]
      --path-prefix <path>        Specify a path prefix
      --hidden <value>            Hide paths from directory listings, e.g. tmp,*.log,*.lock
  -a, --auth <rules>              Add auth roles, e.g. user:pass@/dir1:rw,/dir2
      --local-auth                Use local system accounts (login page + sessions) to guard
                                  /admin and write operations
  -A, --allow-all                 Allow all operations
      --allow-upload              Allow upload files/folders
      --allow-delete              Allow delete files/folders
      --allow-search              Allow search files/folders
      --external-symlinks         Follow symlinks to targets outside the serve root
      --allow-archive             Allow download folders as archive file
      --allow-hash                Allow ?hash query to get file sha256 hash
      --enable-cors               Enable CORS, sets `Access-Control-Allow-Origin: *`
      --render-index              Serve index.html when requesting a directory
      --render-try-index          Serve index.html or directory listing otherwise
      --render-spa                Serve SPA (Single Page Application)
      --assets <path>             Override built-in assets directory
      --log-format <format>       Customize http log format
      --log-file <file>           File to save logs to, other than stdout/stderr
      --compress <level>          Zip compress level [default: low] [none, low, medium, high]
      --set <key=value>           Advanced settings, e.g. --set sort=mtime --set order=desc
                                  (`--set help` to list)
      --completions <shell>       Print shell completion script
      --tls-cert <path>           Path to an SSL/TLS certificate for HTTPS
      --tls-key <path>            Path to the SSL/TLS certificate's private key
  -h, --help                      Print help
  -V, --version                   Print version
```

## Environment variables

All options can be set using environment variables prefixed with `RUFILE_`:

```
[serve-path]                RUFILE_SERVE_PATH="."
    --config <file>         RUFILE_CONFIG=config.yaml
-b, --bind <addrs>          RUFILE_BIND=0.0.0.0
-p, --port <port>           RUFILE_PORT=5000
    --path-prefix <path>    RUFILE_PATH_PREFIX=/rufile
    --hidden <value>        RUFILE_HIDDEN=tmp,*.log,*.lock
-a, --auth <rules>          RUFILE_AUTH="admin:admin@/:rw|@/"
    --local-auth            RUFILE_LOCAL_AUTH=true
-A, --allow-all             RUFILE_ALLOW_ALL=true
    --allow-upload          RUFILE_ALLOW_UPLOAD=true
    --allow-delete          RUFILE_ALLOW_DELETE=true
    --allow-search          RUFILE_ALLOW_SEARCH=true
    --external-symlinks     RUFILE_EXTERNAL_SYMLINKS=true
    --allow-archive         RUFILE_ALLOW_ARCHIVE=true
    --allow-hash            RUFILE_ALLOW_HASH=true
    --enable-cors           RUFILE_ENABLE_CORS=true
    --render-index          RUFILE_RENDER_INDEX=true
    --render-try-index      RUFILE_RENDER_TRY_INDEX=true
    --render-spa            RUFILE_RENDER_SPA=true
    --assets <path>         RUFILE_ASSETS=./assets
    --log-format <format>   RUFILE_LOG_FORMAT=""
    --log-file <file>       RUFILE_LOG_FILE=./rufile.log
    --compress <level>      RUFILE_COMPRESS=low
    --set <key=value>       RUFILE_SET="sort=mtime,order=desc"
    --tls-cert <path>       RUFILE_TLS_CERT=cert.pem
    --tls-key <path>        RUFILE_TLS_KEY=key.pem
```

## Configuration file

Use `--config <path>` to load a YAML configuration file:

```yaml
serve-path: '/downloads'
bind: 0.0.0.0
port: 5000
path-prefix: /rufile
hidden:
  - tmp
  - '*.log'
  - '*.lock'
auth:
  - admin:admin@/:rw
  - user:pass@/src:rw,/share
  - '@/'  # According to the YAML spec, quoting is required.
local-auth: true
allow-all: false
allow-upload: true
allow-delete: true
allow-search: true
allow-archive: true
set:
  sort: name
  order: asc
  token-expiration: 3d
  digest-auth-timeout: 1h
  tokengen-secret: change-me-to-a-long-random-string
  nonce-secret: change-me-to-another-long-random-string
  upload-concurrency: 1
  edit-max-size: 4m
  resumable-upload-min-size: 20m
```

Environment variables `RUFILE_*` and CLI flags override configuration file
values. Run `rufile --set help` for advanced settings.

## Integrity test

`tests/integrity.rs` uploads a batch of files (empty, text, binary,
unicode-named, nested and 512 KB payloads), downloads them separately, downloads
the folder as a server-zipped archive with progress tracking, unzips it on the
client side and verifies every SHA-256 hash:

```sh
cargo test --test integrity
```

## Advanced settings

| key | default | description |
| --- | --- | --- |
| `sort` | `name` | Default directory listing sort: `name`, `mtime`, `size` |
| `order` | `asc` | Default directory listing order: `asc`, `desc` |
| `token-expiration` | `3d` | Share token expiration time |
| `digest-auth-timeout` | `1h` | Digest auth nonce timeout |
| `tokengen-secret` | none | Share token signing secret; random per start if omitted |
| `nonce-secret` | none | Digest auth nonce signing secret; random per start if omitted |
| `upload-concurrency` | `1` | Max concurrent browser uploads |
| `edit-max-size` | `4m` | Max editable text file size |
| `resumable-upload-min-size` | `20m` | Min size to retain failed uploads for resuming |
| `search-max-results` | `0` | Max search results returned; `0` for unlimited |
| `search-max-entries` | `0` | Max directory entries visited by a search; `0` for unlimited |
| `search-timeout` | `0` | Max search duration; `0` for unlimited |
| `max-connections` | `1024` | Max simultaneous connections across all listeners; `0` for unlimited |
| `header-read-timeout` | `30s` | Max duration to detect protocol and read HTTP/1 request headers; `0` to disable |
| `tls-handshake-timeout` | `10s` | Max duration of TLS handshake; `0` to disable |

Durations use units `ms`/`s`/`m`/`h`/`d` and may be combined, e.g. `3d`, `8h`, `5m30s`.
Sizes use units `b`/`k`/`m`/`g`/`t` (1024-based), e.g. `4m`, `20m`, `1g`.
Search limits are disabled by default. When a configured limit is reached, the search stops immediately and responses mark the result as possibly incomplete (`search_truncated` / `search_truncated_reason` in JSON and embedded page data, `X-Rufile-Search-Truncated` header, and a notice in the UI).

Advanced keys must be placed under `set:` in the configuration file; using them as top-level keys is reported as an error.

Request query parameters such as `?sort=size&order=desc` still override the configured sort default for that request.

## License

Rufile is a fork of [dufs](https://github.com/sigoden/dufs). The original dufs
copyright and license notices are preserved in the repository.

Rufile is available under the terms of either the MIT License or the Apache
License 2.0, at your option. See `LICENSE-MIT` and `LICENSE-APACHE` for details.
