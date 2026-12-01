import mongoose from "mongoose";
import publicKeySchema from "./publicKey.schema.js";

const messageSchema = new mongoose.Schema(
  {
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    receiverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // Plain text is only present on messages sent before end-to-end encryption
    text: {
      type: String,
    },
    // AES-256-GCM encrypted text (base64) and its 12-byte IV (base64)
    ciphertext: {
      type: String,
    },
    iv: {
      type: String,
    },
    // Public keys used to encrypt this message, so old messages can still be
    // decrypted after a key change. Clients check them against keys they trust.
    senderPublicKey: {
      type: publicKeySchema,
      default: undefined,
    },
    receiverPublicKey: {
      type: publicKeySchema,
      default: undefined,
    },
    image: {
      type: String,
    },
    status: {
      type: String,
      enum: ["sent", "delivered", "seen"],
      default: "sent",
    },
  },
  { timestamps: true }
);

const Message = mongoose.model("Message", messageSchema);

export default Message;
