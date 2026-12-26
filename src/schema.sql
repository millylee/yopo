PRAGMA journal_mode=WAL;
PRAGMA synchronous=FULL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,name TEXT NOT NULL);
INSERT OR IGNORE INTO spaces VALUES ('work','工作'),('home','家庭');
-- Keep the original two-column table compatible with existing clients.
-- Order, icon, accent and visibility are local to this Yopo installation.
CREATE TABLE IF NOT EXISTS space_preferences(
 space_id TEXT PRIMARY KEY REFERENCES spaces(id),position INTEGER,
 icon TEXT NOT NULL DEFAULT '',color TEXT NOT NULL DEFAULT '',
 archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))
);
CREATE TABLE IF NOT EXISTS nodes(
 id TEXT PRIMARY KEY,space_id TEXT NOT NULL REFERENCES spaces(id),
 parent_id TEXT REFERENCES nodes(id) DEFERRABLE INITIALLY DEFERRED,
 kind TEXT NOT NULL,title TEXT NOT NULL,url TEXT NOT NULL,sort REAL NOT NULL,deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS siblings ON nodes(space_id,parent_id,sort,id);
CREATE TABLE IF NOT EXISTS operations(
 revision INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,client TEXT NOT NULL,
 created_at INTEGER NOT NULL,body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY,created_at INTEGER NOT NULL,reason TEXT NOT NULL,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS retention(
 id INTEGER PRIMARY KEY CHECK(id=1),days INTEGER NOT NULL DEFAULT 0,last_run INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO retention(id) VALUES(1);
-- A compacted receipt still owns its original operation ID and revision.
CREATE TABLE IF NOT EXISTS operation_receipts(
 id TEXT PRIMARY KEY REFERENCES operations(id),digest BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS detached_copies(
 space_id TEXT PRIMARY KEY REFERENCES spaces(id),origin_tag TEXT NOT NULL,
 snapshot_tag TEXT NOT NULL,last_sync INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sync(
 space_id TEXT PRIMARY KEY REFERENCES spaces(id),kind TEXT NOT NULL,endpoint TEXT NOT NULL,
 username TEXT NOT NULL,bucket TEXT NOT NULL,region TEXT NOT NULL,secret BLOB NOT NULL,
 base TEXT,dirty INTEGER NOT NULL DEFAULT 1,last_sync INTEGER,error TEXT,conflict_tag TEXT
);

-- Existing 0.1.0 provider rows remain explicit overrides. An inherited row
-- owns only its checkpoint; the protected credentials live in one place.
CREATE TABLE IF NOT EXISTS default_sync(
 id INTEGER PRIMARY KEY CHECK(id=1),kind TEXT NOT NULL,endpoint TEXT NOT NULL,
 username TEXT NOT NULL,bucket TEXT NOT NULL,region TEXT NOT NULL,secret BLOB NOT NULL,
 last_sync INTEGER,error TEXT
);
-- At most one shared upload can be in flight. Do not store a second plaintext
-- copy of the library or any provider credentials in this receipt.
CREATE TABLE IF NOT EXISTS pending_default_upload(
 id INTEGER PRIMARY KEY CHECK(id=1),digest BLOB NOT NULL
);
INSERT OR IGNORE INTO sync(space_id,kind,endpoint,username,bucket,region,secret)
 SELECT id,'inherit','','','','',X'' FROM spaces;
CREATE TRIGGER IF NOT EXISTS inherit_sync AFTER INSERT ON spaces
BEGIN
 INSERT INTO sync(space_id,kind,endpoint,username,bucket,region,secret)
 VALUES(new.id,'inherit','','','','',X'');
END;
-- Never infer public membership from an old user-selected ID or display name.
-- The marker and space are created together, including on upgrade.
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS builtin_spaces(id TEXT PRIMARY KEY);
INSERT OR IGNORE INTO builtin_spaces(id)
 SELECT 'public' WHERE NOT EXISTS (SELECT 1 FROM spaces WHERE id='public');
INSERT OR IGNORE INTO spaces(id,name) SELECT id,'公共空间' FROM builtin_spaces WHERE id='public';
COMMIT;
CREATE VIEW IF NOT EXISTS effective_sync AS
 SELECT c.space_id,
 CASE c.kind WHEN 'inherit' THEN 'inherit' WHEN 'local' THEN 'local' ELSE 'custom' END AS mode,
 COALESCE(d.kind,NULLIF(c.kind,'inherit'),'local') AS kind,
 COALESCE(d.endpoint,c.endpoint) AS endpoint, COALESCE(d.username,c.username) AS username,
 COALESCE(d.bucket,c.bucket) AS bucket, COALESCE(d.region,c.region) AS region,
 c.last_sync,c.error,c.dirty,c.conflict_tag
 FROM sync c LEFT JOIN default_sync d ON c.kind='inherit';
