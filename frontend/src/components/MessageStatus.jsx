import { Check, CheckCheck } from "lucide-react";

const MessageStatus = ({ status }) => {
  if (status === "sent") {
    return <Check className="w-4 h-4 text-zinc-500" />;
  }
  if (status === "delivered") {
    return <CheckCheck className="w-4 h-4 text-zinc-500" />;
  }
  if (status === "seen") {
    return <CheckCheck className="w-4 h-4 text-sky-500" />;
  }
  return null;
};

export default MessageStatus;
