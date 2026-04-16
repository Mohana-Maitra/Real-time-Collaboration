const authSection = document.getElementById("auth-section");
const appSection = document.getElementById("app-section");
const authForm = document.getElementById("auth-form");
const registerBtn = document.getElementById("register-btn");
const logoutBtn = document.getElementById("logout-btn");
const currentUserEl = document.getElementById("current-user");
const docListEl = document.getElementById("doc-list");
const newDocForm = document.getElementById("new-doc-form");
const newDocTitle = document.getElementById("new-doc-title");
const editor = document.getElementById("editor");
const docTitle = document.getElementById("doc-title");
const saveBtn = document.getElementById("save-btn");
const statusEl = document.getElementById("status");
const versionList = document.getElementById("version-list");
const shareUserSelect = document.getElementById("share-user-select");
const shareBtn = document.getElementById("share-btn");

// Frontend-only MVP:
// - "Auth" is simulated with client-side registration/login stored in localStorage
// - Document data + versions are stored in localStorage
// - Real-time sync between tabs uses BroadcastChannel (same browser/origin)

const STORAGE = {
  users: "collab_users_v1",
  docs: "collab_documents_v1",
  access: "collab_doc_access_v1",
  versions: "collab_doc_versions_v1",
  counters: "collab_counters_v1"
};

const SESSION = {
  userId: "collab_session_user_id_v1",
  username: "collab_session_username_v1"
};

const CHANNEL_NAME = "collab_channel_v1";
const channel = new BroadcastChannel(CHANNEL_NAME);

let me = null;
let docs = [];
let currentDoc = null;
let editDebounce = null;
let skipNextInputEvent = false;

function setStatus(message) {
  statusEl.textContent = message;
}

function showApp(authenticated) {
  authSection.classList.toggle("hidden", authenticated);
  appSection.classList.toggle("hidden", !authenticated);
}

function safeJsonParse(value, fallback) {
  try {
    if (!value) return fallback;
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function loadUsers() {
  return safeJsonParse(localStorage.getItem(STORAGE.users), []);
}
function saveUsers(users) {
  localStorage.setItem(STORAGE.users, JSON.stringify(users));
}
function loadDocsStore() {
  return safeJsonParse(localStorage.getItem(STORAGE.docs), []);
}
function saveDocsStore(docs) {
  localStorage.setItem(STORAGE.docs, JSON.stringify(docs));
}
function loadAccess() {
  return safeJsonParse(localStorage.getItem(STORAGE.access), []);
}
function saveAccess(rows) {
  localStorage.setItem(STORAGE.access, JSON.stringify(rows));
}
function loadVersionsStore() {
  return safeJsonParse(localStorage.getItem(STORAGE.versions), []);
}
function saveVersionsStore(rows) {
  localStorage.setItem(STORAGE.versions, JSON.stringify(rows));
}
function loadCounters() {
  return safeJsonParse(localStorage.getItem(STORAGE.counters), { user: 0, doc: 0, version: 0 });
}
function saveCounters(counters) {
  localStorage.setItem(STORAGE.counters, JSON.stringify(counters));
}
function nextId(kind) {
  const counters = loadCounters();
  counters[kind] = (counters[kind] || 0) + 1;
  saveCounters(counters);
  return counters[kind];
}

async function hashPassword(password) {
  // Not secure (frontend-only demo), but provides "auth-like" behavior.
  // Uses SHA-256 via Web Crypto when available.
  const normalized = String(password);
  if (window.crypto && window.crypto.subtle && window.TextEncoder) {
    const data = new TextEncoder().encode(normalized);
    const digest = await window.crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }

  // Fallback: simple, not cryptographically secure
  let h = 0;
  for (let i = 0; i < normalized.length; i++) h = (h * 31 + normalized.charCodeAt(i)) >>> 0;
  return String(h);
}

function getSessionUser() {
  const userId = Number(sessionStorage.getItem(SESSION.userId));
  const username = sessionStorage.getItem(SESSION.username) || "";
  if (!userId || !username) return null;
  return { id: userId, username };
}

function setSessionUser(user) {
  sessionStorage.setItem(SESSION.userId, String(user.id));
  sessionStorage.setItem(SESSION.username, user.username);
  me = user;
}

function clearSessionUser() {
  sessionStorage.removeItem(SESSION.userId);
  sessionStorage.removeItem(SESSION.username);
  me = null;
}

function userById(userId) {
  const users = loadUsers();
  return users.find((u) => u.id === userId) || null;
}

function hasDocAccess(docId, userId) {
  const access = loadAccess();
  return access.some((a) => a.documentId === docId && a.userId === userId);
}

function renderDocs() {
  docListEl.innerHTML = "";
  for (const doc of docs) {
    const li = document.createElement("li");
    const meta = document.createElement("div");
    meta.innerHTML = `<strong>${doc.title}</strong><br/><small class="muted">Owner: ${doc.owner}</small>`;
    const openBtn = document.createElement("button");
    openBtn.textContent = "Open";
    openBtn.onclick = () => openDocument(doc.id);
    li.append(meta, openBtn);
    docListEl.appendChild(li);
  }
}

function renderVersions(versions) {
  versionList.innerHTML = "";
  for (const version of versions) {
    const li = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = `${version.created_at} by ${version.editor}`;
    const revertBtn = document.createElement("button");
    revertBtn.textContent = "Revert";
    revertBtn.onclick = async () => {
      if (!currentDoc) return;
      await revertToVersion(version.id);
    };
    li.append(label, revertBtn);
    versionList.appendChild(li);
  }
}

async function loadDocs() {
  if (!me) return;
  const users = loadUsers();
  const docsStore = loadDocsStore();
  const filtered = docsStore
    .filter((d) => d.ownerId === me.id || hasDocAccess(d.id, me.id))
    .map((d) => {
      const owner = users.find((u) => u.id === d.ownerId)?.username || "Unknown";
      return { id: d.id, title: d.title, content: d.content, updatedAt: d.updatedAt, owner };
    })
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  docs = filtered;
  renderDocs();
}

async function loadUsersForShare() {
  if (!me) return;
  const users = loadUsers();
  shareUserSelect.innerHTML = "";

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Select user to share";
  shareUserSelect.appendChild(placeholder);

  users
    .filter((u) => u.id !== me.id)
    .forEach((user) => {
      const option = document.createElement("option");
      option.value = String(user.id);
      option.textContent = user.username;
      shareUserSelect.appendChild(option);
    });
}

async function loadVersions(docId) {
  const versionsStore = loadVersionsStore();
  const users = loadUsers();
  const versions = versionsStore
    .filter((v) => v.documentId === docId)
    .sort((a, b) => b.id - a.id)
    .slice(0, 50)
    .map((v) => {
      const editor = users.find((u) => u.id === v.editorId)?.username || "Unknown";
      return { id: v.id, created_at: new Date(v.createdAt).toLocaleString(), editor, content: v.content };
    });

  renderVersions(versions);
}

async function openDocument(docId) {
  if (!me) return;
  const docsStore = loadDocsStore();
  const doc = docsStore.find((d) => d.id === docId);
  if (!doc) {
    setStatus("Document not found");
    return;
  }
  if (!(doc.ownerId === me.id || hasDocAccess(doc.id, me.id))) {
    setStatus("No access to document");
    return;
  }

  currentDoc = doc;
  docTitle.textContent = doc.title;
  skipNextInputEvent = true;
  editor.value = doc.content;
  editor.disabled = false;
  setStatus("Document loaded");
  await loadVersions(doc.id);
}

function broadcast(payload) {
  channel.postMessage(payload);
}

async function updateDocContent(docId, content) {
  const docsStore = loadDocsStore();
  const doc = docsStore.find((d) => d.id === docId);
  if (!doc) return;

  doc.content = String(content ?? "");
  doc.updatedAt = new Date().toISOString();
  saveDocsStore(docsStore);
}

async function saveVersion() {
  if (!me || !currentDoc) return;

  const content = editor.value;
  const versionsStore = loadVersionsStore();
  const newVersion = {
    id: nextId("version"),
    documentId: currentDoc.id,
    editorId: me.id,
    content: String(content ?? ""),
    createdAt: new Date().toISOString()
  };

  versionsStore.push(newVersion);
  saveVersionsStore(versionsStore);

  await updateDocContent(currentDoc.id, content);

  broadcast({
    type: "doc-saved",
    docId: currentDoc.id,
    content,
    editorId: me.id,
    editor: me.username
  });

  setStatus("Saved as new version");
  await loadDocs();
  await loadVersions(currentDoc.id);
}

async function revertToVersion(versionId) {
  if (!me || !currentDoc) return;

  const versionsStore = loadVersionsStore();
  const version = versionsStore.find((v) => v.id === versionId && v.documentId === currentDoc.id);
  if (!version) {
    setStatus("Version not found");
    return;
  }

  const content = version.content;
  // Add a new snapshot version representing the revert action
  versionsStore.push({
    id: nextId("version"),
    documentId: currentDoc.id,
    editorId: me.id,
    content: String(content ?? ""),
    createdAt: new Date().toISOString()
  });
  saveVersionsStore(versionsStore);

  await updateDocContent(currentDoc.id, content);

  broadcast({
    type: "doc-reverted",
    docId: currentDoc.id,
    content,
    editorId: me.id,
    editor: me.username
  });

  setStatus("Reverted to selected version");
  await openDocument(currentDoc.id);
  await loadDocs();
}

async function createDocument(title) {
  if (!me) return;
  const docsStore = loadDocsStore();
  const access = loadAccess();

  const docId = nextId("doc");
  docsStore.push({
    id: docId,
    ownerId: me.id,
    title,
    content: "",
    updatedAt: new Date().toISOString()
  });

  // Owner gets access automatically
  access.push({ documentId: docId, userId: me.id });
  saveAccess(dedupeAccess(access));

  // Initial version snapshot
  const versionsStore = loadVersionsStore();
  versionsStore.push({
    id: nextId("version"),
    documentId: docId,
    editorId: me.id,
    content: "",
    createdAt: new Date().toISOString()
  });
  saveVersionsStore(versionsStore);

  saveDocsStore(docsStore);

  broadcast({ type: "doc-created", docId, editor: me.username });
}

function dedupeAccess(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = `${r.documentId}:${r.userId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

async function shareDocument(docId, userId) {
  if (!me) return;
  const docsStore = loadDocsStore();
  const doc = docsStore.find((d) => d.id === docId);
  if (!doc) {
    setStatus("Document not found");
    return;
  }
  if (doc.ownerId !== me.id) {
    setStatus("Only owner can share");
    return;
  }

  const access = loadAccess();
  access.push({ documentId: docId, userId });
  saveAccess(dedupeAccess(access));

  broadcast({ type: "doc-access-changed", docId, changedBy: me.username });
}

function bootstrap() {
  const sessionUser = getSessionUser();
  if (!sessionUser) {
    showApp(false);
    return;
  }

  me = sessionUser;
  currentUserEl.textContent = me.username;
  showApp(true);
  loadDocs();
  loadUsersForShare();
}

// Realtime (same-origin tabs)
channel.onmessage = async (event) => {
  const msg = event.data || {};

  if (msg.type === "doc-edit") {
    if (!currentDoc) return;
    if (msg.docId !== currentDoc.id) return;
    skipNextInputEvent = true;
    editor.value = msg.content;
    setStatus(`Updated by ${msg.editor}`);
    return;
  }

  if (msg.type === "doc-saved" || msg.type === "doc-reverted") {
    if (msg.docId) {
      await loadDocs();
    }
    if (currentDoc && msg.docId === currentDoc.id) {
      skipNextInputEvent = true;
      editor.value = msg.content;
      setStatus(`Updated by ${msg.editor}`);
      await loadVersions(currentDoc.id);
    }
    return;
  }

  if (msg.type === "doc-created") {
    await loadDocs();
    return;
  }

  if (msg.type === "doc-access-changed") {
    await loadDocs();
    await loadUsersForShare();
    return;
  }
};

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = document.getElementById("username").value.trim();
  const password = document.getElementById("password").value;
  const users = loadUsers();
  const user = users.find((u) => u.username === username);

  if (!user) {
    setStatus("Invalid credentials");
    return;
  }

  const passwordHash = await hashPassword(password);
  if (passwordHash !== user.passwordHash) {
    setStatus("Invalid credentials");
    return;
  }

  setSessionUser({ id: user.id, username: user.username });
  currentUserEl.textContent = user.username;
  showApp(true);
  await loadDocs();
  await loadUsersForShare();
  setStatus("Logged in");
});

registerBtn.addEventListener("click", async () => {
  const username = document.getElementById("username").value.trim();
  const password = document.getElementById("password").value;

  if (!username || !password) {
    setStatus("Username and password are required");
    return;
  }
  if (password.length < 6) {
    setStatus("Password must be at least 6 characters");
    return;
  }

  const users = loadUsers();
  if (users.some((u) => u.username === username)) {
    setStatus("Username already exists");
    return;
  }

  const passwordHash = await hashPassword(password);
  const newUser = { id: nextId("user"), username, passwordHash };
  users.push(newUser);
  saveUsers(users);

  setSessionUser({ id: newUser.id, username: newUser.username });
  currentUserEl.textContent = newUser.username;
  showApp(true);
  await loadDocs();
  await loadUsersForShare();
  setStatus("Registered and logged in");
});

logoutBtn.addEventListener("click", () => {
  clearSessionUser();
  currentDoc = null;
  editor.value = "";
  editor.disabled = true;
  versionList.innerHTML = "";
  showApp(false);
  setStatus("");
});

newDocForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!me) return;
  const title = newDocTitle.value.trim();
  if (!title) return;
  await createDocument(title);
  newDocTitle.value = "";
  await loadDocs();
  setStatus("Document created");
});

editor.addEventListener("input", () => {
  if (!currentDoc || !me) return;
  if (skipNextInputEvent) {
    skipNextInputEvent = false;
    return;
  }

  if (editDebounce) clearTimeout(editDebounce);
  editDebounce = setTimeout(async () => {
    // Persist current content for this document in localStorage
    await updateDocContent(currentDoc.id, editor.value);

    broadcast({
      type: "doc-edit",
      docId: currentDoc.id,
      content: editor.value,
      editorId: me.id,
      editor: me.username
    });

    setStatus("Live changes sent");
  }, 120);
});

saveBtn.addEventListener("click", async () => {
  await saveVersion();
});

shareBtn.addEventListener("click", async () => {
  if (!currentDoc || !me) return;
  const userId = Number(shareUserSelect.value);
  if (!userId) return setStatus("Select a user first");
  await shareDocument(currentDoc.id, userId);
  setStatus("Document shared");
});

bootstrap();
