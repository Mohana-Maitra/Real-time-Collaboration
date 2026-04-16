const path = require("path");
const express = require("express");
const cors = require("cors");
const http = require("http");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");
const { WebSocketServer } = require("ws");

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";

const db = new Database("collab.db");
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT DEFAULT '',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS document_access (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(document_id, user_id),
    FOREIGN KEY (document_id) REFERENCES documents(id),
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS document_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL,
    editor_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (document_id) REFERENCES documents(id),
    FOREIGN KEY (editor_id) REFERENCES users(id)
  );
`);

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const createUserStmt = db.prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)");
const getUserByUsernameStmt = db.prepare("SELECT * FROM users WHERE username = ?");
const getUserByIdStmt = db.prepare("SELECT id, username FROM users WHERE id = ?");
const createDocumentStmt = db.prepare("INSERT INTO documents (owner_id, title, content) VALUES (?, ?, ?)");
const grantAccessStmt = db.prepare("INSERT OR IGNORE INTO document_access (document_id, user_id) VALUES (?, ?)");
const addVersionStmt = db.prepare("INSERT INTO document_versions (document_id, editor_id, content) VALUES (?, ?, ?)");
const updateDocumentStmt = db.prepare("UPDATE documents SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?");
const getAccessibleDocumentsStmt = db.prepare(`
  SELECT d.id, d.title, d.updated_at, u.username AS owner
  FROM documents d
  JOIN users u ON d.owner_id = u.id
  LEFT JOIN document_access a ON a.document_id = d.id
  WHERE d.owner_id = ? OR a.user_id = ?
  GROUP BY d.id
  ORDER BY d.updated_at DESC
`);
const getDocumentForUserStmt = db.prepare(`
  SELECT d.*
  FROM documents d
  LEFT JOIN document_access a ON a.document_id = d.id
  WHERE d.id = ? AND (d.owner_id = ? OR a.user_id = ?)
  LIMIT 1
`);
const getVersionsStmt = db.prepare(`
  SELECT v.id, v.created_at, u.username AS editor
  FROM document_versions v
  JOIN users u ON u.id = v.editor_id
  WHERE v.document_id = ?
  ORDER BY v.id DESC
  LIMIT 20
`);
const getVersionContentStmt = db.prepare("SELECT content FROM document_versions WHERE id = ? AND document_id = ?");
const listUsersStmt = db.prepare("SELECT id, username FROM users ORDER BY username");

function signToken(user) {
  return jwt.sign({ sub: user.id, username: user.username }, JWT_SECRET, { expiresIn: "7d" });
}

function auth(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const [, token] = authHeader.split(" ");
  if (!token) return res.status(401).json({ error: "Missing token" });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: "Invalid token" });
  }
}

app.post("/api/register", (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: "username and password are required" });
  if (password.length < 6) return res.status(400).json({ error: "password must be at least 6 characters" });
  const passwordHash = bcrypt.hashSync(password, 10);

  try {
    const result = createUserStmt.run(username.trim(), passwordHash);
    const user = { id: result.lastInsertRowid, username: username.trim() };
    const token = signToken(user);
    res.status(201).json({ token, user });
  } catch {
    res.status(409).json({ error: "Username already exists" });
  }
});

app.post("/api/login", (req, res) => {
  const { username, password } = req.body;
  const user = getUserByUsernameStmt.get((username || "").trim());
  if (!user || !bcrypt.compareSync(password || "", user.password_hash)) {
    return res.status(401).json({ error: "Invalid credentials" });
  }
  const token = signToken(user);
  res.json({ token, user: { id: user.id, username: user.username } });
});

app.get("/api/me", auth, (req, res) => {
  const user = getUserByIdStmt.get(req.user.sub);
  res.json({ user });
});

app.get("/api/users", auth, (req, res) => {
  const users = listUsersStmt.all().filter((u) => u.id !== req.user.sub);
  res.json({ users });
});

app.post("/api/documents", auth, (req, res) => {
  const title = (req.body.title || "").trim();
  if (!title) return res.status(400).json({ error: "title is required" });

  const trx = db.transaction(() => {
    const result = createDocumentStmt.run(req.user.sub, title, "");
    const docId = result.lastInsertRowid;
    grantAccessStmt.run(docId, req.user.sub);
    addVersionStmt.run(docId, req.user.sub, "");
    return docId;
  });

  const docId = trx();
  res.status(201).json({ id: docId });
});

app.get("/api/documents", auth, (req, res) => {
  const docs = getAccessibleDocumentsStmt.all(req.user.sub, req.user.sub);
  res.json({ documents: docs });
});

app.get("/api/documents/:id", auth, (req, res) => {
  const id = Number(req.params.id);
  const doc = getDocumentForUserStmt.get(id, req.user.sub, req.user.sub);
  if (!doc) return res.status(404).json({ error: "Document not found" });
  const versions = getVersionsStmt.all(id);
  res.json({ document: doc, versions });
});

app.post("/api/documents/:id/share", auth, (req, res) => {
  const id = Number(req.params.id);
  const userId = Number(req.body.userId);
  const doc = db.prepare("SELECT * FROM documents WHERE id = ?").get(id);
  if (!doc) return res.status(404).json({ error: "Document not found" });
  if (doc.owner_id !== req.user.sub) return res.status(403).json({ error: "Only owner can share" });
  grantAccessStmt.run(id, userId);
  res.json({ ok: true });
});

app.post("/api/documents/:id/save", auth, (req, res) => {
  const id = Number(req.params.id);
  const content = String(req.body.content ?? "");
  const doc = getDocumentForUserStmt.get(id, req.user.sub, req.user.sub);
  if (!doc) return res.status(404).json({ error: "Document not found" });

  const trx = db.transaction(() => {
    updateDocumentStmt.run(content, id);
    addVersionStmt.run(id, req.user.sub, content);
  });
  trx();

  broadcastToDoc(id, {
    type: "doc-saved",
    docId: id,
    content,
    editor: req.user.username
  });

  res.json({ ok: true });
});

app.get("/api/documents/:id/versions", auth, (req, res) => {
  const id = Number(req.params.id);
  const doc = getDocumentForUserStmt.get(id, req.user.sub, req.user.sub);
  if (!doc) return res.status(404).json({ error: "Document not found" });
  const versions = getVersionsStmt.all(id);
  res.json({ versions });
});

app.post("/api/documents/:id/revert/:versionId", auth, (req, res) => {
  const id = Number(req.params.id);
  const versionId = Number(req.params.versionId);
  const doc = getDocumentForUserStmt.get(id, req.user.sub, req.user.sub);
  if (!doc) return res.status(404).json({ error: "Document not found" });

  const version = getVersionContentStmt.get(versionId, id);
  if (!version) return res.status(404).json({ error: "Version not found" });

  const trx = db.transaction(() => {
    updateDocumentStmt.run(version.content, id);
    addVersionStmt.run(id, req.user.sub, version.content);
  });
  trx();

  broadcastToDoc(id, {
    type: "doc-reverted",
    docId: id,
    content: version.content,
    editor: req.user.username
  });

  res.json({ ok: true });
});

const docRooms = new Map();

function roomForDoc(docId) {
  if (!docRooms.has(docId)) docRooms.set(docId, new Set());
  return docRooms.get(docId);
}

function broadcastToDoc(docId, payload, except = null) {
  const clients = roomForDoc(docId);
  const data = JSON.stringify(payload);
  for (const client of clients) {
    if (client.readyState === 1 && client !== except) client.send(data);
  }
}

wss.on("connection", (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const token = url.searchParams.get("token");
  if (!token) return ws.close(1008, "Missing token");

  let user;
  try {
    user = jwt.verify(token, JWT_SECRET);
  } catch {
    return ws.close(1008, "Invalid token");
  }

  ws.user = user;
  ws.currentDocId = null;

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === "join-doc") {
      const docId = Number(msg.docId);
      const allowed = getDocumentForUserStmt.get(docId, user.sub, user.sub);
      if (!allowed) return ws.send(JSON.stringify({ type: "error", message: "No access to document" }));

      if (ws.currentDocId) roomForDoc(ws.currentDocId).delete(ws);
      ws.currentDocId = docId;
      roomForDoc(docId).add(ws);
      ws.send(JSON.stringify({ type: "joined-doc", docId }));
      return;
    }

    if (msg.type === "edit" && ws.currentDocId) {
      const content = String(msg.content ?? "");
      updateDocumentStmt.run(content, ws.currentDocId);
      broadcastToDoc(
        ws.currentDocId,
        {
          type: "remote-edit",
          docId: ws.currentDocId,
          content,
          editor: user.username
        },
        ws
      );
    }
  });

  ws.on("close", () => {
    if (ws.currentDocId) roomForDoc(ws.currentDocId).delete(ws);
  });
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

server.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Server running at http://localhost:${PORT}`);
});
