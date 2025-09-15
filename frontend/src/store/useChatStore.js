import { create } from "zustand";
import toast from "react-hot-toast";
import { axiosInstance } from "../lib/axios.js";
import { useAuthStore } from "./useAuthStore.js";

export const useChatStore = create((set, get) => ({
  messages: [],
  users: [],
  selectedUser: null,
  isUsersLoading: false,
  isMessagesLoading: false,
  unreadCounts: {},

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
      const res = await axiosInstance.get(`/messages/${userId}`);
      set({ messages: res.data });
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to get messages");
    } finally {
      set({ isMessagesLoading: false });
    }
  },

  sendMessage: async (messageData, tempMessage) => {
    const { selectedUser } = get();

    // 1. Optimistically add the temporary message to the state
    set((state) => ({ messages: [...state.messages, tempMessage] }));

    try {
      // 2. Make the actual API call
      const res = await axiosInstance.post(`/messages/send/${selectedUser._id}`, messageData);
      const savedMessage = res.data;

      // 3. On success, find the temporary message and replace it with the real one
      set((state) => ({
        messages: state.messages.map((msg) =>
          msg._id === tempMessage._id ? savedMessage : msg
        ),
      }));
    } catch (error) {
      toast.error(error.response?.data?.message || "Failed to send message");
      // 4. On failure, find the temporary message and update its status
      set((state) => ({
        messages: state.messages.map((msg) =>
          msg._id === tempMessage._id ? { ...msg, status: "failed" } : msg
        ),
      }));
    }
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
    set({ selectedUser });
  },
}));

