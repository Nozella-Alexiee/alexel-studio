import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { Ctx } from "../util";
import * as DB from "./index";
import { composeServices, detect, detectFull, parseEnv } from "./detect";
import { looseToJson, splitArgs } from "./loose";
import { buildAggregatePipeline, mongoIsWrite, mongoRisk, parseMongo } from "./drivers/mongo";
import { redisIsWrite, redisRisk, splitRedis } from "./drivers/redis";
import { isWrite, riskOf, splitStatements } from "./risk";

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `alexel-db-${p}-`));
const ctxFor = (userData: string) => ({ userData }) as unknown as Ctx;

describe("risk", () => {
  it("memecah statement dengan memperhatikan string, escape, dollar-quote, dan komentar", () => {
    expect(splitStatements("SELECT ';'; -- a;b\nSELECT 2; /* x; */ SELECT 3")).toEqual(["SELECT ';'", "-- a;b\nSELECT 2", "/* x; */ SELECT 3"]);
    expect(splitStatements("UPDATE t SET a = E'x\\'y' WHERE id = 1; DROP TABLE users;")).toEqual([
      "UPDATE t SET a = E'x\\'y' WHERE id = 1",
      "DROP TABLE users",
    ]);
    expect(splitStatements("SELECT $$a; DROP TABLE x;$$; SELECT $fn$b;c$fn$; SELECT 3")).toEqual([
      "SELECT $$a; DROP TABLE x;$$",
      "SELECT $fn$b;c$fn$",
      "SELECT 3",
    ]);
  });
  it("menandai query berbahaya termasuk bypass escape, dollar-quote, write CTE, dan EXPLAIN ANALYZE", () => {
    expect(riskOf("delete from t")).toMatch(/WHERE/);
    expect(riskOf("DELETE FROM t WHERE id = 1")).toBeNull();
    expect(riskOf("select 'drop table x'")).toBeNull();
    expect(riskOf("SELECT $$drop table x; delete from y$$")).toBeNull();
    expect(riskOf("SELECT 1; DROP TABLE x")).toMatch(/DROP/);
    expect(riskOf("update t set a = 1 -- where id = 1")).toMatch(/UPDATE/);
    expect(riskOf("UPDATE t SET a = E'x\\'y' WHERE id = 1; DROP TABLE users;")).toMatch(/DROP/);
    expect(riskOf("UPDATE t SET a = 'x\\'y' WHERE id = 1; DROP TABLE users;")).toMatch(/DROP/);
    expect(riskOf("SELECT '\\'; DROP TABLE users;--'")).toMatch(/DROP/);
    expect(riskOf("WITH d AS (DELETE FROM users) SELECT * FROM d")).toMatch(/CTE/);
    expect(riskOf("WITH i AS (INSERT INTO audit VALUES (1)) SELECT * FROM i")).toMatch(/CTE/);
    expect(riskOf("WITH m AS (MERGE INTO t USING s ON t.id=s.id WHEN MATCHED THEN UPDATE SET a=1) SELECT * FROM m")).toMatch(/CTE/);
    expect(riskOf("EXPLAIN ANALYZE DELETE FROM users WHERE id = 1")).toMatch(/EXPLAIN ANALYZE/);
    expect(riskOf("EXPLAIN ANALYZE DELETE FROM users")).toMatch(/WHERE/);
    expect(riskOf("EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET a = 1 WHERE id = 1")).toMatch(/EXPLAIN ANALYZE/);
    expect(riskOf("EXPLAIN DELETE FROM users")).toBeNull();
    expect(riskOf("EXPLAIN (ANALYZE FALSE) DELETE FROM users")).toBeNull();
    expect(riskOf("EXPLAIN ANALYZE SELECT * FROM users")).toBeNull();
  });
  it("membedakan baca/tulis termasuk EXPLAIN ANALYZE", () => {
    expect(isWrite("SELECT * FROM t")).toBe(false);
    expect(isWrite("WITH x AS (SELECT 1) SELECT * FROM x")).toBe(false);
    expect(isWrite("WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x")).toBe(true);
    expect(isWrite("insert into t values (1)")).toBe(true);
    expect(isWrite("EXPLAIN DELETE FROM t")).toBe(false);
    expect(isWrite("EXPLAIN ANALYZE SELECT * FROM t")).toBe(false);
    expect(isWrite("EXPLAIN ANALYZE DELETE FROM t WHERE id = 1")).toBe(true);
    expect(isWrite("EXPLAIN (ANALYZE) INSERT INTO t VALUES (1)")).toBe(true);
    expect(isWrite("SELECT $$a; INSERT INTO t VALUES (1)$$;")).toBe(false);
  });
});

describe("mongo & redis parsing", () => {
  it("mengubah literal shell Mongo jadi JSON", () => {
    expect(JSON.parse(looseToJson(`{ name: 'Nozi', age: { $gt: 3 }, tags: ["a", 'b',], }`))).toEqual({ name: "Nozi", age: { $gt: 3 }, tags: ["a", "b"] });
    expect(JSON.parse(looseToJson(`{_id: ObjectId("64b7f0c2a1b2c3d4e5f60718"), at: ISODate("2024-01-01")}`))).toEqual({ _id: { $oid: "64b7f0c2a1b2c3d4e5f60718" }, at: { $date: "2024-01-01" } });
    expect(JSON.parse(looseToJson(`{ s: "it's: fine", t: 'say "hi"' }`))).toEqual({ s: "it's: fine", t: 'say "hi"' });
    expect(splitArgs(`{a: 1, b: [1,2]}, {c: "x,y"}`)).toEqual(["{a: 1, b: [1,2]}", `{c: "x,y"}`]);
  });
  it("mengurai perintah shell Mongo", () => {
    const c = parseMongo(`db.users.find({ age: { $gt: 18 } }, {name: 1}).sort({ age: -1 }).limit(5);`);
    expect(c).toMatchObject({ coll: "users", method: "find", args: ["{ age: { $gt: 18 } }", "{name: 1}"] });
    expect(c.chain.map((x) => x.method)).toEqual(["sort", "limit"]);
    expect(parseMongo(`db.getCollection("my-coll").countDocuments({})`).coll).toBe("my-coll");
    expect(parseMongo(`db.runCommand({ ping: 1 })`)).toMatchObject({ coll: null, method: "runCommand" });
    expect(() => parseMongo("SELECT 1")).toThrow();
    expect(mongoRisk("db.users.deleteMany({})")).toMatch(/kosong/);
    expect(mongoRisk("db.users.deleteMany({ /* hapus semua */ })")).toMatch(/kosong/);
    expect(mongoRisk("db.users.deleteMany({ a: 1 })")).toBeNull();
    expect(mongoRisk("db.users.findOneAndDelete({})")).toMatch(/kosong/);
    expect(mongoRisk("db.users.findOneAndDelete({ /* x */ })")).toMatch(/kosong/);
    expect(mongoRisk("db.users.findOneAndDelete({ a: 1 })")).toBeNull();
    expect(mongoRisk("db.users.findOneAndReplace({ a: 1 }, { b: 2 })")).toMatch(/findOneAndReplace/);
    expect(mongoRisk("db.users.bulkWrite([{ deleteMany: { filter: {} } }])")).toMatch(/bulkWrite/);
    expect(mongoRisk('db.runCommand({ drop: "users" })')).toMatch(/drop/);
    expect(mongoRisk('db.runCommand({ delete: "users", deletes: [{ q: {}, limit: 0 }] })')).toMatch(/delete/);
    expect(mongoRisk("db.runCommand({ ping: 1 })")).toBeNull();
    expect(mongoRisk("db.users.drop()")).toMatch(/drop/);
    // Ekspor menolak perintah tulis (dijalankan tanpa konfirmasi).
    expect(mongoIsWrite("db.users.deleteMany({ a: 1 })")).toBe(true);
    expect(mongoIsWrite("db.users.findOneAndDelete({ a: 1 })")).toBe(true);
    expect(mongoIsWrite("db.users.bulkWrite([])")).toBe(true);
    expect(mongoIsWrite("db.runCommand({ dropDatabase: 1 })")).toBe(true);
    expect(mongoIsWrite("db.users.find({}).limit(5)")).toBe(false);
    expect(mongoIsWrite('db.users.aggregate([{ $match: {} }, { $out: "salinan" }])')).toBe(true);
    expect(mongoIsWrite("db.users.aggregate([{ $match: { a: 1 } }])")).toBe(false);
    expect(buildAggregatePipeline([{ $match: { a: 1 } }], 10)).toEqual([{ $match: { a: 1 } }, { $limit: 11 }]);
    expect(buildAggregatePipeline([{ $match: {} }, { $out: "copy" }], 10)).toEqual([{ $match: {} }, { $out: "copy" }]);
    expect(buildAggregatePipeline([{ $match: {} }, { $merge: { into: "copy" } }], 10)).toEqual([{ $match: {} }, { $merge: { into: "copy" } }]);
  });
  it("mengurai perintah redis-cli", () => {
    expect(splitRedis(`SET "user:1" 'a b' plain`)).toEqual(["SET", "user:1", "a b", "plain"]);
    expect(redisRisk("FLUSHALL")).toMatch(/Redis/);
    expect(redisRisk("CONFIG  SET maxmemory 0")).toMatch(/CONFIG/);
    expect(redisRisk('"CONFIG" "SET" a b')).toMatch(/CONFIG/);
    expect(redisRisk("CONFIG GET maxmemory")).toBeNull();
    expect(redisRisk('EVAL "redis.call(\'FLUSHALL\')" 0')).toMatch(/Redis/);
    expect(redisRisk("RESTORE k 0 v")).toMatch(/Redis/);
    expect(redisRisk("RENAME a b")).toMatch(/Redis/);
    expect(redisRisk("GET a")).toBeNull();
    expect(redisIsWrite("# komentar\nGET a\nHGETALL h")).toBe(false);
    expect(redisIsWrite("GET a\nDEL a")).toBe(true);
    expect(redisIsWrite("CONFIG  SET a b")).toBe(true);
    expect(redisIsWrite("EVAL 'return 1' 0")).toBe(true);
    expect(redisIsWrite("RESTORE k 0 v")).toBe(true);
    expect(redisIsWrite("RENAME a b")).toBe(true);
    expect(redisIsWrite("@key user:1")).toBe(false);
  });
});

describe("sslVerify Postgres & guard read-only pra-eksekusi", () => {
  it("postgresSslConfig menghormati sslVerify dan sslCa", () => {
    expect(DB.postgresSslConfig({ ssl: false })).toBeUndefined();
    expect(DB.postgresSslConfig({ ssl: true })).toEqual({ rejectUnauthorized: true });
    expect(DB.postgresSslConfig({ ssl: true, sslVerify: false })).toEqual({ rejectUnauthorized: false });
    expect(DB.postgresSslConfig({ ssl: true, sslVerify: true })).toEqual({ rejectUnauthorized: true });
    expect(DB.postgresSslConfig({ ssl: true, sslVerify: true, sslCa: "-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----" })).toEqual({
      rejectUnauthorized: true,
      ca: "-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----",
    });
  });

  it("DB.query memblokir write MongoDB dan Redis di mode read-only sebelum eksekusi/koneksi", async () => {
    const ud = tmp("ro-nosql");
    const ctx = ctxFor(ud);
    const mongoRo = DB.saveConnection(ctx, { kind: "mongodb", url: "mongodb://127.0.0.1:1/test", readOnly: true });
    const redisRo = DB.saveConnection(ctx, { kind: "redis", url: "redis://127.0.0.1:1/0", readOnly: true });
    await expect(DB.query(ctx, mongoRo.id, "db.users.deleteMany({ a: 1 })")).rejects.toThrow(/read-only/);
    await expect(DB.query(ctx, mongoRo.id, "db.users.bulkWrite([])")).rejects.toThrow(/read-only/);
    await expect(DB.query(ctx, redisRo.id, "GET secret\nSET x 1")).rejects.toThrow(/read-only/);
    await expect(DB.query(ctx, redisRo.id, "CONFIG  SET a b")).rejects.toThrow(/read-only/);
    await expect(DB.query(ctx, redisRo.id, "EVAL 'return 1' 0")).rejects.toThrow(/read-only/);
  });
});

describe("detect", () => {
  it("menemukan URL di .env, compose, dan berkas SQLite tanpa membocorkan password", () => {
    const root = tmp("detect");
    fs.writeFileSync(path.join(root, ".env"), "DATABASE_URL=\"postgresql://app:s3cret@localhost:5433/shop\"\nREDIS_URL=redis://localhost:6379\nOTHER=1\n");
    fs.writeFileSync(
      path.join(root, "docker-compose.yml"),
      `services:\n  db:\n    image: mysql:8\n    ports:\n      - "3307:3306"\n    environment:\n      MYSQL_ROOT_PASSWORD: rootpw\n      MYSQL_DATABASE: shop\n  web:\n    image: node:22\n`
    );
    fs.mkdirSync(path.join(root, "data"));
    new DatabaseSync(path.join(root, "data", "app.db")).exec("CREATE TABLE t(a)");
    fs.writeFileSync(path.join(root, "fake.db"), "not sqlite");
    const list = detect(root);
    expect(list.map((d) => d.kind).sort()).toEqual(["mysql", "postgres", "redis", "sqlite"]);
    const pg = list.find((d) => d.kind === "postgres")!;
    expect(pg.url).toBe("postgresql://app@localhost:5433/shop");
    expect(pg.hasPassword).toBe(true);
    expect(JSON.stringify(list)).not.toContain("s3cret");
    expect(JSON.stringify(list)).not.toContain("rootpw");
    const my = detectFull(root).find((d) => d.kind === "mysql")!;
    expect(my).toMatchObject({ url: "mysql://root@localhost:3307/shop", password: "rootpw" });
  });
  it("mengurai .env dan compose", () => {
    expect(parseEnv("export A='x y'\nB=1 # c\n#C=2")).toEqual({ A: "x y", B: "1" });
    expect(composeServices("services:\n  r:\n    image: redis:7\n    ports: [\"6380:6379\"]\n")[0]).toMatchObject({ name: "r", image: "redis:7", ports: ["6380:6379"] });
  });
});

describe("builder SQL", () => {
  it("mengutip identifier dan memakai parameter", () => {
    expect(DB.buildBrowse("postgres", { schema: "public", table: 'we"ird', orderBy: "id", desc: true, limit: 50, offset: 100, filters: { name: "no" } })).toEqual({
      sql: `SELECT * FROM "public"."we""ird" WHERE "name"::text LIKE $1 ORDER BY "id" DESC LIMIT 50 OFFSET 100`,
      params: ["%no%"],
      countSql: `SELECT COUNT(*) FROM "public"."we""ird" WHERE "name"::text LIKE $1`,
    });
    expect(DB.buildEdit("mysql", { schema: "shop", table: "t", key: { id: 3 }, values: { a: "x" }, op: "update" })).toEqual({ sql: "UPDATE `shop`.`t` SET `a` = ? WHERE `id` = ?", params: ["x", 3] });
    expect(() => DB.buildEdit("sqlite", { schema: null, table: "t", key: {}, op: "delete" })).toThrow(/primary key/);
  });
  it("memisahkan password dari URL", () => {
    expect(DB.splitUrlPassword("postgres://u:p%40ss@h:5432/db")).toEqual({ url: "postgres://u@h:5432/db", password: "p@ss" });
    expect(DB.kindFromUrl("mongodb+srv://x")).toBe("mongodb");
    expect(DB.kindFromUrl("mariadb://x")).toBe("mysql");
  });
});

describe("SQLite end-to-end", () => {
  const ud = tmp("ud");
  const ctx = ctxFor(ud);
  const file = path.join(tmp("sq"), "shop.db");
  const raw = new DatabaseSync(file);
  raw.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, big INTEGER, pic BLOB);
    CREATE TABLE orders(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), total REAL);
    INSERT INTO users(name, big, pic) VALUES ('Nozi', 9007199254740993, x'00ff'), ('Pingu', 2, NULL), ('Al,ex', 3, NULL);
    INSERT INTO orders(user_id, total) VALUES (1, 10.5), (1, 3), (2, 7);`);
  raw.close();
  let id = "";
  afterAll(() => DB.closeAll());

  it("menyimpan koneksi tanpa password di berkas", () => {
    const c = DB.saveConnection(ctx, { kind: "sqlite", file, name: "Shop" });
    id = c.id;
    expect(DB.listConnections(ctx)).toHaveLength(1);
    const pg = DB.saveConnection(ctx, { kind: "postgres", url: "postgresql://u:topsecret@localhost/db" });
    expect(pg.hasPassword).toBe(true);
    expect(fs.readFileSync(path.join(ud, "db-connections.json"), "utf8")).not.toContain("topsecret");
    return DB.removeConnection(ctx, pg.id);
  });

  it("uji koneksi, skema, query, batas baris", async () => {
    expect(await DB.testConnection(ctx, { kind: "sqlite", file })).toMatch(/^SQLite 3/);
    const s = await DB.schema(ctx, id);
    const orders = s[0].tables.find((t) => t.name === "orders")!;
    expect(orders.fks).toEqual([{ columns: ["user_id"], refSchema: null, refTable: "users", refColumns: ["id"] }]);
    expect(s[0].tables.find((t) => t.name === "users")!.columns.find((c) => c.name === "id")!.pk).toBe(true);
    const r = await DB.query(ctx, id, "SELECT id, name, big, pic FROM users ORDER BY id", { limit: 2 });
    expect(r.columns.map((c) => c.name)).toEqual(["id", "name", "big", "pic"]);
    expect(r.rows).toHaveLength(2);
    expect(r.truncated).toBe(true);
    expect(r.rows[0][3]).toBe("\\x00ff");
    expect(r.rows[0][2]).toBe("9007199254740993");
    expect(r.rows[1][2]).toBe(2);
    expect(DB.schemaText("sqlite", s)).toContain("orders(id INTEGER PK, user_id INTEGER, total REAL) FK(user_id)→users(id)");
  });

  it("meminta konfirmasi untuk query berbahaya", async () => {
    await expect(DB.query(ctx, id, "DELETE FROM orders")).rejects.toThrow(/^CONFIRM:/);
    const r = await DB.query(ctx, id, "UPDATE orders SET total = total WHERE id = 1");
    expect(r.affected).toBe(1);
    expect(DB.history(ctx, id)[0].text).toContain("UPDATE orders");
  });

  it("browse, edit baris, ekspor", async () => {
    const b = await DB.browse(ctx, id, { schema: null, table: "users", orderBy: "id", filters: { name: "i" } });
    expect(b.total).toBe(2);
    expect(b.rows.map((r) => r[1])).toEqual(["Nozi", "Pingu"]);
    await DB.editRow(ctx, id, { schema: null, table: "users", key: { id: 2 }, values: { name: "Pingu 2" }, op: "update" });
    await DB.editRow(ctx, id, { schema: null, table: "users", key: {}, values: { name: "Baru" }, op: "insert" });
    await DB.editRow(ctx, id, { schema: null, table: "users", key: { id: 4 }, op: "delete" });
    const out = path.join(tmp("exp"), "u.csv");
    expect(await DB.exportQuery(ctx, id, "SELECT id, name FROM users ORDER BY id", "csv", out)).toEqual({ rows: 3 });
    expect(fs.readFileSync(out, "utf8")).toBe('id,name\n1,Nozi\n2,Pingu 2\n3,"Al,ex"\n');
    const outJson = path.join(tmp("exp"), "u.json");
    expect(await DB.exportQuery(ctx, id, "SELECT id, name FROM users ORDER BY id", "json", outJson)).toEqual({ rows: 3 });
    expect(JSON.parse(fs.readFileSync(outJson, "utf8"))).toEqual([
      { id: 1, name: "Nozi" },
      { id: 2, name: "Pingu 2" },
      { id: 3, name: "Al,ex" },
    ]);
    const outEmpty = path.join(tmp("exp"), "empty.json");
    expect(await DB.exportQuery(ctx, id, "SELECT id, name FROM users WHERE id = -1", "json", outEmpty)).toEqual({ rows: 0 });
    expect(fs.readFileSync(outEmpty, "utf8")).toBe("[]\n");
  });

  it("testConnection tidak menulis secrets.json ke disk", async () => {
    const cleanUd = tmp("clean-test-conn");
    const cleanCtx = ctxFor(cleanUd);
    expect(await DB.testConnection(cleanCtx, { kind: "sqlite", file, password: "ephemeral-password" })).toMatch(/^SQLite 3/);
    expect(fs.existsSync(path.join(cleanUd, "secrets.json"))).toBe(false);
  });

  it("read-only memblokir tulis", async () => {
    const ro = DB.saveConnection(ctx, { kind: "sqlite", file, readOnly: true });
    await expect(DB.query(ctx, ro.id, "INSERT INTO orders(user_id,total) VALUES (1,1)")).rejects.toThrow(/read-only/);
    await expect(DB.editRow(ctx, ro.id, { schema: null, table: "users", key: { id: 1 }, op: "delete" })).rejects.toThrow(/read-only/);
    expect((await DB.query(ctx, ro.id, "SELECT COUNT(*) n FROM users")).rows[0][0]).toBe(3);
  });

  it("membatalkan query panjang", async () => {
    const slow = DB.query(ctx, id, "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 20000000) SELECT COUNT(*) FROM c", { timeoutMs: 60_000 });
    setTimeout(() => void DB.cancel(id), 300);
    await expect(slow).rejects.toThrow(/dibatalkan/);
    expect((await DB.query(ctx, id, "SELECT 1")).rows[0][0]).toBe(1);
  });

  it("[BE-B4-002] melakukan ROLLBACK atomik saat editRow UPDATE/DELETE mengenai >1 baris", async () => {
    const dupFile = path.join(tmp("dup"), "dup.db");
    const db = new DatabaseSync(dupFile);
    db.exec(`
      CREATE TABLE items(id INT, label TEXT);
      INSERT INTO items(id, label) VALUES (1, 'first'), (1, 'second'), (2, 'third');
    `);
    db.close();

    const dupConn = DB.saveConnection(ctx, { kind: "sqlite", file: dupFile, name: "Dup" });

    // Multi-row UPDATE must roll back and leave both rows untouched.
    await expect(
      DB.editRow(ctx, dupConn.id, { schema: null, table: "items", key: { id: 1 }, values: { label: "corrupted" }, op: "update" })
    ).rejects.toThrow(/Peringatan: 2 baris terpengaruh.*Perubahan dibatalkan/);

    const afterUpdate = await DB.query(ctx, dupConn.id, "SELECT id, label FROM items ORDER BY rowid");
    expect(afterUpdate.rows).toEqual([
      [1, "first"],
      [1, "second"],
      [2, "third"],
    ]);

    // Multi-row DELETE must roll back and keep both rows intact.
    await expect(
      DB.editRow(ctx, dupConn.id, { schema: null, table: "items", key: { id: 1 }, op: "delete" })
    ).rejects.toThrow(/Peringatan: 2 baris terpengaruh.*Perubahan dibatalkan/);

    const afterDelete = await DB.query(ctx, dupConn.id, "SELECT id, label FROM items ORDER BY rowid");
    expect(afterDelete.rows).toEqual([
      [1, "first"],
      [1, "second"],
      [2, "third"],
    ]);

    // 0-row match handles cleanly without error.
    expect(await DB.editRow(ctx, dupConn.id, { schema: null, table: "items", key: { id: 999 }, op: "delete" })).toEqual({ affected: 0 });
  });

  it("[BE-B4-002] menjaga fidelitas PK/kolom BLOB dan menolak display BLOB terpotong", async () => {
    const binFile = path.join(tmp("bin"), "bin.db");
    const longBytes = Buffer.alloc(128, 0xab);
    const db = new DatabaseSync(binFile);
    db.exec(`
      CREATE TABLE blobs(id BLOB PRIMARY KEY, payload BLOB, note TEXT);
      INSERT INTO blobs(id, payload, note) VALUES (x'01020304', x'deadbeef', 'alpha');
    `);
    db.prepare("INSERT INTO blobs(id, payload, note) VALUES (?, ?, ?)").run(longBytes, Buffer.from([1, 2]), "long");
    db.close();

    const binConn = DB.saveConnection(ctx, { kind: "sqlite", file: binFile, name: "Bin" });

    // Truncated BLOB display strings must be rejected before hitting the DB.
    expect(() =>
      DB.buildEdit("sqlite", { schema: null, table: "blobs", key: { id: "\\x0102… (128 B)" }, values: { note: "x" }, op: "update" })
    ).toThrow(/terpotong/);
    expect(() =>
      DB.buildEdit("sqlite", { schema: null, table: "blobs", key: { id: 1 }, values: { payload: "\\x0102… (128 B)" }, op: "update" })
    ).toThrow(/terpotong/);

    await expect(
      DB.editRow(ctx, binConn.id, { schema: null, table: "blobs", key: { id: "\\xabababababababab… (128 B)" }, values: { note: "hijacked" }, op: "update" })
    ).rejects.toThrow(/terpotong/);

    // Short BLOB key formatted as \\x01020304 from ResultGrid/browse is decoded back to raw bytes.
    const browsed = await DB.browse(ctx, binConn.id, { schema: null, table: "blobs", filters: { note: "alpha" } });
    expect(browsed.rows[0][0]).toBe("\\x01020304");

    const upd = await DB.editRow(ctx, binConn.id, {
      schema: null,
      table: "blobs",
      key: { id: browsed.rows[0][0] },
      values: { payload: "\\xcafe00ff", note: "beta" },
      op: "update",
    });
    expect(upd).toEqual({ affected: 1 });

    // Verify payload remained BLOB (not TEXT) and note updated cleanly.
    const check = await DB.query(ctx, binConn.id, "SELECT typeof(id), typeof(payload), payload, note FROM blobs WHERE note = 'beta'");
    expect(check.rows).toEqual([["blob", "blob", "\\xcafe00ff", "beta"]]);

    // Raw Buffer key also works directly for >64B BLOB PKs.
    const updLong = await DB.editRow(ctx, binConn.id, {
      schema: null,
      table: "blobs",
      key: { id: longBytes },
      values: { note: "long-ok" },
      op: "update",
    });
    expect(updLong).toEqual({ affected: 1 });
  });
});

describe("[BE-B4-011/013/014] CSV formula neutralization, duplicate columns, looseToJson, detect & risk", () => {
  it("neutralizes CSV formula prefixes and disambiguates duplicate columns in toJson", () => {
    const csv = DB.toCsv({
      columns: [{ name: "a" }, { name: "b" }],
      rows: [
        ["=1+1", "+cmd"],
        ["-2+3", "@SUM(A1)"],
        ["\tcalc", "\r=evil"],
      ],
    });
    expect(csv).toContain("'=1+1,'+cmd\n");
    expect(csv).toContain("'-2+3,'@SUM(A1)\n");
    expect(csv).toContain("'\tcalc,\"'\r=evil\"\n");

    const json = JSON.parse(
      DB.toJson({
        columns: [{ name: "id" }, { name: "id" }, { name: "id_2" }, { name: "id" }],
        rows: [[1, 2, 3, 4]],
      })
    );
    expect(json).toEqual([{ id: 1, id_2: 2, id_2_2: 3, id_3: 4 }]);
  });

  it("does not corrupt ObjectId/ISODate inside quoted strings in looseToJson", () => {
    const parsed = JSON.parse(
      looseToJson(`{ a: 'ObjectId("64b7f0c2a1b2c3d4e5f60718")', b: "ISODate('2024-01-01')", real: ObjectId("64b7f0c2a1b2c3d4e5f60718") }`)
    );
    expect(parsed).toEqual({
      a: 'ObjectId("64b7f0c2a1b2c3d4e5f60718")',
      b: "ISODate('2024-01-01')",
      real: { $oid: "64b7f0c2a1b2c3d4e5f60718" },
    });
  });

  it("strips ?password= and sensitive query params in detect()", () => {
    const root = tmp("detect-q");
    fs.writeFileSync(
      path.join(root, ".env"),
      "REDIS_URL=redis://localhost:6379?password=querysecret&db=0\nDATABASE_URL=postgresql://app@localhost:5432/db?token=tok123&sslmode=require\n"
    );
    const list = detect(root);
    expect(JSON.stringify(list)).not.toContain("querysecret");
    expect(JSON.stringify(list)).not.toContain("tok123");
    const r = list.find((d) => d.kind === "redis")!;
    expect(r.hasPassword).toBe(true);
    expect(r.url).toContain("db=0");
    const pg = list.find((d) => d.kind === "postgres")!;
    expect(pg.url).toContain("sslmode=require");
    const fullRedis = detectFull(root).find((d) => d.kind === "redis")!;
    expect(fullRedis.password).toBe("querysecret");
  });

  it("flags dangerous Redis and Mongo commands in redisRisk / mongoRisk", () => {
    expect(redisRisk("MODULE LOAD /tmp/x.so")).toBeTruthy();
    expect(redisRisk("CLIENT PAUSE 5000")).toBeTruthy();
    expect(redisRisk("CLUSTER RESET HARD")).toBeTruthy();
    expect(redisRisk("CLUSTER FAILOVER FORCE")).toBeTruthy();
    expect(mongoRisk('db.users.renameCollection("other")')).toBeTruthy();
    expect(mongoRisk('db.users.findAndModify({ query: {}, remove: true })')).toBeTruthy();
    expect(mongoRisk('db.users.update({}, { $set: { a: 1 } })')).toBeTruthy();
    expect(mongoRisk('db.runCommand({ createUser: "x", pwd: "y", roles: [] })')).toBeTruthy();
    expect(mongoRisk('db.runCommand({ grantRolesToUser: "x", roles: ["root"] })')).toBeTruthy();
    expect(mongoRisk('db.runCommand({ renameCollection: "a.b", to: "a.c" })')).toBeTruthy();
  });
});

describe("V4-SEC-004, V4-BE-003/004 & V4-PERF-005 DB hardening and streaming", () => {
  it("extracts passwords from multi-host URIs and special password characters without plaintext leaks", () => {
    const m = DB.splitUrlPassword("mongodb://admin:s3cr3t!@h1.local:27017,h2.local:27017/appdb?replicaSet=rs0");
    expect(m).toEqual({
      url: "mongodb://admin@h1.local:27017,h2.local:27017/appdb?replicaSet=rs0",
      password: "s3cr3t!",
    });
    const pg = DB.splitUrlPassword("postgres://user:p%23w@h1,h2/mydb");
    expect(pg).toEqual({
      url: "postgres://user@h1,h2/mydb",
      password: "p#w",
    });
    expect(DB.extractDbFromUrl("mysql://root@localhost:3306/shop_prod?ssl=true")).toBe("shop_prod");
    expect(DB.extractDbFromUrl("mongodb://admin@h1:27017,h2:27017/analytics?replicaSet=rs0")).toBe("analytics");
  });

  it("clears stored password in saveConnection when host, port, or url changes without a new password", () => {
    const ud = tmp("host-change");
    const ctx = ctxFor(ud);

    const saved = DB.saveConnection(ctx, {
      kind: "postgres",
      name: "Prod",
      host: "db-a.internal",
      port: 5432,
      user: "app",
      database: "main",
      password: "old-secret-password",
    });
    expect(saved.hasPassword).toBe(true);

    // Non-host edit preserves stored password
    const renamed = DB.saveConnection(ctx, { ...saved, name: "Prod Renamed" });
    expect(renamed.hasPassword).toBe(true);

    // Changing host without supplying a new password clears the stored secret
    const movedHost = DB.saveConnection(ctx, { ...renamed, host: "db-b.internal" });
    expect(movedHost.hasPassword).toBe(false);

    // Re-save with multi-host URL password, verify no plaintext on disk, then change URL host
    const urlConn = DB.saveConnection(ctx, {
      kind: "mongodb",
      url: "mongodb://admin:multihostpw@h1:27017,h2:27017/app",
    });
    expect(urlConn.hasPassword).toBe(true);
    expect(fs.readFileSync(path.join(ud, "db-connections.json"), "utf8")).not.toContain("multihostpw");

    const movedUrl = DB.saveConnection(ctx, {
      ...urlConn,
      url: "mongodb://admin@h3:27017,h4:27017/app",
    });
    expect(movedUrl.hasPassword).toBe(false);
  });

  it("streams SQLite exportQuery in batches (>2000 rows) and respects sqlite dialect in splitStatements", async () => {
    const ud = tmp("stream-ud");
    const ctx = ctxFor(ud);
    const dbFile = path.join(tmp("stream-db"), "big.db");
    const raw = new DatabaseSync(dbFile);
    raw.exec("CREATE TABLE nums(id INTEGER PRIMARY KEY, label TEXT);");
    raw.exec("BEGIN;");
    const ins = raw.prepare("INSERT INTO nums(id, label) VALUES (?, ?)");
    for (let i = 1; i <= 2500; i++) ins.run(i, `row-${i}`);
    raw.exec("COMMIT;");
    raw.close();

    const conn = DB.saveConnection(ctx, { kind: "sqlite", file: dbFile, name: "Big" });
    try {
      // V4-BE-003: SQLite dialect does not treat $$ as Postgres dollar-quote
      const dRes = await DB.query(ctx, conn.id, "SELECT '$$; not split' AS s");
      expect(dRes.rows).toEqual([["$$; not split"]]);

      // V4-PERF-005: Batched streaming export over 2500 rows (> 2000 batch size)
      const csvOut = path.join(tmp("stream-out"), "big.csv");
      expect(await DB.exportQuery(ctx, conn.id, "SELECT id, label FROM nums ORDER BY id", "csv", csvOut)).toEqual({ rows: 2500 });
      const csvLines = fs.readFileSync(csvOut, "utf8").trim().split("\n");
      expect(csvLines).toHaveLength(2501);
      expect(csvLines[0]).toBe("id,label");
      expect(csvLines[2500]).toBe("2500,row-2500");

      const jsonOut = path.join(tmp("stream-out"), "big.json");
      expect(await DB.exportQuery(ctx, conn.id, "SELECT id, label FROM nums ORDER BY id", "json", jsonOut)).toEqual({ rows: 2500 });
      const parsed = JSON.parse(fs.readFileSync(jsonOut, "utf8")) as { id: number; label: string }[];
      expect(parsed).toHaveLength(2500);
      expect(parsed[0]).toEqual({ id: 1, label: "row-1" });
      expect(parsed[2499]).toEqual({ id: 2500, label: "row-2500" });
    } finally {
      await DB.disconnect(conn.id);
    }
  });

  it("detects SQLite queryStream truncation on exact batchSize multiples and cleans up failed export files", async () => {
    const { sqliteDriver } = await import("./drivers/sqlite");
    const ud = tmp("trunc-ud");
    const ctx = ctxFor(ud);
    const dbFile = path.join(tmp("trunc-db"), "trunc.db");
    const raw = new DatabaseSync(dbFile);
    raw.exec("CREATE TABLE items(id INTEGER PRIMARY KEY); INSERT INTO items(id) VALUES (1),(2),(3),(4),(5);");
    raw.close();

    const drv = await sqliteDriver(dbFile, true);
    try {
      // limit=4, batchSize=2 (exact multiple) on 5 rows -> truncated MUST be true
      const batches5: unknown[][][] = [];
      const res5 = await drv.queryStream!(
        "SELECT id FROM items ORDER BY id",
        { limit: 4, batchSize: 2, timeoutMs: 5000 },
        (b) => {
          batches5.push(b.rows);
        }
      );
      expect(res5.rowCount).toBe(4);
      expect(res5.truncated).toBe(true);
      expect(batches5.flat()).toEqual([[1], [2], [3], [4]]);

      // limit=4, batchSize=2 (exact multiple) on 4 rows -> truncated MUST be false
      const batches4: unknown[][][] = [];
      const res4 = await drv.queryStream!(
        "SELECT id FROM items WHERE id <= 4 ORDER BY id",
        { limit: 4, batchSize: 2, timeoutMs: 5000 },
        (b) => {
          batches4.push(b.rows);
        }
      );
      expect(res4.rowCount).toBe(4);
      expect(res4.truncated).toBe(false);
      expect(batches4.flat()).toEqual([[1], [2], [3], [4]]);
    } finally {
      await drv.close();
    }

    // Failed exportQuery must clean up partial/empty target file and not cause unhandled rejection
    const conn = DB.saveConnection(ctx, { kind: "sqlite", file: dbFile, name: "Trunc" });
    const outDir = tmp("fail-exp");
    const failTarget = path.join(outDir, "partial.csv");
    const missingDirTarget = path.join(outDir, "nonexistent-subdir", "out.csv");
    try {
      await expect(DB.exportQuery(ctx, conn.id, "SELECT * FROM missing_table", "csv", failTarget)).rejects.toThrow();
      expect(fs.existsSync(failTarget)).toBe(false);

      await expect(DB.exportQuery(ctx, conn.id, "SELECT id FROM items", "csv", missingDirTarget)).rejects.toThrow();
    } finally {
      await DB.disconnect(conn.id);
    }
  });

  it("[v5.7.1] flags CALL/EXEC, COPY ... FROM/TO [PROGRAM], and REPLACE INTO as risky", () => {
    expect(riskOf("CALL dangerous_proc()", "mysql")).toMatch(/CALL\/EXEC/);
    expect(riskOf("EXECUTE my_stmt", "postgres")).toMatch(/CALL\/EXEC/);
    expect(riskOf("COPY users TO PROGRAM 'sh'", "postgres")).toMatch(/PROGRAM/);
    expect(riskOf("COPY users FROM '/tmp/x.csv'", "postgres")).toMatch(/COPY/);
    expect(riskOf("REPLACE INTO users(id, name) VALUES (1, 'a')", "mysql")).toMatch(/REPLACE INTO/);
  });
});
