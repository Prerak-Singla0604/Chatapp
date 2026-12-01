// End-to-end encryption for one-to-one text messages.
//
// - Each user has an ECDH P-256 key pair. The private key is created as
//   non-extractable and kept in IndexedDB, so it can never be exported,
//   sent or logged.
// - Two users derive the same AES-256-GCM key: ECDH gives a shared secret,
//   then HKDF-SHA-256 turns it into a key bound to both user IDs.
// - Every message gets a fresh random 12-byte IV.
// - Contacts' public keys are remembered per logged-in user ("trust on first
//   use"). A changed key must be accepted before it is used for sending.
//
// Only the browser's built-in Web Crypto API is used.

const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const KEY_ALGORITHM = { name: "ECDH", namedCurve: "P-256" };
const HKDF_SALT = encoder.encode("connectly-e2ee-v1-salt");
const IV_BYTES = 12;

// Server rejects ciphertext over 16384 base64 chars; stay safely under it.
export const MAX_TEXT_BYTES = 12000;

// ---------- encoding helpers ----------

const toBase64 = (buffer) => {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
};

const fromBase64 = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

const sortedPair = (idA, idB) => [String(idA), String(idB)].sort();

// Additional authenticated data: binds each ciphertext to its direction, so a
// message can't be replayed as if it came from the other person.
const messageAad = (senderId, receiverId) =>
  encoder.encode(`connectly-msg-v1|${senderId}|${receiverId}`);

// ---------- public keys ----------

const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;

// Returns a clean { kty, crv, x, y } public JWK or throws. Rejects private key
// data and anything else unexpected.
export function assertPublicJwk(jwk) {
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) throw new Error("Public key missing");
  if ("d" in jwk) throw new Error("Private key data is not allowed");
  const allowed = ["kty", "crv", "x", "y"];
  if (Object.keys(jwk).some((field) => !allowed.includes(field))) {
    throw new Error("Unexpected public key fields");
  }
  if (jwk.kty !== "EC" || jwk.crv !== "P-256") throw new Error("Public key must be EC P-256");
  if (!BASE64URL_32_BYTES.test(jwk.x ?? "") || !BASE64URL_32_BYTES.test(jwk.y ?? "")) {
    throw new Error("Public key coordinates are invalid");
  }
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
}

export function publicKeysEqual(a, b) {
  return Boolean(a && b) && a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y;
}

// Validates shape, then lets Web Crypto check the point is on the curve.
export async function importPublicKey(jwk) {
  const clean = assertPublicJwk(jwk);
  return subtle.importKey("jwk", clean, KEY_ALGORITHM, true, []);
}

export async function exportPublicKey(publicKey) {
  const { kty, crv, x, y } = await subtle.exportKey("jwk", publicKey);
  return { kty, crv, x, y };
}

// Short human-readable code so people can compare keys out of band.
export async function keyFingerprint(jwk) {
  const { x, y } = assertPublicJwk(jwk);
  const digest = await subtle.digest("SHA-256", encoder.encode(`${x}.${y}`));
  const hex = Array.from(new Uint8Array(digest).slice(0, 10), (b) => b.toString(16).padStart(2, "0")).join("");
  return hex.match(/.{4}/g).join(" ");
}

// ---------- key pairs and shared keys ----------

export async function generateKeyPair() {
  // extractable = false applies to the private key; the public key of an
  // asymmetric pair is always exportable.
  const { privateKey, publicKey } = await subtle.generateKey(KEY_ALGORITHM, false, ["deriveBits"]);
  return { privateKey, publicKey, publicJwk: await exportPublicKey(publicKey) };
}

export async function deriveConversationKey(privateKey, peerPublicJwk, userIdA, userIdB) {
  const peerPublicKey = await importPublicKey(peerPublicJwk);
  const sharedBits = await subtle.deriveBits({ name: "ECDH", public: peerPublicKey }, privateKey, 256);
  const hkdfKey = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  const [first, second] = sortedPair(userIdA, userIdB);

  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: HKDF_SALT,
      info: encoder.encode(`connectly-e2ee-v1|${first}|${second}`),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptText(aesKey, text, senderId, receiverId) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: messageAad(senderId, receiverId) },
    aesKey,
    encoder.encode(text)
  );
  return { ciphertext: toBase64(ciphertext), iv: toBase64(iv) };
}

// Throws if the key is wrong or anything was tampered with (GCM tag check).
export async function decryptText(aesKey, { ciphertext, iv }, senderId, receiverId) {
  const ivBytes = fromBase64(iv);
  if (ivBytes.length !== IV_BYTES) throw new Error("Invalid IV");
  const plaintext = await subtle.decrypt(
    { name: "AES-GCM", iv: ivBytes, additionalData: messageAad(senderId, receiverId) },
    aesKey,
    fromBase64(ciphertext)
  );
  return decoder.decode(plaintext);
}

// ---------- in-memory session (cleared on logout / key reset) ----------

let activeIdentity = null; // { userId, privateKey, publicJwk }
const conversationKeyCache = new Map();

export function getActiveIdentity(userId) {
  return activeIdentity && activeIdentity.userId === String(userId) ? activeIdentity : null;
}

export function clearE2eeSession() {
  activeIdentity = null;
  conversationKeyCache.clear();
}

function getConversationKey(identity, peerId, peerPublicJwk) {
  const cacheKey = [identity.userId, identity.publicJwk.x, peerId, peerPublicJwk.x, peerPublicJwk.y].join("|");
  if (!conversationKeyCache.has(cacheKey)) {
    const keyPromise = deriveConversationKey(identity.privateKey, peerPublicJwk, identity.userId, peerId);
    // Don't cache failures (e.g. an invalid key)
    keyPromise.catch(() => conversationKeyCache.delete(cacheKey));
    conversationKeyCache.set(cacheKey, keyPromise);
  }
  return conversationKeyCache.get(cacheKey);
}

export async function encryptForContact(identity, peerId, peerPublicJwk, text) {
  if (encoder.encode(text).length > MAX_TEXT_BYTES) throw new Error("Message is too long");
  const aesKey = await getConversationKey(identity, String(peerId), peerPublicJwk);
  const encrypted = await encryptText(aesKey, text, identity.userId, String(peerId));
  return {
    ...encrypted,
    senderPublicKey: identity.publicJwk,
    receiverPublicKey: assertPublicJwk(peerPublicJwk),
  };
}

export const isEncryptedMessage = (message) => Boolean(message?.ciphertext || message?.iv);

// Decrypts a stored message for display. Never trusts the keys stored on the
// message blindly:
// - the key for my side must be my current key, otherwise "failed";
// - the peer's key must be one I have accepted, otherwise "unverified"
//   (shown with a warning even if it decrypts).
// Returns { text, e2ee: "ok" | "unverified" | "failed" }.
export async function decryptMessage(message, identity, trustedPeerKeys = []) {
  if (!isEncryptedMessage(message)) return { text: message.text, e2ee: null };

  const senderId = String(message.senderId);
  const receiverId = String(message.receiverId);
  const iAmSender = senderId === identity?.userId;
  const iAmReceiver = receiverId === identity?.userId;

  if (!identity || (!iAmSender && !iAmReceiver)) return { text: null, e2ee: "failed" };

  const myKeyOnMessage = iAmSender ? message.senderPublicKey : message.receiverPublicKey;
  const peerKeyOnMessage = iAmSender ? message.receiverPublicKey : message.senderPublicKey;
  const peerId = iAmSender ? receiverId : senderId;

  if (!publicKeysEqual(myKeyOnMessage, identity.publicJwk)) return { text: null, e2ee: "failed" };

  try {
    const aesKey = await getConversationKey(identity, peerId, peerKeyOnMessage);
    const text = await decryptText(aesKey, message, senderId, receiverId);
    const recognised = trustedPeerKeys.some((key) => publicKeysEqual(key, peerKeyOnMessage));
    return { text, e2ee: recognised ? "ok" : "unverified" };
  } catch {
    return { text: null, e2ee: "failed" };
  }
}

// ---------- IndexedDB storage ----------

const DB_NAME = "connectly-e2ee";
const IDENTITY_STORE = "identityKeys"; // userId -> { privateKey, publicKey, publicJwk }
const CONTACT_STORE = "contactKeys"; // `${ownerId}:${contactId}` -> { current, known[] }

let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(IDENTITY_STORE);
        request.result.createObjectStore(CONTACT_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    dbPromise.catch(() => (dbPromise = null));
  }
  return dbPromise;
}

async function idbRequest(storeName, mode, makeRequest) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const request = makeRequest(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const idbGet = (store, key) => idbRequest(store, "readonly", (s) => s.get(key));
const idbPut = (store, key, value) => idbRequest(store, "readwrite", (s) => s.put(value, key));

// ---------- own identity key (safe across tabs and repeated effects) ----------

// Web Locks make sure only one tab at a time creates or replaces a key.
function withIdentityLock(userId, task) {
  if (globalThis.navigator?.locks) {
    return navigator.locks.request(`connectly-e2ee-identity-${userId}`, task);
  }
  return task();
}

const pendingEnsures = new Map(); // userId -> Promise (dedupes React StrictMode double effects)

function activate(userId, stored) {
  const previous = activeIdentity;
  if (!previous || previous.userId !== userId || !publicKeysEqual(previous.publicJwk, stored.publicJwk)) {
    conversationKeyCache.clear();
  }
  activeIdentity = { userId, privateKey: stored.privateKey, publicJwk: stored.publicJwk };
  return activeIdentity;
}

// Loads or creates this user's key pair.
// - fetchServerKey(): the public key the server currently has (or null)
// - uploadKey(jwk, reset): returns true if stored, false if the server already
//   has a different key
// Returns { status: "ready" } or { status: "mismatch" } (a different key is
// registered; the user must explicitly reset).
export function ensureIdentity(userId, { fetchServerKey, uploadKey }) {
  userId = String(userId);
  if (pendingEnsures.has(userId)) return pendingEnsures.get(userId);

  const promise = withIdentityLock(userId, async () => {
    const stored = await idbGet(IDENTITY_STORE, userId);
    const serverKey = await fetchServerKey();

    if (stored && serverKey) {
      if (publicKeysEqual(stored.publicJwk, serverKey)) {
        activate(userId, stored);
        return { status: "ready" };
      }
      if (getActiveIdentity(userId)) clearE2eeSession();
      return { status: "mismatch" };
    }

    if (stored && !serverKey) {
      // Key exists in this browser but not on the server: re-upload it, never replace it
      if (!(await uploadKey(stored.publicJwk, false))) return { status: "mismatch" };
      activate(userId, stored);
      return { status: "ready" };
    }

    if (!stored && serverKey) {
      // New device or cleared browser data: don't silently replace the key
      return { status: "mismatch" };
    }

    const created = await generateKeyPair();
    await idbPut(IDENTITY_STORE, userId, created);
    if (!(await uploadKey(created.publicJwk, false))) return { status: "mismatch" };
    activate(userId, created);
    return { status: "ready" };
  }).finally(() => pendingEnsures.delete(userId));

  pendingEnsures.set(userId, promise);
  return promise;
}

// Explicit user-confirmed reset: new key pair replaces the old one everywhere.
export function resetIdentity(userId, { uploadKey }) {
  userId = String(userId);
  return withIdentityLock(userId, async () => {
    const created = await generateKeyPair();
    // Save locally first: if the upload fails, the next attempt simply resets again
    await idbPut(IDENTITY_STORE, userId, created);
    if (!(await uploadKey(created.publicJwk, true))) throw new Error("Key reset was rejected");
    activate(userId, created);
    notifyOtherTabs(userId);
    return { status: "ready" };
  });
}

// ---------- tell other tabs in this browser about a reset ----------

const TAB_CHANNEL = "connectly-e2ee";
let tabChannel = null;

const getTabChannel = () => {
  if (!tabChannel && typeof BroadcastChannel !== "undefined") {
    tabChannel = new BroadcastChannel(TAB_CHANNEL);
    tabChannel.unref?.(); // Node only (tests): don't keep the process alive
  }
  return tabChannel;
};

function notifyOtherTabs(userId) {
  getTabChannel()?.postMessage({ type: "identityReset", userId });
}

// Calls onReset(userId) when another tab resets a key. Returns an unsubscribe fn.
export function onIdentityResetInOtherTab(onReset) {
  const channel = getTabChannel();
  if (!channel) return () => {};
  const listener = (event) => {
    if (event.data?.type === "identityReset") onReset(event.data.userId);
  };
  channel.addEventListener("message", listener);
  return () => channel.removeEventListener("message", listener);
}

// ---------- contacts' keys (trust on first use, per logged-in user) ----------

const contactRecordId = (ownerId, contactId) => `${ownerId}:${contactId}`;

// Compares the server's key for a contact with the keys this user has accepted.
// status: "trusted" | "changed" (must be accepted) | "none" (no key) | "invalid"
export async function checkContactKey(ownerId, contactId, serverKey) {
  const recordId = contactRecordId(ownerId, contactId);
  let record = await idbGet(CONTACT_STORE, recordId);
  const knownKeys = record?.known ?? [];

  if (!serverKey) return { status: "none", publicKey: null, knownKeys };

  let cleanKey;
  try {
    cleanKey = assertPublicJwk(serverKey);
    await importPublicKey(cleanKey);
  } catch {
    return { status: "invalid", publicKey: null, knownKeys };
  }

  if (!record) {
    // First time we see this contact's key: trust it (TOFU)
    record = { current: cleanKey, known: [cleanKey] };
    await idbPut(CONTACT_STORE, recordId, record);
  }

  const fingerprint = await keyFingerprint(cleanKey);

  if (publicKeysEqual(record.current, cleanKey)) {
    return { status: "trusted", publicKey: cleanKey, knownKeys: record.known, fingerprint };
  }

  return {
    status: "changed",
    publicKey: null, // never encrypt to an unaccepted key
    pendingKey: cleanKey,
    knownKeys: record.known,
    fingerprint,
    previousFingerprint: await keyFingerprint(record.current),
  };
}

// The user explicitly accepted a contact's new key.
export async function trustContactKey(ownerId, contactId, publicKey) {
  const cleanKey = assertPublicJwk(publicKey);
  const recordId = contactRecordId(ownerId, contactId);
  const record = (await idbGet(CONTACT_STORE, recordId)) ?? { known: [] };
  const known = record.known.some((key) => publicKeysEqual(key, cleanKey))
    ? record.known
    : [...record.known, cleanKey];
  await idbPut(CONTACT_STORE, recordId, { current: cleanKey, known });
}
