(function () {
  "use strict";

  const baseMeta = document.querySelector('meta[name="rufile-base"]');
  const BASE = baseMeta ? baseMeta.content : "/";
  const ADMIN_BASE = BASE + "admin";
  const $crumbs = document.getElementById("crumbs");
  const $list = document.getElementById("list");
  const $empty = document.getElementById("empty");
  const $status = document.getElementById("status");
  const $dropzone = document.getElementById("dropzone");
  const $dropOverlay = document.getElementById("drop-overlay");
  const $uploadInput = document.getElementById("upload-input");
  const $selectAll = document.getElementById("select-all");
  const $selectAllMobile = document.getElementById("select-all-mobile");
  const $btnDownloadSelected = document.getElementById("btn-download-selected");
  const $btnCopy = document.getElementById("btn-copy");
  const $btnCut = document.getElementById("btn-cut");
  const $btnPaste = document.getElementById("btn-paste");
  const $btnDeleteSelected = document.getElementById("btn-delete-selected");

  let state = { path: "", entries: [] };
  let selected = new Set();
  let clipboard = null;

  const ICON_DIR = `<svg width="16" height="16" viewBox="0 0 14 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M13 4H7V3c0-.66-.31-1-1-1H1c-.55 0-1 .45-1 1v10c0 .55.45 1 1 1h12c.55 0 1-.45 1-1V5c0-.55-.45-1-1-1zM6 4H1V3h5v1z"/></svg>`;
  const ICON_LINK = `<svg width="16" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M8.5 1H1c-.55 0-1 .45-1 1v12c0 .55.45 1 1 1h10c.55 0 1-.45 1-1V4.5L8.5 1zM11 14H1V2h7l3 3v9z"/></svg>`;
  const ICON_FILE = `<svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M6 5H2V4h4v1zM2 8h7V7H2v1zm0 2h7V9H2v1zm0 2h7v-1H2v1zm10-7.5V14c0 .55-.45 1-1 1H1c-.55 0-1-.45-1-1V2c0-.55.45-1 1-1h7.5L12 4.5zM11 5L8 2H1v12h10V5z"/></svg>`;

  function encodePath(path) {
    return path
      .split("/")
      .filter((part) => part.length > 0)
      .map(encodeURIComponent)
      .join("/");
  }

  function joinPath(dir, name) {
    return dir ? `${dir}/${name}` : name;
  }

  function publicUrl(path, isDir) {
    const encoded = encodePath(path);
    let url = BASE + encoded;
    if (isDir && encoded) {
      url += "/";
    }
    return url;
  }

  function adminUrl(path) {
    const encoded = encodePath(path);
    return `${ADMIN_BASE}${encoded ? "/" + encoded : ""}`;
  }

  function dirListingUrl(path) {
    const encoded = encodePath(path);
    return `${BASE}${encoded ? encoded + "/" : ""}?json`;
  }

  function setStatus(message, kind) {
    $status.textContent = message || "";
    $status.className = "status" + (kind ? ` ${kind}` : "");
  }

  function isDirEntry(entry) {
    return entry.path_type === "Dir" || entry.path_type === "SymlinkDir";
  }

  function formatSize(size) {
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = Number(size) || 0;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index++;
    }
    if (index === 0) {
      return `${value} ${units[index]}`;
    }
    return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[index]}`;
  }

  function formatMtime(mtime) {
    if (!mtime) {
      return "";
    }
    const date = new Date(mtime);
    if (Number.isNaN(date.getTime())) {
      return "";
    }
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
      date.getHours()
    )}:${pad(date.getMinutes())}`;
  }

  function makeButton(text, className, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.textContent = text;
    button.addEventListener("click", onClick);
    return button;
  }

  function renderCrumbs() {
    $crumbs.textContent = "";
    const parts = state.path ? state.path.split("/") : [];

    const rootLink = document.createElement("a");
    rootLink.href = "#";
    rootLink.textContent = "Root";
    rootLink.addEventListener("click", (event) => {
      event.preventDefault();
      load("");
    });
    $crumbs.appendChild(rootLink);

    let accumulated = "";
    for (const part of parts) {
      const sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "/";
      $crumbs.appendChild(sep);
      accumulated = joinPath(accumulated, part);
      const target = accumulated;
      const link = document.createElement("a");
      link.href = "#";
      link.textContent = part;
      link.addEventListener("click", (event) => {
        event.preventDefault();
        load(target);
      });
      $crumbs.appendChild(link);
    }
  }

  function randomToken() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function renderList() {
    $list.textContent = "";
    const entries = [...state.entries].sort((a, b) => {
      const dirA = isDirEntry(a) ? 0 : 1;
      const dirB = isDirEntry(b) ? 0 : 1;
      if (dirA !== dirB) {
        return dirA - dirB;
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });

    if (state.path) {
      const parentPath = state.path.includes("/")
        ? state.path.slice(0, state.path.lastIndexOf("/"))
        : "";
      const tr = document.createElement("tr");
      tr.className = "parent-row";

      const selectTd = document.createElement("td");
      selectTd.className = "col-select";
      tr.appendChild(selectTd);

      const parentNameTd = document.createElement("td");
      const parentWrap = document.createElement("div");
      parentWrap.className = "name-cell";
      const parentIcon = document.createElement("span");
      parentIcon.className = "icon";
      parentIcon.innerHTML = ICON_DIR;
      parentWrap.appendChild(parentIcon);
      const parentLink = document.createElement("a");
      parentLink.href = "#";
      parentLink.textContent = "..";
      parentLink.title = "Parent folder";
      parentLink.addEventListener("click", (event) => {
        event.preventDefault();
        load(parentPath);
      });
      parentWrap.appendChild(parentLink);
      parentNameTd.className = "col-name-cell";
      parentNameTd.appendChild(parentWrap);
      tr.appendChild(parentNameTd);
      const parentMtime = document.createElement("td");
      parentMtime.className = "col-mtime-cell";
      tr.appendChild(parentMtime);
      const parentSize = document.createElement("td");
      parentSize.className = "col-size-cell";
      tr.appendChild(parentSize);
      const parentActions = document.createElement("td");
      parentActions.className = "col-actions-cell";
      tr.appendChild(parentActions);
      $list.appendChild(tr);
    }

    if (entries.length === 0) {
      $empty.classList.remove("hidden");
      updateSelectionUi();
      return;
    }
    $empty.classList.add("hidden");

    for (const entry of entries) {
      const dir = isDirEntry(entry);
      const fullPath = joinPath(state.path, entry.name);
      const tr = document.createElement("tr");

      const selectTd = document.createElement("td");
      selectTd.className = "col-select";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "row-select";
      checkbox.checked = selected.has(fullPath);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          selected.add(fullPath);
        } else {
          selected.delete(fullPath);
        }
        updateSelectionUi();
      });
      selectTd.appendChild(checkbox);
      tr.appendChild(selectTd);

      const nameTd = document.createElement("td");
      nameTd.className = "col-name-cell";
      const nameWrap = document.createElement("div");
      nameWrap.className = "name-cell";
      const icon = document.createElement("span");
      icon.className = "icon";
      if (entry.path_type === "SymlinkDir" || entry.path_type === "SymlinkFile") {
        icon.innerHTML = ICON_LINK;
      } else if (dir) {
        icon.innerHTML = ICON_DIR;
      } else {
        icon.innerHTML = ICON_FILE;
      }
      nameWrap.appendChild(icon);

      if (dir) {
        const link = document.createElement("a");
        link.href = "#";
        link.textContent = entry.name;
        link.title = "Open folder";
        link.addEventListener("click", (event) => {
          event.preventDefault();
          load(fullPath);
        });
        nameWrap.appendChild(link);
      } else {
        const link = document.createElement("a");
        link.href = publicUrl(fullPath, false);
        link.textContent = entry.name;
        link.title = "Download file";
        link.download = entry.name;
        nameWrap.appendChild(link);
      }
      nameTd.appendChild(nameWrap);
      tr.appendChild(nameTd);

      const mtimeTd = document.createElement("td");
      mtimeTd.className = "mtime col-mtime-cell";
      mtimeTd.textContent = formatMtime(entry.mtime);
      tr.appendChild(mtimeTd);

      const sizeTd = document.createElement("td");
      sizeTd.className = "size col-size-cell";
      if (dir) {
        const count = Number(entry.size) || 0;
        sizeTd.textContent = `${count} ${count === 1 ? "item" : "items"}`;
        sizeTd.title = "Number of items in folder";
      } else {
        sizeTd.textContent = formatSize(entry.size);
      }
      tr.appendChild(sizeTd);

      const actionsTd = document.createElement("td");
      actionsTd.className = "col-actions-cell";
      const actions = document.createElement("div");
      actions.className = "actions";

      if (dir) {
        actions.appendChild(
          makeButton("Download", "btn small", () =>
            downloadFolderZip(entry, fullPath)
          )
        );
      } else {
        const download = document.createElement("a");
        download.className = "btn small";
        download.href = publicUrl(fullPath, false);
        download.download = entry.name;
        download.textContent = "Download";
        actions.appendChild(download);
      }
      actions.appendChild(
        makeButton("Copy link", "btn small", () => copyLink(fullPath, dir))
      );
      actions.appendChild(
        makeButton("Rename", "btn small", () => renameEntry(entry, fullPath))
      );
      actions.appendChild(
        makeButton("Delete", "btn small danger", () => deleteEntry(entry, fullPath))
      );

      actionsTd.appendChild(actions);
      tr.appendChild(actionsTd);
      $list.appendChild(tr);
    }
    updateSelectionUi();
  }

  function fetchUrl(url) {
    // Resolve against the clean origin so a page opened via a URL containing
    // credentials (user:pass@host) can still issue fetch requests.
    return new URL(url, window.location.origin).href;
  }

  async function load(path) {
    setStatus("Loading...");
    try {
      const res = await fetch(fetchUrl(dirListingUrl(path)), { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      state = { path, entries: Array.isArray(data.paths) ? data.paths : [] };
      selected.clear();
      renderCrumbs();
      renderList();
      setStatus("");
    } catch (error) {
      setStatus(`Failed to load folder: ${error.message}`, "error");
    }
  }

  async function apiRequest(url, options) {
    const res = await fetch(
      fetchUrl(url),
      Object.assign({ credentials: "same-origin" }, options || {})
    );
    if (res.status === 401) {
      window.location.href = `${BASE}admin/login`;
      throw new Error("Authentication required");
    }
    if (!res.ok) {
      let message = `HTTP ${res.status} ${res.statusText}`;
      try {
        const body = await res.json();
        if (body && body.error) {
          message = body.error;
        }
      } catch (_error) {
        // not JSON
      }
      throw new Error(message);
    }
    return res;
  }

  function validName(name) {
    if (!name || !name.trim()) {
      return false;
    }
    if (name === "." || name === ".." || name.includes("/") || name.includes("\0")) {
      return false;
    }
    return true;
  }

  function updateSelectionUi() {
    const rows = Array.from(document.querySelectorAll(".row-select"));
    const checked = rows.filter((row) => row.checked).length;
    const allChecked = rows.length > 0 && checked === rows.length;
    const partial = checked > 0 && checked < rows.length;
    if ($selectAll) {
      $selectAll.checked = allChecked;
      $selectAll.indeterminate = partial;
      $selectAll.disabled = rows.length === 0;
    }
    if ($selectAllMobile) {
      $selectAllMobile.checked = allChecked;
      $selectAllMobile.indeterminate = partial;
      $selectAllMobile.disabled = rows.length === 0;
    }
    $btnDownloadSelected.disabled = selected.size === 0;
    $btnCopy.disabled = selected.size === 0;
    $btnCut.disabled = selected.size === 0;
    $btnPaste.disabled = !clipboard || clipboard.items.length === 0;
    $btnDeleteSelected.disabled = selected.size === 0;
  }

  function selectedEntries() {
    return state.entries
      .filter((entry) => selected.has(joinPath(state.path, entry.name)))
      .map((entry) => ({
        name: entry.name,
        path: joinPath(state.path, entry.name),
        isDir: isDirEntry(entry),
      }));
  }

  function copySelection(mode) {
    const items = selectedEntries();
    if (items.length === 0) {
      return;
    }
    clipboard = { mode, items };
    selected.clear();
    renderList();
    setStatus(
      `${mode === "copy" ? "Copied" : "Cut"} ${items.length} item(s). Open the destination folder and click Paste.`
    );
  }

  async function copyEntryRecursive(srcPath, destPath, isDir) {
    if (isDir) {
      setStatus(`Copying folder ${srcPath}...`);
      try {
        await apiRequest(adminUrl(destPath), { method: "MKCOL" });
      } catch (_error) {
        // destination folder may already exist
      }
      const res = await fetch(fetchUrl(dirListingUrl(srcPath)), {
        cache: "no-store",
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      for (const child of data.paths || []) {
        const childIsDir = isDirEntry(child);
        await copyEntryRecursive(
          joinPath(srcPath, child.name),
          joinPath(destPath, child.name),
          childIsDir
        );
      }
    } else {
      setStatus(`Copying ${srcPath}...`);
      const res = await fetch(fetchUrl(publicUrl(srcPath, false)), {
        cache: "no-store",
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const blob = await res.blob();
      await apiRequest(adminUrl(destPath), { method: "PUT", body: blob });
    }
  }

  async function deleteSelected() {
    const items = selectedEntries();
    if (items.length === 0) {
      return;
    }
    const preview = items
      .slice(0, 10)
      .map((item) => `- ${item.path}`)
      .join("\n");
    const more =
      items.length > 10 ? `\n... and ${items.length - 10} more` : "";
    const confirmed = confirm(
      `Delete ${items.length} item(s)?\n\n${preview}${more}\n\nThis cannot be undone.`
    );
    if (!confirmed) {
      return;
    }
    setStatus(`Deleting ${items.length} item(s)...`);
    let ok = 0;
    let failed = 0;
    for (const item of items) {
      try {
        await apiRequest(adminUrl(item.path), { method: "DELETE" });
        ok++;
      } catch (error) {
        failed++;
        alert(`Failed to delete \`${item.name}\`: ${error.message}`);
      }
    }
    selected.clear();
    await load(state.path);
    setStatus(
      `Deleted ${ok} item(s)` + (failed ? `, ${failed} failed` : ""),
      failed ? "error" : "ok"
    );
  }

  async function pasteClipboard() {
    if (!clipboard || clipboard.items.length === 0) {
      return;
    }
    const { mode, items } = clipboard;
    let ok = 0;
    let failed = 0;
    for (const item of items) {
      const destPath = joinPath(state.path, item.name);
      if (destPath === item.path) {
        continue;
      }
      if (
        item.isDir &&
        (state.path === item.path || state.path.startsWith(item.path + "/"))
      ) {
        alert(`Cannot paste folder \`${item.name}\` into itself`);
        continue;
      }
      const exists = state.entries.some((entry) => entry.name === item.name);
      if (exists && !confirm(`\`${item.name}\` already exists here. Replace it?`)) {
        continue;
      }
      try {
        if (exists) {
          await apiRequest(adminUrl(destPath), { method: "DELETE" });
        }
        if (mode === "cut") {
          setStatus(`Moving ${item.path}...`);
          const destination =
            window.location.origin + publicUrl(destPath, false);
          await apiRequest(adminUrl(item.path), {
            method: "MOVE",
            headers: { Destination: destination },
          });
        } else {
          await copyEntryRecursive(item.path, destPath, item.isDir);
        }
        ok++;
      } catch (error) {
        failed++;
        alert(`Failed to paste \`${item.name}\`: ${error.message}`);
      }
    }
    if (mode === "cut") {
      clipboard = null;
    }
    await load(state.path);
    setStatus(
      `Pasted ${ok} item(s)` + (failed ? `, ${failed} failed` : ""),
      failed ? "error" : "ok"
    );
  }

  async function downloadFolderZip(entry, fullPath) {
    const zid = randomToken();
    const url = new URL(publicUrl(fullPath, true), window.location.origin);
    url.searchParams.set("zip", "");
    url.searchParams.set("zid", zid);
    const link = document.createElement("a");
    link.href = url.href;
    link.download = `${entry.name}.zip`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setStatus(`Zipping ${entry.name}...`);
    const progressUrl = `${BASE}__rufile__/zip-progress/${zid}`;
    return new Promise((resolve) => {
      const poll = async () => {
        try {
          const res = await fetch(fetchUrl(progressUrl), { cache: "no-store" });
          if (res.ok) {
            const p = await res.json();
            if (p.failed) {
              setStatus(`Failed to zip ${entry.name}`, "error");
              resolve();
              return;
            }
            if (p.finished) {
              setStatus(`Zipping complete — download started (${entry.name}.zip)`, "ok");
              resolve();
              return;
            }
            setStatus(
              `Zipping ${entry.name}: ${p.percent}% (${p.files_done}/${p.files_total} files)`
            );
          }
        } catch (_error) {
          // keep polling
        }
        setTimeout(poll, 300);
      };
      setTimeout(poll, 200);
    });
  }

  async function downloadSelected() {
    const items = selectedEntries();
    if (items.length === 0) {
      return;
    }
    let files = 0;
    let folders = 0;
    setStatus(`Starting downloads for ${items.length} item(s)...`);
    for (const item of items) {
      if (item.isDir) {
        folders++;
        await downloadFolderZip({ name: item.name }, item.path);
      } else {
        files++;
        const link = document.createElement("a");
        link.href = publicUrl(item.path, false);
        link.download = item.name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
    }
    setStatus(
      `Download started for ${files} file(s)` +
        (folders ? ` and ${folders} zipped folder(s)` : ""),
      "ok"
    );
  }

  function uploadWithProgress(url, file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url);
      xhr.upload.addEventListener("progress", (event) => {
        if (event.lengthComputable && onProgress) {
          onProgress(event.loaded, event.total);
        }
      });
      xhr.addEventListener("load", () => {
        if (xhr.status === 401) {
          window.location.href = `${BASE}admin/login`;
          reject(new Error("Authentication required"));
          return;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          if (onProgress) {
            onProgress(file.size, file.size);
          }
          resolve();
          return;
        }
        let message = `HTTP ${xhr.status} ${xhr.statusText}`;
        try {
          const body = JSON.parse(xhr.responseText);
          if (body && body.error) {
            message = body.error;
          }
        } catch (_error) {
          // not JSON
        }
        reject(new Error(message));
      });
      xhr.addEventListener("error", () => reject(new Error("Network error")));
      xhr.addEventListener("abort", () => reject(new Error("Upload aborted")));
      xhr.send(file);
    });
  }

  async function uploadEntries(entries) {
    if (entries.length === 0) {
      return;
    }
    const totalBytes = entries.reduce(
      (total, entry) => total + (entry.file.size || 0),
      0
    );
    let completedBytes = 0;
    let ok = 0;
    let failed = 0;
    const updateProgress = (index, path, loaded) => {
      const overallLoaded = completedBytes + loaded;
      const percent =
        totalBytes > 0
          ? Math.min(100, Math.floor((overallLoaded * 100) / totalBytes))
          : 100;
      setStatus(
        `Uploading ${percent}% (${index + 1}/${entries.length}: ${path})`
      );
    };
    for (let i = 0; i < entries.length; i++) {
      const { file, path } = entries[i];
      updateProgress(i, path, 0);
      try {
        const target = joinPath(state.path, path);
        await uploadWithProgress(adminUrl(target), file, (loaded) => {
          updateProgress(i, path, loaded);
        });
        completedBytes += file.size || 0;
        ok++;
      } catch (error) {
        completedBytes += file.size || 0;
        failed++;
        alert(`Failed to upload ${path}: ${error.message}`);
      }
    }
    await load(state.path);
    setStatus(
      `Uploaded ${ok} file(s)` + (failed ? `, ${failed} failed` : ""),
      failed ? "error" : "ok"
    );
  }

  async function uploadFiles(fileList) {
    const entries = Array.from(fileList || []).map((file) => ({
      file,
      path: file.name,
    }));
    await uploadEntries(entries);
  }

  function captureDropRoots(dataTransfer) {
    const roots = [];
    const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
    if (items.length > 0 && typeof items[0].webkitGetAsEntry === "function") {
      for (const item of items) {
        if (item.kind !== "file") {
          continue;
        }
        const entry = item.webkitGetAsEntry();
        if (entry) {
          roots.push({ entry });
        }
      }
      if (roots.length > 0) {
        return roots;
      }
    }
    for (const file of Array.from(dataTransfer.files || [])) {
      roots.push({ file });
    }
    return roots;
  }

  function readEntry(entry, parentPath, files, dirs) {
    return new Promise((resolve) => {
      if (entry.isFile) {
        entry.file(
          (file) => {
            files.push({ file, path: joinPath(parentPath, file.name) });
            resolve();
          },
          () => resolve()
        );
      } else if (entry.isDirectory) {
        const dirPath = joinPath(parentPath, entry.name);
        dirs.push(dirPath);
        const reader = entry.createReader();
        const readBatch = () => {
          reader.readEntries(
            (children) => {
              if (children.length === 0) {
                resolve();
                return;
              }
              Promise.all(
                children.map((child) => readEntry(child, dirPath, files, dirs))
              ).then(readBatch, () => resolve());
            },
            () => resolve()
          );
        };
        readBatch();
      } else {
        resolve();
      }
    });
  }

  async function handleDrop(dataTransfer) {
    const roots = captureDropRoots(dataTransfer);
    if (roots.length === 0) {
      return;
    }
    const files = [];
    const dirs = [];
    for (const root of roots) {
      if (root.file) {
        files.push({ file: root.file, path: root.file.name });
      } else if (root.entry) {
        await readEntry(root.entry, "", files, dirs);
      }
    }
    if (files.length === 0 && dirs.length === 0) {
      return;
    }
    setStatus("Preparing upload...");
    // Create directories first so empty folders are preserved too. Existing
    // folders return an error which we can safely ignore.
    for (const dir of dirs) {
      try {
        await apiRequest(adminUrl(joinPath(state.path, dir)), { method: "MKCOL" });
      } catch (_error) {
        // folder already exists
      }
    }
    await uploadEntries(files);
  }

  async function createFolder() {
    const name = prompt("Folder name");
    if (name === null) {
      return;
    }
    if (!validName(name)) {
      alert("Invalid folder name");
      return;
    }
    try {
      await apiRequest(adminUrl(joinPath(state.path, name)), { method: "MKCOL" });
      await load(state.path);
      setStatus(`Created folder \`${name}\``, "ok");
    } catch (error) {
      alert(`Failed to create folder: ${error.message}`);
    }
  }

  async function renameEntry(entry, oldPath) {
    const input = prompt("New path (relative to server root)", `/${oldPath}`);
    if (input === null) {
      return;
    }
    const newPath = input.trim().replace(/^\/+/, "");
    if (!newPath || newPath === oldPath) {
      return;
    }
    const destination = window.location.origin + publicUrl(newPath, false);
    try {
      await apiRequest(adminUrl(oldPath), {
        method: "MOVE",
        headers: { Destination: destination },
      });
      await load(state.path);
      setStatus(`Renamed \`${entry.name}\``, "ok");
    } catch (error) {
      alert(`Failed to rename: ${error.message}`);
    }
  }

  async function deleteEntry(entry, fullPath) {
    if (!confirm(`Delete \`${entry.name}\`?`)) {
      return;
    }
    try {
      await apiRequest(adminUrl(fullPath), { method: "DELETE" });
      await load(state.path);
      setStatus(`Deleted \`${entry.name}\``, "ok");
    } catch (error) {
      alert(`Failed to delete: ${error.message}`);
    }
  }

  async function copyToClipboard(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_error) {
      // fall back below
    }
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (_error) {
      ok = false;
    }
    textarea.remove();
    return ok;
  }

  async function copyLink(fullPath, isDir) {
    const link = window.location.origin + publicUrl(fullPath, isDir);
    const ok = await copyToClipboard(link);
    if (ok) {
      setStatus(`Link copied: ${link}`, "ok");
    } else {
      setStatus(`Link: ${link}`);
      prompt("Copy link:", link);
    }
  }

  document.getElementById("btn-upload").addEventListener("click", () => {
    $uploadInput.click();
  });
  $uploadInput.addEventListener("change", async () => {
    await uploadFiles($uploadInput.files);
    $uploadInput.value = "";
  });
  document.getElementById("btn-new-folder").addEventListener("click", createFolder);
  document.getElementById("btn-refresh").addEventListener("click", () => load(state.path));
  $btnDownloadSelected.addEventListener("click", downloadSelected);
  $btnCopy.addEventListener("click", () => copySelection("copy"));
  $btnCut.addEventListener("click", () => copySelection("cut"));
  $btnPaste.addEventListener("click", pasteClipboard);
  $btnDeleteSelected.addEventListener("click", deleteSelected);
  const toggleSelectAll = (source) => {
    const rowCheckboxes = Array.from(document.querySelectorAll(".row-select"));
    selected.clear();
    rowCheckboxes.forEach((checkbox) => {
      checkbox.checked = source.checked;
    });
    if (source.checked) {
      for (const entry of state.entries) {
        selected.add(joinPath(state.path, entry.name));
      }
    }
    updateSelectionUi();
  };
  $selectAll.addEventListener("change", () => toggleSelectAll($selectAll));
  $selectAllMobile.addEventListener("change", () =>
    toggleSelectAll($selectAllMobile)
  );

  function hasFileDrag(event) {
    return (
      event.dataTransfer &&
      Array.from(event.dataTransfer.types || []).includes("Files")
    );
  }

  let dragDepth = 0;
  document.addEventListener("dragenter", (event) => {
    if (!hasFileDrag(event)) {
      return;
    }
    event.preventDefault();
    dragDepth++;
    $dropOverlay.classList.remove("hidden");
  });
  document.addEventListener("dragover", (event) => {
    if (!hasFileDrag(event)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    $dropOverlay.classList.remove("hidden");
  });
  document.addEventListener("dragleave", (event) => {
    if (!hasFileDrag(event)) {
      return;
    }
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      $dropOverlay.classList.add("hidden");
    }
  });
  document.addEventListener("drop", async (event) => {
    if (!hasFileDrag(event)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dragDepth = 0;
    $dropOverlay.classList.add("hidden");
    try {
      await handleDrop(event.dataTransfer);
    } catch (error) {
      setStatus(`Upload failed: ${error.message}`, "error");
    }
  });

  // Keep the old drag styling class off the table itself.
  $dropzone.classList.remove("dragging");

  load("");
})();
