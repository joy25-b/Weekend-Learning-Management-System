import Database from 'better-sqlite3'
import bcrypt from 'bcryptjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const runtimeMode = process.env.NODE_ENV
if (!['development', 'test', 'production'].includes(runtimeMode)) {
  throw new Error('NODE_ENV must be explicitly set to development, test, or production')
}
const isProduction = runtimeMode === 'production'
const demoAccountEmails = [
  'admin@weekendschool.edu',
  'teacher@weekendschool.edu',
  'learner@weekendschool.edu',
]
if (isProduction && process.env.SEED_DEMO_DATA === '1') {
  throw new Error('Demo data seeding is forbidden in production')
}

const directory = path.dirname(fileURLToPath(import.meta.url))
const db = new Database(process.env.DATABASE_PATH || path.join(directory, 'weekend-school.db'))

db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'teacher', 'learner')),
    grade TEXT,
    google_sub TEXT,
    session_version INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    used_at TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id INTEGER,
    details TEXT NOT NULL DEFAULT '{}',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS subjects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS user_subjects (
    user_id INTEGER NOT NULL,
    subject_id INTEGER NOT NULL,
    PRIMARY KEY (user_id, subject_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS teacher_assignments (
    teacher_id INTEGER NOT NULL,
    subject_id INTEGER NOT NULL,
    grade TEXT NOT NULL CHECK(grade IN ('Grade 8', 'Grade 9', 'Grade 10', 'Grade 11', 'Grade 12')),
    PRIMARY KEY (teacher_id, subject_id, grade),
    FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS attendance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    learner_id INTEGER NOT NULL,
    subject_id INTEGER NOT NULL,
    grade TEXT NOT NULL CHECK(grade IN ('Grade 8', 'Grade 9', 'Grade 10', 'Grade 11', 'Grade 12')),
    session_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('present', 'absent', 'late')),
    marked_by INTEGER NOT NULL,
    FOREIGN KEY (learner_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
    FOREIGN KEY (marked_by) REFERENCES users(id),
    UNIQUE (learner_id, subject_id, session_date)
  );

  CREATE TABLE IF NOT EXISTS resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    subject_id INTEGER NOT NULL,
    grade TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('lesson', 'homework', 'classwork', 'video', 'past_paper')),
    url TEXT,
    file_key TEXT,
    file_name TEXT,
    created_by INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS timetable (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    teacher_id INTEGER NOT NULL,
    subject_id INTEGER NOT NULL,
    grade TEXT NOT NULL,
    day TEXT NOT NULL,
    start_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    room TEXT,
    FOREIGN KEY (teacher_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    audience TEXT NOT NULL DEFAULT 'all',
    created_by INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL,
    recipient_id INTEGER,
    body TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (sender_id) REFERENCES users(id),
    FOREIGN KEY (recipient_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS assessments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    subject_id INTEGER NOT NULL,
    grade TEXT NOT NULL,
    total_marks REAL NOT NULL CHECK(total_marks > 0),
    assessment_date TEXT NOT NULL,
    created_by INTEGER NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS assessment_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    assessment_id INTEGER NOT NULL,
    learner_id INTEGER NOT NULL,
    marks REAL NOT NULL CHECK(marks >= 0),
    feedback TEXT,
    recorded_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (assessment_id) REFERENCES assessments(id) ON DELETE CASCADE,
    FOREIGN KEY (learner_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE (assessment_id, learner_id)
  );
`)

const userColumns = new Set(db.pragma('table_info(users)').map((column) => column.name))
if (!userColumns.has('google_sub')) db.exec('ALTER TABLE users ADD COLUMN google_sub TEXT')
if (!userColumns.has('session_version')) {
  db.exec('ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0')
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_unique ON users(google_sub) WHERE google_sub IS NOT NULL')

const attendanceColumns = new Set(db.pragma('table_info(attendance)').map((column) => column.name))
if (!attendanceColumns.has('grade')) {
  db.exec('ALTER TABLE attendance ADD COLUMN grade TEXT')
  db.exec(`
    UPDATE attendance
    SET grade = (SELECT grade FROM users WHERE users.id = attendance.learner_id)
    WHERE grade IS NULL
  `)
}

const timetableColumns = new Set(db.pragma('table_info(timetable)').map((column) => column.name))
if (!timetableColumns.has('start_date')) {
  db.exec('ALTER TABLE timetable ADD COLUMN start_date TEXT')
  db.exec("UPDATE timetable SET start_date = date('now') WHERE start_date IS NULL")
}

const resourceColumns = new Set(db.pragma('table_info(resources)').map((column) => column.name))
if (!resourceColumns.has('file_key')) db.exec('ALTER TABLE resources ADD COLUMN file_key TEXT')
if (!resourceColumns.has('file_name')) db.exec('ALTER TABLE resources ADD COLUMN file_name TEXT')

const grades = ['Grade 8', 'Grade 9', 'Grade 10', 'Grade 11', 'Grade 12']
const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count
const initialAdminEmail = String(process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase()
const initialAdminPassword = process.env.INITIAL_ADMIN_PASSWORD || ''
if (isProduction) {
  const demoAccounts = db.prepare(`
    SELECT COUNT(*) AS count FROM users WHERE email IN (?, ?, ?)
  `).get(...demoAccountEmails).count
  if (demoAccounts > 0) {
    throw new Error('Remove the local demo accounts before starting in production')
  }
}
if (isProduction && userCount === 0) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(initialAdminEmail)) {
    throw new Error('Set a valid INITIAL_ADMIN_EMAIL before starting with an empty production database')
  }
  if (demoAccountEmails.includes(initialAdminEmail)) {
    throw new Error('INITIAL_ADMIN_EMAIL cannot use a reserved local demo account address')
  }
  if (initialAdminPassword.length < 16) {
    throw new Error('Set an INITIAL_ADMIN_PASSWORD of at least 16 characters before starting with an empty production database')
  }
}

if (db.prepare('SELECT COUNT(*) AS count FROM teacher_assignments').get().count === 0) {
  const legacyTeachers = db.prepare(`
    SELECT us.user_id AS teacher_id, us.subject_id,
      COALESCE(
        (SELECT t.grade FROM timetable t WHERE t.teacher_id = us.user_id ORDER BY t.id LIMIT 1),
        'Grade 10'
      ) AS grade
    FROM user_subjects us
    JOIN users u ON u.id = us.user_id AND u.role = 'teacher'
  `).all()
  const addAssignment = db.prepare(`
    INSERT OR IGNORE INTO teacher_assignments (teacher_id, subject_id, grade)
    VALUES (?, ?, ?)
  `)
  for (const assignment of legacyTeachers) {
    addAssignment.run(assignment.teacher_id, assignment.subject_id, assignment.grade)
  }
}

const subjectCount = db.prepare('SELECT COUNT(*) AS count FROM subjects').get().count
if (subjectCount === 0) {
  const seedSubjects = db.transaction(() => {
    const insertSubject = db.prepare('INSERT INTO subjects (name) VALUES (?)')
    for (const name of ['Mathematics', 'English', 'Physical Sciences', 'Life Sciences', 'Accounting']) {
      insertSubject.run(name)
    }
  })
  seedSubjects()
}

if (process.env.SEED_DEMO_DATA === '1' && userCount === 0 && subjectCount === 0) {
  const seed = db.transaction(() => {
    const insertUser = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, grade)
      VALUES (?, ?, ?, ?, ?)
    `)
    const adminId = insertUser.run(
      'School Administrator',
      'admin@weekendschool.edu',
      bcrypt.hashSync('Admin123!', 12),
      'admin',
      null,
    ).lastInsertRowid
    const teacherId = insertUser.run(
      'Thandi Mokoena',
      'teacher@weekendschool.edu',
      bcrypt.hashSync('Teacher123!', 12),
      'teacher',
      null,
    ).lastInsertRowid
    const learnerId = insertUser.run(
      'Kabelo Dlamini',
      'learner@weekendschool.edu',
      bcrypt.hashSync('Learner123!', 12),
      'learner',
      'Grade 10',
    ).lastInsertRowid

    const link = db.prepare('INSERT INTO user_subjects (user_id, subject_id) VALUES (?, ?)')
    link.run(teacherId, 1)
    link.run(teacherId, 3)
    const assignTeacher = db.prepare(`
      INSERT OR IGNORE INTO teacher_assignments (teacher_id, subject_id, grade)
      VALUES (?, ?, ?)
    `)
    assignTeacher.run(teacherId, 1, 'Grade 10')
    assignTeacher.run(teacherId, 3, 'Grade 10')
    link.run(learnerId, 1)
    link.run(learnerId, 3)

    db.prepare(`
      INSERT INTO announcements (title, body, audience, created_by)
      VALUES (?, ?, ?, ?)
    `).run(
      'Term programme reminder',
      'Please arrive 15 minutes before each Saturday session.',
      'all',
      adminId,
    )
  })
  seed()
}

if (isProduction && userCount === 0) {
  const name = process.env.INITIAL_ADMIN_NAME?.trim() || 'School Administrator'
  db.prepare(`
    INSERT INTO users (name, email, password_hash, role, grade)
    VALUES (?, ?, ?, 'admin', NULL)
  `).run(name, initialAdminEmail, bcrypt.hashSync(initialAdminPassword, 12))
}

export default db
