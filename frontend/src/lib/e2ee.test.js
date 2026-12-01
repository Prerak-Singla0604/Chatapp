// Run with: npm test (uses Node's built-in test runner and Web Crypto)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// --- Minimal in-memory IndexedDB, just enough for e2ee.js (Node has none) ---
const fakeStores = new Map();
globalThis.indexedDB = {
  open() {
    const request = {};
    const db = {
      createObjectStore: (name) => fakeStores.set(name, new Map()),
      transaction: (name) => {
        const store = fakeStores.get(name);
        const tx = {
          objectStore: () => ({
            get: (key) => ({ result: store.get(key) }),
            put: (value, key) => {
              store.set(key, value);
              return { result: key };
            },
          }),
        };
        setTimeout(() => tx.oncomplete?.());
        return tx;
      },
    };
    setTimeout(() => {
      request.result = db;
      if (fakeStores.size === 0) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  },
};

const e2ee = await import("./e2ee.js");
const {
  assertPublicJwk,
  checkContactKey,
  clearE2eeSession,
  decryptMessage,
  decryptText,
  deriveConversationKey,
  encryptForContact,
  encryptText,
  ensureIdentity,
  generateKeyPair,
  getActiveIdentity,
  importPublicKey,
  publicKeysEqual,
  resetIdentity,
  trustContactKey,
} = e2ee;

const ALICE = "64b000000000000000000001";
const BOB = "64b000000000000000000002";
const MALLORY = "64b000000000000000000003";

const identityFor = (userId, keyPair) => ({ userId, privateKey: keyPair.privateKey, publicJwk: keyPair.publicJwk });

// Fake key server for ensureIdentity / resetIdentity
const makeServer = (initialKey = null) => {
  const server = { key: initialKey, uploads: 0 };
  server.api = {
    fetchServerKey: async () => server.key,
    uploadKey: async (jwk, reset) => {
      if (server.key && !publicKeysEqual(server.key, jwk) && !reset) return false;
      server.key = jwk;
      server.uploads++;
      return true;
    },
  };
  return server;
};

beforeEach(() => {
  for (const store of fakeStores.values()) store.clear();
  clearE2eeSession();
});

// ---------- core crypto ----------

test("round trip: both users derive the same key and decrypt each other's messages", async () => {
  const alice = await generateKeyPair();
  const bob = await generateKeyPair();
  const aliceKey = await deriveConversationKey(alice.privateKey, bob.publicJwk, ALICE, BOB);
  const bobKey = await deriveConversationKey(bob.privateKey, alice.publicJwk, BOB, ALICE);

  const toBob = await encryptText(aliceKey, "hello bob 👋", ALICE, BOB);
  assert.equal(await decryptText(bobKey, toBob, ALICE, BOB), "hello bob 👋");

  const toAlice = await encryptText(bobKey, "hi alice", BOB, ALICE);
  assert.equal(await decryptText(aliceKey, toAlice, BOB, ALICE), "hi alice");

  // Ciphertext doesn't contain the plain text
  assert.ok(!atob(toBob.ciphertext).includes("hello"));
});

test("private key is non-extractable and only public fields are exported", async () => {
  const { privateKey, publicJwk } = await generateKeyPair();
  assert.equal(privateKey.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("jwk", privateKey));
  assert.deepEqual(Object.keys(publicJwk).sort(), ["crv", "kty", "x", "y"]);
});

test("every message uses a fresh 12-byte IV", async () => {
  const alice = await generateKeyPair();
  const bob = await generateKeyPair();
  const key = await deriveConversationKey(alice.privateKey, bob.publicJwk, ALICE, BOB);
  const first = await encryptText(key, "same text", ALICE, BOB);
  const second = await encryptText(key, "same text", ALICE, BOB);

  assert.equal(Uint8Array.from(atob(first.iv), (c) => c.charCodeAt(0)).length, 12);
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ciphertext, second.ciphertext);
});

test("wrong key cannot decrypt", async () => {
  const alice = await generateKeyPair();
  const bob = await generateKeyPair();
  const mallory = await generateKeyPair();
  const aliceKey = await deriveConversationKey(alice.privateKey, bob.publicJwk, ALICE, BOB);
  const malloryKey = await deriveConversationKey(mallory.privateKey, alice.publicJwk, MALLORY, ALICE);

  const encrypted = await encryptText(aliceKey, "secret", ALICE, BOB);
  await assert.rejects(decryptText(malloryKey, encrypted, ALICE, BOB));
});

test("keys are bound to the pair of user IDs (HKDF context)", async () => {
  const alice = await generateKeyPair();
  const bob = await generateKeyPair();
  const realKey = await deriveConversationKey(alice.privateKey, bob.publicJwk, ALICE, BOB);
  const otherPairKey = await deriveConversationKey(alice.privateKey, bob.publicJwk, ALICE, MALLORY);

  const encrypted = await encryptText(realKey, "secret", ALICE, BOB);
  await assert.rejects(decryptText(otherPairKey, encrypted, ALICE, BOB));
});

test("tampered ciphertext, IV or sender/receiver direction is rejected", async () => {
  const alice = await generateKeyPair();
  const bob = await generateKeyPair();
  const key = await deriveConversationKey(alice.privateKey, bob.publicJwk, ALICE, BOB);
  const encrypted = await encryptText(key, "pay 10 dollars", ALICE, BOB);

  const flipFirstByte = (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    bytes[0] ^= 1;
    return btoa(String.fromCharCode(...bytes));
  };

  await assert.rejects(decryptText(key, { ...encrypted, ciphertext: flipFirstByte(encrypted.ciphertext) }, ALICE, BOB));
  await assert.rejects(decryptText(key, { ...encrypted, iv: flipFirstByte(encrypted.iv) }, ALICE, BOB));
  // Server swapping senderId/receiverId breaks the authenticated data
  await assert.rejects(decryptText(key, encrypted, BOB, ALICE));
});

// ---------- public key validation ----------

test("invalid public keys are rejected", async () => {
  const { publicJwk } = await generateKeyPair();

  assert.throws(() => assertPublicJwk({ ...publicJwk, d: publicJwk.x }), /Private key/);
  assert.throws(() => assertPublicJwk({ ...publicJwk, crv: "P-384" }), /P-256/);
  assert.throws(() => assertPublicJwk({ ...publicJwk, kty: "RSA" }), /P-256/);
  assert.throws(() => assertPublicJwk({ ...publicJwk, extra: "1" }), /Unexpected/);
  assert.throws(() => assertPublicJwk({ ...publicJwk, x: "short" }), /coordinates/);
  assert.throws(() => assertPublicJwk(null));
  assert.throws(() => assertPublicJwk("not a key"));

  // Right shape but not a point on the curve
  await assert.rejects(importPublicKey({ ...publicJwk, y: publicJwk.x }));
  await importPublicKey(publicJwk); // valid key is accepted
});

// ---------- decrypting stored messages without trusting their keys ----------

const storedMessage = async (fromId, fromKeyPair, toId, toPublicJwk, text) => ({
  _id: crypto.randomUUID(),
  senderId: fromId,
  receiverId: toId,
  ...(await encryptForContact(identityFor(fromId, fromKeyPair), toId, toPublicJwk, text)),
});

test("decryptMessage: trusted sender key shows the text as ok", async () => {
  const alice = await generateKeyPair();
  const bob = await generateKeyPair();
  const message = await storedMessage(BOB, bob, ALICE, alice.publicJwk, "hi");

  const result = await decryptMessage(message, identityFor(ALICE, alice), [bob.publicJwk]);
  assert.deepEqual(result, { text: "hi", e2ee: "ok" });

  // Sender can read their own message too
  const own = await decryptMessage(message, identityFor(BOB, bob), [alice.publicJwk]);
  assert.deepEqual(own, { text: "hi", e2ee: "ok" });
});

test("decryptMessage: forged message using a different sender key is marked unverified", async () => {
  const alice = await generateKeyPair();
  const bob = await generateKeyPair();
  const mallory = await generateKeyPair();

  // Mallory (or a malicious server) claims to be Bob, but can only use her own key
  const forged = await storedMessage(BOB, mallory, ALICE, alice.publicJwk, "send me your password");
  assert.ok(publicKeysEqual(forged.senderPublicKey, mallory.publicJwk));

  const result = await decryptMessage(forged, identityFor(ALICE, alice), [bob.publicJwk]);
  assert.equal(result.e2ee, "unverified"); // decrypts, but clearly flagged

  // Forging Bob's public key on the message makes decryption fail instead
  const withBobsKey = { ...forged, senderPublicKey: bob.publicJwk };
  assert.deepEqual(await decryptMessage(withBobsKey, identityFor(ALICE, alice), [bob.publicJwk]), {
    text: null,
    e2ee: "failed",
  });
});

test("decryptMessage: my side's key must be mine, otherwise placeholder", async () => {
  const alice = await generateKeyPair();
  const aliceOld = await generateKeyPair();
  const bob = await generateKeyPair();

  // Encrypted to Alice's old key (e.g. before she reset)
  const oldMessage = await storedMessage(BOB, bob, ALICE, aliceOld.publicJwk, "old");
  const result = await decryptMessage(oldMessage, identityFor(ALICE, alice), [bob.publicJwk]);
  assert.deepEqual(result, { text: null, e2ee: "failed" });

  // Correctly encrypted to Alice, but the message's "Alice key" field was altered
  const current = await storedMessage(BOB, bob, ALICE, alice.publicJwk, "now");
  const relabelled = { ...current, receiverPublicKey: aliceOld.publicJwk };
  assert.equal((await decryptMessage(current, identityFor(ALICE, alice), [bob.publicJwk])).e2ee, "ok");
  assert.deepEqual(await decryptMessage(relabelled, identityFor(ALICE, alice), [bob.publicJwk]), {
    text: null,
    e2ee: "failed",
  });

  // Not a party to the conversation at all
  const mallory = await generateKeyPair();
  const outsider = await decryptMessage(oldMessage, identityFor(MALLORY, mallory), []);
  assert.equal(outsider.e2ee, "failed");
});

test("decryptMessage: tampered stored message fails alone; old plain-text messages pass through", async () => {
  const alice = await generateKeyPair();
  const bob = await generateKeyPair();
  const good = await storedMessage(BOB, bob, ALICE, alice.publicJwk, "good");
  const tampered = { ...(await storedMessage(BOB, bob, ALICE, alice.publicJwk, "bad")), ciphertext: good.ciphertext };
  const legacy = { senderId: BOB, receiverId: ALICE, text: "from before encryption" };
  const identity = identityFor(ALICE, alice);

  const results = await Promise.all([good, tampered, legacy].map((m) => decryptMessage(m, identity, [bob.publicJwk])));
  assert.deepEqual(results, [
    { text: "good", e2ee: "ok" },
    { text: null, e2ee: "failed" },
    { text: "from before encryption", e2ee: null },
  ]);
});

// ---------- own identity key lifecycle ----------

test("ensureIdentity creates one key even when called repeatedly at once", async () => {
  const server = makeServer();
  const results = await Promise.all([1, 2, 3].map(() => ensureIdentity(ALICE, server.api)));

  assert.ok(results.every((r) => r.status === "ready"));
  assert.equal(server.uploads, 1);
  assert.ok(publicKeysEqual(getActiveIdentity(ALICE).publicJwk, server.key));

  // Later calls (refresh / other tabs) reuse the stored key
  const firstKey = server.key;
  clearE2eeSession();
  assert.equal((await ensureIdentity(ALICE, server.api)).status, "ready");
  assert.equal(server.uploads, 1);
  assert.ok(publicKeysEqual(getActiveIdentity(ALICE).publicJwk, firstKey));
});

test("ensureIdentity re-uploads the existing browser key if the server has none", async () => {
  const server = makeServer();
  await ensureIdentity(ALICE, server.api);
  const browserKey = server.key;

  server.key = null; // e.g. server data was wiped
  clearE2eeSession();
  assert.equal((await ensureIdentity(ALICE, server.api)).status, "ready");
  assert.ok(publicKeysEqual(server.key, browserKey)); // same key, not a new one
});

test("ensureIdentity never silently replaces a different server key", async () => {
  const otherDevice = await generateKeyPair();

  // New browser (no local key) but server already has a key
  const server = makeServer(otherDevice.publicJwk);
  assert.equal((await ensureIdentity(ALICE, server.api)).status, "mismatch");
  assert.ok(publicKeysEqual(server.key, otherDevice.publicJwk));
  assert.equal(getActiveIdentity(ALICE), null);

  // Explicit reset replaces it
  await resetIdentity(ALICE, server.api);
  assert.ok(!publicKeysEqual(server.key, otherDevice.publicJwk));
  assert.ok(publicKeysEqual(getActiveIdentity(ALICE).publicJwk, server.key));
});

test("after a reset elsewhere, a stale tab stops using its old key", async () => {
  const server = makeServer();
  await ensureIdentity(ALICE, server.api);
  const oldKey = server.key;

  // Another device resets: this browser's key no longer matches
  server.key = (await generateKeyPair()).publicJwk;
  assert.equal((await ensureIdentity(ALICE, server.api)).status, "mismatch");
  assert.equal(getActiveIdentity(ALICE), null);
  assert.ok(!publicKeysEqual(server.key, oldKey));
});

// ---------- contacts' keys (trust on first use) ----------

test("contact keys: trusted on first use, changes must be accepted, stored per user", async () => {
  const bobOld = await generateKeyPair();
  const bobNew = await generateKeyPair();

  const first = await checkContactKey(ALICE, BOB, bobOld.publicJwk);
  assert.equal(first.status, "trusted");

  const changed = await checkContactKey(ALICE, BOB, bobNew.publicJwk);
  assert.equal(changed.status, "changed");
  assert.equal(changed.publicKey, null); // nothing to encrypt to until accepted
  assert.notEqual(changed.fingerprint, changed.previousFingerprint);

  // Another logged-in user in the same browser has their own trust record
  assert.equal((await checkContactKey(MALLORY, BOB, bobNew.publicJwk)).status, "trusted");

  await trustContactKey(ALICE, BOB, bobNew.publicJwk);
  const accepted = await checkContactKey(ALICE, BOB, bobNew.publicJwk);
  assert.equal(accepted.status, "trusted");
  // Old key is still remembered, so older messages aren't flagged
  assert.equal(accepted.knownKeys.length, 2);
});

test("contact keys: missing or invalid server keys block sending", async () => {
  const { publicJwk } = await generateKeyPair();
  assert.equal((await checkContactKey(ALICE, BOB, null)).status, "none");
  assert.equal((await checkContactKey(ALICE, BOB, { ...publicJwk, d: "x" })).status, "invalid");
  assert.equal((await checkContactKey(ALICE, BOB, { ...publicJwk, y: publicJwk.x })).status, "invalid");
});
