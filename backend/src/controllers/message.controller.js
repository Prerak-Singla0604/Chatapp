import User from "../models/user.model.js";
import Message from "../models/message.model.js";
import mongoose from "mongoose";
import cloudinary from "../lib/cloudinary.js";
import { getReceiverSocketId, io } from "../lib/socket.js";
import { publicKeysEqual, validateEncryptedText, validatePublicKey } from "../lib/encryption.js";

export const getUsersForSidebar = async (req, res) => {
  try {
    const loggedInUserId = req.user._id;
    const filteredUsers = await User.find({ _id: { $ne: loggedInUserId } }).select("-password");

    res.status(200).json(filteredUsers);
  } catch (error) {
    console.error("Error in getUsersForSidebar: ", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
};

export const getMessages = async (req, res) => {
  try {
    const { id: userToChatId } = req.params;
    const myId = req.user._id;

    const messages = await Message.find({
      $or: [
        { senderId: myId, receiverId: userToChatId },
        { senderId: userToChatId, receiverId: myId },
      ],
    });

    res.status(200).json(messages);
  } catch (error) {
    console.log("Error in getMessages controller: ", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
};

export const sendMessage = async (req, res) => {
  try {
    const { text, image, ciphertext, iv, senderPublicKey, receiverPublicKey } = req.body;
    const { id: receiverId } = req.params;
    const senderId = req.user._id;

    if (!mongoose.isValidObjectId(receiverId)) {
      return res.status(400).json({ error: "Invalid receiver id" });
    }

    // Text (including image captions) must arrive end-to-end encrypted
    if (text !== undefined) {
      return res.status(400).json({ error: "Plain-text messages are not accepted. Text must be encrypted." });
    }

    const hasEncryptedText = ciphertext !== undefined || iv !== undefined;

    if (!hasEncryptedText && !image) {
      return res.status(400).json({ error: "Message must contain encrypted text or an image" });
    }

    if (hasEncryptedText) {
      const { error } = validateEncryptedText({ ciphertext, iv });
      if (error) {
        return res.status(400).json({ error });
      }

      if (validatePublicKey(senderPublicKey).error || validatePublicKey(receiverPublicKey).error) {
        return res.status(400).json({ error: "Encrypted messages need valid sender and receiver public keys" });
      }

      const receiver = await User.findById(receiverId).select("publicKey");
      if (!receiver) {
        return res.status(404).json({ error: "Receiver not found" });
      }

      // The keys the client encrypted with must be both users' current keys
      if (!publicKeysEqual(senderPublicKey, req.user.publicKey)) {
        return res.status(409).json({ code: "SENDER_KEY_CHANGED", error: "Your encryption key has changed" });
      }
      if (!receiver.publicKey) {
        return res.status(409).json({ code: "RECIPIENT_NO_KEY", error: "Recipient has not set up encryption" });
      }
      if (!publicKeysEqual(receiverPublicKey, receiver.publicKey)) {
        return res.status(409).json({ code: "RECIPIENT_KEY_CHANGED", error: "Recipient's encryption key has changed" });
      }
    }

    let imageUrl;
    if (image) {
      const uploadResponse = await cloudinary.uploader.upload(image);
      imageUrl = uploadResponse.secure_url;
    }

    let status = "sent";
    const receiverSocketIds = getReceiverSocketId(receiverId);
    if (receiverSocketIds && receiverSocketIds.size > 0) {
      status = "delivered";
    }

    const newMessage = new Message({
      senderId,
      receiverId,
      image: imageUrl,
      status,
      ...(hasEncryptedText && {
        ciphertext,
        iv,
        senderPublicKey: req.user.publicKey,
        receiverPublicKey,
      }),
    });

    await newMessage.save();

    // --- Start of Fix ---

    // 1. Emit the message to the recipient's tabs (this part is correct)
    if (receiverSocketIds) {
      receiverSocketIds.forEach(socketId => {
        io.to(socketId).emit("newMessage", newMessage);
      });
    }

    // 2. ✅ Emit the message back to the sender's own tabs to sync the UI
    const senderSocketIds = getReceiverSocketId(senderId);
    if (senderSocketIds) {
        senderSocketIds.forEach(socketId => {
            // This event will be received by all of the sender's tabs,
            // including the one that sent it, but that's okay.
            // It ensures all tabs are in sync.
            io.to(socketId).emit("newMessage", newMessage);

            // You can also keep the status update if your client needs it separately
            if (status === "delivered") {
                io.to(socketId).emit("messageStatusUpdate", {
                    messageId: newMessage._id,
                    status: "delivered",
                });
            }
      });
    }
    // --- End of Fix ---

    res.status(201).json(newMessage);
  } catch (error) {
    console.log("Error in sendMessage controller: ", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
};
export const markMessagesAsRead = async (req, res) => {
  try {
    const { id: userToChatId } = req.params;
    const myId = req.user._id;

    const messagesToUpdate = await Message.find({
      senderId: userToChatId,
      receiverId: myId,
      status: { $ne: "seen" },
    });

    await Message.updateMany(
      { senderId: userToChatId, receiverId: myId, status: { $ne: "seen" } },
      { $set: { status: "seen" } }
    );

    // ✅ Get the Set of all sockets for the user whose messages were just read
    const receiverSocketIds = getReceiverSocketId(userToChatId);
    if (receiverSocketIds) {
      // Loop through all connections to notify them of the status change
      receiverSocketIds.forEach(socketId => {
        io.to(socketId).emit("messagesSeen", { chatPartnerId: myId });

        // Optionally send a status update for each specific message
        messagesToUpdate.forEach((msg) => {
          io.to(socketId).emit("messageStatusUpdate", {
            messageId: msg._id,
            status: "seen",
          });
        });
      });
    }

    res.status(200).json({ message: "Messages marked as read" });
  } catch (error) {
    console.log("Error in markMessagesAsRead controller: ", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
};

export const getUnreadCounts = async (req, res) => {
  try {
    const myId = req.user._id;

    const unreadMessages = await Message.aggregate([
      {
        $match: {
          receiverId: new mongoose.Types.ObjectId(myId),
          status: { $ne: "seen" },
        },
      },
      {
        $group: {
          _id: "$senderId",
          count: { $sum: 1 },
        },
      },
    ]);

    const counts = unreadMessages.reduce((acc, curr) => {
      acc[curr._id] = curr.count;
      return acc;
    }, {});

    res.status(200).json(counts);
  } catch (error) {
    console.log("Error in getUnreadCounts controller: ", error.message);
    res.status(500).json({ error: "Internal server error" });
  }
};