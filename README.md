# ✨ Real-Time Chat Application ✨

A full-stack, high-performance chat application built with the MERN stack (MongoDB, Express.js, React, Node.js) and Socket.io. This project provides a seamless, real-time messaging experience with a rich and customizable user interface.

<a href="https://chatapp-oukq.onrender.com/" target="_blank">Demo Link</a>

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
