const sendEmail = require("../utils/sendEmail");
const { welcomeEmail, newUserAdminEmail } = require("../utils/emailTemplates");
const User = require("../models/User");
const Parent = require("../models/Parent");
const MedicalProfile = require("../models/MedicalProfile");
const Banner = require("../models/Banner");
const Program = require("../models/Program");
const Category = require("../models/Category");
const Term = require("../models/Term");
const Attendance = require("../models/Attendance");
const Class = require("../models/Class");
const Team = require("../models/Team");
const League = require("../models/League");
const News = require("../models/News");
const Invoice = require("../models/Invoice");
const Fixture = require("../models/Fixture");
const RegistrationRequest = require("../models/RegistrationRequest");
const EventRegistration = require("../models/EventRegistration");
const Notification = require("../models/Notification");
const bcrypt = require("bcryptjs");
const generateToken = require("../utils/generateToken");
const mongoose = require("mongoose");
const { sendNotification } = require("../services/notificationService");
const { dateOnly, dateOnlyToUtc, dateOnlyStartUtc, dateOnlyEndUtc, todayDateOnly, serializeTerm, ageGroupForYear, ageGroupContextYear, formatDateOnly } = require("../utils/dateTime");

const createAdminNotificationForRequest = async ({
  parent,
  player,
  category,
  programs,
  preferredTerm,
  preferredClasses,
  requestType,
}) => {
  try {
    const parentDoc = await Parent.findById(parent).select("fullName");
    const playerDoc = await User.findById(player).select("fullName");
    const categoryDoc = await Category.findById(category).select("name");
    const programDocs = await Program.find({ _id: { $in: programs } }).select("name");
    const termDoc = preferredTerm ? await Term.findById(preferredTerm).select("name") : null;
    const classDocs =
      preferredClasses && preferredClasses.length > 0
        ? await Class.find({ _id: { $in: preferredClasses } }).select("name")
        : [];

    const programNames = programDocs.map((p) => p.name).join(", ");
    const classNames = classDocs.map((c) => c.name).join(", ");

    const message = `New Enrollment Request (${requestType === "ADD_PROGRAM" ? "Add Program" : "New Player"})
Parent: ${parentDoc ? parentDoc.fullName : "N/A"}
Player: ${playerDoc ? playerDoc.fullName : "N/A"}
Category: ${categoryDoc ? categoryDoc.name : "N/A"}
Programs: ${programNames || "N/A"}
Preferred Term: ${termDoc ? termDoc.name : "N/A"}
Preferred Classes: ${classNames || "None"}`;

    await sendNotification({
      recipientType: "ADMIN",
      adminId: null,
      title: "New Enrollment Request 📝",
      message: message,
      type: "ENROLLMENT_REQUEST",
      data: {
        parentId: parent ? String(parent) : "",
        playerId: player ? String(player) : "",
        requestType,
      },
    });
  } catch (err) {
    console.error("Failed to create admin notification:", err.message);
  }
};

exports.register = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    let {
      fullName,
      email,
      phone,
      password,
      address,
      city,
      state,
      postcode,
      country,
      emergencyContact,
      relationship,
      players,
      fcmToken,
    } = req.body;

    if (typeof players === "string") {
      players = JSON.parse(players);
    }

    if (
      !fullName ||
      !email ||
      !phone ||
      !password ||
      !emergencyContact ||
      !relationship ||
      !players ||
      !Array.isArray(players) ||
      players.length === 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Required fields missing",
      });
    }

    const existingParent = await Parent.findOne({
      $or: [
        { email: email.toLowerCase() },
        { phone }
      ],
    });

    if (existingParent) {
      return res.status(400).json({
        success: false,
        message: "Parent with this email or phone already exists",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const parent = await Parent.create(
      [
        {
          fullName,
          email: email.toLowerCase(),
          phone,
          password: hashedPassword,
          address,
          city,
          state,
          postcode,
          country,
          emergencyContact,
          relationship,
          emailVerified: false,
          phoneVerified: false,
          fcmTokens: fcmToken ? [fcmToken] : [],
        },
      ],
      { session }
    );

    const parentId = parent[0]._id;

    const uploadedFiles = req.files || [];
    const createdPlayers = [];
    const pendingNotifications = [];

    for (let i = 0; i < players.length; i++) {
      const player = players[i];

      const {
        firstName,
        lastName,
        email,
        phone,
        dob,
        gender,
        categories,
        programs,
        term,
        preferredTerm,
        preferredClasses,
        club,
        prefferedFoot,
        isMedicalCondition,
        medicalConditionDetails,
        contactName,
        additionalComments,
        comments,
        allergies,
      } = player;

      const categoryIds = Array.isArray(categories)
        ? categories
        : (typeof categories === "string"
          ? (categories.startsWith("[") ? JSON.parse(categories) : [categories])
          : (categories ? [categories] : []));

      if (
        !firstName ||
        !lastName ||
        !dob ||
        categoryIds.length === 0 ||
        !programs
      ) {
        throw new Error(
          `Required fields missing for player ${firstName || i + 1}`
        );
      }

      const programIds = Array.isArray(programs) ? programs : [programs];

      for (const catId of categoryIds) {
        const categoryData = await Category.findById(catId);
        if (!categoryData) {
          throw new Error(
            `Category not found for ${firstName}`
          );
        }
      }

      for (const progId of programIds) {
        const programData = await Program.findById(progId);
        if (!programData) {
          throw new Error(
            `Program ${progId} not found for ${firstName}`
          );
        }
      }

      const prefTerm = preferredTerm || term || null;
      if (prefTerm) {
        const termData = await Term.findById(prefTerm);
        if (!termData) {
          throw new Error(
            `Term not found for ${firstName}`
          );
        }
      }

      const parsedDob = dob ? dateOnlyToUtc(dob, "Date of birth") : null;

      let profileImage = null;

      if (uploadedFiles[i]) {
        profileImage = `uploads/profiles/${uploadedFiles[i].filename}`;
      }

      const playerDoc = await User.create(
        [
          {
            firstName,
            lastName,
            fullName: `${firstName} ${lastName}`,

            email: email || null,
            phone: phone || null,

            dob: parsedDob,
            gender,

            parentId,
            prefferedFoot,
            isMedicalCondition,
            medicalConditionDetails,
            club,
            contactName,
            relationship,
            additionalComments:
              additionalComments || "",

            comments,

            classPaymentStatuses: [],

            categories: categoryIds,
            programs: programIds,
            term: null,

            rating: 1,

            profileImage,

            assignedClasses: [],

            attendancePercentage: 0,
          },
        ],
        { session }
      );

      const playerId = playerDoc[0]._id;

      const prefClasses = Array.isArray(preferredClasses) ? preferredClasses : [];

      await RegistrationRequest.create(
        [
          {
            parent: parentId,
            player: playerId,
            category: categoryIds[0] || null,
            programs: programIds,
            preferredTerm: prefTerm,
            preferredClasses: prefClasses,
            requestType: "NEW_PLAYER",
            status: "PENDING",
            createdBy: parentId,
          },
        ],
        { session }
      );

      createdPlayers.push(playerDoc[0]);

      pendingNotifications.push({
        parent: parentId,
        player: playerId,
        category: categoryIds[0] || null,
        programs: programIds,
        preferredTerm: prefTerm,
        preferredClasses: prefClasses,
        requestType: "NEW_PLAYER",
      });
    }

    await session.commitTransaction();
    session.endSession();

    pendingNotifications.forEach((notifData) => {
      createAdminNotificationForRequest(notifData);
    });

    sendEmail(
      email,
      "Welcome to CoachMax 🎉",
      welcomeEmail(fullName)
    );

    sendEmail(
      process.env.ADMIN_EMAIL,
      "🚨 New Parent & Players Registration",
      newUserAdminEmail(createdPlayers[0])
    );

    return res.status(201).json({
      success: true,
      message:
        "Parent and players registered successfully.",
      data: {
        parent: {
          _id: parentId,
          fullName: parent[0].fullName,
          email: parent[0].email,
          phone: parent[0].phone,
        },
        players: createdPlayers,
      },
    });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();

    return res.status(error instanceof TypeError ? 400 : 500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.login = async (req, res) => {
  try {
    const { email, phone, password, fcmToken } = req.body;

    if ((!email && !phone) || !password) {
      return res.status(400).json({
        success: false,
        message: "Email/Phone and password are required",
      });
    }

    const query = email ? { email: email.toLowerCase() } : { phone };
    const parent = await Parent.findOne(query);

    if (!parent) {
      return res.status(404).json({ success: false, message: "Parent not found" });
    }

    const isMatch = await bcrypt.compare(password, parent.password);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: "Invalid credentials" });
    }

    if (parent.isBlocked) {
      return res.status(403).json({
        success: false,
        message: "Your account is blocked. Contact admin.",
      });
    }

    const token = generateToken(parent._id);
    parent.tokens = parent.tokens || [];
    parent.tokens.push(token);

    if (fcmToken) {
      parent.fcmTokens = parent.fcmTokens || [];
      if (!parent.fcmTokens.includes(fcmToken)) {
        parent.fcmTokens.push(fcmToken);
      }
    }

    await parent.save();

    const children = await User.find({ parentId: parent._id })
      .populate("category", "name")
      .populate("programs", "name")
      .populate("term", "name");

    const parentObj = parent.toObject();
    delete parentObj.password;
    delete parentObj.tokens;

    res.json({
      success: true,
      message: "Login successful",
      token,
      parent: parentObj,
      children,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.logout = async (req, res) => {
  try {
    const token = req.token;
    const { fcmToken } = req.body || {};

    req.parent.tokens = req.parent.tokens.filter((t) => t !== token);
    if (fcmToken && req.parent.fcmTokens) {
      req.parent.fcmTokens = req.parent.fcmTokens.filter((ft) => ft !== fcmToken);
    }

    await req.parent.save();
    res.json({ success: true, message: "Logged out successfully" });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.getActiveBanners = async (req, res) => {
  try {
    const banners = await Banner.find({ isActive: true })
      .select("title subtitle image link")
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: banners.length,
      data: banners,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

exports.getCategories = async (req, res) => {
  try {
    const { isEvent } = req.query;

    const filter = {};

    if (isEvent === "true") {
      filter.isEvent = true;
    } else if (isEvent === "false" || isEvent === undefined) {
      filter.isEvent = false;
    }

    const categories = await Category.find(filter).sort({ displayOrder: 1 });

    res.json(categories);
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};


exports.getAllPrograms = async (req, res) => {
  try {
    const programs = await Program.find({ status: "ACTIVE" });

    res.status(200).json({
      success: true,
      count: programs.length,
      data: programs,
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      message: err.message,
    });
  }
};

exports.getProgramsByCategory = async (req, res) => {
  try {
    const { categoryId } = req.params;
    const programs = await Program.find({ category: categoryId, status: "ACTIVE" });
    res.json(programs);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};


exports.getChildren = async (req, res) => {
  try {
    const children = await User.find({ parentId: req.parent._id })
      .populate("category", "name")
      .populate("programs", "name")
      .populate("term", "name");

    res.json({ success: true, data: children });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.addChild = async (req, res) => {
  try {
    const {
      firstName,
      lastName,
      email,
      phone,
      dob,
      gender,
      category,
      categories,
      programs,
      prefferedFoot,
      isMedicalCondition,
      medicalConditionDetails,
      preferredTerm,
      preferredClasses,
      academy,
      comments,
      allergies,
    } = req.body;

    if (
      !firstName ||
      !lastName ||
      !dob ||
      !category ||
      !programs
    ) {
      return res.status(400).json({
        success: false,
        message: "Required fields missing",
      });
    }

    const programIds = Array.isArray(programs)
      ? programs
      : [programs];

    const categoryData = await Category.findById(category);
    if (!categoryData) {
      return res.status(404).json({
        success: false,
        message: "Category not found",
      });
    }

    for (const programId of programIds) {
      const programData = await Program.findById(programId);

      if (!programData) {
        return res.status(404).json({
          success: false,
          message: `Program ${programId} not found`,
        });
      }
    }

    const prefTerm = preferredTerm || null;

    if (prefTerm) {
      const termData = await Term.findById(prefTerm);

      if (!termData) {
        return res.status(404).json({
          success: false,
          message: "Term not found",
        });
      }
    }

    const parsedDob = dob ? dateOnlyToUtc(dob, "Date of birth") : null;

    let profileImage = null;

    if (req.file) {
      profileImage = `uploads/profiles/${req.file.filename}`;
    }

    const player = await User.create({
      firstName,
      lastName,
      fullName: `${firstName} ${lastName}`,

      email: email || null,
      phone: phone || null,

      dob: parsedDob,
      gender,
      prefferedFoot,
      isMedicalCondition,
      medicalConditionDetails,
      parentId: req.parent._id,

      academy,
      comments,

      category,
      categories: Array.isArray(categories) ? categories : (category ? [category] : []),
      programs: programIds,

      term: null,

      classPaymentStatuses: [],
      rating: 1,

      profileImage,

      assignedClasses: [],
      attendancePercentage: 0,
    });

    const prefClasses = Array.isArray(preferredClasses)
      ? preferredClasses
      : [];

    const registrationRequest =
      await RegistrationRequest.create({
        parent: req.parent._id,
        player: player._id,
        category,
        programs: programIds,
        preferredTerm: prefTerm,
        preferredClasses: prefClasses,
        requestType: "NEW_PLAYER",
        status: "PENDING",
        createdBy: req.parent._id,
      });

    await MedicalProfile.create({
      player: player._id,
      medicalConditions: "",
      allergies: Array.isArray(allergies)
        ? allergies
        : allergies
          ? [allergies]
          : [],
    });

    createAdminNotificationForRequest({
      parent: req.parent._id,
      player: player._id,
      category,
      programs: programIds,
      preferredTerm: prefTerm,
      preferredClasses: prefClasses,
      requestType: "NEW_PLAYER",
    });

    return res.status(201).json({
      success: true,
      message:
        "Child added and enrollment request submitted successfully.",
      data: {
        player,
        registrationRequest,
      },
    });
  } catch (error) {
    return res.status(error instanceof TypeError ? 400 : 500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.requestAddProgram = async (req, res) => {
  try {
    const { playerId, category, categories, programs, preferredTerm, preferredClasses, requestType } = req.body;

    if (!playerId || (!category && (!categories || categories.length === 0)) || !programs) {
      return res.status(400).json({
        success: false,
        message: "playerId, category/categories, and programs are required",
      });
    }

    const player = await User.findById(playerId);
    if (!player) {
      return res.status(404).json({
        success: false,
        message: "Player not found",
      });
    }

    if (player.parentId.toString() !== req.parent._id.toString()) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to request programs for this player",
      });
    }

    const programIds = Array.isArray(programs) ? programs : [programs];

    const categoryList = Array.isArray(categories)
      ? categories
      : category
        ? Array.isArray(category)
          ? category
          : [category]
        : [];
    const primaryCategory = categoryList[0] || category;

    if (primaryCategory) {
      const categoryDoc = await Category.findById(primaryCategory);
      if (!categoryDoc) {
        return res.status(404).json({
          success: false,
          message: "Category not found",
        });
      }
    }

    for (const progId of programIds) {
      const progDoc = await Program.findById(progId);
      if (!progDoc) {
        return res.status(404).json({
          success: false,
          message: `Program ${progId} not found`,
        });
      }
    }

    const prefTerm = preferredTerm || null;
    if (prefTerm) {
      const termData = await Term.findById(prefTerm);
      if (!termData) {
        return res.status(404).json({
          success: false,
          message: "Term not found",
        });
      }
    }

    const prefClasses = Array.isArray(preferredClasses) ? preferredClasses : [];
    const reqType = requestType || "ADD_PROGRAM";

    const registrationRequest = await RegistrationRequest.create({
      parent: req.parent._id,
      player: player._id,
      category: primaryCategory,
      programs: programIds,
      preferredTerm: prefTerm,
      preferredClasses: prefClasses,
      requestType: reqType,
      status: "PENDING",
      createdBy: req.parent._id,
    });

    player.categories = player.categories || [];
    for (const catId of categoryList) {
      const catStr = catId.toString();
      if (!player.categories.some((c) => c.toString() === catStr)) {
        player.categories.push(catId);
      }
    }
    if (!player.category && primaryCategory) {
      player.category = primaryCategory;
    }

    player.hasPendingRequest = true;
    await player.save();

    createAdminNotificationForRequest({
      parent: req.parent._id,
      player: player._id,
      category: primaryCategory,
      programs: programIds,
      preferredTerm: prefTerm,
      preferredClasses: prefClasses,
      requestType: reqType,
    });

    return res.status(201).json({
      success: true,
      message: `${reqType === "HOLIDAY_PROGRAM" ? "Holiday program" : "Program addition"} request submitted successfully`,
      data: registrationRequest,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.registerForHolidayProgram = async (req, res) => {
  req.body.requestType = "HOLIDAY_PROGRAM";
  return exports.requestAddProgram(req, res);
};

const _generateDatesForDayUser = (start, end, targetDay) => {
  const dates = [];
  let current = new Date(start);
  while (current.getUTCDay() !== targetDay) {
    current.setUTCDate(current.getUTCDate() + 1);
  }
  while (current <= end) {
    dates.push(new Date(current));
    current.setUTCDate(current.getUTCDate() + 7);
  }
  return dates;
};

const DAY_MAP_USER = {
  SUNDAY: 0, MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3,
  THURSDAY: 4, FRIDAY: 5, SATURDAY: 6,
};

const generateClassSessions = (term, classObj) => {
  const sessions = [];
  if (classObj && classObj.sessionDates && Array.isArray(classObj.sessionDates) && classObj.sessionDates.length > 0) {
    let sorted = [...classObj.sessionDates]
      .map((d) => {
        const date = new Date(d);
        date.setUTCHours(0, 0, 0, 0);
        return date;
      })
      .sort((a, b) => a.getTime() - b.getTime());

    const roundLimit = Number(classObj.round || classObj.rounds || classObj.numberOfRounds);
    if (roundLimit && roundLimit > 0) {
      sorted = sorted.slice(0, roundLimit);
    }
    return sorted;
  }
  const dateRange = term?.startDate && term?.endDate ? term : classObj;
  if (!dateRange?.startDate || !dateRange?.endDate || !classObj) return sessions;

  const start = new Date(dateRange.startDate);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(dateRange.endDate);
  end.setUTCHours(0, 0, 0, 0);

  const scheduleType = classObj.scheduleType || "SINGLE_DAY";
  const schedule = classObj.schedule || [];

  if ((scheduleType === "WEEKDAYS" || scheduleType === "CUSTOM") && schedule.length > 0) {
    for (const entry of schedule) {
      const targetDay = DAY_MAP_USER[(entry.dayOfWeek || "").toUpperCase()];
      if (targetDay === undefined) continue;
      sessions.push(..._generateDatesForDayUser(start, end, targetDay));
    }
    sessions.sort((a, b) => a.getTime() - b.getTime());
  } else {
    if (!classObj.dayOfWeek) return sessions;
    const targetDay = DAY_MAP_USER[classObj.dayOfWeek.toUpperCase()];
    if (targetDay === undefined) return sessions;
    sessions.push(..._generateDatesForDayUser(start, end, targetDay));
  }

  const roundLimit = Number(classObj?.round || classObj?.rounds || classObj?.numberOfRounds);
  if (roundLimit && roundLimit > 0) {
    return sessions.slice(0, roundLimit);
  }

  return sessions;
};

const independentTournamentSessions = (team) => {
  const sessions = [];
  for (const enrollment of team.leagues || []) {
    const league = enrollment.league;
    if (enrollment.status === "WITHDRAWN" || !league || typeof league !== "object" || league.term != null) continue;
    const sessionDates = enrollment.sessionDates?.length ? enrollment.sessionDates : league.sessionDates || [];
    sessions.push(...generateClassSessions(null, {
      ...(team.toObject ? team.toObject() : team),
      sessionDates,
      round: enrollment.round ?? league.numberOfRounds,
      startDate: league.startDate,
      endDate: league.endDate,
    }));
  }
  return sessions;
};

const getSessionTimesForDateUser = (classObj, sessionDate) => {
  const dayNames = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
  const scheduleType = classObj.scheduleType || "SINGLE_DAY";
  const schedule = classObj.schedule || [];

  if ((scheduleType === "WEEKDAYS" || scheduleType === "CUSTOM") && schedule.length > 0) {
    const dayName = dayNames[dateOnlyStartUtc(sessionDate, "sessionDate").getUTCDay()];
    const entry = schedule.find((e) => (e.dayOfWeek || "").toUpperCase() === dayName);
    if (entry) return { startTime: entry.startTime, endTime: entry.endTime };
  }
  return { startTime: classObj.startTime, endTime: classObj.endTime };
};

exports.getMyClasses = async (req, res) => {
  try {
    let playerId = req.params.playerId || req.query.playerId;
    if (!playerId) {
      const firstChild = await User.findOne({ parentId: req.parent._id });
      if (!firstChild) {
        return res.status(200).json({
          success: true,
          message: "Classes with attendance fetched successfully",
          overallAttendancePercentage: 0,
          currentMonthCalendar: null,
          data: [],
        });
      }
      playerId = firstChild._id;
    } else {
      const child = await User.findOne({ _id: playerId, parentId: req.parent._id });
      if (!child) {
        return res.status(403).json({ success: false, message: "Unauthorized child profile" });
      }
    }

    const player = await User.findById(playerId)
      .populate({
        path: "assignedClasses",
        populate: [
          { path: "term", select: "name startDate endDate" },
          { path: "program", select: "name" },
          { path: "category", select: "name" },
          { path: "coach", select: "name email phone" },
        ],
      })
      .select("fullName email assignedClasses");

    if (!player) {
      return res.status(404).json({ success: false, message: "Player not found" });
    }

    const classIds = player.assignedClasses.map((c) => c._id);
    const allAttendance = await Attendance.find({
      class: { $in: classIds },
    }).select("class sessionDate records");

    const attendanceByClass = {};
    allAttendance.forEach((att) => {
      const classId = att.class.toString();
      if (!attendanceByClass[classId]) {
        attendanceByClass[classId] = [];
      }
      attendanceByClass[classId].push(att);
    });

    const result = [];
    const dayNames = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];

    for (const cls of player.assignedClasses) {
      if (!cls.term) continue;

      const classAttendance = attendanceByClass[cls._id.toString()] || [];
      const allSessions = generateClassSessions(cls.term, cls);
      const sessions = [];

      let presentCount = 0;
      let missedSessions = 0;

      allSessions.forEach((sessionDate) => {
        const normalizedDate = dateOnlyStartUtc(sessionDate, "sessionDate");

        const attendanceRecord = classAttendance.find((att) => {
          const dbDate = dateOnlyStartUtc(att.sessionDate, "attendance.sessionDate");
          return dbDate.getTime() === normalizedDate.getTime();
        });

        let status = "NOT_MARKED";
        let reason = "";
        let remarks = "";
        let markedByParent = false;

        if (attendanceRecord) {
          const record = attendanceRecord.records.find(
            (r) => r.player.toString() === playerId.toString()
          );
          if (record) {
            status = record.status;
            reason = record.parentAbsenceReason || (record.markedByParent && !record.noteAuthor ? record.reason || record.remarks || "" : "");
            remarks = reason;
            markedByParent = record.markedByParent || false;
          } else {
            status = "ABSENT";
          }
        }

        if (status === "PRESENT") presentCount++;
        else if (status === "ABSENT") missedSessions++;

        const sessionTimes = getSessionTimesForDateUser(cls, normalizedDate);

        sessions.push({
          date: dateOnly(normalizedDate, "sessionDate"),
          day: dayNames[normalizedDate.getUTCDay()],
          startTime: sessionTimes.startTime,
          endTime: sessionTimes.endTime,
          status,
          reason,
          remarks,
          markedByParent,
        });
      });

      const totalSessions = allSessions.length;
      const attendancePercentage =
        totalSessions > 0
          ? Number(((presentCount / totalSessions) * 100).toFixed(1))
          : 0;

      result.push({
        classId: cls._id,
        className: cls.name,
        term: cls.term,
        program: cls.program,
        category: cls.category,
        coach: cls.coach,
        attendancePercentage,
        presentCount,
        missedSessions,
        totalSessions,
        sessions,
      });
    }

    let grandTotalSessions = 0;
    let grandTotalPresent = 0;

    for (const item of result) {
      grandTotalSessions += item.totalSessions;
      grandTotalPresent += item.presentCount;
    }

    const overallAttendancePercentage =
      grandTotalSessions > 0
        ? Number(((grandTotalPresent / grandTotalSessions) * 100).toFixed(1))
        : 0;

    const now = new Date();
    const targetYear = req.query.year ? Number(req.query.year) : now.getUTCFullYear();
    const targetMonth = req.query.month ? Number(req.query.month) : now.getUTCMonth() + 1;

    const monthNames = [
      "January", "February", "March", "April", "May", "June",
      "July", "August", "September", "October", "November", "December"
    ];

    const currentMonthName = monthNames[targetMonth - 1] || "July";
    const currentMonthYearStr = `${currentMonthName} ${targetYear}`;

    const currentMonthEvents = [];
    let currentMonthPresentCount = 0;
    let currentMonthMissedCount = 0;

    for (const item of result) {
      for (const sess of item.sessions) {
        const d = new Date(sess.date);
        const sessYear = d.getUTCFullYear();
        const sessMonth = d.getUTCMonth() + 1;

        if (sessYear === targetYear && sessMonth === targetMonth) {
          if (sess.status === "PRESENT") {
            currentMonthPresentCount++;
          } else if (sess.status === "ABSENT") {
            currentMonthMissedCount++;
          }

          currentMonthEvents.push({
            date: sess.date,
            day: sess.day,
            startTime: sess.startTime,
            endTime: sess.endTime,
            status: sess.status,
            classId: item.classId,
            className: item.className,
            program: item.program,
            category: item.category,
            coach: item.coach,
            term: item.term,
          });
        }
      }
    }

    currentMonthEvents.sort((a, b) => new Date(a.date) - new Date(b.date));

    const totalCurrentMonthSessions = currentMonthEvents.length;
    const currentMonthAttendancePercentage =
      totalCurrentMonthSessions > 0
        ? Number(((currentMonthPresentCount / totalCurrentMonthSessions) * 100).toFixed(1))
        : 0;

    const daysMap = {};
    currentMonthEvents.forEach((evt) => {
      if (!daysMap[evt.date]) {
        daysMap[evt.date] = {
          date: evt.date,
          day: evt.day,
          classes: [],
        };
      }
      daysMap[evt.date].classes.push({
        classId: evt.classId,
        className: evt.className,
        startTime: evt.startTime,
        endTime: evt.endTime,
        status: evt.status,
        program: evt.program,
        category: evt.category,
        coach: evt.coach,
        term: evt.term,
      });
    });

    const currentMonthCalendar = {
      month: currentMonthName,
      year: targetYear,
      monthNumber: targetMonth,
      monthYear: currentMonthYearStr,
      attendancePercentage: currentMonthAttendancePercentage,
      totalSessions: totalCurrentMonthSessions,
      presentCount: currentMonthPresentCount,
      missedSessions: currentMonthMissedCount,
      days: Object.values(daysMap).sort((a, b) => new Date(a.date) - new Date(b.date)),
      events: currentMonthEvents,
    };

    return res.status(200).json({
      success: true,
      message: "Classes with attendance fetched successfully",
      overallAttendancePercentage,
      currentMonthCalendar,
      data: result,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ success: false, message: "Something went wrong" });
  }
};

exports.getMyAttendanceByClass = async (req, res) => {
  try {
    let playerId = req.query.playerId;
    if (!playerId) {
      const firstChild = await User.findOne({ parentId: req.parent._id });
      if (!firstChild) {
        return res.status(400).json({ success: false, message: "No children profiles found" });
      }
      playerId = firstChild._id;
    } else {
      // Validate ownership
      const child = await User.findOne({ _id: playerId, parentId: req.parent._id });
      if (!child) {
        return res.status(403).json({ success: false, message: "Unauthorized child profile" });
      }
    }

    const { classId } = req.params;
    const cls = await Class.findById(classId).populate({
      path: "term",
      select: "startDate endDate",
    });

    if (!cls) {
      return res.status(404).json({ success: false, message: "Class not found" });
    }

    if (!(cls.players || []).some((id) => String(id) === String(playerId))) return res.status(403).json({ success: false, message: "Player is not enrolled in this class" });

    const allSessions = generateClassSessions(cls.term, cls);
    const sessionDates = allSessions.map((d) => new Date(d).toISOString().split("T")[0]);

    const attendanceData = await Attendance.find({ class: classId }).select("sessionDate records");
    const attendanceMap = {};

    attendanceData.forEach((att) => {
      const date = new Date(att.sessionDate).toISOString().split("T")[0];
      const record = att.records.find((r) => r.player.toString() === playerId.toString());
      if (record) {
        attendanceMap[date] = record.status;
      }
    });

    let presentCount = 0;
    let missedSessions = 0;

    const sessions = sessionDates.map((date) => {
      let status = attendanceMap[date] || "NOT_MARKED";
      if (status === "PRESENT") presentCount++;
      else if (status === "ABSENT") missedSessions++;

      return { date, status };
    });

    const totalSessions = sessionDates.length;
    const attendancePercentage =
      totalSessions > 0
        ? Number(((presentCount / totalSessions) * 100).toFixed(1))
        : 0;

    res.json({
      success: true,
      data: {
        classId,
        totalSessions,
        presentCount,
        missedSessions,
        attendancePercentage,
        sessions,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.getMyTeams = async (req, res) => {
  try {
    let playerId = req.params.playerId || req.query.playerId;
    if (!playerId) {
      const firstChild = await User.findOne({ parentId: req.parent._id });
      if (!firstChild) {
        return res.status(200).json({
          success: true,
          message: "Teams with attendance fetched successfully",
          overallAttendancePercentage: 0,
          currentMonthCalendar: null,
          data: [],
        });
      }
      playerId = firstChild._id;
    } else {
      const child = await User.findOne({ _id: playerId, parentId: req.parent._id });
      if (!child) {
        return res.status(403).json({ success: false, message: "Unauthorized child profile" });
      }
    }

    const player = await User.findById(playerId).select("fullName email");
    if (!player) {
      return res.status(404).json({ success: false, message: "Player not found" });
    }

    const teams = await Team.find({ "players.player": playerId })
      .populate("term", "name startDate endDate")
      .populate("leagues.league", "term startDate endDate sessionDates numberOfRounds")
      .populate("coach", "name email phone")
      .populate("assistantCoach", "name email phone")
      .populate("captain", "fullName email phone profileImage jerseyNumber")
      .populate("viceCaptain", "fullName email phone profileImage jerseyNumber")
      .populate({
        path: "players.player",
        select: "firstName lastName fullName profileImage jerseyNumber dob gender rating contactName relationship",
      });

    const teamIds = teams.map((t) => t._id);
    const [allAttendance, allFixtures] = await Promise.all([
      Attendance.find({ team: { $in: teamIds } }).select("team sessionDate records"),
      Fixture.find({
        $or: [{ homeTeam: { $in: teamIds } }, { awayTeam: { $in: teamIds } }],
      })
        .populate("league", "name season logo description startDate endDate status type")
        .populate("homeTeam", "teamName logo venue")
        .populate("awayTeam", "teamName logo venue")
        .sort({ kickoffTime: 1 })
        .lean(),
    ]);

    const attendanceByTeam = {};
    allAttendance.forEach((att) => {
      const teamId = att.team.toString();
      if (!attendanceByTeam[teamId]) {
        attendanceByTeam[teamId] = [];
      }
      attendanceByTeam[teamId].push(att);
    });

    const result = [];
    const dayNames = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];

    for (const team of teams) {
      const teamIdStr = team._id.toString();
      const teamAttendance = attendanceByTeam[teamIdStr] || [];

      // Format all team members (roster)
      const teamMembers = (team.players || []).map((item) => {
        const p = item.player && typeof item.player === "object" ? item.player : null;
        const pId = p ? p._id : item.player;
        const isCaptain = (team.captain?._id || team.captain)?.toString() === pId?.toString();
        const isViceCaptain = (team.viceCaptain?._id || team.viceCaptain)?.toString() === pId?.toString();
        const isCurrentPlayer = pId?.toString() === playerId.toString();

        const playerStats = item.statistics ? {
          appearances: Number(item.statistics.appearances) || 0,
          goals: Number(item.statistics.goals) || 0,
          assists: Number(item.statistics.assists) || 0,
          cleanSheets: Number(item.statistics.cleanSheets) || 0,
          yellowCards: Number(item.statistics.yellowCards) || 0,
          redCards: Number(item.statistics.redCards) || 0,
          minutesPlayed: Number(item.statistics.minutesPlayed) || 0,
        } : (p?.statistics || {
          appearances: 0,
          goals: 0,
          assists: 0,
          cleanSheets: 0,
          yellowCards: 0,
          redCards: 0,
          minutesPlayed: 0,
        });

        return {
          _id: pId,
          playerId: pId,
          fullName: p ? p.fullName : "Unknown Player",
          firstName: p?.firstName || "",
          lastName: p?.lastName || "",
          profileImage: p?.profileImage || "",
          jerseyNumber: p?.jerseyNumber ?? null,
          gender: p?.gender || "",
          dob: p?.dob || null,
          rating: p?.rating || 1,
          paymentStatus: item.paymentStatus || "UNPAID",
          statistics: playerStats,
          isCaptain,
          isViceCaptain,
          isCurrentPlayer,
        };
      });

      // Get fixtures and league connected to this team
      const fixtures = allFixtures
        .filter(
          (f) =>
            (f.homeTeam?._id || f.homeTeam)?.toString() === teamIdStr ||
            (f.awayTeam?._id || f.awayTeam)?.toString() === teamIdStr
        )
        .map((f) => {
          const isHome = (f.homeTeam?._id || f.homeTeam)?.toString() === teamIdStr;
          const opponent = isHome ? f.awayTeam : f.homeTeam;
          return {
            _id: f._id,
            kickoffTime: f.kickoffTime,
            venue: f.venue,
            referee: f.referee || "",
            status: f.status,
            score: f.score,
            league: f.league,
            homeTeam: f.homeTeam,
            awayTeam: f.awayTeam,
            isHome,
            opponent: opponent
              ? {
                _id: opponent._id,
                teamName: opponent.teamName,
                logo: opponent.logo || "",
              }
              : null,
          };
        });

      const nowTime = new Date();
      const upcomingFixtures = fixtures.filter((f) => new Date(f.kickoffTime) >= nowTime);
      const pastFixtures = fixtures.filter((f) => new Date(f.kickoffTime) < nowTime);
      const nextFixture = upcomingFixtures.length > 0 ? upcomingFixtures[0] : null;

      // Extract the league connected via fixture
      const fixtureWithLeague = fixtures.find((f) => f.league);
      const league = fixtureWithLeague ? fixtureWithLeague.league : null;

      // Generate sessions from explicit round dates or term & schedule
      const teamLeagueSessions = (team.leagues && team.leagues.length > 0)
        ? (league
            ? (team.leagues.find((l) => l.league && (l.league?._id || l.league).toString() === (league._id || league).toString())?.sessionDates || [])
            : team.leagues.flatMap((l) => l.sessionDates || []))
        : [];
      const explicitDates = (team.sessionDates && team.sessionDates.length > 0)
        ? team.sessionDates
        : teamLeagueSessions;
      const hasExplicitSessions = explicitDates && explicitDates.length > 0;
      const generatedSessions = hasExplicitSessions
        ? explicitDates.map((d) => new Date(d))
        : generateClassSessions(team.term, team);
      generatedSessions.push(...independentTournamentSessions(team));

      // Also collect any dates from existing attendance records so they aren't missed (if not explicit)
      const sessionDateMap = new Map();
      generatedSessions.forEach((s) => {
        const d = new Date(s);
        d.setUTCHours(0, 0, 0, 0);
        sessionDateMap.set(d.toISOString().split("T")[0], d);
      });

      if (!hasExplicitSessions) {
        teamAttendance.forEach((att) => {
          const d = new Date(att.sessionDate);
          d.setUTCHours(0, 0, 0, 0);
          const iso = d.toISOString().split("T")[0];
          if (!sessionDateMap.has(iso)) {
            sessionDateMap.set(iso, d);
          }
        });
      }

      const sortedSessionDates = Array.from(sessionDateMap.values()).sort(
        (a, b) => a.getTime() - b.getTime()
      );

      const sessions = [];
      let presentCount = 0;
      let missedSessions = 0;

      sortedSessionDates.forEach((normalizedDate) => {
        const attendanceRecord = teamAttendance.find((att) => {
          const dbDate = new Date(att.sessionDate);
          dbDate.setUTCHours(0, 0, 0, 0);
          return dbDate.getTime() === normalizedDate.getTime();
        });

        let status = "NOT_MARKED";
        let reason = "";
        let remarks = "";
        let markedByParent = false;

        if (attendanceRecord) {
          const record = attendanceRecord.records.find(
            (r) => r.player.toString() === playerId.toString()
          );
          if (record) {
            status = record.status;
            reason = record.parentAbsenceReason || (record.markedByParent && !record.noteAuthor ? record.reason || record.remarks || "" : "");
            remarks = reason;
            markedByParent = record.markedByParent || false;
          } else {
            status = "ABSENT";
          }
        }

        if (status === "PRESENT") presentCount++;
        else if (status === "ABSENT") missedSessions++;

        const sessionTimes = getSessionTimesForDateUser(team, normalizedDate);

        sessions.push({
          date: normalizedDate.toISOString().split("T")[0],
          day: dayNames[normalizedDate.getUTCDay()],
          startTime: sessionTimes.startTime || team.startTime || "",
          endTime: sessionTimes.endTime || team.endTime || "",
          status,
          reason,
          remarks,
          markedByParent,
        });
      });

      const totalSessions = sortedSessionDates.length;
      const attendancePercentage =
        totalSessions > 0
          ? Number(((presentCount / totalSessions) * 100).toFixed(1))
          : 0;

      const playerEntry = (team.players || []).find(
        (p) => (p.player?._id || p.player || "").toString() === playerId.toString()
      );
      const paymentStatus = playerEntry ? playerEntry.paymentStatus : "UNPAID";

      result.push({
        teamId: team._id,
        teamName: team.teamName,
        logo: team.logo || "",
        ageGroup: team.ageGroup || "",
        teamType: team.teamType || "INTERNAL",
        teamFee: team.teamFee || 0,
        paymentStatus,
        term: team.term,
        round: team.round || null,
        league,
        fixtures,
        upcomingFixtures,
        pastFixtures,
        nextFixture,
        totalFixtures: fixtures.length,
        coach: team.coach,
        assistantCoach: team.assistantCoach,
        captain: team.captain,
        viceCaptain: team.viceCaptain,
        venue: team.venue || "",
        location: team.location || "",
        dayOfWeek: team.dayOfWeek || "",
        startTime: team.startTime || "",
        endTime: team.endTime || "",
        scheduleType: team.scheduleType || "SINGLE_DAY",
        schedule: team.schedule || [],
        players: teamMembers,
        teamMembers,
        totalMembers: teamMembers.length,
        attendancePercentage,
        presentCount,
        missedSessions,
        totalSessions,
        sessions,
      });
    }

    let grandTotalSessions = 0;
    let grandTotalPresent = 0;

    for (const item of result) {
      grandTotalSessions += item.totalSessions;
      grandTotalPresent += item.presentCount;
    }

    const overallAttendancePercentage =
      grandTotalSessions > 0
        ? Number(((grandTotalPresent / grandTotalSessions) * 100).toFixed(1))
        : 0;

    const now = new Date();
    const targetYear = req.query.year ? Number(req.query.year) : now.getUTCFullYear();
    const targetMonth = req.query.month ? Number(req.query.month) : now.getUTCMonth() + 1;

    const monthNames = [
      "January", "February", "March", "April", "May", "June",
      "July", "August", "September", "October", "November", "December"
    ];

    const currentMonthName = monthNames[targetMonth - 1] || "July";
    const currentMonthYearStr = `${currentMonthName} ${targetYear}`;

    const currentMonthEvents = [];
    let currentMonthPresentCount = 0;
    let currentMonthMissedCount = 0;

    for (const item of result) {
      for (const sess of item.sessions) {
        const d = new Date(sess.date);
        const sessYear = d.getUTCFullYear();
        const sessMonth = d.getUTCMonth() + 1;

        if (sessYear === targetYear && sessMonth === targetMonth) {
          if (sess.status === "PRESENT") {
            currentMonthPresentCount++;
          } else if (sess.status === "ABSENT") {
            currentMonthMissedCount++;
          }

          currentMonthEvents.push({
            date: sess.date,
            day: sess.day,
            startTime: sess.startTime,
            endTime: sess.endTime,
            status: sess.status,
            teamId: item.teamId,
            teamName: item.teamName,
            logo: item.logo,
            coach: item.coach,
            term: item.term,
            venue: item.venue,
            location: item.location,
          });
        }
      }
    }

    currentMonthEvents.sort((a, b) => new Date(a.date) - new Date(b.date));

    const totalCurrentMonthSessions = currentMonthEvents.length;
    const currentMonthAttendancePercentage =
      totalCurrentMonthSessions > 0
        ? Number(((currentMonthPresentCount / totalCurrentMonthSessions) * 100).toFixed(1))
        : 0;

    const daysMap = {};
    currentMonthEvents.forEach((evt) => {
      if (!daysMap[evt.date]) {
        daysMap[evt.date] = {
          date: evt.date,
          day: evt.day,
          teams: [],
        };
      }
      daysMap[evt.date].teams.push({
        teamId: evt.teamId,
        teamName: evt.teamName,
        logo: evt.logo,
        startTime: evt.startTime,
        endTime: evt.endTime,
        status: evt.status,
        coach: evt.coach,
        term: evt.term,
        venue: evt.venue,
        location: evt.location,
      });
    });

    const currentMonthCalendar = {
      month: currentMonthName,
      year: targetYear,
      monthNumber: targetMonth,
      monthYear: currentMonthYearStr,
      attendancePercentage: currentMonthAttendancePercentage,
      totalSessions: totalCurrentMonthSessions,
      presentCount: currentMonthPresentCount,
      missedSessions: currentMonthMissedCount,
      days: Object.values(daysMap).sort((a, b) => new Date(a.date) - new Date(b.date)),
      events: currentMonthEvents,
    };

    return res.status(200).json({
      success: true,
      message: "Teams with attendance fetched successfully",
      overallAttendancePercentage,
      currentMonthCalendar,
      data: result,
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ success: false, message: "Something went wrong" });
  }
};

exports.getMyAttendanceByTeam = async (req, res) => {
  try {
    const { teamId } = req.params;
    let playerId = req.query.playerId;
    if (!playerId) {
      const firstChild = await User.findOne({ parentId: req.parent._id });
      if (!firstChild) {
        return res.status(400).json({ success: false, message: "No children profiles found" });
      }
      playerId = firstChild._id;
    } else {
      // Validate ownership
      const child = await User.findOne({ _id: playerId, parentId: req.parent._id });
      if (!child) {
        return res.status(403).json({ success: false, message: "Unauthorized child profile" });
      }
    }

    const team = await Team.findById(teamId)
      .populate({
        path: "term",
        select: "startDate endDate",
      })
      .populate("leagues.league", "term startDate endDate sessionDates numberOfRounds")
      .populate({
        path: "players.player",
        select: "firstName lastName fullName profileImage jerseyNumber dob gender rating contactName relationship statistics",
      })
      .populate("coach", "name email phone")
      .populate("assistantCoach", "name email phone")
      .populate("captain", "fullName profileImage jerseyNumber")
      .populate("viceCaptain", "fullName profileImage jerseyNumber");

    if (!team) {
      return res.status(404).json({ success: false, message: "Team not found" });
    }

    const isMember = [...(team.players || []), ...(team.leagues || []).flatMap((league) => league.players || [])].some((entry) => String(entry.player?._id || entry.player || "") === String(playerId));
    if (!isMember) return res.status(403).json({ success: false, message: "Player is not enrolled in this team" });

    const teamMembers = (team.players || []).map((item) => {
      const p = item.player && typeof item.player === "object" ? item.player : null;
      const pId = p ? p._id : item.player;
      const playerStats = item.statistics ? {
        appearances: Number(item.statistics.appearances) || 0,
        goals: Number(item.statistics.goals) || 0,
        assists: Number(item.statistics.assists) || 0,
        cleanSheets: Number(item.statistics.cleanSheets) || 0,
        yellowCards: Number(item.statistics.yellowCards) || 0,
        redCards: Number(item.statistics.redCards) || 0,
        minutesPlayed: Number(item.statistics.minutesPlayed) || 0,
      } : (p?.statistics || {
        appearances: 0,
        goals: 0,
        assists: 0,
        cleanSheets: 0,
        yellowCards: 0,
        redCards: 0,
        minutesPlayed: 0,
      });

      return {
        _id: pId,
        playerId: pId,
        fullName: p ? p.fullName : "Unknown Player",
        firstName: p?.firstName || "",
        lastName: p?.lastName || "",
        profileImage: p?.profileImage || "",
        jerseyNumber: p?.jerseyNumber ?? null,
        gender: p?.gender || "",
        dob: p?.dob || null,
        rating: p?.rating || 1,
        paymentStatus: item.paymentStatus || "UNPAID",
        statistics: playerStats,
        isCaptain: (team.captain?._id || team.captain)?.toString() === pId?.toString(),
        isViceCaptain: (team.viceCaptain?._id || team.viceCaptain)?.toString() === pId?.toString(),
        isCurrentPlayer: pId?.toString() === playerId.toString(),
      };
    });

    const teamLeagueSessions = (team.leagues && team.leagues.length > 0)
      ? team.leagues.flatMap((l) => l.sessionDates || [])
      : [];
    const explicitDates = (team.sessionDates && team.sessionDates.length > 0)
      ? team.sessionDates
      : teamLeagueSessions;
    const hasExplicitSessions = explicitDates && explicitDates.length > 0;
    const generatedSessions = hasExplicitSessions
      ? explicitDates.map((d) => new Date(d))
      : generateClassSessions(team.term, team);
    generatedSessions.push(...independentTournamentSessions(team));
    const attendanceData = await Attendance.find({ team: teamId }).select("sessionDate records");

    const sessionDateMap = new Map();
    generatedSessions.forEach((s) => {
      const d = new Date(s);
      d.setUTCHours(0, 0, 0, 0);
      sessionDateMap.set(d.toISOString().split("T")[0], d);
    });

    const attendanceMap = {};
    attendanceData.forEach((att) => {
      const d = new Date(att.sessionDate);
      d.setUTCHours(0, 0, 0, 0);
      const dateIso = d.toISOString().split("T")[0];
      if (!hasExplicitSessions && !sessionDateMap.has(dateIso)) {
        sessionDateMap.set(dateIso, d);
      }
      const record = att.records.find((r) => r.player.toString() === playerId.toString());
      if (record) {
        attendanceMap[dateIso] = record.status;
      }
    });

    const sortedDates = Array.from(sessionDateMap.keys()).sort();

    let presentCount = 0;
    let missedSessions = 0;

    const sessions = sortedDates.map((date) => {
      let status = attendanceMap[date] || "NOT_MARKED";
      if (status === "PRESENT") presentCount++;
      else if (status === "ABSENT") missedSessions++;

      return { date, status };
    });

    const totalSessions = sortedDates.length;
    const attendancePercentage =
      totalSessions > 0
        ? Number(((presentCount / totalSessions) * 100).toFixed(1))
        : 0;

    const teamFixtures = await Fixture.find({
      $or: [{ homeTeam: teamId }, { awayTeam: teamId }],
    })
      .populate("league", "name season logo description startDate endDate status type")
      .populate("homeTeam", "teamName logo venue")
      .populate("awayTeam", "teamName logo venue")
      .sort({ kickoffTime: 1 })
      .lean();

    const formattedFixtures = teamFixtures.map((f) => {
      const isHome = (f.homeTeam?._id || f.homeTeam)?.toString() === teamId.toString();
      const opponent = isHome ? f.awayTeam : f.homeTeam;
      return {
        _id: f._id,
        kickoffTime: f.kickoffTime,
        venue: f.venue,
        referee: f.referee || "",
        status: f.status,
        score: f.score,
        league: f.league,
        homeTeam: f.homeTeam,
        awayTeam: f.awayTeam,
        isHome,
        opponent: opponent
          ? {
            _id: opponent._id,
            teamName: opponent.teamName,
            logo: opponent.logo || "",
          }
          : null,
      };
    });

    const nowTime = new Date();
    const upcomingFixtures = formattedFixtures.filter((f) => new Date(f.kickoffTime) >= nowTime);
    const pastFixtures = formattedFixtures.filter((f) => new Date(f.kickoffTime) < nowTime);
    const nextFixture = upcomingFixtures.length > 0 ? upcomingFixtures[0] : null;
    const fixtureWithLeague = formattedFixtures.find((f) => f.league);
    const league = fixtureWithLeague ? fixtureWithLeague.league : null;

    res.json({
      success: true,
      data: {
        teamId,
        teamName: team.teamName,
        round: team.round || null,
        league,
        fixtures: formattedFixtures,
        upcomingFixtures,
        pastFixtures,
        nextFixture,
        totalFixtures: formattedFixtures.length,
        players: teamMembers,
        teamMembers,
        totalMembers: teamMembers.length,
        totalSessions,
        presentCount,
        missedSessions,
        attendancePercentage,
        sessions,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.getDashboard = async (req, res) => {
  try {
    const parentId = req.parent._id;

    const children = await User.find({ parentId }).select("_id fullName assignedClasses goals assists appearances");
    const childIds = children.map((c) => c._id);

    let upcomingTraining = null;
    const classes = await Class.find({ players: { $in: childIds } })
      .populate("term", "startDate endDate")
      .populate("coach", "name email");

    if (classes.length > 0) {
      const cls = classes[0];
      const nextSessions = generateClassSessions(cls.term, cls).filter((d) => d >= new Date());
      if (nextSessions.length > 0) {
        const nextSessionTimes = getSessionTimesForDateUser(cls, nextSessions[0]);
        upcomingTraining = {
          classId: cls._id,
          className: cls.name,
          date: nextSessions[0].toISOString().split("T")[0],
          dayOfWeek: cls.dayOfWeek,
          startTime: nextSessionTimes.startTime,
          endTime: nextSessionTimes.endTime,
          venue: cls.venue || cls.location,
          coach: cls.coach?.name || "N/A",
        };
      }
    }

    const teams = await Team.find({ "players.player": { $in: childIds } }).select("_id");
    const teamIds = teams.map((t) => t._id);
    const nextMatchDoc = await Fixture.findOne({
      $or: [{ homeTeam: { $in: teamIds } }, { awayTeam: { $in: teamIds } }],
      kickoffTime: { $gte: new Date() },
    })
      .populate("homeTeam", "teamName logo")
      .populate("awayTeam", "teamName logo")
      .sort({ kickoffTime: 1 });

    let nextMatch = null;
    if (nextMatchDoc) {
      nextMatch = {
        fixtureId: nextMatchDoc._id,
        homeTeam: nextMatchDoc.homeTeam.teamName,
        awayTeam: nextMatchDoc.awayTeam.teamName,
        venue: nextMatchDoc.venue,
        kickoffTime: nextMatchDoc.kickoffTime,
      };
    }

    let totalGoals = 0;
    let totalAssists = 0;
    let totalAppearances = 0;
    children.forEach((c) => {
      totalGoals += c.goals || 0;
      totalAssists += c.assists || 0;
      totalAppearances += c.appearances || 0;
    });

    const unpaidInvoices = await Invoice.find({ parent: parentId, status: { $in: ["PENDING", "OVERDUE"] } });
    const outstandingPayments = unpaidInvoices.reduce((sum, inv) => sum + inv.amount, 0);

    const latestNews = await News.find()
      .sort({ publishedAt: -1 })
      .limit(3)
      .populate("publishedBy", "name");

    res.json({
      success: true,
      data: {
        upcomingTraining,
        nextMatch,
        stats: {
          goals: totalGoals,
          assists: totalAssists,
          appearances: totalAppearances,
        },
        outstandingPayments,
        latestNews,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.getAllTerms = async (req, res) => {
  try {
    const { isEvent, year } = req.query;

    const filter = {};
    if (isEvent === "true") {
      filter.isEvent = true;
    } else if (isEvent === "false" || isEvent === undefined) {
      filter.isEvent = false;
    }
    if (year) {
      try { filter.year = ageGroupContextYear(year); }
      catch (error) { return res.status(400).json({ message: error.message }); }
    }

    const terms = await Term.find(filter).sort({
      year: 1,
      startDate: 1,
    });

    res.json({
      data: terms.map(serializeTerm),
    });
  } catch (err) {
    res.status(500).json({
      message: err.message,
    });
  }
};

exports.getPlayerProfile = async (req, res) => {
  try {
    const { playerId } = req.params;

    const player = await User.findById(playerId)
      .populate(
        "parentId",
        "fullName email phone address city state postcode country emergencyContact relationship"
      )
      .populate("category", "name")
      .populate("programs", "name")
      .populate("term", "name")
      .populate("assignedClasses", "title classDate startTime endTime");

    if (!player) {
      return res.status(404).json({
        success: false,
        message: "Player not found",
      });
    }

    const medicalProfile = await MedicalProfile.findOne({
      player: player._id,
    });

    const age = ageGroupForYear(player.dob);

    const rawAssignedTeams = await Team.find({ "players.player": playerId })
      .populate("term", "name startDate endDate")
      .populate("coach", "name email phone")
      .populate("assistantCoach", "name email phone")
      .populate("captain", "fullName email phone profileImage jerseyNumber")
      .populate("viceCaptain", "fullName email phone profileImage jerseyNumber")
      .populate({
        path: "players.player",
        select: "firstName lastName fullName profileImage jerseyNumber dob gender rating contactName relationship",
      })
      .select("teamName logo ageGroup teamType teamFee dayOfWeek startTime endTime venue location coach assistantCoach captain viceCaptain term players");

    const playerTeamIds = rawAssignedTeams.map((t) => t._id);

    const playerTeamFixtures = await Fixture.find({
      $or: [{ homeTeam: { $in: playerTeamIds } }, { awayTeam: { $in: playerTeamIds } }],
    })
      .populate("league", "name season logo description startDate endDate status type")
      .populate("homeTeam", "teamName logo venue")
      .populate("awayTeam", "teamName logo venue")
      .sort({ kickoffTime: 1 })
      .lean();

    const now = new Date();

    const assignedTeams = rawAssignedTeams.map((team) => {
      const tIdStr = team._id.toString();

      const teamMembers = (team.players || []).map((item) => {
        const p = item.player && typeof item.player === "object" ? item.player : null;
        const pId = p ? p._id : item.player;
        const isCaptain = (team.captain?._id || team.captain)?.toString() === pId?.toString();
        const isViceCaptain = (team.viceCaptain?._id || team.viceCaptain)?.toString() === pId?.toString();
        const isCurrentPlayer = pId?.toString() === playerId.toString();

        return {
          _id: pId,
          playerId: pId,
          fullName: p ? p.fullName : "Unknown Player",
          firstName: p?.firstName || "",
          lastName: p?.lastName || "",
          profileImage: p?.profileImage || "",
          jerseyNumber: p?.jerseyNumber ?? null,
          gender: p?.gender || "",
          dob: p?.dob || null,
          rating: p?.rating || 1,
          paymentStatus: item.paymentStatus || "UNPAID",
          isCaptain,
          isViceCaptain,
          isCurrentPlayer,
        };
      });

      const fixtures = playerTeamFixtures
        .filter(
          (f) =>
            (f.homeTeam?._id || f.homeTeam)?.toString() === tIdStr ||
            (f.awayTeam?._id || f.awayTeam)?.toString() === tIdStr
        )
        .map((f) => {
          const isHome = (f.homeTeam?._id || f.homeTeam)?.toString() === tIdStr;
          const opponent = isHome ? f.awayTeam : f.homeTeam;
          return {
            _id: f._id,
            kickoffTime: f.kickoffTime,
            venue: f.venue,
            referee: f.referee || "",
            status: f.status,
            score: f.score,
            league: f.league,
            homeTeam: f.homeTeam,
            awayTeam: f.awayTeam,
            isHome,
            opponent: opponent
              ? {
                _id: opponent._id,
                teamName: opponent.teamName,
                logo: opponent.logo || "",
              }
              : null,
          };
        });

      const upcomingFixtures = fixtures.filter((f) => new Date(f.kickoffTime) >= now);
      const pastFixtures = fixtures.filter((f) => new Date(f.kickoffTime) < now);
      const nextFixture = upcomingFixtures.length > 0 ? upcomingFixtures[0] : null;

      const fixtureWithLeague = fixtures.find((f) => f.league);
      const league = fixtureWithLeague ? fixtureWithLeague.league : null;

      const pEntry = (team.players || []).find(
        (p) => (p.player?._id || p.player || "").toString() === playerId.toString()
      );

      return {
        _id: team._id,
        teamName: team.teamName,
        logo: team.logo,
        ageGroup: team.ageGroup,
        teamType: team.teamType,
        teamFee: team.teamFee,
        paymentStatus: pEntry ? pEntry.paymentStatus : "UNPAID",
        term: team.term,
        coach: team.coach,
        assistantCoach: team.assistantCoach,
        captain: team.captain,
        viceCaptain: team.viceCaptain,
        venue: team.venue,
        location: team.location,
        dayOfWeek: team.dayOfWeek,
        startTime: team.startTime,
        endTime: team.endTime,
        league,
        fixtures,
        upcomingFixtures,
        pastFixtures,
        nextFixture,
        totalFixtures: fixtures.length,
        players: teamMembers,
        teamMembers,
        totalMembers: teamMembers.length,
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        _id: player._id,

        firstName: player.firstName,
        lastName: player.lastName,
        fullName: player.fullName,

        profileImage: player.profileImage,

        age,
        ageGroup: age === null ? null : `U${age}`,
        ageGroupYear: ageGroupContextYear(),
        dob: player.dob,
        joinedDate: player.joinedDate,

        email: player.email,
        phone: player.phone,

        gender: player.gender,

        club: player.club,
        academy: player.academy,
        school: player.school,

        skillLevel: player.skillLevel,

        category: player.category,
        programs: player.programs,
        term: player.term,

        nationality: player.nationality,

        classPaymentStatuses: player.classPaymentStatuses || [],
        rating: player.rating,

        attendancePercentage: player.attendancePercentage,

        statistics: player.statistics,

        medicalProfile,

        additionalComments: player.additionalComments,
        comments: player.comments,

        parent: player.parentId,

        assignedClasses: player.assignedClasses,
        assignedTeams: assignedTeams || [],
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.getClasses = async (req, res) => {
  try {
    const { category, program, term } = req.query;

    const query = {};

    if (category) query.category = category;
    if (program) query.program = program;
    if (term) query.term = term;

    const classes = await Class.find(query)
      .populate("category", "name")
      .populate("program", "name")
      .populate("term", "name")
      .populate("coach", "fullName email phone")
      .sort({
        dayOfWeek: 1,
        startTime: 1,
      });

    return res.status(200).json({
      success: true,
      count: classes.length,
      data: classes,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.markPlayerAbsent = async (req, res) => {
  try {
    const parentId = req.parent._id;
    const { playerId, classId, teamId, leagueId, sessionDate, reason } = req.body;

    if (!playerId || (!classId && !teamId) || !sessionDate) {
      return res.status(400).json({
        success: false,
        message: "playerId, sessionDate, and either classId or teamId are required",
      });
    }

    if (typeof reason !== "string" || !reason.trim() || reason.length > 2000) {
      return res.status(400).json({
        success: false,
        message: "Reason for absence is required",
      });
    }

    const childDoc = await User.findOne({ _id: playerId, parentId });
    if (!childDoc) {
      return res.status(403).json({
        success: false,
        message: "Unauthorized child profile",
      });
    }

    let targetDate;
    try {
      targetDate = dateOnlyStartUtc(sessionDate, "sessionDate");
    } catch (error) {
      return res.status(400).json({
        success: false,
        message: "Invalid sessionDate format",
      });
    }

    const today = dateOnlyStartUtc(todayDateOnly(), "today");

    if (targetDate.getTime() < today.getTime()) {
      return res.status(400).json({
        success: false,
        message:
          "Cannot mark absent for past sessions. You can only mark absent for today's session or future upcoming sessions.",
      });
    }

    const dayNames = [
      "SUNDAY",
      "MONDAY",
      "TUESDAY",
      "WEDNESDAY",
      "THURSDAY",
      "FRIDAY",
      "SATURDAY",
    ];
    const sessionDay = dayNames[targetDate.getUTCDay()];

    if (classId) {
      const classDoc = await Class.findById(classId).populate("term");
      if (!classDoc) {
        return res.status(404).json({
          success: false,
          message: "Class not found",
        });
      }

      const isAssigned =
        childDoc.assignedClasses &&
        childDoc.assignedClasses.some((c) => c.toString() === classId.toString());
      if (!isAssigned) {
        return res.status(400).json({
          success: false,
          message: "Player is not enrolled in this class",
        });
      }

      if (classDoc.term) {
        const termStart = dateOnlyStartUtc(classDoc.term.startDate, "term.startDate");
        const termEnd = dateOnlyEndUtc(classDoc.term.endDate, "term.endDate");

        if (targetDate < termStart || targetDate > termEnd) {
          return res.status(400).json({
            success: false,
            message: `Session date is outside of Term dates (${classDoc.term.name})`,
          });
        }

        if (classDoc.dayOfWeek) {
          if (sessionDay !== classDoc.dayOfWeek.toUpperCase()) {
            return res.status(400).json({
              success: false,
              message: `Selected date is a ${sessionDay}, but this class runs on ${classDoc.dayOfWeek}`,
            });
          }
        }
      }

      let attendanceDoc = await Attendance.findOne({
        class: classId,
        sessionDate: targetDate,
      });

      if (!attendanceDoc) {
        attendanceDoc = new Attendance({
          class: classId,
          sessionDate: targetDate,
          records: [],
        });
      }

      const recordIndex = attendanceDoc.records.findIndex(
        (r) => r.player.toString() === playerId.toString()
      );

      if (recordIndex >= 0) {
        attendanceDoc.records[recordIndex].status = "ABSENT";
        attendanceDoc.records[recordIndex].remarks = reason.trim();
        attendanceDoc.records[recordIndex].reason = reason.trim();
        attendanceDoc.records[recordIndex].markedByParent = true;
        attendanceDoc.records[recordIndex].parentAbsenceReason = reason.trim();
        attendanceDoc.records[recordIndex].parentReporter = parentId;
        attendanceDoc.records[recordIndex].parentReportedAt = new Date();
      } else {
        attendanceDoc.records.push({
          player: playerId,
          status: "ABSENT",
          remarks: reason.trim(),
          reason: reason.trim(),
          markedByParent: true,
          parentAbsenceReason: reason.trim(),
          parentReporter: parentId,
          parentReportedAt: new Date(),
        });
      }

      await attendanceDoc.save();

      try {
        const formattedDateStr = dateOnly(targetDate, "sessionDate");
        const notifData = {
          parentId: String(req.parent._id),
          playerId: String(playerId),
          classId: String(classId),
          sessionDate: formattedDateStr,
          reason: reason.trim(),
        };

        await sendNotification({
          recipientType: "ADMIN",
          adminId: null,
          title: "Player Absence Notice",
          message: `${req.parent.fullName} marked ${childDoc.fullName} ABSENT for class "${classDoc.name}" on ${formatDateOnly(targetDate)}. Reason: ${reason.trim()}`,
          type: "ATTENDANCE_ALERT",
          data: notifData,
        });

        if (classDoc.coach) {
          await sendNotification({
            recipientType: "COACH",
            coachId: classDoc.coach,
            title: "Player Absence Notice",
            message: `${req.parent.fullName} marked ${childDoc.fullName} ABSENT for class "${classDoc.name}" on ${formatDateOnly(targetDate)}. Reason: ${reason.trim()}`,
            type: "ATTENDANCE_ALERT",
            data: notifData,
          });
        }
      } catch (notifErr) {
        console.error("Absence notice notification error:", notifErr.message);
      }

      return res.status(200).json({
        success: true,
        message: "Player marked as absent for the class session successfully",
        data: {
          playerId,
          classId,
          sessionDate: dateOnly(targetDate, "sessionDate"),
          status: "ABSENT",
          reason: reason.trim(),
        },
      });
    } else {
      const teamDoc = await Team.findById(teamId).populate("term");
      if (!teamDoc) {
        return res.status(404).json({
          success: false,
          message: "Team not found",
        });
      }

      const enrolledLeagueIds = (teamDoc.leagues || [])
        .filter((entry) => entry.status !== "WITHDRAWN")
        .map((entry) => entry.league);
      let attendanceLeague = null;
      if (leagueId) {
        if (!mongoose.Types.ObjectId.isValid(leagueId) || !enrolledLeagueIds.some((id) => String(id) === String(leagueId))) {
          return res.status(400).json({ success: false, message: "Select a tournament this team belongs to" });
        }
        attendanceLeague = await League.findOne({ _id: leagueId, archivedAt: null }).select("term startDate endDate");
        if (!attendanceLeague) return res.status(404).json({ success: false, message: "Tournament not found" });
      } else if (teamDoc.term && (targetDate < dateOnlyStartUtc(teamDoc.term.startDate, "term.startDate") || targetDate > dateOnlyEndUtc(teamDoc.term.endDate, "term.endDate"))) {
        const independentLeagues = await League.find({
          _id: { $in: enrolledLeagueIds }, archivedAt: null, term: null,
          startDate: { $lte: targetDate }, endDate: { $gte: targetDate },
        }).select("term startDate endDate");
        if (independentLeagues.length > 1) return res.status(400).json({ success: false, message: "Choose a tournament for this team session" });
        attendanceLeague = independentLeagues[0] || null;
      }

      const selectedEnrollment = attendanceLeague
        ? (teamDoc.leagues || []).find((entry) => String(entry.league) === String(attendanceLeague._id))
        : null;
      const roster = selectedEnrollment?.players?.length ? selectedEnrollment.players : teamDoc.players || [];
      const isAssigned = roster.some((entry) => entry.status !== "INACTIVE" && String(entry.player?._id || entry.player || entry) === String(playerId));
      if (!isAssigned) return res.status(400).json({ success: false, message: "Player is not enrolled in this team or tournament" });

      const dateRange = attendanceLeague || teamDoc.term || (teamDoc.startDate && teamDoc.endDate ? teamDoc : null);
      if (dateRange?.startDate && dateRange?.endDate &&
        (targetDate < dateOnlyStartUtc(dateRange.startDate, "startDate") || targetDate > dateOnlyEndUtc(dateRange.endDate, "endDate"))) {
        return res.status(400).json({ success: false, message: `Session date is outside ${attendanceLeague ? "the selected tournament" : teamDoc.term ? `Term dates (${teamDoc.term.name})` : "the team schedule"}` });
      }
      if (attendanceLeague?.term && teamDoc.term &&
        (targetDate < dateOnlyStartUtc(teamDoc.term.startDate, "term.startDate") || targetDate > dateOnlyEndUtc(teamDoc.term.endDate, "term.endDate"))) {
        return res.status(400).json({ success: false, message: `Session date is outside of Term dates (${teamDoc.term.name})` });
      }
      if (teamDoc.dayOfWeek && !attendanceLeague) {
        if (sessionDay !== teamDoc.dayOfWeek.toUpperCase()) {
          return res.status(400).json({
            success: false,
            message: `Selected date is a ${sessionDay}, but this team runs on ${teamDoc.dayOfWeek}`,
          });
        }
      }

      let attendanceDoc = await Attendance.findOne({
        team: teamId,
        league: attendanceLeague?._id || null,
        sessionDate: targetDate,
      });

      if (!attendanceDoc) {
        attendanceDoc = new Attendance({
          team: teamId,
          ...(attendanceLeague ? { league: attendanceLeague._id } : {}),
          sessionDate: targetDate,
          records: [],
        });
      }

      const recordIndex = attendanceDoc.records.findIndex(
        (r) => r.player.toString() === playerId.toString()
      );

      if (recordIndex >= 0) {
        attendanceDoc.records[recordIndex].status = "ABSENT";
        attendanceDoc.records[recordIndex].remarks = reason.trim();
        attendanceDoc.records[recordIndex].reason = reason.trim();
        attendanceDoc.records[recordIndex].markedByParent = true;
        attendanceDoc.records[recordIndex].parentAbsenceReason = reason.trim();
        attendanceDoc.records[recordIndex].parentReporter = parentId;
        attendanceDoc.records[recordIndex].parentReportedAt = new Date();
      } else {
        attendanceDoc.records.push({
          player: playerId,
          status: "ABSENT",
          remarks: reason.trim(),
          reason: reason.trim(),
          markedByParent: true,
          parentAbsenceReason: reason.trim(),
          parentReporter: parentId,
          parentReportedAt: new Date(),
        });
      }

      await attendanceDoc.save();

      try {
        const formattedDateStr = dateOnly(targetDate, "sessionDate");
        const notifData = {
          parentId: String(req.parent._id),
          playerId: String(playerId),
          teamId: String(teamId),
          leagueId: attendanceLeague ? String(attendanceLeague._id) : null,
          sessionDate: formattedDateStr,
          reason: reason.trim(),
        };

        await sendNotification({
          recipientType: "ADMIN",
          adminId: null,
          title: "Player Absence Notice",
          message: `${req.parent.fullName} marked ${childDoc.fullName} ABSENT for team "${teamDoc.teamName}" on ${formatDateOnly(targetDate)}. Reason: ${reason.trim()}`,
          type: "ATTENDANCE_ALERT",
          data: notifData,
        });

        if (teamDoc.coach) {
          await sendNotification({
            recipientType: "COACH",
            coachId: teamDoc.coach,
            title: "Player Absence Notice",
            message: `${req.parent.fullName} marked ${childDoc.fullName} ABSENT for team "${teamDoc.teamName}" on ${formatDateOnly(targetDate)}. Reason: ${reason.trim()}`,
            type: "ATTENDANCE_ALERT",
            data: notifData,
          });
        }
      } catch (notifErr) {
        console.error("Absence notice notification error:", notifErr.message);
      }

      return res.status(200).json({
        success: true,
        message: "Player marked as absent for the team session successfully",
        data: {
          playerId,
          teamId,
          leagueId: attendanceLeague?._id || null,
          sessionDate: dateOnly(targetDate, "sessionDate"),
          status: "ABSENT",
          reason: reason.trim(),
        },
      });
    }
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

exports.getPlayerPrograms = async (req, res) => {
  try {
    const parentId = req.parent ? req.parent._id : req.user ? req.user._id : null;
    const { playerId } = req.params;

    if (!parentId) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized access",
      });
    }

    let players = [];

    if (playerId) {
      const player = await User.findById(playerId);
      if (!player) {
        return res.status(404).json({
          success: false,
          message: "Player not found",
        });
      }

      if (player.parentId.toString() !== parentId.toString()) {
        return res.status(403).json({
          success: false,
          message: "You are not authorized to view programs for this player",
        });
      }
      players = [player];
    } else {
      players = await User.find({ parentId });
    }

    const playerIds = players.map((p) => p._id);

    const fullPlayers = await User.find({ _id: { $in: playerIds } })
      .populate({
        path: "programs",
        populate: { path: "category", select: "name description" },
      })
      .populate("category", "name")
      .populate("categories", "name")
      .populate({
        path: "assignedClasses",
        populate: [
          { path: "program", select: "name description fees ageGroup" },
          { path: "category", select: "name" },
          { path: "term", select: "name startDate endDate" },
          { path: "coach", select: "fullName email phone" },
        ],
      });
    const registrationRequests = await RegistrationRequest.find({
      player: { $in: playerIds },
    })
      .populate("category", "name")
      .populate("programs", "name description fees ageGroup")
      .populate("preferredTerm", "name startDate endDate")
      .populate("preferredClasses", "name dayOfWeek startTime endTime venue location")
      .sort({ createdAt: -1 });

    const eventRegistrations = await EventRegistration.find({
      user: { $in: playerIds },
      status: "REGISTERED",
    })
      .populate("event")
      .sort({ createdAt: -1 });

    const results = fullPlayers.map((player) => {
      const pIdStr = player._id.toString();

      const pRequests = registrationRequests.filter(
        (r) => r.player.toString() === pIdStr
      );

      const pEvents = eventRegistrations.filter(
        (e) => e.user.toString() === pIdStr
      );

      return {
        player: {
          _id: player._id,
          firstName: player.firstName,
          lastName: player.lastName,
          fullName: player.fullName,
          profileImage: player.profileImage,
          category: player.category,
          categories: player.categories,
          hasPendingRequest: player.hasPendingRequest,
        },
        enrolledPrograms: player.programs || [],
        assignedClasses: player.assignedClasses || [],
        registrationRequests: pRequests,
        eventRegistrations: pEvents,
      };
    });

    return res.status(200).json({
      success: true,
      count: results.length,
      data: playerId ? results[0] : results,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};
