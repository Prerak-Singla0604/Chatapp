import { KeyRound, Lock, ShieldAlert } from "lucide-react";
import { useAuthStore } from "../store/useAuthStore.js";
import { useChatStore } from "../store/useChatStore.js";

const RESET_WARNING =
  "Reset your encryption key?\n\n" +
  "A different key is registered for your account (for example from another device or before your browser data was cleared).\n\n" +
  "Resetting creates a new key for this browser. Older messages encrypted to your previous key may become unreadable here, " +
  "and your other devices will need to reset too. Contacts will be warned that your key changed.";

// Shows why encrypted text sending is blocked, plus the explicit actions to fix it
const EncryptionNotice = () => {
  const { e2eeStatus, resetE2eeKey } = useAuthStore();
  const { selectedUser, contactKey, acceptContactKey } = useChatStore();

  const handleReset = () => {
    if (window.confirm(RESET_WARNING)) resetE2eeKey();
  };

  if (e2eeStatus === "mismatch") {
    return (
      <div role="alert" className="alert alert-warning rounded-none text-sm">
        <ShieldAlert className="size-5" />
        <div>
          <p className="font-medium">Your encryption key on this device doesn&apos;t match your account.</p>
          <p>Text messages are disabled until you reset it. Older messages may become unreadable.</p>
        </div>
        <button className="btn btn-sm" onClick={handleReset}>
          <KeyRound className="size-4" />
          Reset key
        </button>
      </div>
    );
  }

  if (e2eeStatus === "error") {
    return (
      <div role="alert" className="alert alert-error rounded-none text-sm">
        <ShieldAlert className="size-5" />
        <span>Encryption couldn&apos;t be set up. Text messages are disabled. Try refreshing the page.</span>
      </div>
    );
  }

  if (!selectedUser || contactKey?.userId !== selectedUser._id) return null;

  if (contactKey.status === "changed") {
    return (
      <div role="alert" className="alert alert-warning rounded-none text-sm">
        <ShieldAlert className="size-5" />
        <div>
          <p className="font-medium">{selectedUser.fullName}&apos;s encryption key has changed.</p>
          <p>
            This can happen after a new device or a reset, but could also mean someone is intercepting messages.
            Confirm the new code with them in person or another way before accepting.
          </p>
          <p className="font-mono text-xs mt-1">
            Previous: {contactKey.previousFingerprint}
            <br />
            New: {contactKey.fingerprint}
          </p>
        </div>
        <button className="btn btn-sm" onClick={acceptContactKey}>
          Accept new key
        </button>
      </div>
    );
  }

  if (contactKey.status === "none" || contactKey.status === "invalid") {
    return (
      <div role="alert" className="alert rounded-none text-sm">
        <Lock className="size-5" />
        <span>
          {contactKey.status === "none"
            ? `${selectedUser.fullName} hasn't set up encryption yet`
            : `${selectedUser.fullName}'s encryption key is invalid`}
          , so text messages are disabled. You can still send images.
        </span>
      </div>
    );
  }

  if (contactKey.status === "error") {
    return (
      <div role="alert" className="alert alert-error rounded-none text-sm">
        <ShieldAlert className="size-5" />
        <span>Couldn&apos;t check {selectedUser.fullName}&apos;s encryption key. Text messages are disabled.</span>
      </div>
    );
  }

  return null;
};

export default EncryptionNotice;
