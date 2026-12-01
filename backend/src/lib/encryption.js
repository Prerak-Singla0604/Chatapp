import { createPublicKey } from "crypto";

// The server never encrypts or decrypts anything. These helpers only check
// that what clients send has the right shape, so that bad keys or plain text
// are rejected before they are stored.

export const IV_BYTES = 12; // AES-GCM nonce size
export const GCM_TAG_BYTES = 16;
export const MAX_CIPHERTEXT_LENGTH = 16384; // base64 characters (~12 KB of text)

const PUBLIC_KEY_FIELDS = ["kty", "crv", "x", "y"];
const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// Returns { publicKey } with only the public fields, or { error }.
export const validatePublicKey = (jwk) => {
  if (!isPlainObject(jwk)) {
    return { error: "Public key must be a JWK object" };
  }

  if ("d" in jwk) {
    return { error: "Private key data must never be sent to the server" };
  }

  const extraFields = Object.keys(jwk).filter((field) => !PUBLIC_KEY_FIELDS.includes(field));
  if (extraFields.length > 0) {
    return { error: `Unexpected public key fields: ${extraFields.join(", ")}` };
  }

  if (jwk.kty !== "EC" || jwk.crv !== "P-256") {
    return { error: "Public key must be an EC P-256 key" };
  }

  if (!BASE64URL_32_BYTES.test(jwk.x ?? "") || !BASE64URL_32_BYTES.test(jwk.y ?? "")) {
    return { error: "Public key coordinates are invalid" };
  }

  const publicKey = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };

  try {
    // Throws if the point is not on the P-256 curve
    createPublicKey({ key: publicKey, format: "jwk" });
  } catch {
    return { error: "Public key is not a valid P-256 point" };
  }

  return { publicKey };
};

export const publicKeysEqual = (a, b) =>
  Boolean(a && b) && PUBLIC_KEY_FIELDS.every((field) => a[field] === b[field]);

const decodedLength = (value) => {
  if (typeof value !== "string" || value.length % 4 !== 0 || !BASE64.test(value)) return -1;
  const bytes = Buffer.from(value, "base64");
  // Reject non-canonical encodings so the stored value is exactly what was checked
  return bytes.toString("base64") === value ? bytes.length : -1;
};

// Checks the encrypted text fields of a new message. Returns { error } or {}.
export const validateEncryptedText = ({ ciphertext, iv }) => {
  if (ciphertext === undefined || iv === undefined) {
    return { error: "Encrypted text needs both ciphertext and iv" };
  }

  if (typeof ciphertext !== "string" || ciphertext.length > MAX_CIPHERTEXT_LENGTH) {
    return { error: "Encrypted message is too long" };
  }

  // Ciphertext always includes the 16-byte GCM tag plus at least one byte of text
  if (decodedLength(ciphertext) <= GCM_TAG_BYTES) {
    return { error: "Ciphertext is invalid" };
  }

  if (decodedLength(iv) !== IV_BYTES) {
    return { error: `IV must be ${IV_BYTES} bytes` };
  }

  return {};
};
