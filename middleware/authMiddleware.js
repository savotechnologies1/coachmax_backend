const jwt = require("jsonwebtoken");
const Admin = require("../models/Admin");
const Parent = require("../models/Parent");

const auth = async (req, res, next) => {
  if (req.authenticated === true) return next();
  try {
    const token = req.header("Authorization")?.replace("Bearer ", "");

    if (!token) {
      return res.status(401).json({ message: "No token provided" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const admin = await Admin.findOne({
      _id: decoded.id,
      tokens: token,
    });

    if (admin) {
      if (admin.isActive === false) {
        return res.status(403).json({ message: "Coach is inactive and cannot perform this action" });
      }
      req.admin = admin;
      req.role = "ADMIN";
      req.token = token;
      req.authenticated = true;
      // Session metadata is best effort; the token list remains the source of truth.
      Admin.updateOne(
        { _id: admin._id, sessions: { $elemMatch: { tokenHash: require("../utils/sessionInfo").tokenHash(token), lastSeenAt: { $lt: new Date(Date.now() - 60_000) } } } },
        { $set: { "sessions.$.lastSeenAt": new Date() } }
      ).catch(() => {});
      return next();
    }
    const parent = await Parent.findOne({
      _id: decoded.id,
      tokens: token,
    });

    if (parent) {
      if (parent.isBlocked) {
        return res.status(403).json({
          message: "Your account is blocked. Contact admin.",
        });
      }
      if (parent.status !== "APPROVED") {
        return res.status(403).json({
          message: `Your account is not approved. Status: ${parent.status}`,
        });
      }

      req.user = parent; 
      req.parent = parent;
      req.role = "PARENT";
      req.token = token;
      req.authenticated = true;

      return next();
    }

    return res.status(401).json({ message: "Invalid or expired token" });
  } catch (err) {
    return res.status(401).json({ message: "Unauthorized access" });
  }
};

module.exports = auth;
