import { useChatStore } from "../store/useChatStore.js";
import { useEffect, useRef, useState } from "react";
import ChatHeader from "./ChatHeader.jsx";
import MessageInput from "./MessageInput.jsx";
import MessageSkeleton from "./skeletons/MessageSkeleton.jsx";
import { useAuthStore } from "../store/useAuthStore.js";
import { formatMessageTime } from "../lib/utils.js";
import ImageModal from "./ImageModal.jsx";
import MessageStatus from "./MessageStatus.jsx";
import { axiosInstance } from "../lib/axios.js";
import EncryptionNotice from "./EncryptionNotice.jsx";
import { Lock, ShieldAlert } from "lucide-react";

const ChatContainer = () => {
  const {
    messages,
    getMessages,
    isMessagesLoading,
    selectedUser,
    subscribeToMessages,
    unsubscribeFromMessages,
  } = useChatStore();
  const { authUser } = useAuthStore();
  const messageEndRef = useRef(null);
  const [selectedImage, setSelectedImage] = useState(null);

  const openModal = (imageUrl) => setSelectedImage(imageUrl);
  const closeModal = () => setSelectedImage(null);

  useEffect(() => {
    if (selectedUser) {
      getMessages(selectedUser._id);
      subscribeToMessages();
    }
    return () => {
      unsubscribeFromMessages();
    };
  }, [selectedUser, getMessages, subscribeToMessages, unsubscribeFromMessages]);

  useEffect(() => {
    // Mark messages as read when the component mounts or messages change
    const markAsRead = async () => {
      if (!selectedUser) return;
      const unreadMessages = messages.filter(
        (msg) => msg.receiverId === authUser._id && msg.status !== "seen"
      );
      if (unreadMessages.length > 0) {
        setTimeout(async () => {
          await axiosInstance.post(`/messages/read/${selectedUser._id}`);
        }, 1000);
      }
    };
    markAsRead();
  }, [messages, selectedUser, authUser._id]);

  useEffect(() => {
    if (messageEndRef.current) {
      messageEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages]);

  if (isMessagesLoading) {
    return (
      <div className="flex-1 flex flex-col overflow-auto">
        <ChatHeader />
        <EncryptionNotice />
        <MessageSkeleton />
        <MessageInput />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col overflow-auto">
      <ChatHeader />
      <EncryptionNotice />

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((message) => {
          const isSender = message.senderId === authUser._id;
          const isSending = message.status === "sending"; // Check for sending status

          return (
            <div
              key={message._id}
              className={`chat ${isSender ? "chat-end" : "chat-start"}`}
              ref={messageEndRef}
            >
              <div className="chat-image avatar">
                <div className="size-10 rounded-full border">
                  <img
                    src={
                      isSender
                        ? authUser.profilePic || "/avatar.png"
                        : selectedUser.profilePic || "/avatar.png"
                    }
                    alt="profile pic"
                  />
                </div>
              </div>
              <div
                className={`chat-header mb-1 flex items-center gap-2 ${
                  isSender ? "justify-end" : ""
                }`}
              >
                {isSender && <MessageStatus status={message.status} />}
                <time className="text-xs opacity-50 ml-1">
                  {formatMessageTime(message.createdAt)}
                </time>
              </div>
              <div
                // Add opacity for a "sending" effect
                className={`chat-bubble flex flex-col ${isSending ? "opacity-50" : ""}`}
              >
                {message.image && (
                  <button onClick={() => openModal(message.image)} className="w-full">
                    <img
                      src={message.image}
                      alt="Attachment"
                      className="sm:max-w-[200px] rounded-md mb-2"
                    />
                  </button>
                )}
                {message.e2ee === "pending" && (
                  <p className="italic opacity-70">Decrypting…</p>
                )}
                {message.e2ee === "failed" && (
                  <p className="italic opacity-70 flex items-center gap-1">
                    <Lock className="size-4" /> This message couldn&apos;t be decrypted
                  </p>
                )}
                {message.text && <p>{message.text}</p>}
                {message.e2ee === "unverified" && (
                  <span className="text-xs text-warning mt-1 flex items-center gap-1">
                    <ShieldAlert className="size-3" /> Sent with an unrecognised key
                  </span>
                )}
                {message.status === "failed" && (
                  <span className="text-xs text-red-500 mt-1">Failed to send</span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <MessageInput />

      {selectedImage && <ImageModal imageUrl={selectedImage} onClose={closeModal} />}
    </div>
  );
};
export default ChatContainer;

