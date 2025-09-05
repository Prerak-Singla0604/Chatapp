import { X } from "lucide-react";

const ImageModal = ({ imageUrl, onClose }) => {
  if (!imageUrl) return null;

  return (
    // Backdrop
    <div
      className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-50"
      onClick={onClose}
    >
      {/* Modal Content */}
      <div
        className="relative bg-base-100 p-4 rounded-lg max-w-4xl max-h-[90vh] "
        onClick={(e) => e.stopPropagation()} // Prevent closing when clicking on the image
      >
        {/* Close Button */}
        <button
          onClick={onClose}
          className="absolute -top-4 -right-4 bg-red-500 text-white rounded-full p-1.5 z-10"
        >
          <X size={20} />
        </button>

        {/* Image */}
        <img
          src={imageUrl}
          alt="Preview"
          className="max-w-full max-h-[85vh] object-contain rounded-md"
        />
      </div>
    </div>
  );
};

export default ImageModal;
