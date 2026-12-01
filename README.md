# ✨ Real-Time Chat Application ✨

A full-stack, high-performance chat application built with the MERN stack (MongoDB, Express.js, React, Node.js) and Socket.io. This project provides a seamless, real-time messaging experience with a rich and customizable user interface.

![Demo Link]((https://chatapp-oukq.onrender.com/))

## 🚀 Features

* **⚡ Real-Time Messaging**: Instantaneous, bidirectional communication powered by **Socket.io**.
* **👤 Live Online Presence**: See which users are currently online and active.
* **🔒 Secure Authentication**: Robust user authentication and authorization using **JSON Web Tokens (JWT)**.
* **🖼️ Rich Media Sharing**: Users can send images, which are uploaded to **Cloudinary**.
* **🖼️ Custom Image Modal**: A custom-built, responsive modal for viewing shared images.
* **💨 Upload Performance Optimization**: Displays a temporary image preview instantly to eliminate perceived upload lag.
* **🔔 Unseen Message Notifications**: A counter displays the number of unseen messages from other users.
* **🎨 32 Stunning Themes**: Extensive UI customization with 32 built-in themes powered by **Daisy UI** and Tailwind CSS.
* **📱 Responsive Design**: A mobile-first design that looks great on any device.
* **⚙️ Efficient State Management**: Lightweight and fast global state management on the frontend using **Zustand**.

## 🛠️ Tech Stack

The project is divided into two main parts: a Node.js backend and a React frontend.

| Category      | Technology                                                                                                    |
| :------------ | :------------------------------------------------------------------------------------------------------------ |
| **Backend** | Node.js, Express.js, MongoDB, Mongoose, Socket.io, JWT (jsonwebtoken), bcryptjs, Cloudinary                    |
| **Frontend** | React, Vite, Socket.io Client, Tailwind CSS, Daisy UI, Zustand, Axios                                         |
| **Database** | MongoDB (NoSQL)                                                                                               |

## ⚙️ Installation & Setup

To get this project up and running on your local machine, follow these steps.

### Prerequisites

* Node.js (v18 or higher recommended)
* MongoDB (local instance or a cloud service like MongoDB Atlas)


```bash
### Setup .env file

```js
MONGODB_URI=...
PORT=5001
JWT_SECRET=...

CLOUDINARY_CLOUD_NAME=...
CLOUDINARY_API_KEY=...
CLOUDINARY_API_SECRET=...

NODE_ENV=development
```

### Build the app

```shell
npm run build
```

### Start the app

```shell
npm start
```

### Run the tests

```shell
npm test --prefix frontend   # encryption module (Node's built-in Web Crypto)
npm test --prefix backend    # key/message validation + API test (needs a local `mongod`, otherwise skipped)
```

The API test starts a throwaway `mongod` in a temporary folder; it never touches the database in your `.env`.

## 🔐 End-to-End Encryption (text messages)

One-to-one text messages, including image captions, are encrypted in the browser before they are sent. The server only stores ciphertext.

- **Keys:** each user has an ECDH P-256 key pair. The private key is created as non-extractable and kept in the browser's IndexedDB (per user). It is never sent to the server or logged. Only the public key is uploaded.
- **Shared key:** two users derive the same AES-256-GCM key with ECDH + HKDF-SHA-256. Both user IDs, sorted, are part of the HKDF context.
- **Messages:** every message uses a new random 12-byte IV. The sender and receiver IDs are authenticated data, so swapping them breaks decryption.
- **Contacts' keys (trust on first use):** the first key seen for a contact is remembered in this browser. If it later changes, the chat shows a warning with both key codes and text sending is blocked until you accept the new key. Messages using a key you haven't accepted are marked "Sent with an unrecognised key".
- **Your own key:** if this browser's key doesn't match the one on your account (new device, cleared browser data), nothing is replaced automatically. You must reset explicitly; older messages may become unreadable.
- **Old messages:** messages sent before encryption was added still display as plain text.

### Known limitations

- **Trust on first use can't detect a fake key supplied from the start.** If the server (or someone controlling it) gives you a fake key for a contact the first time you chat, it would go unnoticed. Comparing the key codes shown in the key-change warning in person is the only protection; there is no full safety-number screen yet.
- **One device per account.** Keys are not synced between browsers. A new device requires a reset, and messages encrypted to the old key can't be read there.
- **Images are not encrypted** (only the caption is). Metadata (who talks to whom, when, message sizes, online status) is visible to the server.
- **No forward secrecy.** A stolen private key decrypts all past messages for that key.
- **A compromised browser (XSS, malicious extension) or a modified frontend served by the server can read messages**, as with any web-based E2EE.
