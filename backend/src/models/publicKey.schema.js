import mongoose from "mongoose";

// Public half of a user's ECDH P-256 key, stored as a JWK.
// Private keys never leave the user's browser.
const publicKeySchema = new mongoose.Schema(
  {
    kty: { type: String, required: true },
    crv: { type: String, required: true },
    x: { type: String, required: true },
    y: { type: String, required: true },
  },
  { _id: false }
);

export default publicKeySchema;
