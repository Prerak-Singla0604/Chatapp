import { create } from "zustand";
import toast from "react-hot-toast";
import { axiosInstance } from "../lib/axios.js";
import { useAuthStore } from "./useAuthStore.js";
import {
  checkContactKey,
  decryptMessage,
  encryptForContact,
  getActiveIdentity,
  isEncryptedMessage,
  MAX_TEXT_BYTES,
  trustContactKey,
} from "../lib/e2ee.js";

const KEY_ERROR_MESSAGES = {
  RECIPIENT_NO_KEY: "This contact hasn't set up encryption yet. Your message was not sent.",
  RECIPIENT_KEY_CHANGED: "This contact's encryption key changed. Review it before sending again.",
  SENDER_KEY_CHANGED: "Your encryption key changed in another tab or device. Your message was not sent.",
};

export const useChatStore = create((set, get) => ({
  messages: [],
  users: [],
  selectedUser: null,
  isUsersLoading: false,
  isMessagesLoading: false,
  unreadCounts: {},
  // Encryption key status of the selected contact:
  // { userId, status: "loading" | "trusted" | "changed" | "none" | "invalid" | "error", ... }
  contactKey: null,

  // Clears everything for the current account (used on logout / account switch)
  resetChatState: () =>
    set({ messages: [], users: [], selectedUser: null, unreadCounts: {}, contactKey: null }),

  loadContactKey: async (userId) => {
    const { authUser } = useAuthStore.getState();
    if (!authUser) return;

    if (get().contactKey?.userId !== userId) set({ contactKey: { userId, status: "loading", knownKeys: [] } });

    let contactKey;
    try {
      const res = await axiosInstance.get(`/auth/public-key/${userId}`);
      contactKey = { userId, ...(await checkContactKey(authUser._id, userId, res.data.publicKey)) };
    } catch (error) {
      console.log("Error in loadContactKey:", error.message);
      contactKey = { userId, status: "error", knownKeys: [] };
    }

    // Ignore results for a chat that is no longer open
    if (get().selectedUser?._id === userId) set({ contactKey });
  },

  acceptContactKey: async () => {
    const { authUser } = useAuthStore.getState();
    const { contactKey } = get();
    if (contactKey?.status !== "changed") return;

    try {
      await trustContactKey(authUser._id, contactKey.userId, contactKey.pendingKey);
      await get().loadContactKey(contactKey.userId);
      await get().refreshDecryption();
      toast.success("New encryption key accepted");
    } catch (error) {
      console.log("Error in acceptContactKey:", error.message);
      toast.error("Could not accept the new key");
    }
  },

  handleContactKeyChanged: async (userId) => {
    if (get().selectedUser?._id !== userId) return;
    await get().loadContactKey(userId);
    await get().refreshDecryption();
  },

  // Returns a copy of the message ready to show. Old plain-text messages are
  // returned unchanged; encrypted ones get `text` and an `e2ee` state.
  decryptForDisplay: async (message) => {
    if (!isEncryptedMessage(message)) return message;

    const { authUser, e2eeStatus } = useAuthStore.getState();
    const identity = authUser && getActiveIdentity(authUser._id);

    if (!identity) {
      const e2ee = e2eeStatus === "loading" || e2eeStatus === "idle" ? "pending" : "failed";
      return { ...message, text: null, e2ee };
    }

    const { contactKey } = get();
    const peerId = message.senderId === authUser._id ? message.receiverId : message.senderId;
    const trustedKeys = contactKey?.userId === peerId ? contactKey.knownKeys : [];

    const { text, e2ee } = await decryptMessage(message, identity, trustedKeys);
    return { ...message, text, e2ee };
  },

  // Re-decrypts the open chat (after our key loads/resets or a contact key is accepted)
  refreshDecryption: async () => {
    const encrypted = get().messages.filter(isEncryptedMessage);
    if (encrypted.length === 0) return;

    const updated = await Promise.all(encrypted.map((msg) => get().decryptForDisplay(msg)));
    const byId = new Map(updated.map((msg) => [msg._id, msg]));

    set((state) => ({ messages: state.messages.map((msg) => byId.get(msg._id) ?? msg) }));
  },

  getUsers: async () => {
    set({ isUsersLoading: true });
    try {
      const res = await axiosInstance.get("/messages/users");
      set({ users: res.data });
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to get users");
    } finally {
      set({ isUsersLoading: false });
    }
  },

  getMessages: async (userId) => {
    set({ isMessagesLoading: true });
    try {
      const [res] = await Promise.all([
        axiosInstance.get(`/messages/${userId}`),
        get().loadContactKey(userId),
      ]);
      // Each message is decrypted on its own, so one bad message can't break the chat
      const messages = await Promise.all(res.data.map((msg) => get().decryptForDisplay(msg)));
      if (get().selectedUser?._id !== userId) return;
      set({ messages });
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to get messages");
    } finally {
      set({ isMessagesLoading: false });
    }
  },

  // True when text can be encrypted for the open chat
  canSendText: () => {
    const { selectedUser, contactKey } = get();
    const { authUser, e2eeStatus } = useAuthStore.getState();
    return Boolean(
      selectedUser &&
        e2eeStatus === "ready" &&
        getActiveIdentity(authUser?._id) &&
        contactKey?.userId === selectedUser._id &&
        contactKey.status === "trusted"
    );
  },

  sendMessage: async ({ text, image }, tempMessage) => {
    const { selectedUser, contactKey } = get();
    const { authUser } = useAuthStore.getState();

    // Text is never sent unencrypted: block it if encryption isn't ready
    if (text && !get().canSendText()) {
      toast.error("Encrypted messaging isn't available for this chat right now");
      return false;
    }
    if (text && new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
      toast.error("Message is too long");
      return false;
    }

    // 1. Optimistically add the temporary message (plain text stays in memory only)
    set((state) => ({ messages: [...state.messages, tempMessage] }));

    try {
      const payload = image ? { image } : {};
      if (text) {
        const identity = getActiveIdentity(authUser._id);
        Object.assign(payload, await encryptForContact(identity, selectedUser._id, contactKey.publicKey, text));
      }

      // 2. Make the actual API call
      const res = await axiosInstance.post(`/messages/send/${selectedUser._id}`, payload);
      const savedMessage = { ...res.data, text: text || undefined, e2ee: text ? "ok" : null };

      // 3. On success, find the temporary message and replace it with the real one
      set((state) => ({
        messages: state.messages.map((msg) =>
          msg._id === tempMessage._id ? savedMessage : msg
        ),
      }));
    } catch (error) {
      const code = error.response?.data?.code;
      if (code === "SENDER_KEY_CHANGED") {
        useAuthStore.getState().initE2ee();
      } else if (code === "RECIPIENT_NO_KEY" || code === "RECIPIENT_KEY_CHANGED") {
        get().loadContactKey(selectedUser._id);
      }

      toast.error(
        KEY_ERROR_MESSAGES[code] ||
          error.response?.data?.error ||
          error.response?.data?.message ||
          "Failed to send message"
      );
      // 4. On failure, find the temporary message and update its status
      set((state) => ({
        messages: state.messages.map((msg) =>
          msg._id === tempMessage._id ? { ...msg, status: "failed" } : msg
        ),
      }));
    }
    return true;
  },

  getUnreadCounts: async () => {
    try {
      const res = await axiosInstance.get("/messages/unread-counts");
      set({ unreadCounts: res.data });
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to get unread counts");
    }
  },

  incrementUnreadCount: (senderId) => {
    set((state) => {
      const newCounts = { ...state.unreadCounts };
      newCounts[senderId] = (newCounts[senderId] || 0) + 1;
      return { unreadCounts: newCounts };
    });
  },

  clearUnreadCount: (senderId) => {
    set((state) => {
      const newCounts = { ...state.unreadCounts };
      delete newCounts[senderId];
      return { unreadCounts: newCounts };
    });
  },

  addMessage: (message) => set((state) => ({ messages: [...state.messages, message] })),

  subscribeToMessages: () => {
    const socket = useAuthStore.getState().socket;
    if (!socket) return;

    socket.on("messageStatusUpdate", ({ messageId, status }) => {
        set((state) => ({
            messages: state.messages.map((msg) =>
                msg._id === messageId ? { ...msg, status } : msg
            ),
        }));
    });

    // ✅ FINAL FIX: The missing listener is now added.
    socket.on("messagesSeen", ({ chatPartnerId }) => {
      const { authUser } = useAuthStore.getState();
      
      // This logic will run on the sender's client.
      set((state) => ({
        messages: state.messages.map((msg) => {
          // If I am the sender and this message was to the person who just read it,
          // update its status to "seen".
          if (msg.senderId === authUser._id && msg.receiverId === chatPartnerId) {
            return { ...msg, status: "seen" };
          }
          return msg;
        }),
      }));
    });
  },

  unsubscribeFromMessages: () => {
    const socket = useAuthStore.getState().socket;
    if (!socket) return;
    socket.off("messageStatusUpdate");
    socket.off("messagesSeen");
  },

  setSelectedUser: (selectedUser) => {
    if (selectedUser) {
      get().clearUnreadCount(selectedUser._id);
    }
    if (selectedUser?._id !== get().selectedUser?._id) {
      // Don't keep another chat's decrypted messages or key status around
      set({ messages: [], contactKey: null });
    }
    set({ selectedUser });
  },
}));

