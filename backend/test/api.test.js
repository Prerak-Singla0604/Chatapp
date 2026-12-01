// End-to-end API test against a throwaway local mongod (never your real database).
// Skipped automatically if `mongod` isn't installed.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "child_process";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import mongoose from "mongoose";
import {
  decryptMessage,
  encryptForContact,
  generateKeyPair,
} from "../../frontend/src/lib/e2ee.js";

const hasMongod = spawnSync("mongod", ["--version"]).status === 0;
const MONGO_PORT = 27100 + Math.floor(Math.random() * 500);
const API_PORT = 5600 + Math.floor(Math.random() * 300);
const API = `http://127.0.0.1:${API_PORT}/api`;
const MONGO_URI = `mongodb://127.0.0.1:${MONGO_PORT}/connectly_test`;
const SECRET_TEXT = "my very secret caption 12345";

let dbPath;
let mongod;
let server;

const waitForOutput = (child, pattern, timeoutMs = 20000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${pattern}`)), timeoutMs);
    const onData = (data) => {
      if (pattern.test(data.toString())) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
  });

const request = async (method, url, { cookie, body } = {}) => {
  const res = await fetch(`${API}${url}`, {
    method,
    headers: { "Content-Type": "application/json", ...(cookie && { Cookie: cookie }) },
    body: body && JSON.stringify(body),
  });
  const setCookie = res.headers.get("set-cookie");
  return {
    status: res.status,
    data: await res.json().catch(() => null),
    cookie: setCookie?.split(";")[0],
  };
};

const signup = async (name) => {
  const res = await request("POST", "/auth/signup", {
    body: { fullName: name, email: `${name}@test.local`, password: "password123" },
  });
  assert.equal(res.status, 201);
  return { id: res.data._id, cookie: res.cookie };
};

before(async () => {
  if (!hasMongod) return;
  dbPath = mkdtempSync(path.join(tmpdir(), "connectly-test-db-"));
  mongod = spawn("mongod", ["--dbpath", dbPath, "--port", String(MONGO_PORT), "--bind_ip", "127.0.0.1"]);
  await waitForOutput(mongod, /Waiting for connections/);

  server = spawn("node", ["src/index.js"], {
    cwd: path.resolve(import.meta.dirname, ".."),
    env: {
      ...process.env,
      PORT: String(API_PORT),
      MONGODB_URI: MONGO_URI,
      JWT_SECRET: "test-secret",
      NODE_ENV: "development",
    },
  });
  await waitForOutput(server, /MongoDB connected/);
  await mongoose.connect(MONGO_URI);
});

after(async () => {
  await mongoose.disconnect();
  server?.kill();
  mongod?.kill();
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (dbPath) rmSync(dbPath, { recursive: true, force: true });
});

test("public keys and encrypted messages through the real API", { skip: !hasMongod && "mongod not installed" }, async (t) => {
  const alice = await signup("alice");
  const bob = await signup("bob");
  const carol = await signup("carol"); // never sets a key
  const aliceKeys = await generateKeyPair();
  const bobKeys = await generateKeyPair();
  const aliceIdentity = { userId: alice.id, privateKey: aliceKeys.privateKey, publicJwk: aliceKeys.publicJwk };
  const bobIdentity = { userId: bob.id, privateKey: bobKeys.privateKey, publicJwk: bobKeys.publicJwk };

  await t.test("public key route", async () => {
    assert.equal((await request("PUT", "/auth/public-key", { body: { publicKey: aliceKeys.publicJwk } })).status, 401);

    const withPrivate = { ...aliceKeys.publicJwk, d: aliceKeys.publicJwk.x };
    const rejected = await request("PUT", "/auth/public-key", { cookie: alice.cookie, body: { publicKey: withPrivate } });
    assert.equal(rejected.status, 400);
    assert.match(rejected.data.message, /Private key/);

    const offCurve = { ...aliceKeys.publicJwk, y: aliceKeys.publicJwk.x };
    assert.equal((await request("PUT", "/auth/public-key", { cookie: alice.cookie, body: { publicKey: offCurve } })).status, 400);

    assert.equal((await request("PUT", "/auth/public-key", { cookie: alice.cookie, body: { publicKey: aliceKeys.publicJwk } })).status, 200);
    assert.equal((await request("PUT", "/auth/public-key", { cookie: bob.cookie, body: { publicKey: bobKeys.publicJwk } })).status, 200);

    // Same key again is fine; a different key needs an explicit reset
    assert.equal((await request("PUT", "/auth/public-key", { cookie: alice.cookie, body: { publicKey: aliceKeys.publicJwk } })).status, 200);
    const other = await generateKeyPair();
    const conflict = await request("PUT", "/auth/public-key", { cookie: alice.cookie, body: { publicKey: other.publicJwk } });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.data.code, "KEY_EXISTS");

    const fetched = await request("GET", `/auth/public-key/${alice.id}`, { cookie: bob.cookie });
    assert.deepEqual(fetched.data.publicKey, aliceKeys.publicJwk);
    assert.equal((await request("GET", `/auth/public-key/${carol.id}`, { cookie: bob.cookie })).data.publicKey, null);
  });

  const encrypted = await encryptForContact(aliceIdentity, bob.id, bobKeys.publicJwk, SECRET_TEXT);
  const send = (to, body, from = alice) => request("POST", `/messages/send/${to}`, { cookie: from.cookie, body });

  await t.test("send validation", async () => {
    assert.equal((await send(bob.id, { text: "plain text" })).status, 400);
    assert.equal((await send(bob.id, { ...encrypted, text: SECRET_TEXT })).status, 400);
    assert.equal((await send(bob.id, {})).status, 400);
    assert.equal((await send(bob.id, { ...encrypted, iv: undefined })).status, 400);
    assert.equal((await send(bob.id, { ...encrypted, ciphertext: undefined })).status, 400);
    assert.equal((await send(bob.id, { ...encrypted, ciphertext: "A".repeat(20000) })).status, 400);
    assert.equal((await send(bob.id, { ...encrypted, receiverPublicKey: { ...bobKeys.publicJwk, d: "x" } })).status, 400);

    const stranger = await generateKeyPair();
    const wrongReceiver = await send(bob.id, { ...encrypted, receiverPublicKey: stranger.publicJwk });
    assert.equal(wrongReceiver.data.code, "RECIPIENT_KEY_CHANGED");
    const wrongSender = await send(bob.id, { ...encrypted, senderPublicKey: stranger.publicJwk });
    assert.equal(wrongSender.data.code, "SENDER_KEY_CHANGED");
    const noKey = await send(carol.id, { ...encrypted, receiverPublicKey: stranger.publicJwk });
    assert.equal(noKey.data.code, "RECIPIENT_NO_KEY");
  });

  await t.test("valid encrypted message is stored and readable only by the pair", async () => {
    const sent = await send(bob.id, encrypted);
    assert.equal(sent.status, 201);
    assert.equal(sent.data.text, undefined);

    const history = await request("GET", `/messages/${alice.id}`, { cookie: bob.cookie });
    const stored = history.data.find((m) => m._id === sent.data._id);
    const result = await decryptMessage(stored, bobIdentity, [aliceKeys.publicJwk]);
    assert.deepEqual(result, { text: SECRET_TEXT, e2ee: "ok" });

    // Nothing in the database contains the plain text
    const allDocs = await mongoose.connection.db.collection("messages").find().toArray();
    assert.ok(allDocs.length > 0);
    assert.ok(allDocs.every((doc) => doc.text === undefined));
    assert.ok(!JSON.stringify(allDocs).includes(SECRET_TEXT));
    // No private key data stored on users
    const users = await mongoose.connection.db.collection("users").find().toArray();
    assert.ok(users.every((u) => !u.publicKey || !("d" in u.publicKey)));
  });

  await t.test("explicit reset replaces the key", async () => {
    const newKeys = await generateKeyPair();
    const reset = await request("PUT", "/auth/public-key", {
      cookie: alice.cookie,
      body: { publicKey: newKeys.publicJwk, reset: true },
    });
    assert.equal(reset.status, 200);
    assert.deepEqual(reset.data.publicKey, newKeys.publicJwk);

    // Old key can no longer be used for sending
    const stale = await send(bob.id, encrypted);
    assert.equal(stale.data.code, "SENDER_KEY_CHANGED");
  });
});
