import { create } from "zustand";
import { axiosInstance } from "../lib/axios.js";
import toast from "react-hot-toast";
import { io } from "socket.io-client";
import { useChatStore } from "./useChatStore.js"; // Import the chat store
import {
  clearE2eeSession,
  ensureIdentity,
  onIdentityResetInOtherTab,
  resetIdentity,
} from "../lib/e2ee.js";

const BASE_URL = import.meta.env.MODE === "development" ? "http://localhost:5001" : "/";

// Talks to the server for the e2ee module (which never sees axios or the store)
const keyServerFor = (userId) => ({
  fetchServerKey: async () => {
    const res = await axiosInstance.get(`/auth/public-key/${userId}`);
    return res.data.publicKey;
  },
  uploadKey: async (publicKey, reset) => {
    try {
      await axiosInstance.put("/auth/public-key", { publicKey, reset });
      return true;
    } catch (error) {
      if (error.response?.data?.code === "KEY_EXISTS") return false;
      throw error;
    }
  },
});

// Forget everything decrypted or derived for the previous account.
// The private key itself stays in IndexedDB for the next login.
const clearSessionData = () => {
  clearE2eeSession();
  useChatStore.getState().resetChatState();
};

let stopListeningForTabResets = null;

export const useAuthStore = create((set, get) => ({
  authUser: null,
  isSigningUp: false,
  isLoggingIn: false,
  isUpdatingProfile: false,
  isCheckingAuth: true,
  onlineUsers: [],
  socket: null,
  // "idle" | "loading" | "ready" | "mismatch" (key differs, reset needed) | "error"
  e2eeStatus: "idle",

  setAuthUser: (user) => {
    if (get().authUser?._id !== user?._id) clearSessionData();
    set({ authUser: user, e2eeStatus: "idle" });
    if (user) get().initE2ee();
  },

  checkAuth: async () => {
    try {
      const res = await axiosInstance.get("/auth/check");
      get().setAuthUser(res.data);
      get().connectSocket();
    } catch (error) {
      console.log("Error in checkAuth:", error);
      set({ authUser: null });
    } finally {
      set({ isCheckingAuth: false });
    }
  },

  signup: async (data) => {
    set({ isSigningUp: true });
    try {
      const res = await axiosInstance.post("/auth/signup", data);
      get().setAuthUser(res.data);
      toast.success("Account created successfully");
      get().connectSocket();
    } catch (error) {
      toast.error(error.response.data.message);
    } finally {
      set({ isSigningUp: false });
    }
  },

  login: async (data) => {
    set({ isLoggingIn: true });
    try {
      const res = await axiosInstance.post("/auth/login", data);
      get().setAuthUser(res.data);
      toast.success("Logged in successfully");
      get().connectSocket();
    } catch (error) {
      toast.error(error.response.data.message);
    } finally {
      set({ isLoggingIn: false });
    }
  },

  logout: async () => {
    try {
      await axiosInstance.post("/auth/logout");
      clearSessionData();
      set({ authUser: null, e2eeStatus: "idle" });
      toast.success("Logged out successfully");
      get().disconnectSocket();
    } catch (error) {
      toast.error(error.response.data.message);
    }
  },

  updateProfile: async (data) => {
    set({ isUpdatingProfile: true });
    try {
      const res = await axiosInstance.put("/auth/update-profile", data);
      set({ authUser: res.data });
      toast.success("Profile updated successfully");
    } catch (error) {
      console.log("error in update profile:", error);
      toast.error(error.response.data.message);
    } finally {
      set({ isUpdatingProfile: false });
    }
  },

  // Loads this browser's key pair, creating it only when none exists anywhere
  initE2ee: async () => {
    const userId = get().authUser?._id;
    if (!userId) return;

    if (!stopListeningForTabResets) {
      // Another tab in this browser reset the key: drop the old one and reload
      stopListeningForTabResets = onIdentityResetInOtherTab((resetUserId) => {
        if (resetUserId === get().authUser?._id) {
          clearE2eeSession();
          get().initE2ee();
        }
      });
    }

    set({ e2eeStatus: "loading" });
    try {
      const { status } = await ensureIdentity(userId, keyServerFor(userId));
      if (get().authUser?._id !== userId) return; // account switched meanwhile

      set({ e2eeStatus: status });
      if (status === "mismatch") {
        toast.error("Your encryption key on this device doesn't match your account. Reset it to send messages.", {
          id: "e2ee-mismatch",
        });
      }
    } catch (error) {
      console.log("Error in initE2ee:", error.message);
      if (get().authUser?._id === userId) set({ e2eeStatus: "error" });
    }

    useChatStore.getState().refreshDecryption();
  },

  // Only called after the user explicitly confirms the reset
  resetE2eeKey: async () => {
    const userId = get().authUser?._id;
    if (!userId) return;

    set({ e2eeStatus: "loading" });
    try {
      await resetIdentity(userId, keyServerFor(userId));
      set({ e2eeStatus: "ready" });
      toast.success("New encryption key created");
    } catch (error) {
      console.log("Error in resetE2eeKey:", error.message);
      set({ e2eeStatus: "mismatch" });
      toast.error("Could not reset your encryption key");
    }

    useChatStore.getState().refreshDecryption();
  },

  connectSocket: () => {
    const { authUser } = get();
    if (!authUser || get().socket?.connected) return;

    const socket = io(BASE_URL, {
      query: {
        userId: authUser._id,
      },
    });
    socket.connect();

    set({ socket: socket });

    socket.on("getOnlineUsers", (userIds) => {
      set({ onlineUsers: userIds });
    });

    // Decrypt one message at a time so live messages keep their order
    let incomingQueue = Promise.resolve();

    socket.on("newMessage", (newMessage) => {
      incomingQueue = incomingQueue
        .then(async () => {
          const { selectedUser, incrementUnreadCount, decryptForDisplay } = useChatStore.getState();

          if (!selectedUser || newMessage.senderId !== selectedUser._id) {
            // If chat is not open, increment the unread count
            incrementUnreadCount(newMessage.senderId);
            return;
          }

          const displayMessage = await decryptForDisplay(newMessage);
          const chatStore = useChatStore.getState();

          if (chatStore.selectedUser?._id !== newMessage.senderId) {
            // Chat was closed while decrypting
            chatStore.incrementUnreadCount(newMessage.senderId);
            return;
          }

          // If chat is open with this user, add the message to the view
          chatStore.addMessage(displayMessage);

          // Message used a key we haven't accepted: re-check the contact's key
          if (displayMessage.e2ee === "unverified") chatStore.loadContactKey(newMessage.senderId);
        })
        .catch((error) => console.log("Error handling newMessage:", error.message));
    });

    socket.on("publicKeyChanged", ({ userId }) => {
      if (userId === get().authUser?._id) {
        // Our key changed in another tab or device
        get().initE2ee();
      } else {
        useChatStore.getState().handleContactKeyChanged(userId);
      }
    });
  },

  disconnectSocket: () => {
    if (get().socket?.connected) {
      get().socket.off("newMessage");
      get().socket.off("publicKeyChanged");
      get().socket.disconnect();
      set({ socket: null });
    }
  },
}));
