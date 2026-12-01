import { generateToken } from "../lib/utils.js";
import User from "../models/user.model.js";
import bcrypt from "bcryptjs";
import cloudinary from "../lib/cloudinary.js";
import mongoose from "mongoose";
import { io } from "../lib/socket.js";
import { publicKeysEqual, validatePublicKey } from "../lib/encryption.js";

export const signup = async (req, res) => {
  const { fullName, email, password } = req.body;
  try {
    if (!fullName || !email || !password) {
      return res.status(400).json({ message: "All fields are required" });
    }
    if (password.length < 6) {
      return res.status(400).json({ message: "Password must be at least 6 characters" });
    }
    const user = await User.findOne({ email });

    if (user) return res.status(400).json({ message: "Email already exists" });

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const newUser = new User({
      fullName,
      email,
      password: hashedPassword,
    });

    if (newUser) {
      // generate jwt token here
      generateToken(newUser._id, res);
      await newUser.save();
      res.status(201).json({
        _id: newUser._id,
        fullName: newUser.fullName,
        email: newUser.email,
        profilePic: newUser.profilePic,
        publicKey: newUser.publicKey,
      });
    } else {
      res.status(400).json({ message: "Invalid user data" });
    }
  } catch (error) {
    console.log("Error in signup controller", error.message);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

export const login = async (req, res) => {
  const { email, password } = req.body;
  try {
    const user = await User.findOne({ email });

    if (!user) {
      return res.status(400).json({ message: "Invalid credentials" });
    }

    const isPasswordCorrect = await bcrypt.compare(password, user.password);
    if (!isPasswordCorrect) {
      return res.status(400).json({ message: "Invalid credentials" });
    }

    generateToken(user._id, res);

    res.status(200).json({
      _id: user._id,
      fullName: user.fullName,
      email: user.email,
      profilePic: user.profilePic,
      publicKey: user.publicKey,
    });
  } catch (error) {
    console.log("Error in login controller", error.message);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

export const logout = (req, res) => {
  try {
    res.cookie("jwt", "", { maxAge: 0 });
    res.status(200).json({ message: "Logged out successfully" });
  } catch (error) {
    console.log("Error in logout controller", error.message);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

export const updateProfile = async (req, res) => {
  try {
    const { profilePic } = req.body;
    const userId = req.user._id;

    if (!profilePic) {
      return res.status(400).json({ message: "Profile pic is required" });
    }

    const uploadResponse = await cloudinary.uploader.upload(profilePic);
    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { profilePic: uploadResponse.secure_url },
      { new: true }
    );

    res.status(200).json(updatedUser);
  } catch (error) {
    console.log("error in update profile:", error);
    res.status(500).json({ message: "Internal server error" });
  }
};

export const checkAuth = (req, res) => {
  try {
    res.status(200).json(req.user);
  } catch (error) {
    console.log("Error in checkAuth controller", error.message);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

// Sets the logged-in user's own end-to-end encryption public key.
// Replacing an existing key needs an explicit { reset: true }, because older
// messages encrypted to the old key may become unreadable.
export const setPublicKey = async (req, res) => {
  try {
    const { publicKey: submittedKey, reset } = req.body;
    const { publicKey, error } = validatePublicKey(submittedKey);

    if (error) {
      return res.status(400).json({ message: error });
    }

    const existingKey = req.user.publicKey;

    if (existingKey && publicKeysEqual(existingKey, publicKey)) {
      return res.status(200).json({ publicKey: existingKey });
    }

    if (existingKey && reset !== true) {
      return res.status(409).json({
        code: "KEY_EXISTS",
        message: "A different encryption key is already registered. Reset it explicitly to replace it.",
      });
    }

    const updatedUser = await User.findByIdAndUpdate(
      req.user._id,
      { publicKey },
      { new: true }
    ).select("publicKey");

    // Let contacts and the user's other tabs/devices know they must re-check this key
    io.emit("publicKeyChanged", { userId: req.user._id.toString() });

    res.status(200).json({ publicKey: updatedUser.publicKey });
  } catch (error) {
    console.log("Error in setPublicKey controller", error.message);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

export const getPublicKey = async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ message: "Invalid user id" });
    }

    const user = await User.findById(id).select("publicKey");

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    res.status(200).json({ publicKey: user.publicKey || null });
  } catch (error) {
    console.log("Error in getPublicKey controller", error.message);
    res.status(500).json({ message: "Internal Server Error" });
  }
};
