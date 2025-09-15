import { Server } from "socket.io";
import http from "http";
import express from "express";

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: ["http://localhost:5173"],
  },
});

// used to store online users (userId -> Set of socketIds)
const userSocketMap = new Map();

export function getReceiverSocketId(userId) {
  // return all sockets for this user (as a Set)
  return userSocketMap.get(userId) || new Set();
}

io.on("connection", (socket) => {
  console.log("A user connected", socket.id);

  const userId = socket.handshake.query.userId;
  if (userId) {
    // Check if this user is already in our map
    if (!userSocketMap.has(userId)) {
      // If not, create a new Set to store their socket IDs
      userSocketMap.set(userId, new Set());
    }
    // Add the new socket ID to the user's list of connections
    userSocketMap.get(userId).add(socket.id);
  }

  // io.emit() is used to send events to all the connected clients
  io.emit("getOnlineUsers", Array.from(userSocketMap.keys()));

  socket.on("disconnect", () => {
    if (userId) {
      // Get the user's list of all their connections
      const userSockets = userSocketMap.get(userId);

      if (userSockets) {
        // Remove the specific socket ID that just disconnected
        userSockets.delete(socket.id);
        console.log(`user disconnected: ${userId} from socket ${socket.id}`);

        // If the user has no more connections left...
        if (userSockets.size === 0) {
          // ...then remove them from the online map completely.
          userSocketMap.delete(userId);
        }
      }
    }
    // Update the online user list for everyone
    io.emit("getOnlineUsers", Array.from(userSocketMap.keys()));
  });
});

export { io, app, server };
