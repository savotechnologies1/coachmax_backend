const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const fs = require("node:fs/promises");
const path = require("node:path");
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "isolated-integration-test-key-not-a-deployed-credential-123456789";
delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
process.env.FIREBASE_SERVICE_ACCOUNT_PATH = path.join(os.tmpdir(), "coachmax-test-no-firebase.json");
const temporaryRoot = path.resolve(__dirname, "../.test-tmp");
const tempRoot = path.join(temporaryRoot, `security-upload-${process.pid}`);
let testDirectory;
process.env.UPLOAD_ROOT = tempRoot;
const mongoose = require("mongoose");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const sharp = require("sharp");
const { app } = require("../server");
const Admin = require("../models/Admin");
const Parent = require("../models/Parent");
const User = require("../models/User");
const Class = require("../models/Class");
const Event = require("../models/Event");
const CampSession = require("../models/CampSession");
const EventRegistration = require("../models/EventRegistration");
const Term = require("../models/Term");
const Program = require("../models/Program");
const Category = require("../models/Category");
const Attendance = require("../models/Attendance");
const History = require("../models/AttendanceHistory");
const MedicalProfile = require("../models/MedicalProfile");
const MedicalRevision = require("../models/MedicalRevision");
const Document = require("../models/Document");
const Invoice = require("../models/Invoice");
const { normalizeRecord } = require("../services/attendanceService");
const { addDateOnlyDays, dateOnlyToUtc, todayDateOnly } = require("../utils/dateTime");
const { validateContent } = require("../utils/upload");
const { generateClassInvoice, generateInvoiceNumber } = require("../services/invoiceService");
const Notification = require("../models/Notification");
const { queueEmail, processDeliveryJobs } = require("../services/deliveryService");
let replica;
let seq = 0;
test.before(async () => {
  await fs.mkdir(temporaryRoot, { recursive: true });
  testDirectory = await fs.mkdtemp(path.join(temporaryRoot, "security-"));
  const dbPath = path.join(testDirectory, "mongo"); await fs.mkdir(dbPath);
  replica = await MongoMemoryReplSet.create({ instanceOpts: [{ dbPath }], replSet: { count: 1, storageEngine: "wiredTiger" } });
  await mongoose.connect(replica.getUri(), { dbName: "coachmax_security_test", autoIndex: false });
  for (const Model of Object.values(mongoose.models)) { await Model.createCollection(); await Model.createIndexes(); }
}, { timeout: 180000 });
test.beforeEach(async () => { for (const Model of Object.values(mongoose.models)) await Model.deleteMany({}); });
test.after(async () => {
  await mongoose.disconnect();
  if (replica) await replica.stop();
  const resolved = path.resolve(tempRoot);
  if (resolved.startsWith(temporaryRoot + path.sep) && path.basename(resolved) === `security-upload-${process.pid}`) await fs.rm(resolved, { force: true, recursive: true });
  if (testDirectory && path.resolve(testDirectory).startsWith(temporaryRoot + path.sep) && path.basename(testDirectory).startsWith("security-")) await fs.rm(testDirectory, { recursive: true, force: true });
});
async function identity(Model, attrs) {
  seq++;
  const doc = await Model.create({ fullName: "Test household", name: "Test coach", email: `account-${seq}@example.invalid`, phone: `0400${String(seq).padStart(6, "0")}`, mobile: `0500${String(seq).padStart(6, "0")}`, emergencyContact: "Emergency", relationship: "Guardian", password: await bcrypt.hash("TestPassword12!", 4), status: "APPROVED", ...attrs });
  const token = jwt.sign({ id: String(doc._id) }, process.env.JWT_SECRET, { expiresIn: "1h" });
  doc.tokens = [token]; await doc.save(); return { doc, token };
}
async function fixture() {
  const admin = await identity(Admin, { role: "SUPER_ADMIN" });
  const coach = await identity(Admin, { role: "COACH" });
  const otherCoach = await identity(Admin, { role: "COACH" });
  const parent = await identity(Parent);
  const category = await Category.create({ name: "Academy" });
  const program = await Program.create({ name: "Development", category: category._id, ageGroup: "U11" });
  const term = await Term.create({ name: "Term 4", year: 2026, startDate: new Date("2026-01-01T00:00:00Z"), endDate: new Date("2026-12-31T00:00:00Z") });
  const players = await User.create([0, 1].map((n) => ({ firstName: "Test", lastName: String(n), fullName: `Player ${n}`, dob: new Date("2015-10-30T00:00:00Z"), parentId: parent.doc._id, playerStatus: "ACTIVE" })));
  const cls = await Class.create({ name: "U11 Development", term: term._id, category: category._id, program: program._id, coach: coach.doc._id, dayOfWeek: "Monday", capacity: 8, price: 85, players: players.map((p) => p._id) });
  return { admin, coach, otherCoach, parent, category, program, term, players, cls };
}
const auth = (person) => ({ Authorization: `Bearer ${person.token}` });
const patch = (f, extra = {}) => ({ sessionDate: "26/10/2026", playerId: String(f.players[0]._id), status: "PRESENT", ...extra });

test("a parent can report today's class absence and cannot report a past date", async () => {
  const f = await fixture();
  const player = f.players[0];
  const today = todayDateOnly();
  const yesterday = addDateOnlyDays(today, -1);
  const dayOfWeek = new Intl.DateTimeFormat("en-AU", { weekday: "long", timeZone: "UTC" })
    .format(dateOnlyToUtc(today)).toUpperCase();
  await Term.updateOne({ _id: f.term._id }, {
    startDate: dateOnlyToUtc(yesterday),
    endDate: dateOnlyToUtc(addDateOnlyDays(today, 7)),
  });
  await Class.updateOne({ _id: f.cls._id }, { dayOfWeek });
  await User.updateOne({ _id: player._id }, { $addToSet: { assignedClasses: f.cls._id } });

  const submit = (sessionDate) => request(app)
    .post("/api/user/attendance/mark-absent")
    .set(auth(f.parent))
    .send({ playerId: player.id, classId: f.cls.id, sessionDate, reason: "Family commitment" });

  const past = await submit(yesterday).expect(400);
  assert.match(past.body.message, /past sessions/);
  const result = await submit(today).expect(200);
  assert.equal(result.body.data.status, "ABSENT");
  assert.equal(result.body.data.sessionDate, today);
  const attendance = await Attendance.findOne({ class: f.cls._id });
  assert.equal(attendance.records[0].markedByParent, true);
  assert.equal(attendance.records[0].parentAbsenceReason, "Family commitment");
});

test("event attendance is limited to the selected child and calendar month", async () => {
  const f = await fixture();
  const [player, sibling] = f.players;
  const otherParent = await identity(Parent);
  const camp = await Event.create({ title: "Holiday Camp", eventType: "HOLIDAY CAMP" });
  const clinic = await Event.create({ title: "Goalkeeping Workshop", startDate: new Date("2026-12-13T00:00:00Z") });
  const nextCamp = await Event.create({
    title: "Summer Camp", eventType: "HOLIDAY CAMP",
    startDate: new Date("2026-12-28T00:00:00Z"), endDate: new Date("2027-01-06T00:00:00Z"),
  });
  const sessionDate = new Date("2026-12-10T00:00:00Z");
  const session = await CampSession.create({ event: camp._id, sessionDate, sessionLabel: "Full day" });
  await EventRegistration.create({ user: player._id, event: camp._id });
  await EventRegistration.create({ user: player._id, event: clinic._id });
  await EventRegistration.create({
    user: player._id, event: nextCamp._id,
    selectedSessions: [{ sessionDate: new Date("2027-01-05T00:00:00Z") }],
  });
  await Attendance.create([
    {
      event: camp._id, campSession: session._id, sessionDate,
      records: [
        { player: sibling._id, status: "ABSENT" },
        { player: player._id, status: "PRESENT", note: "Staff note" },
      ],
    },
    {
      event: camp._id, sessionDate: new Date("2026-11-29T00:00:00Z"),
      records: [{ player: player._id, status: "ABSENT" }],
    },
    {
      class: f.cls._id, sessionDate,
      records: [{ player: player._id, status: "LATE" }],
    },
  ]);

  const url = `/api/user/events/attendance/${player._id}`;
  await request(app).get(url).query({ month: "2026-12" }).set(auth(otherParent)).expect(403);
  await request(app).get(url).query({ month: "2026-13" }).set(auth(f.parent)).expect(400);
  const december = await request(app).get(url).query({ month: "2026-12" }).set(auth(f.parent)).expect(200);
  assert.deepEqual(december.body.data, [{
    eventId: String(camp._id),
    date: "2026-12-10", title: "Holiday Camp", eventType: "HOLIDAY CAMP", status: "PRESENT",
    sessionLabel: "Full day", sessionType: "FULL_DAY", startTime: "08:00 AM", endTime: "04:00 PM",
  }]);
  assert.deepEqual(december.body.events.map(({ title, firstDate }) => [title, firstDate]), [
    ["Holiday Camp", "2026-12-10"],
    ["Goalkeeping Workshop", "2026-12-13"],
  ]);
  const january = await request(app).get(url).query({ month: "2027-01" }).set(auth(f.parent)).expect(200);
  assert.deepEqual(january.body.data, []);
  assert.deepEqual(january.body.events.map(({ title, firstDate }) => [title, firstDate]), [
    ["Summer Camp", "2027-01-05"],
  ]);
  const november = await request(app).get(url).query({ month: "2026-11" }).set(auth(f.parent)).expect(200);
  assert.equal(november.body.data[0].status, "ABSENT");
  const siblingResult = await request(app).get(`/api/user/events/attendance/${sibling._id}`)
    .query({ month: "2026-12" }).set(auth(f.parent)).expect(200);
  assert.deepEqual(siblingResult.body.data, []);
  assert.deepEqual(siblingResult.body.events, []);
});

test("event attendance details distinguish booked half and full days for one child", async () => {
  const f = await fixture();
  const [player, sibling] = f.players;
  const outsideParent = await identity(Parent);
  const event = await Event.create({
    title: "Holiday Camp Details", eventType: "HOLIDAY CAMP", venueName: "Academy",
  });
  const date = new Date("2026-12-14T00:00:00Z");
  const nextDay = new Date("2026-12-15T00:00:00Z");
  const [full, half, nextHalf] = await CampSession.create([
    { event: event._id, sessionDate: date, sessionType: "FULL_DAY" },
    { event: event._id, sessionDate: date, sessionType: "HALF_DAY" },
    { event: event._id, sessionDate: nextDay, sessionType: "HALF_DAY" },
  ]);
  await EventRegistration.create({
    user: player._id, event: event._id,
    selectedSessions: [full, half, nextHalf].map((session) => ({
      session: session._id, sessionDate: session.sessionDate, sessionType: session.sessionType,
      endTime: session.sessionType === "HALF_DAY" ? "02:00 PM" : "04:00 PM",
    })),
  });
  await Attendance.create([
    {
      event: event._id, campSession: full._id, sessionDate: date,
      records: [{ player: sibling._id, status: "ABSENT" }, { player: player._id, status: "PRESENT" }],
    },
    {
      event: event._id, sessionDate: nextDay,
      records: [{ player: player._id, status: "LATE" }],
    },
  ]);
  const endpoint = (child) => `/api/user/events/attendance/${child._id}/${event._id}`;
  await request(app).get(endpoint(player)).set(auth(outsideParent)).expect(403);
  await request(app).get(endpoint(sibling)).set(auth(f.parent)).expect(404);
  const result = await request(app).get(endpoint(player)).set(auth(f.parent)).expect(200);
  assert.equal(result.body.data.venue, "Academy");
  assert.deepEqual(result.body.data.sessions.map(({ date, sessionType, endTime, status }) =>
    [date, sessionType, endTime, status]), [
    ["2026-12-14", "FULL_DAY", "04:00 PM", "PRESENT"],
    ["2026-12-14", "HALF_DAY", "02:00 PM", "NOT_MARKED"],
    ["2026-12-15", "HALF_DAY", "02:00 PM", "LATE"],
  ]);
});

test("a parent reports absence only for the booked event session that remains unmarked", async () => {
  const f = await fixture();
  const [player, sibling] = f.players;
  const outsideParent = await identity(Parent);
  const event = await Event.create({ title: "Half and Full Camp", eventType: "HOLIDAY CAMP" });
  const today = todayDateOnly();
  const tomorrow = addDateOnlyDays(today, 1);
  const [half, full, unbooked, cancelled] = await CampSession.create([
    { event: event._id, sessionDate: dateOnlyToUtc(today), sessionType: "HALF_DAY" },
    { event: event._id, sessionDate: dateOnlyToUtc(today), sessionType: "FULL_DAY" },
    { event: event._id, sessionDate: dateOnlyToUtc(tomorrow), sessionType: "HALF_DAY" },
    { event: event._id, sessionDate: dateOnlyToUtc(tomorrow), sessionType: "FULL_DAY", isCancelled: true },
  ]);
  await EventRegistration.create({
    user: player._id, event: event._id,
    selectedSessions: [half, full, cancelled].map(({ _id, sessionDate, sessionType }) => ({
      session: _id, sessionDate, sessionType,
    })),
  });
  await Attendance.create([
    { event: event._id, campSession: full._id, sessionDate: dateOnlyToUtc(today),
      records: [{ player: player._id, status: "PRESENT" }] },
    { event: event._id, campSession: half._id, sessionDate: dateOnlyToUtc(today),
      records: [{ player: sibling._id, status: "PRESENT" }] },
  ]);
  const endpoint = `/api/user/events/attendance/${player._id}/${event._id}`;
  const submit = (slot, date, parent = f.parent) =>
    request(app).post(endpoint + "/mark-absent").set(auth(parent))
      .send({ campSessionId: slot.id, sessionDate: date, reason: "Family commitment" });

  await submit(half, today, outsideParent).expect(403);
  await submit(half, addDateOnlyDays(today, -1)).expect(400);
  await submit(full, today).expect(409);
  await submit(unbooked, tomorrow).expect(409);
  await submit(cancelled, tomorrow).expect(409);
  await submit(half, today).expect(200);
  await submit(half, today).expect(200);
  const marks = (await Attendance.findOne({ event: event._id, campSession: half._id })).records;
  assert.deepEqual(marks.map(({ player, status }) => [String(player), status]), [
    [sibling.id, "PRESENT"],
    [player.id, "ABSENT"],
  ]);
  const updated = await request(app).get(endpoint).set(auth(f.parent)).expect(200);
  const record = updated.body.data.sessions.find((entry) => entry.campSessionId === half.id);
  assert.equal(record.markedByParent, true);
  assert.equal(record.reason, "Family commitment");
  assert.equal(record.canReportAbsence, false);
});

test("parent cannot mutate admin attendance, fixtures, or read staff rosters", async () => {
  const f = await fixture();
  await request(app).post(`/api/admin/markSingleAttendance/${f.cls._id}`).set(auth(f.parent)).send(patch(f)).expect(403);
  await request(app).post(`/api/admin/fixtures/${new mongoose.Types.ObjectId()}/complete`).set(auth(f.parent)).send({ homeScore: 2, awayScore: 0 }).expect(403);
  await request(app).get("/api/admin/getAllClassesForAssign").set(auth(f.parent)).expect(403);
  assert.equal(await Attendance.countDocuments(), 0);
});

test("event cards and details return registration only for children of the signed-in parent", async () => {
  const f = await fixture();
  const otherParent = await identity(Parent);
  const otherPlayer = await User.create({
    firstName: "Other", lastName: "Player", fullName: "Other Player",
    dob: new Date("2015-10-30T00:00:00Z"), parentId: otherParent.doc._id,
  });
  const event = await Event.create({ title: "Registered Camp", eventType: "HOLIDAY CAMP" });
  const [registered, cancelled] = f.players;
  await EventRegistration.create([
    { user: registered._id, event: event._id },
    { user: cancelled._id, event: event._id, status: "CANCELLED" },
    { user: otherPlayer._id, event: event._id },
  ]);
  const list = await request(app).get("/api/user/getAllEvents").set(auth(f.parent)).expect(200);
  assert.deepEqual(list.body.data[0].registeredPlayerIds, [String(registered._id)]);
  const details = await request(app).get(`/api/user/getEventDetails/${event._id}`).set(auth(f.parent)).expect(200);
  assert.deepEqual(details.body.data.registeredPlayerIds, [String(registered._id)]);
  const otherList = await request(app).get("/api/user/getAllEvents").set(auth(otherParent)).expect(200);
  assert.deepEqual(otherList.body.data[0].registeredPlayerIds, [String(otherPlayer._id)]);
});
test("assigned coach can update, unrelated coach and nonmember player cannot", async () => {
  const f = await fixture();
  await request(app).post(`/api/coach/attendance/${f.cls._id}/single`).set(auth(f.otherCoach)).send(patch(f)).expect(403);
  await request(app).post(`/api/coach/attendance/${f.cls._id}/single`).set(auth(f.coach)).send(patch(f, { playerId: String(new mongoose.Types.ObjectId()) })).expect(403);
  await request(app).post(`/api/coach/attendance/${f.cls._id}/single`).set(auth(f.coach)).send(patch(f)).expect(200);
  assert.equal(await Attendance.countDocuments(), 1);
});
test("note-only edits and Clear Status preserve note and revision history", async () => {
  const f = await fixture(); const url = `/api/admin/markSingleAttendance/${f.cls._id}`;
  await request(app).post(url).set(auth(f.admin)).send(patch(f, { reason: "Great intensity" })).expect(200);
  await request(app).post(url).set(auth(f.admin)).send(patch(f, { note: "Great session" })).expect(200);
  await request(app).post(url).set(auth(f.admin)).send(patch(f, { status: "NOT_MARKED" })).expect(200);
  const record = (await Attendance.findOne()).records[0];
  assert.equal(record.status, "NOT_MARKED"); assert.equal(record.note, "Great session"); assert.equal(record.reason, "Great session");
  const history = await History.find().sort({ createdAt: 1 }); assert.equal(history.length, 3);
  assert.equal(history[1].previousNote, "Great intensity"); assert.equal(history[1].newNote, "Great session");
});
test("parallel edits on different players preserve both session records", async () => {
  const f = await fixture(); const url = `/api/admin/markSingleAttendance/${f.cls._id}`;
  await request(app).post(url).set(auth(f.admin)).send(patch(f)).expect(200);
  const responses = await Promise.all(f.players.map((player, i) => request(app).post(url).set(auth(f.admin)).send(patch(f, { playerId: String(player._id), note: `Note ${i}` }))));
  assert.deepEqual(responses.map((r) => r.status), [200, 200]);
  assert.deepEqual((await Attendance.findOne()).records.map((r) => r.note).sort(), ["Note 0", "Note 1"]);
});
test("attendance notes on an unmarked player do not invent absence", () => {
  const note = normalizeRecord({ note: "Strong passing" }); assert.equal(note.status, "NOT_MARKED");
  assert.equal(normalizeRecord({ status: "TRIAL" }).attendanceType, "TRIAL");
  assert.throws(() => normalizeRecord({ status: "INVALID" }));
});
test("reset requires an expiring one-use grant and revokes old sessions", async () => {
  const person = await identity(Parent); person.doc.otp = await bcrypt.hash("123456", 4); person.doc.otpExpire = new Date(Date.now() + 60000); await person.doc.save();
  await request(app).post("/api/auth/resetPassword").send({ userId: person.doc._id, role: "PARENT", newPassword: "NewPassword12!" }).expect(400);
  const response = await request(app).post("/api/auth/verifyOtp").send({ userId: person.doc._id, role: "PARENT", otp: "123456" }).expect(200);
  assert.match(response.body.resetToken, /^[a-f0-9]{64}$/);
  const body = { userId: person.doc._id, role: "PARENT", newPassword: "NewPassword12!", resetToken: response.body.resetToken };
  await request(app).post("/api/auth/resetPassword").send(body).expect(200);
  await request(app).post("/api/auth/resetPassword").send(body).expect(400);
  assert.equal((await Parent.findById(person.doc._id)).tokens.length, 0);
});
test("expired reset verification and fifth OTP miss are denied", async () => {
  const person = await identity(Parent); person.doc.otp = await bcrypt.hash("123456", 4); person.doc.otpExpire = new Date(Date.now() - 1); await person.doc.save();
  await request(app).post("/api/auth/verifyOtp").send({ userId: person.doc._id, role: "PARENT", otp: "123456" }).expect(400);
  person.doc.otpExpire = new Date(Date.now() + 60000); person.doc.otpAttempts = 5; await person.doc.save();
  await request(app).post("/api/auth/verifyOtp").send({ userId: person.doc._id, role: "PARENT", otp: "123456" }).expect(400);
});
test("real profile image upload validates content, preserves calendar DOB and protects failed updates", async () => {
  const f = await fixture();
  const image = await sharp({ create: { width: 256, height: 256, channels: 3, background: "blue" } }).png().toBuffer();
  const response = await request(app).put(`/api/admin/updatePlayer/${f.players[0]._id}`).set(auth(f.admin)).field("dob", "30/10/2015").attach("profileImage", image, { filename: "photo.png", contentType: "image/png" }).expect(200);
  assert.equal(response.body.data.dob, "2015-10-30"); assert.match(response.body.data.profileImage, /\.webp$/);
  const previous = response.body.data.profileImage;
  await request(app).put(`/api/admin/updatePlayer/${f.players[0]._id}`).set(auth(f.admin)).attach("profileImage", Buffer.from("this is not a png"), { filename: "photo.png", contentType: "image/png" }).expect(415);
  assert.equal((await User.findById(f.players[0]._id)).profileImage, previous);
  await fs.access(path.join(tempRoot, "profiles", path.basename(previous)));
});
test("private document download requires ownership or a short-lived file-specific link", async () => {
  const f = await fixture(); const outsider = await identity(Parent);
  const filename = "test-proof.pdf"; const relative = `uploads/documents/${filename}`;
  await fs.mkdir(path.join(tempRoot, "documents"), { recursive: true }); await fs.writeFile(path.join(tempRoot, "documents", filename), "%PDF-1.4\n%%EOF");
  await Document.create({ player: f.players[0]._id, documentType: "BIRTH_CERTIFICATE", fileUrl: relative });
  await request(app).get(`/${relative}`).expect(401);
  await request(app).get("/api/auth/media-link").query({ path: relative }).set(auth(outsider)).expect(403);
  const grant = await request(app).get("/api/auth/media-link").query({ path: relative }).set(auth(f.parent)).expect(200);
  await request(app).get(grant.body.url).expect(200);
  await request(app).get(grant.body.url.replace(filename, "other.pdf")).expect(401);
});
test("server rejects SVG, spoofed files and invalid image sizes", async () => {
  await assert.rejects(validateContent(Buffer.from("<svg/>"), "image/svg+xml", "profileImage"), /supported file type/);
  await assert.rejects(validateContent(Buffer.from("%PDF-1.4"), "image/png", "profileImage"), /supported file type/);
  await assert.rejects(validateContent(Buffer.alloc(5 * 1024 * 1024 + 1), "image/png", "profileImage"), /smaller/);
});
test("concurrent billing for different enrollments produces unique invoice numbers", async () => {
  const f = await fixture();
  const numbers = await Promise.all(Array.from({ length: 8 }, () => generateInvoiceNumber())); assert.equal(new Set(numbers).size, 8);
  const bills = await Promise.all(f.players.map((player) => generateClassInvoice({ userId: player._id, classId: f.cls._id })));
  assert.equal(new Set(bills.map((b) => b.invoice.invoiceNumber)).size, 2); assert.equal(await Invoice.countDocuments(), 2);
});

test("staff and parent password changes require current proof and revoke other sessions", async () => {
  for (const Model of [Parent, Admin]) {
    const person = await identity(Model, Model === Admin ? { role: "SUPER_ADMIN" } : {});
    person.doc.tokens.push("other-session"); await person.doc.save();
    await request(app).post("/api/auth/changePassword").set(auth(person)).send({ oldPassword: "wrong", newPassword: "NewPassword12!" }).expect(400);
    await request(app).post("/api/auth/changePassword").set(auth(person)).send({ oldPassword: "TestPassword12!", newPassword: "short" }).expect(400);
    await request(app).post("/api/auth/changePassword").set(auth(person)).send({ oldPassword: "TestPassword12!", newPassword: "NewPassword12!" }).expect(200);
    const saved = await Model.findById(person.doc._id);
    assert.deepEqual([...saved.tokens], [person.token]); assert.equal(await bcrypt.compare("NewPassword12!", saved.password), true);
  }
});

test("class transfer and its additional charge roll back together on billing failure", async () => {
  const f = await fixture(); const player = f.players[0];
  player.assignedClasses = [f.cls._id]; await player.save();
  const target = await Class.create({ name: "U11 Elite", term: f.term._id, category: f.category._id, program: f.program._id, coach: f.coach.doc._id, dayOfWeek: "Monday", price: 120, capacity: 8 });
  // Removing the household emulates an invalid billing dependency, without mocks.
  await Parent.deleteOne({ _id: f.parent.doc._id });
  const payload = { userId: String(player._id), fromClassId: String(f.cls._id), toClassId: String(target._id) };
  await request(app).post("/api/admin/transferClass").set(auth(f.admin)).send(payload).expect(422);
  assert.equal((await Class.findById(f.cls._id)).players.some((id) => String(id) === String(player._id)), true);
  assert.equal((await Class.findById(target._id)).players.length, 0);
  assert.equal(await Invoice.countDocuments(), 0);
  await Parent.create({ ...f.parent.doc.toObject(), _id: f.parent.doc._id });
  await request(app).post("/api/admin/transferClass").set(auth(f.admin)).send(payload).expect(200);
  assert.equal((await Invoice.findOne()).totalAmount, 35);
  assert.equal((await Class.findById(target._id)).players.length, 1);
});

test("durable email delivery retries rejection and keeps intent idempotent", async () => {
  const payload = { to: "test@example.invalid", subject: "Account setup", html: "Use Forgot Password" };
  await queueEmail("test-email", payload); await queueEmail("test-email", payload);
  const outbox = Notification.collection;
  assert.equal(await outbox.countDocuments({ deliveryKind: "EMAIL" }), 1);
  await processDeliveryJobs({ sendEmailFn: async () => false });
  let job = await outbox.findOne({ deliveryKind: "EMAIL" }); assert.equal(job.deliveryStatus, "PENDING"); assert.equal(job.deliveryAttempts, 1);
  assert.equal(job.deliveryLastError, "EMAIL_NOT_ACCEPTED");
  await outbox.updateOne({ _id: job._id }, { $set: { deliveryNextAttempt: new Date(0) } });
  let delivered = 0;
  await processDeliveryJobs({ sendEmailFn: async (to, subject, html) => { assert.equal(to, payload.to); assert.equal(html, payload.html); delivered++; return true; } });
  job = await outbox.findOne({ deliveryKind: "EMAIL" }); assert.equal(job.deliveryStatus, "SENT"); assert.equal(job.deliveryAttempts, 2);
  await processDeliveryJobs({ sendEmailFn: async () => { delivered++; return true; } });
  assert.equal(delivered, 1);
});

test("unrelated coaches cannot inspect another coach roster, player, note audit or assessments", async () => {
  const f = await fixture();
  await request(app).get(`/api/coach/unique-players/${f.coach.doc._id}`).set(auth(f.otherCoach)).expect(403);
  await request(app).get(`/api/coach/player/${f.players[0]._id}`).set(auth(f.otherCoach)).expect(403);
  await request(app).get(`/api/coach/attendance/${f.cls._id}`).set(auth(f.otherCoach)).expect(403);
  await request(app).get("/api/coach/getClasses").set(auth(f.parent)).expect(403);
  await request(app).post("/api/admin/assessments").set(auth(f.otherCoach)).send({ player: String(f.players[0]._id), overallRating: 4 }).expect(403);
  const note = await require("../models/CoachNote").create({ coach: f.coach.doc._id, player: f.players[0]._id, noteType: "POSITIVE_PERFORMANCE", description: "Great session" });
  await request(app).get(`/api/coach/notes/${note._id}/audit`).set(auth(f.otherCoach)).expect(403);
});

test("expired event completion preserves registration history and the inclusive last day", async () => {
  const f = await fixture(); const Event = require("../models/Event"), Registration = require("../models/EventRegistration");
  const previous = await Event.create({ title: "Finished camp", startDate: new Date("2026-10-20"), endDate: new Date("2026-10-25"), status: "UPCOMING" });
  const lastDay = await Event.create({ title: "Last day camp", startDate: new Date("2026-10-20"), endDate: new Date("2026-10-26"), status: "UPCOMING" });
  const registration = await Registration.create({ user: f.players[0]._id, event: previous._id });
  await require("../services/cronService").completeExpiredEvents(new Date("2026-10-26T00:30:00Z"));
  assert.equal((await Event.findById(previous._id)).status, "COMPLETED");
  assert.equal((await Event.findById(lastDay._id)).status, "UPCOMING");
  assert.ok(await Registration.findById(registration._id)); assert.equal(await Event.countDocuments(), 2);
});

test("term date edits preserve recorded sessions and attendance exports show slash dates", async () => {
  const f = await fixture();
  await request(app).post(`/api/admin/markSingleAttendance/${f.cls._id}`).set(auth(f.admin)).send(patch(f)).expect(200);
  await request(app).put(`/api/admin/updateTerm/${f.term._id}`).set(auth(f.admin)).send({ endDate: "25/10/2026" }).expect(409);
  await request(app).put(`/api/admin/updateTerm/${f.term._id}`).set(auth(f.admin)).send({ name: "Term 4 updated" }).expect(200);
  const csv = await request(app).get("/api/admin/exportClassCSV").query({ classId: String(f.cls._id) }).set(auth(f.admin)).expect(200);
  assert.match(csv.text, /30\/10\/2015/); assert.match(csv.text, /26\/10\/2026/); assert.match(csv.text, /"Payment Status"/);
  assert.match(csv.text, /"TRIAL"/);
});
