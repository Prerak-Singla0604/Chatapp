import express from "express";
import {
  checkAuth,
  getPublicKey,
  login,
  logout,
  setPublicKey,
  signup,
  updateProfile,
} from "../controllers/auth.controller.js";
import { protectRoute } from "../middleware/auth.middleware.js";

const router = express.Router();

router.post("/signup", signup);
router.post("/login", login);
router.post("/logout", logout);

router.put("/update-profile", protectRoute, updateProfile);

router.get("/check", protectRoute, checkAuth);

// End-to-end encryption public keys (users can only set their own)
router.put("/public-key", protectRoute, setPublicKey);
router.get("/public-key/:id", protectRoute, getPublicKey);

export default router;
