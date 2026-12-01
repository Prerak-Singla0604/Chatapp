import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "crypto";
import {
  MAX_CIPHERTEXT_LENGTH,
  publicKeysEqual,
  validateEncryptedText,
  validatePublicKey,
} from "../src/lib/encryption.js";

const makePublicJwk = () => {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { kty, crv, x, y } = publicKey.export({ format: "jwk" });
  return { kty, crv, x, y };
};

test("accepts a valid P-256 public key and returns only public fields", () => {
  const jwk = makePublicJwk();
  const { publicKey, error } = validatePublicKey(jwk);
  assert.equal(error, undefined);
  assert.deepEqual(publicKey, jwk);
});

test("rejects private key data", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const privateJwk = privateKey.export({ format: "jwk" });
  assert.match(validatePublicKey(privateJwk).error, /Private key/);
});

test("rejects invalid public keys", () => {
  const jwk = makePublicJwk();
  const cases = [
    null,
    "string",
    [],
    { ...jwk, crv: "P-384" },
    { ...jwk, kty: "RSA" },
    { ...jwk, extra: "field" },
    { ...jwk, x: "too-short" },
    { ...jwk, y: undefined },
    { ...jwk, y: jwk.x }, // right shape, not on the curve
  ];
  for (const candidate of cases) {
    assert.ok(validatePublicKey(candidate).error, `should reject ${JSON.stringify(candidate)}`);
  }
});

test("compares public keys field by field", () => {
  const a = makePublicJwk();
  const b = makePublicJwk();
  assert.ok(publicKeysEqual(a, { ...a }));
  assert.ok(!publicKeysEqual(a, b));
  assert.ok(!publicKeysEqual(a, null));
});

test("validates ciphertext and IV together", () => {
  const ciphertext = randomBytes(40).toString("base64");
  const iv = randomBytes(12).toString("base64");

  assert.deepEqual(validateEncryptedText({ ciphertext, iv }), {});
  assert.ok(validateEncryptedText({ ciphertext }).error, "missing iv");
  assert.ok(validateEncryptedText({ iv }).error, "missing ciphertext");
  assert.ok(validateEncryptedText({ ciphertext, iv: randomBytes(16).toString("base64") }).error, "wrong iv size");
  assert.ok(validateEncryptedText({ ciphertext: "not base64!", iv }).error, "bad base64");
  assert.ok(validateEncryptedText({ ciphertext: randomBytes(16).toString("base64"), iv }).error, "only a tag");
  assert.ok(validateEncryptedText({ ciphertext: { $gt: "" }, iv }).error, "object instead of string");

  const tooLong = "A".repeat(MAX_CIPHERTEXT_LENGTH + 4);
  assert.match(validateEncryptedText({ ciphertext: tooLong, iv }).error, /too long/);
});
