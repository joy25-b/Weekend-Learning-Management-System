import express from 'express'
import helmet from 'helmet'
import cors from 'cors'
import cookieParser from 'cookie-parser'
import { rateLimit } from 'express-rate-limit'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { OAuth2Client } from 'google-auth-library'
import multer from 'multer'
import { fileTypeFromFile } from 'file-type'
import { parse as parseCsv } from 'csv-parse/sync'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import db from './database.js'
import { isGmailConfigured, sendPasswordResetEmail } from './google-mail.js'

const app = express()
const port = Number(process.env.PORT || 4000)
const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0')
const jwtSecret = process.env.JWT_SECRET
if (!jwtSecret || Buffer.byteLength(jwtSecret) < 32) {
  throw new Error('JWT_SECRET must be set to a random value of at least 32 bytes')
}
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1)
const googleConfig = {
  clientId: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  redirectUri: process.env.GOOGLE_REDIRECT_URI,
}
const googleConfigValues = Object.values(googleConfig)
const hasGoogleConfig = googleConfigValues.every(Boolean)
if (googleConfigValues.some(Boolean) && !hasGoogleConfig) {
  throw new Error('Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI together')
}
const googleOAuth = hasGoogleConfig
  ? new OAuth2Client(googleConfig.clientId, googleConfig.clientSecret, googleConfig.redirectUri)
  : null
const grades = ['Grade 8', 'Grade 9', 'Grade 10', 'Grade 11', 'Grade 12']
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const classSlots = [
  { start: '08:30', end: '10:30' },
  { start: '12:00', end: '14:00' },
  { start: '14:10', end: '16:10' },
  { start: '16:20', end: '18:20' },
]
const frontendOrigins = (process.env.FRONTEND_ORIGINS
  || 'http://localhost:5173,http://localhost:5174,http://127.0.0.1:5173,http://127.0.0.1:5174')
  .split(',')
  .map((origin) => origin.trim())
const frontendUrl = process.env.FRONTEND_URL || frontendOrigins[0]
const googleStateCookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  maxAge: 10 * 60 * 1000,
}
const uploadsDirectory = process.env.UPLOADS_DIRECTORY
  || path.join(path.dirname(fileURLToPath(import.meta.url)), 'uploads')
const frontendBuildDirectory = process.env.FRONTEND_BUILD_DIRECTORY
  || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../frontend/dist')
mkdirSync(uploadsDirectory, { recursive: true })

const contentUpload = multer({
  dest: uploadsDirectory,
  limits: { fileSize: 100 * 1024 * 1024, files: 1 },
}).single('file')
const resultsUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 },
}).single('resultsFile')
const allowedContentTypes = new Map([
  ['application/pdf', '.pdf'],
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['video/mp4', '.mp4'],
])
const uploadedContentType = new Map([
  ['.pdf', 'application/pdf'],
  ['.jpg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.mp4', 'video/mp4'],
])
function removeUpload(filePath) {
  if (!filePath) return
  try {
    unlinkSync(filePath)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

function setSessionCookie(res, user) {
  const token = jwt.sign({
    id: user.id,
    role: user.role,
    sessionVersion: user.session_version || 0,
  }, jwtSecret, { expiresIn: '8h' })
  res.cookie('session', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 8 * 60 * 60 * 1000,
  })
}

function googleErrorRedirect(res, reason) {
  return res.redirect(`${frontendUrl}/?authError=${encodeURIComponent(reason)}`)
}

const runUpload = (middleware) => (req, res, next) => {
  middleware(req, res, (error) => {
    if (!error) return next()
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400
    res.status(status).json({ error: status === 413 ? 'Uploaded file is too large' : 'Unable to process uploaded file' })
  })
}

function normalizeAssignments(assignments) {
  if (!Array.isArray(assignments)) return []
  const unique = new Map()
  for (const assignment of assignments) {
    const subjectId = Number(assignment?.subjectId)
    const grade = assignment?.grade
    if (Number.isInteger(subjectId) && grades.includes(grade)) {
      unique.set(`${subjectId}:${grade}`, { subjectId, grade })
    }
  }
  return [...unique.values()]
}

function recordAudit(actorId, action, entityType, entityId, details = {}) {
  db.prepare(`
    INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, details)
    VALUES (?, ?, ?, ?, ?)
  `).run(actorId, action, entityType, entityId, JSON.stringify(details))
}

app.use(helmet())
app.use(cors({ origin: frontendOrigins, credentials: true }))
app.use(express.json({ limit: '1mb' }))
app.use(cookieParser())
app.use((req, res, next) => {
  const requestId = randomUUID()
  const startedAt = Date.now()
  res.setHeader('X-Request-ID', requestId)
  res.on('finish', () => {
    console.info(JSON.stringify({
      level: 'info',
      event: 'http_request',
      requestId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs: Date.now() - startedAt,
    }))
  })
  next()
})
app.use('/api/auth', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
}))

app.get('/api/health', (req, res) => {
  try {
    db.prepare('SELECT 1').get()
    res.json({ status: 'ok' })
  } catch (error) {
    console.error('Health check failed:', error)
    res.status(503).json({ status: 'unavailable' })
  }
})

app.get('/api/auth/providers', (req, res) => {
  const demoAccountsEnabled = process.env.NODE_ENV === 'development'
    && db.prepare(`
      SELECT COUNT(*) AS count FROM users
      WHERE email IN ('admin@weekendschool.edu', 'teacher@weekendschool.edu', 'learner@weekendschool.edu')
    `).get().count === 3
  res.json({
    googleEnabled: Boolean(googleOAuth),
    passwordRecoveryEnabled: isGmailConfigured(),
    demoAccountsEnabled,
  })
})

function authRequired(req, res, next) {
  const token = req.cookies.session
  if (!token) return res.status(401).json({ error: 'Authentication required' })

  let claims
  try {
    claims = jwt.verify(token, jwtSecret)
  } catch {
    return res.status(401).json({ error: 'Session is invalid or expired' })
  }
  const account = db.prepare('SELECT id, role, session_version FROM users WHERE id = ?').get(claims.id)
  if (!account || Number(claims.sessionVersion || 0) !== account.session_version) {
    return res.status(401).json({ error: 'Session is invalid or expired' })
  }
  req.user = { ...claims, role: account.role }
  next()
}

function roles(...allowedRoles) {
  return (req, res, next) => {
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'You do not have permission for this action' })
    }
    next()
  }
}

function publicUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    grade: row.grade,
  }
}

function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const parsed = new Date(`${date}T12:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

function reportClass(req, res) {
  const grade = req.query.grade
  const subjectId = Number(req.query.subjectId)
  if (!grades.includes(grade) || !Number.isInteger(subjectId) || subjectId < 1) {
    res.status(400).json({ error: 'Choose a valid grade and subject' })
    return null
  }
  if (!db.prepare('SELECT 1 FROM subjects WHERE id = ?').get(subjectId)) {
    res.status(400).json({ error: 'Choose a valid subject' })
    return null
  }
  if (req.user.role === 'teacher' && !db.prepare(`
    SELECT 1 FROM teacher_assignments
    WHERE teacher_id = ? AND subject_id = ? AND grade = ?
  `).get(req.user.id, subjectId, grade)) {
    res.status(403).json({ error: 'You are not assigned to this subject and grade' })
    return null
  }
  return { grade, subjectId }
}

function reportDateRange(req, res) {
  const { fromDate, toDate } = req.query
  if (!validDate(fromDate) || !validDate(toDate) || fromDate > toDate) {
    res.status(400).json({ error: 'Choose a valid date range' })
    return null
  }
  return { fromDate, toDate }
}

function getTimetable(user, date) {
  const day = weekdays[new Date(`${date}T12:00:00.000Z`).getUTCDay()]
  if (user.role === 'learner') {
    return db.prepare(`
      SELECT t.*, s.name AS subject_name, u.name AS teacher_name
      FROM timetable t
      JOIN subjects s ON s.id = t.subject_id
      JOIN users u ON u.id = t.teacher_id
      JOIN user_subjects us ON us.subject_id = t.subject_id
      WHERE us.user_id = ? AND t.grade = ? AND t.day = ? AND t.start_date <= ?
      ORDER BY t.start_time
    `).all(user.id, user.grade, day, date)
  }
  if (user.role === 'teacher') {
    return db.prepare(`
      SELECT t.*, s.name AS subject_name
      FROM timetable t
      JOIN subjects s ON s.id = t.subject_id
      WHERE t.teacher_id = ? AND t.day = ? AND t.start_date <= ?
      ORDER BY t.start_time
    `).all(user.id, day, date)
  }
  return db.prepare(`
    SELECT t.*, s.name AS subject_name, u.name AS teacher_name
    FROM timetable t
    JOIN subjects s ON s.id = t.subject_id
    JOIN users u ON u.id = t.teacher_id
    WHERE t.day = ? AND t.start_date <= ?
    ORDER BY t.start_time
  `).all(day, date)
}

function getUpcomingTimetable(user, startDate, daysAhead = 28) {
  const start = new Date(`${startDate}T12:00:00.000Z`)
  const sessions = []
  for (let offset = 0; offset <= daysAhead; offset += 1) {
    const date = new Date(start)
    date.setUTCDate(start.getUTCDate() + offset)
    if (date.getUTCDay() !== 6) continue
    const sessionDate = date.toISOString().slice(0, 10)
    for (const session of getTimetable(user, sessionDate)) {
      sessions.push({ ...session, session_date: sessionDate })
    }
  }
  return sessions
}

app.post('/api/auth/register', async (req, res) => {
  const { name, email, password, grade, subjects = [] } = req.body
  if (!name || !email || !password || !grade) {
    return res.status(400).json({ error: 'Name, email, password, and grade are required' })
  }
  if (password.length < 10) {
    return res.status(400).json({ error: 'Password must contain at least 10 characters' })
  }
  if (password.length > 128) {
    return res.status(400).json({ error: 'Password must contain no more than 128 characters' })
  }

  const emailAddress = String(email).trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailAddress)) {
    return res.status(400).json({ error: 'Enter a valid email address' })
  }

  try {
    const result = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, grade)
      VALUES (?, ?, ?, 'learner', ?)
    `).run(name.trim(), emailAddress, await bcrypt.hash(password, 12), grade)

    const learnerId = result.lastInsertRowid
    const link = db.prepare('INSERT OR IGNORE INTO user_subjects (user_id, subject_id) VALUES (?, ?)')
    for (const subjectId of subjects) {
      if (Number.isInteger(Number(subjectId))) link.run(learnerId, Number(subjectId))
    }

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(learnerId)
    setSessionCookie(res, user)
    res.status(201).json({ user: publicUser(user) })
  } catch (error) {
    if (String(error).includes('UNIQUE')) {
      return res.status(409).json({ error: 'An account already exists for this email' })
    }
    res.status(500).json({ error: 'Unable to create account' })
  }
})

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required' })

  const user = db.prepare('SELECT * FROM users WHERE email = ?')
    .get(String(email).trim().toLowerCase())
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'Incorrect email or password' })
  }

  setSessionCookie(res, user)
  res.json({ user: publicUser(user) })
})

const passwordResetRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})
const passwordResetConfirmLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
})

app.post('/api/auth/password-reset/request', passwordResetRequestLimiter, async (req, res) => {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address' })
  }
  if (!isGmailConfigured()) {
    return res.status(503).json({ error: 'Password recovery is not available' })
  }

  const user = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email)
  if (!user) {
    return res.status(202).json({ message: 'If an account exists for that email, a reset link will be sent.' })
  }

  const token = randomBytes(32).toString('base64url')
  const tokenHash = createHash('sha256').update(token).digest('hex')
  const expiresAt = Date.now() + 60 * 60 * 1000
  db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ? OR expires_at <= ?').run(user.id, Date.now())
  db.prepare('INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)')
    .run(user.id, tokenHash, expiresAt)

  try {
    await sendPasswordResetEmail({ to: user.email, token })
  } catch (error) {
    db.prepare('DELETE FROM password_reset_tokens WHERE token_hash = ?').run(tokenHash)
    console.error('Password reset email delivery failed:', error.name)
    return res.status(202).json({ message: 'If an account exists for that email, a reset link will be sent.' })
  }

  res.status(202).json({ message: 'If an account exists for that email, a reset link will be sent.' })
})

app.post('/api/auth/password-reset/confirm', passwordResetConfirmLimiter, async (req, res) => {
  const { token, password } = req.body
  if (typeof token !== 'string' || token.length < 40 || token.length > 100) {
    return res.status(400).json({ error: 'This password reset link is invalid or expired' })
  }
  if (typeof password !== 'string' || password.length < 10) {
    return res.status(400).json({ error: 'Password must contain at least 10 characters' })
  }
  if (password.length > 128) {
    return res.status(400).json({ error: 'Password must contain no more than 128 characters' })
  }

  const tokenHash = createHash('sha256').update(token).digest('hex')
  const passwordHash = await bcrypt.hash(password, 12)
  const resetPassword = db.transaction(() => {
    const reset = db.prepare(`
      SELECT id, user_id FROM password_reset_tokens
      WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
    `).get(tokenHash, Date.now())
    if (!reset) return false

    db.prepare(`
      UPDATE users
      SET password_hash = ?, session_version = session_version + 1
      WHERE id = ?
    `).run(passwordHash, reset.user_id)
    db.prepare('UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ?').run(reset.id)
    db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ? AND id != ?').run(reset.user_id, reset.id)
    recordAudit(reset.user_id, 'user.password_reset', 'user', reset.user_id, { provider: 'gmail' })
    return true
  })

  if (!resetPassword()) {
    return res.status(400).json({ error: 'This password reset link is invalid or expired' })
  }
  res.json({ message: 'Password updated. Sign in with your new password.' })
})

app.get('/api/auth/google', (req, res) => {
  if (!googleOAuth) return res.status(503).json({ error: 'Google sign-in is not configured' })

  const grade = req.query.grade
  const rawSubjects = req.query.subjects ?? ''
  if (!grades.includes(grade) || typeof rawSubjects !== 'string') {
    return res.status(400).json({ error: 'Choose a valid grade and subject list' })
  }
  const submittedSubjectIds = rawSubjects ? rawSubjects.split(',').map(Number) : []
  if (submittedSubjectIds.some((id) => !Number.isInteger(id) || id < 1)) {
    return res.status(400).json({ error: 'Choose valid subjects' })
  }
  const subjectIds = [...new Set(submittedSubjectIds)]
  const validSubjects = subjectIds.length
    ? db.prepare(`SELECT id FROM subjects WHERE id IN (${subjectIds.map(() => '?').join(',')})`).all(...subjectIds)
    : []
  if (validSubjects.length !== subjectIds.length) {
    return res.status(400).json({ error: 'One or more selected subjects are invalid' })
  }

  const state = randomUUID()
  const stateToken = jwt.sign({ state, grade, subjectIds }, jwtSecret, { expiresIn: '10m' })
  res.cookie('google_oauth_state', stateToken, googleStateCookieOptions)
  res.redirect(googleOAuth.generateAuthUrl({
    access_type: 'online',
    scope: ['openid', 'email', 'profile'],
    state,
  }))
})

app.get('/api/auth/google/callback', async (req, res) => {
  const stateToken = req.cookies.google_oauth_state
  res.clearCookie('google_oauth_state', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  })
  if (req.query.error) return googleErrorRedirect(res, 'cancelled')
  if (!googleOAuth || typeof req.query.code !== 'string' || typeof req.query.state !== 'string' || !stateToken) {
    return googleErrorRedirect(res, 'google')
  }

  try {
    const stateData = jwt.verify(stateToken, jwtSecret)
    if (stateData.state !== req.query.state || !grades.includes(stateData.grade)
      || !Array.isArray(stateData.subjectIds)) {
      return googleErrorRedirect(res, 'state')
    }

    const { tokens } = await googleOAuth.getToken(req.query.code)
    if (!tokens.id_token) return googleErrorRedirect(res, 'google')
    const ticket = await googleOAuth.verifyIdToken({
      idToken: tokens.id_token,
      audience: googleConfig.clientId,
    })
    const identity = ticket.getPayload()
    if (!identity?.sub || !identity.email || identity.email_verified !== true) {
      return googleErrorRedirect(res, 'email')
    }

    const email = identity.email.trim().toLowerCase()
    let user = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(identity.sub)
    if (!user) {
      user = db.prepare('SELECT * FROM users WHERE email = ?').get(email)
      if (user?.google_sub && user.google_sub !== identity.sub) {
        return googleErrorRedirect(res, 'account')
      }
      if (user) {
        const linkedUserId = user.id
        const linkGoogleAccount = db.transaction(() => {
          db.prepare('UPDATE users SET google_sub = ? WHERE id = ?').run(identity.sub, linkedUserId)
          recordAudit(linkedUserId, 'user.google_linked', 'user', linkedUserId, { provider: 'google' })
          return db.prepare('SELECT * FROM users WHERE id = ?').get(linkedUserId)
        })
        user = linkGoogleAccount()
      } else {
        const validSubjects = stateData.subjectIds.length
          ? db.prepare(`SELECT id FROM subjects WHERE id IN (${stateData.subjectIds.map(() => '?').join(',')})`)
            .all(...stateData.subjectIds)
          : []
        if (validSubjects.length !== stateData.subjectIds.length) {
          return googleErrorRedirect(res, 'enrollment')
        }
        const createGoogleAccount = db.transaction(() => {
          const result = db.prepare(`
            INSERT INTO users (name, email, password_hash, role, grade, google_sub)
            VALUES (?, ?, ?, 'learner', ?, ?)
          `).run(
            String(identity.name || email.split('@')[0]).trim().slice(0, 100),
            email,
            bcrypt.hashSync(randomUUID(), 12),
            stateData.grade,
            identity.sub,
          )
          const userId = result.lastInsertRowid
          const linkSubject = db.prepare('INSERT INTO user_subjects (user_id, subject_id) VALUES (?, ?)')
          for (const subjectId of stateData.subjectIds) linkSubject.run(userId, subjectId)
          recordAudit(userId, 'user.google_registered', 'learner', userId, {
            grade: stateData.grade,
            subjectCount: stateData.subjectIds.length,
          })
          return db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
        })
        user = createGoogleAccount()
      }
    }

    setSessionCookie(res, user)
    return res.redirect(frontendUrl)
  } catch (error) {
    console.error('Google sign-in failed:', error.name)
    return googleErrorRedirect(res, 'google')
  }
})

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie('session')
  res.json({ ok: true })
})

app.get('/api/auth/me', authRequired, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)
  if (!user) return res.status(401).json({ error: 'Account no longer exists' })
  res.json({ user: publicUser(user) })
})

app.get('/api/catalog', (req, res) => {
  const subjects = db.prepare('SELECT id, name FROM subjects ORDER BY name').all()
  res.json({ subjects, grades })
})

app.get('/api/dashboard', authRequired, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)
  const subjectRows = req.user.role === 'learner'
    ? db.prepare(`
        SELECT s.id, s.name FROM subjects s
        JOIN user_subjects us ON us.subject_id = s.id
        WHERE us.user_id = ?
        ORDER BY s.name
      `).all(user.id)
    : req.user.role === 'teacher'
      ? db.prepare(`
          SELECT s.id, s.name FROM subjects s
          JOIN teacher_assignments ta ON ta.subject_id = s.id
          WHERE ta.teacher_id = ?
          GROUP BY s.id
          ORDER BY s.name
        `).all(user.id)
      : db.prepare('SELECT id, name FROM subjects ORDER BY name').all()

  const attendance = req.user.role === 'learner'
    ? db.prepare(`
        SELECT status, COUNT(*) AS count FROM attendance
        WHERE learner_id = ?
        GROUP BY status
      `).all(user.id)
    : []

  const currentDate = new Date().toISOString().slice(0, 10)
  const timetable = getTimetable(user, currentDate)
  const upcomingTimetable = getUpcomingTimetable(user, currentDate)

  const announcements = db.prepare(`
    SELECT a.*, u.name AS author_name
    FROM announcements a
    JOIN users u ON u.id = a.created_by
    WHERE a.audience = 'all' OR a.audience = ?
    ORDER BY a.created_at DESC
    LIMIT 5
  `).all(user.role)

  const resources = req.user.role === 'learner'
    ? db.prepare(`
        SELECT r.*, s.name AS subject_name, u.name AS author_name
        FROM resources r
        JOIN subjects s ON s.id = r.subject_id
        JOIN users u ON u.id = r.created_by
        JOIN user_subjects us ON us.subject_id = r.subject_id AND us.user_id = ?
        WHERE r.grade = ?
        ORDER BY r.created_at DESC
      `).all(user.id, user.grade)
    : req.user.role === 'teacher'
      ? db.prepare(`
          SELECT DISTINCT r.*, s.name AS subject_name, u.name AS author_name
          FROM resources r
          JOIN subjects s ON s.id = r.subject_id
          JOIN users u ON u.id = r.created_by
          LEFT JOIN teacher_assignments ta ON ta.subject_id = r.subject_id AND ta.grade = r.grade
          WHERE r.created_by = ? OR ta.teacher_id = ?
          ORDER BY r.created_at DESC
        `).all(user.id, user.id)
      : db.prepare(`
          SELECT r.*, s.name AS subject_name, u.name AS author_name
          FROM resources r
          JOIN subjects s ON s.id = r.subject_id
          JOIN users u ON u.id = r.created_by
          ORDER BY r.created_at DESC
        `).all()

  const teacherAssignments = req.user.role === 'teacher'
    ? db.prepare(`
        SELECT ta.grade, s.id AS subject_id, s.name AS subject_name
        FROM teacher_assignments ta
        JOIN subjects s ON s.id = ta.subject_id
        WHERE ta.teacher_id = ?
        ORDER BY ta.grade, s.name
      `).all(user.id)
    : []

  const assessmentResults = req.user.role === 'learner'
    ? db.prepare(`
        SELECT a.id, a.title, a.grade, a.total_marks, a.assessment_date, a.created_at,
          r.marks, r.feedback, s.name AS subject_name, u.name AS teacher_name
        FROM assessment_results r
        JOIN assessments a ON a.id = r.assessment_id
        JOIN subjects s ON s.id = a.subject_id
        JOIN users u ON u.id = a.created_by
        WHERE r.learner_id = ?
        ORDER BY a.assessment_date DESC, a.id DESC
      `).all(user.id)
    : []

  res.json({
    user: publicUser(user),
    subjects: subjectRows,
    attendance,
    timetable,
    upcomingTimetable,
    announcements,
    resources,
    teacherAssignments,
    assessmentResults,
  })
})

app.get('/api/timetable', authRequired, (req, res) => {
  const date = req.query.date || new Date().toISOString().slice(0, 10)
  if (!validDate(date)) return res.status(400).json({ error: 'Choose a valid calendar date' })
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)
  const day = weekdays[new Date(`${date}T12:00:00.000Z`).getUTCDay()]
  res.json({ date, day, entries: getTimetable(user, date) })
})

app.get('/api/teacher/learners', authRequired, roles('teacher'), (req, res) => {
  const grade = req.query.grade
  const subjectId = Number(req.query.subjectId)
  if (!grades.includes(grade) || !Number.isInteger(subjectId)) {
    return res.status(400).json({ error: 'Choose a valid grade and subject' })
  }
  if (!db.prepare(`
    SELECT 1 FROM teacher_assignments
    WHERE teacher_id = ? AND subject_id = ? AND grade = ?
  `).get(req.user.id, subjectId, grade)) {
    return res.status(403).json({ error: 'You are not assigned to this subject and grade' })
  }
  const learners = db.prepare(`
    SELECT u.id, u.name, u.email
    FROM users u
    JOIN user_subjects us ON us.user_id = u.id
    WHERE u.role = 'learner' AND u.grade = ? AND us.subject_id = ?
    ORDER BY u.name
  `).all(grade, subjectId)
  res.json({ learners })
})

app.get('/api/teacher/assessments', authRequired, roles('teacher'), (req, res) => {
  const assessments = db.prepare(`
    SELECT a.id, a.title, a.grade, a.subject_id, a.total_marks, a.assessment_date,
      s.name AS subject_name, COUNT(r.id) AS results_count,
      AVG(r.marks) AS average_marks
    FROM assessments a
    JOIN subjects s ON s.id = a.subject_id
    LEFT JOIN assessment_results r ON r.assessment_id = a.id
    WHERE a.created_by = ?
    GROUP BY a.id
    ORDER BY a.assessment_date DESC, a.id DESC
  `).all(req.user.id)
  res.json({ assessments })
})

app.get('/api/reports/learners', authRequired, roles('teacher', 'admin'), (req, res) => {
  const selectedClass = reportClass(req, res)
  if (!selectedClass) return
  const learners = db.prepare(`
    SELECT u.id, u.name, u.email
    FROM users u
    JOIN user_subjects us ON us.user_id = u.id AND us.subject_id = ?
    WHERE u.role = 'learner' AND u.grade = ?
    ORDER BY u.name
  `).all(selectedClass.subjectId, selectedClass.grade)
  res.json({ learners })
})

app.get('/api/reports/attendance', authRequired, roles('teacher', 'admin'), (req, res) => {
  const selectedClass = reportClass(req, res)
  if (!selectedClass) return
  const dateRange = reportDateRange(req, res)
  if (!dateRange) return

  const rows = db.prepare(`
    SELECT a.session_date, COUNT(*) AS learners_marked,
      SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
      SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
      SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late
    FROM attendance a
    WHERE a.subject_id = ? AND a.grade = ? AND a.session_date BETWEEN ? AND ?
    GROUP BY a.session_date
    ORDER BY a.session_date DESC
  `).all(selectedClass.subjectId, selectedClass.grade, dateRange.fromDate, dateRange.toDate)
  const totals = rows.reduce((summary, row) => ({
    sessions: summary.sessions + 1,
    learnersMarked: summary.learnersMarked + row.learners_marked,
    present: summary.present + row.present,
    absent: summary.absent + row.absent,
    late: summary.late + row.late,
  }), { sessions: 0, learnersMarked: 0, present: 0, absent: 0, late: 0 })
  res.json({ ...selectedClass, ...dateRange, rows, totals })
})

app.get('/api/reports/assessments', authRequired, roles('teacher', 'admin'), (req, res) => {
  const selectedClass = reportClass(req, res)
  if (!selectedClass) return
  const dateRange = reportDateRange(req, res)
  if (!dateRange) return

  const rows = db.prepare(`
    SELECT a.id, a.title, a.assessment_date, a.total_marks,
      COUNT(r.id) AS results_count, AVG(r.marks) AS average_marks,
      MAX(r.marks) AS highest_marks, MIN(r.marks) AS lowest_marks,
      s.name AS subject_name
    FROM assessments a
    JOIN subjects s ON s.id = a.subject_id
    LEFT JOIN assessment_results r ON r.assessment_id = a.id
    WHERE a.subject_id = ? AND a.grade = ? AND a.assessment_date BETWEEN ? AND ?
    GROUP BY a.id
    ORDER BY a.assessment_date DESC, a.id DESC
  `).all(selectedClass.subjectId, selectedClass.grade, dateRange.fromDate, dateRange.toDate)
  res.json({ ...selectedClass, ...dateRange, rows })
})

app.get('/api/reports/learner', authRequired, (req, res) => {
  const dateRange = reportDateRange(req, res)
  if (!dateRange) return

  if (req.user.role === 'learner') {
    const learner = db.prepare('SELECT * FROM users WHERE id = ? AND role = ?').get(req.user.id, 'learner')
    if (!learner) return res.status(404).json({ error: 'Learner not found' })
    const attendanceRecords = db.prepare(`
      SELECT a.id, a.session_date, a.status, s.name AS subject_name
      FROM attendance a
      JOIN subjects s ON s.id = a.subject_id
      WHERE a.learner_id = ? AND a.session_date BETWEEN ? AND ?
      ORDER BY a.session_date DESC, a.id DESC
    `).all(learner.id, dateRange.fromDate, dateRange.toDate)
    const assessmentResults = db.prepare(`
      SELECT a.id, a.title, a.assessment_date, a.total_marks, r.marks, r.feedback,
        s.name AS subject_name
      FROM assessment_results r
      JOIN assessments a ON a.id = r.assessment_id
      JOIN subjects s ON s.id = a.subject_id
      WHERE r.learner_id = ? AND a.assessment_date BETWEEN ? AND ?
      ORDER BY a.assessment_date DESC, a.id DESC
    `).all(learner.id, dateRange.fromDate, dateRange.toDate)
    const attendanceTotals = attendanceRecords.reduce((summary, record) => ({
      ...summary,
      total: summary.total + 1,
      [record.status]: summary[record.status] + 1,
    }), { total: 0, present: 0, absent: 0, late: 0 })
    return res.json({
      learner: publicUser(learner),
      ...dateRange,
      attendanceTotals,
      attendanceRecords,
      assessmentResults,
    })
  }

  if (!['teacher', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'You do not have permission to view learner reports' })
  }
  const selectedClass = reportClass(req, res)
  if (!selectedClass) return
  const learnerId = Number(req.query.learnerId)
  if (!Number.isInteger(learnerId) || learnerId < 1) {
    return res.status(400).json({ error: 'Choose a learner' })
  }
  const learner = db.prepare(`
    SELECT u.* FROM users u
    JOIN user_subjects us ON us.user_id = u.id AND us.subject_id = ?
    WHERE u.id = ? AND u.role = 'learner' AND u.grade = ?
  `).get(selectedClass.subjectId, learnerId, selectedClass.grade)
  if (!learner) return res.status(404).json({ error: 'Learner is not enrolled in this class' })

  const attendanceRecords = db.prepare(`
    SELECT a.id, a.session_date, a.status, s.name AS subject_name
    FROM attendance a
    JOIN subjects s ON s.id = a.subject_id
    WHERE a.learner_id = ? AND a.subject_id = ? AND a.session_date BETWEEN ? AND ?
    ORDER BY a.session_date DESC, a.id DESC
  `).all(learner.id, selectedClass.subjectId, dateRange.fromDate, dateRange.toDate)
  const assessmentResults = db.prepare(`
    SELECT a.id, a.title, a.assessment_date, a.total_marks, r.marks, r.feedback,
      s.name AS subject_name
    FROM assessment_results r
    JOIN assessments a ON a.id = r.assessment_id
    JOIN subjects s ON s.id = a.subject_id
    WHERE r.learner_id = ? AND a.subject_id = ? AND a.grade = ?
      AND a.assessment_date BETWEEN ? AND ?
    ORDER BY a.assessment_date DESC, a.id DESC
  `).all(learner.id, selectedClass.subjectId, selectedClass.grade, dateRange.fromDate, dateRange.toDate)
  const attendanceTotals = attendanceRecords.reduce((summary, record) => ({
    ...summary,
    total: summary.total + 1,
    [record.status]: summary[record.status] + 1,
  }), { total: 0, present: 0, absent: 0, late: 0 })
  res.json({
    learner: publicUser(learner),
    ...selectedClass,
    ...dateRange,
    attendanceTotals,
    attendanceRecords,
    assessmentResults,
  })
})

app.post('/api/assessments', authRequired, roles('teacher'), runUpload(resultsUpload), (req, res) => {
  const { title, subjectId: rawSubjectId, grade, totalMarks: rawTotalMarks, assessmentDate } = req.body
  const subjectId = Number(rawSubjectId)
  const totalMarks = Number(rawTotalMarks)
  if (!title?.trim() || !Number.isInteger(subjectId) || !grades.includes(grade)
    || !Number.isFinite(totalMarks) || totalMarks <= 0
    || !/^\d{4}-\d{2}-\d{2}$/.test(assessmentDate || '')) {
    return res.status(400).json({ error: 'Provide a title, assigned class, positive total marks, and valid test date' })
  }
  const parsedDate = new Date(`${assessmentDate}T00:00:00.000Z`)
  if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== assessmentDate) {
    return res.status(400).json({ error: 'Enter a real test date' })
  }
  if (!db.prepare(`
    SELECT 1 FROM teacher_assignments
    WHERE teacher_id = ? AND subject_id = ? AND grade = ?
  `).get(req.user.id, subjectId, grade)) {
    return res.status(403).json({ error: 'You are not assigned to this subject and grade' })
  }

  const learners = db.prepare(`
    SELECT u.id, u.email
    FROM users u
    JOIN user_subjects us ON us.user_id = u.id
    WHERE u.role = 'learner' AND u.grade = ? AND us.subject_id = ?
  `).all(grade, subjectId)
  const learnersByEmail = new Map(learners.map((learner) => [learner.email.toLowerCase(), learner]))
  let submittedResults = []
  try {
    if (req.file) {
      if (path.extname(req.file.originalname).toLowerCase() !== '.csv') {
        return res.status(415).json({ error: 'Results imports must be CSV files' })
      }
      submittedResults = parseCsv(req.file.buffer, {
        columns: (columns) => columns.map((column) => column.trim().toLowerCase()),
        skip_empty_lines: true,
        trim: true,
      })
      if (!submittedResults.length || !Object.hasOwn(submittedResults[0], 'email')
        || !Object.hasOwn(submittedResults[0], 'marks')) {
        return res.status(400).json({ error: 'CSV needs email and marks columns; feedback is optional' })
      }
      submittedResults = submittedResults.map((row) => {
        const learner = learnersByEmail.get(String(row.email || '').trim().toLowerCase())
        if (!learner) throw new Error(`No enrolled learner found for ${row.email || 'blank email'}`)
        return { learnerId: learner.id, marks: row.marks, feedback: row.feedback || '' }
      })
    } else {
      submittedResults = Array.isArray(req.body.results) ? req.body.results : []
    }

    if (!submittedResults.length) {
      return res.status(400).json({ error: 'Add at least one learner result or upload a results CSV' })
    }

    const seenLearners = new Set()
    const results = submittedResults.map((result) => {
      const learnerId = Number(result.learnerId)
      const marks = Number(result.marks)
      if (!learners.some((learner) => learner.id === learnerId)) {
        throw new Error('A result refers to a learner outside this grade and subject')
      }
      if (!Number.isFinite(marks) || marks < 0 || marks > totalMarks) {
        throw new Error(`Marks must be between 0 and ${totalMarks}`)
      }
      if (seenLearners.has(learnerId)) throw new Error('Each learner can appear only once per test')
      seenLearners.add(learnerId)
      return { learnerId, marks, feedback: String(result.feedback || '').trim().slice(0, 1000) }
    })

    const saveAssessment = db.transaction(() => {
      const assessment = db.prepare(`
        INSERT INTO assessments (title, subject_id, grade, total_marks, assessment_date, created_by)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(title.trim(), subjectId, grade, totalMarks, assessmentDate, req.user.id)
      const saveResult = db.prepare(`
        INSERT INTO assessment_results (assessment_id, learner_id, marks, feedback)
        VALUES (?, ?, ?, ?)
      `)
      for (const result of results) {
        saveResult.run(assessment.lastInsertRowid, result.learnerId, result.marks, result.feedback || null)
      }
      return assessment.lastInsertRowid
    })
    const id = saveAssessment()
    res.status(201).json({ id, resultsCount: results.length })
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to import results' })
  }
})

app.post('/api/resources', authRequired, roles('teacher', 'admin'), runUpload(contentUpload), async (req, res) => {
  const { title, description, subjectId, grade, type, url } = req.body
  if (!title || !subjectId || !grade || !type) {
    removeUpload(req.file?.path)
    return res.status(400).json({ error: 'Title, subject, grade, and resource type are required' })
  }
  if (!['lesson', 'homework', 'classwork', 'video', 'past_paper'].includes(type)) {
    removeUpload(req.file?.path)
    return res.status(400).json({ error: 'Invalid resource type' })
  }
  if (!grades.includes(grade)) {
    removeUpload(req.file?.path)
    return res.status(400).json({ error: 'Choose a valid grade' })
  }
  let safeUrl = null
  if (url?.trim()) {
    try {
      const parsedUrl = new URL(url.trim())
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error('Unsupported protocol')
      safeUrl = parsedUrl.toString()
    } catch {
      removeUpload(req.file?.path)
      return res.status(400).json({ error: 'Enter a valid http or https resource link' })
    }
  }
  if (!req.file && !safeUrl) {
    return res.status(400).json({ error: 'Add a file or a link before publishing' })
  }
  if (req.user.role === 'teacher' && !db.prepare(`
    SELECT 1 FROM teacher_assignments
    WHERE teacher_id = ? AND subject_id = ? AND grade = ?
  `).get(req.user.id, Number(subjectId), grade)) {
    removeUpload(req.file?.path)
    return res.status(403).json({ error: 'You are not assigned to teach this subject and grade' })
  }
  let fileKey = null
  let fileName = null
  if (req.file) {
    let detectedType
    try {
      detectedType = await fileTypeFromFile(req.file.path)
    } catch {
      removeUpload(req.file.path)
      return res.status(415).json({ error: 'Unable to identify the uploaded file type' })
    }
    const extension = detectedType && allowedContentTypes.get(detectedType.mime)
    if (!extension) {
      removeUpload(req.file.path)
      return res.status(415).json({ error: 'Supported uploads are PDF, JPG, PNG, WebP, or MP4 files' })
    }
    fileKey = `${randomUUID()}${extension}`
    fileName = path.basename(req.file.originalname).slice(0, 180)
    renameSync(req.file.path, path.join(uploadsDirectory, fileKey))
  }
  try {
    const result = db.prepare(`
      INSERT INTO resources (title, description, subject_id, grade, type, url, file_key, file_name, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(title.trim(), description?.trim() || null, Number(subjectId), grade, type, safeUrl, fileKey, fileName, req.user.id)
    res.status(201).json({ id: result.lastInsertRowid })
  } catch {
    if (fileKey) removeUpload(path.join(uploadsDirectory, fileKey))
    res.status(500).json({ error: 'Unable to save learning resource' })
  }
})

app.get('/api/files/:fileKey', authRequired, (req, res) => {
  const fileKey = req.params.fileKey
  if (!/^[0-9a-f-]{36}\.(pdf|jpg|png|webp|mp4)$/.test(fileKey)) {
    return res.status(404).json({ error: 'File not found' })
  }
  const resource = db.prepare('SELECT * FROM resources WHERE file_key = ?').get(fileKey)
  if (!resource) return res.status(404).json({ error: 'File not found' })

  if (req.user.role === 'learner') {
    const learner = db.prepare('SELECT grade FROM users WHERE id = ?').get(req.user.id)
    const enrolled = db.prepare(`
      SELECT 1 FROM user_subjects
      WHERE user_id = ? AND subject_id = ?
    `).get(req.user.id, resource.subject_id)
    if (learner?.grade !== resource.grade || !enrolled) {
      return res.status(403).json({ error: 'This resource is not available to your class' })
    }
  } else if (req.user.role === 'teacher') {
    const isAuthor = resource.created_by === req.user.id
    const isAssigned = db.prepare(`
      SELECT 1 FROM teacher_assignments
      WHERE teacher_id = ? AND subject_id = ? AND grade = ?
    `).get(req.user.id, resource.subject_id, resource.grade)
    if (!isAuthor && !isAssigned) {
      return res.status(403).json({ error: 'This resource is outside your teaching assignments' })
    }
  } else if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'You do not have permission to access this file' })
  }

  const filePath = path.join(uploadsDirectory, fileKey)
  if (!existsSync(filePath)) return res.status(404).json({ error: 'The stored resource file is missing' })
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Type', uploadedContentType.get(path.extname(fileKey)))
  res.setHeader('Content-Length', statSync(filePath).size)
  if (req.query.view === '1') {
    res.setHeader('Content-Disposition', 'inline')
  } else {
    res.attachment(resource.file_name || 'learning-resource')
  }
  const stream = createReadStream(filePath)
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).json({ error: 'Unable to read the resource file' })
    else res.destroy()
  })
  stream.pipe(res)
})

app.get('/api/attendance', authRequired, (req, res) => {
  if (req.user.role === 'learner') {
    const records = db.prepare(`
      SELECT a.id, a.session_date, a.status, s.name AS subject_name
      FROM attendance a
      JOIN subjects s ON s.id = a.subject_id
      WHERE a.learner_id = ?
      ORDER BY a.session_date DESC, a.id DESC
    `).all(req.user.id)
    return res.json({ records })
  }
  if (!['teacher', 'admin'].includes(req.user.role)) {
    return res.status(403).json({ error: 'You do not have permission to view attendance' })
  }

  const grade = req.query.grade
  const subjectId = Number(req.query.subjectId)
  const sessionDate = req.query.sessionDate
  if (!grades.includes(grade) || !Number.isInteger(subjectId) || subjectId < 1
    || !validDate(sessionDate)) {
    return res.status(400).json({ error: 'Choose a valid grade, subject, and session date' })
  }
  if (!db.prepare('SELECT 1 FROM subjects WHERE id = ?').get(subjectId)) {
    return res.status(400).json({ error: 'Choose a valid subject' })
  }
  if (req.user.role === 'teacher' && !db.prepare(`
    SELECT 1 FROM teacher_assignments
    WHERE teacher_id = ? AND subject_id = ? AND grade = ?
  `).get(req.user.id, subjectId, grade)) {
    return res.status(403).json({ error: 'You are not assigned to this subject and grade' })
  }

  const learners = db.prepare(`
    SELECT u.id, u.name, u.email, a.status
    FROM users u
    JOIN user_subjects us ON us.user_id = u.id AND us.subject_id = ?
    LEFT JOIN attendance a
      ON a.learner_id = u.id AND a.subject_id = us.subject_id AND a.session_date = ?
    WHERE u.role = 'learner' AND u.grade = ?
    ORDER BY u.name
  `).all(subjectId, sessionDate, grade)
  res.json({ learners })
})

app.post('/api/attendance', authRequired, roles('teacher', 'admin'), (req, res) => {
  const { subjectId: rawSubjectId, sessionDate } = req.body
  const subjectId = Number(rawSubjectId)
  if (!Number.isInteger(subjectId) || subjectId < 1 || !validDate(sessionDate)) {
    return res.status(400).json({ error: 'Choose a valid subject and session date' })
  }
  if (!db.prepare('SELECT 1 FROM subjects WHERE id = ?').get(subjectId)) {
    return res.status(400).json({ error: 'Choose a valid subject' })
  }

  if (Array.isArray(req.body.records)) {
    const { grade, records } = req.body
    if (!grades.includes(grade)) {
      return res.status(400).json({ error: 'Choose a valid grade' })
    }
    if (req.user.role === 'teacher' && !db.prepare(`
      SELECT 1 FROM teacher_assignments
      WHERE teacher_id = ? AND subject_id = ? AND grade = ?
    `).get(req.user.id, subjectId, grade)) {
      return res.status(403).json({ error: 'You are not assigned to this subject and grade' })
    }

    const learners = db.prepare(`
      SELECT u.id
      FROM users u
      JOIN user_subjects us ON us.user_id = u.id AND us.subject_id = ?
      WHERE u.role = 'learner' AND u.grade = ?
      ORDER BY u.id
    `).all(subjectId, grade)
    const learnerIds = new Set(learners.map((learner) => learner.id))
    const submittedIds = new Set()
    for (const record of records) {
      const learnerId = Number(record?.learnerId)
      if (!Number.isInteger(learnerId) || !learnerIds.has(learnerId) || submittedIds.has(learnerId)) {
        return res.status(400).json({ error: 'Attendance must include each enrolled learner exactly once' })
      }
      if (!['present', 'absent', 'late'].includes(record.status)) {
        return res.status(400).json({ error: 'Choose a valid attendance status for each learner' })
      }
      submittedIds.add(learnerId)
    }
    if (learners.length === 0 || submittedIds.size !== learners.length) {
      return res.status(400).json({ error: 'Attendance must include each enrolled learner exactly once' })
    }

    const saveAttendance = db.prepare(`
      INSERT INTO attendance (learner_id, subject_id, grade, session_date, status, marked_by)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(learner_id, subject_id, session_date)
      DO UPDATE SET grade = excluded.grade, status = excluded.status, marked_by = excluded.marked_by
    `)
    db.transaction(() => {
      for (const record of records) {
        saveAttendance.run(Number(record.learnerId), subjectId, grade, sessionDate, record.status, req.user.id)
      }
    })()
    return res.status(201).json({ ok: true, recordsCount: records.length })
  }

  const learnerId = Number(req.body.learnerId)
  const { status = 'present' } = req.body
  if (!Number.isInteger(learnerId) || learnerId < 1) {
    return res.status(400).json({ error: 'A valid learner is required' })
  }
  if (!['present', 'absent', 'late'].includes(status)) {
    return res.status(400).json({ error: 'Invalid attendance status' })
  }
  const learner = db.prepare('SELECT grade FROM users WHERE id = ? AND role = ?').get(learnerId, 'learner')
  if (!learner) return res.status(404).json({ error: 'Learner not found' })
  if (!db.prepare('SELECT 1 FROM user_subjects WHERE user_id = ? AND subject_id = ?').get(learnerId, subjectId)) {
    return res.status(400).json({ error: 'Learner is not enrolled in this subject' })
  }
  if (req.user.role === 'teacher' && !db.prepare(`
    SELECT 1 FROM teacher_assignments
    WHERE teacher_id = ? AND subject_id = ? AND grade = ?
  `).get(req.user.id, subjectId, learner.grade)) {
    return res.status(403).json({ error: 'You are not assigned to this subject and grade' })
  }
  db.prepare(`
    INSERT INTO attendance (learner_id, subject_id, grade, session_date, status, marked_by)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(learner_id, subject_id, session_date)
    DO UPDATE SET grade = excluded.grade, status = excluded.status, marked_by = excluded.marked_by
  `).run(learnerId, subjectId, learner.grade, sessionDate, status, req.user.id)
  res.status(201).json({ ok: true })
})

app.post('/api/announcements', authRequired, roles('admin'), (req, res) => {
  const { title, body, audience = 'all' } = req.body
  if (!title?.trim() || !body?.trim()) {
    return res.status(400).json({ error: 'Title and message are required' })
  }
  const createAnnouncement = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO announcements (title, body, audience, created_by)
      VALUES (?, ?, ?, ?)
    `).run(title.trim(), body.trim(), audience, req.user.id)
    recordAudit(req.user.id, 'announcement.created', 'announcement', result.lastInsertRowid, { audience })
    return result.lastInsertRowid
  })
  res.status(201).json({ id: createAnnouncement() })
})

app.get('/api/messages', authRequired, (req, res) => {
  const messages = db.prepare(`
    SELECT m.*, s.name AS sender_name
    FROM messages m
    JOIN users s ON s.id = m.sender_id
    WHERE m.recipient_id IS NULL OR m.recipient_id = ? OR m.sender_id = ?
    ORDER BY m.created_at DESC
    LIMIT 50
  `).all(req.user.id, req.user.id)
  res.json({ messages })
})

app.post('/api/messages', authRequired, roles('admin', 'teacher'), (req, res) => {
  const body = String(req.body.body || '').trim()
  if (!body) return res.status(400).json({ error: 'Message cannot be empty' })
  if (body.length > 2000) return res.status(400).json({ error: 'Message is too long' })
  const recipientId = req.body.recipientId ? Number(req.body.recipientId) : null
  if (recipientId && !db.prepare('SELECT id FROM users WHERE id = ?').get(recipientId)) {
    return res.status(404).json({ error: 'Recipient not found' })
  }
  db.prepare('INSERT INTO messages (sender_id, recipient_id, body) VALUES (?, ?, ?)')
    .run(req.user.id, recipientId, body)
  res.status(201).json({ ok: true })
})

app.post('/api/admin/timetable', authRequired, roles('admin'), (req, res) => {
  const { teacherId: rawTeacherId, subjectId: rawSubjectId, grade, sessionDate, startTime, room = '' } = req.body
  const teacherId = Number(rawTeacherId)
  const subjectId = Number(rawSubjectId)
  const slot = classSlots.find((item) => item.start === startTime)
  const endTime = slot?.end
  const day = validDate(sessionDate)
    ? weekdays[new Date(`${sessionDate}T12:00:00.000Z`).getUTCDay()]
    : null

  if (!Number.isInteger(teacherId) || !Number.isInteger(subjectId) || !grades.includes(grade)
    || !validDate(sessionDate) || sessionDate < new Date().toISOString().slice(0, 10)
    || day !== 'Saturday' || !slot || String(room).length > 80) {
    return res.status(400).json({ error: 'Choose a teacher, assigned class, Saturday start date, valid class slot, and room of at most 80 characters' })
  }
  if (!db.prepare('SELECT 1 FROM users WHERE id = ? AND role = ?').get(teacherId, 'teacher')) {
    return res.status(404).json({ error: 'Teacher not found' })
  }
  if (!db.prepare(`
    SELECT 1 FROM teacher_assignments
    WHERE teacher_id = ? AND subject_id = ? AND grade = ?
  `).get(teacherId, subjectId, grade)) {
    return res.status(400).json({ error: 'The teacher is not assigned to this subject and grade' })
  }
  const conflict = db.prepare(`
    SELECT id FROM timetable
    WHERE day = ?
      AND (teacher_id = ? OR grade = ?)
      AND start_time < ?
      AND end_time > ?
    LIMIT 1
  `).get(day, teacherId, grade, endTime, startTime)
  if (conflict) {
    return res.status(409).json({ error: 'This time overlaps another session for the teacher or grade' })
  }

  const createSchedule = db.transaction(() => {
    const result = db.prepare(`
      INSERT INTO timetable (teacher_id, subject_id, grade, day, start_time, end_time, room, start_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(teacherId, subjectId, grade, day, startTime, endTime, String(room).trim() || null, sessionDate)
    recordAudit(req.user.id, 'timetable.created', 'timetable', result.lastInsertRowid, {
      teacherId,
      subjectId,
      grade,
      sessionDate,
      startTime,
    })
    return result.lastInsertRowid
  })
  res.status(201).json({ id: createSchedule() })
})

app.get('/api/admin/users', authRequired, roles('admin'), (req, res) => {
  const users = db.prepare(`
    SELECT id, name, email, role, grade, created_at
    FROM users
    ORDER BY created_at DESC
  `).all().map((user) => ({
    ...user,
    assignments: user.role === 'teacher' ? db.prepare(`
      SELECT ta.grade, s.id AS subject_id, s.name AS subject_name
      FROM teacher_assignments ta
      JOIN subjects s ON s.id = ta.subject_id
      WHERE ta.teacher_id = ?
      ORDER BY ta.grade, s.name
    `).all(user.id) : [],
    subjects: user.role === 'learner' ? db.prepare(`
      SELECT s.id, s.name
      FROM user_subjects us
      JOIN subjects s ON s.id = us.subject_id
      WHERE us.user_id = ?
      ORDER BY s.name
    `).all(user.id) : [],
  }))
  res.json({ users })
})

app.get('/api/admin/audit-logs', authRequired, roles('admin'), (req, res) => {
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit)
  const beforeId = req.query.beforeId === undefined ? null : Number(req.query.beforeId)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100
    || (beforeId !== null && (!Number.isInteger(beforeId) || beforeId < 1))) {
    return res.status(400).json({ error: 'Choose a valid audit-log page' })
  }
  const where = beforeId === null ? '' : 'WHERE a.id < ?'
  const params = beforeId === null ? [limit] : [beforeId, limit]
  const logs = db.prepare(`
    SELECT a.id, a.actor_id, COALESCE(u.name, 'Deleted user') AS actor_name,
      a.action, a.entity_type, a.entity_id, a.details, a.created_at
    FROM audit_logs a
    LEFT JOIN users u ON u.id = a.actor_id
    ${where}
    ORDER BY a.id DESC
    LIMIT ?
  `).all(...params).map((log) => ({ ...log, details: JSON.parse(log.details) }))
  res.json({ logs })
})

app.get('/api/admin/rosters', authRequired, roles('admin'), (req, res) => {
  const grade = req.query.grade
  const subjectId = Number(req.query.subjectId)
  if (!grades.includes(grade) || !Number.isInteger(subjectId) || subjectId < 1) {
    return res.status(400).json({ error: 'Choose a valid grade and subject' })
  }
  const subject = db.prepare('SELECT id, name FROM subjects WHERE id = ?').get(subjectId)
  if (!subject) return res.status(400).json({ error: 'Choose a valid subject' })
  const learners = db.prepare(`
    SELECT u.id, u.name, u.email
    FROM users u
    JOIN user_subjects us ON us.user_id = u.id AND us.subject_id = ?
    WHERE u.role = 'learner' AND u.grade = ?
    ORDER BY u.name
  `).all(subjectId, grade)
  res.json({ grade, subject, learners })
})

app.patch('/api/admin/users/:id/enrollment', authRequired, roles('admin'), (req, res) => {
  const userId = Number(req.params.id)
  const { grade, subjects } = req.body
  if (!Number.isInteger(userId) || userId < 1) {
    return res.status(400).json({ error: 'Choose a valid learner' })
  }
  if (!grades.includes(grade) || !Array.isArray(subjects)) {
    return res.status(400).json({ error: 'Choose a valid grade and subject list' })
  }
  const learner = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'learner'").get(userId)
  if (!learner) return res.status(404).json({ error: 'Learner not found' })

  const subjectIds = [...new Set(subjects.map(Number))]
  if (subjectIds.some((subjectId) => !Number.isInteger(subjectId) || subjectId < 1)) {
    return res.status(400).json({ error: 'Choose valid subjects' })
  }
  const validSubjects = subjectIds.length
    ? db.prepare(`SELECT id FROM subjects WHERE id IN (${subjectIds.map(() => '?').join(',')})`).all(...subjectIds)
    : []
  if (validSubjects.length !== subjectIds.length) {
    return res.status(400).json({ error: 'One or more selected subjects are invalid' })
  }

  const updateEnrollment = db.transaction(() => {
    const previousGrade = db.prepare('SELECT grade FROM users WHERE id = ?').get(userId).grade
    const previousSubjects = db.prepare('SELECT subject_id FROM user_subjects WHERE user_id = ? ORDER BY subject_id')
      .all(userId).map((row) => row.subject_id)
    db.prepare('UPDATE users SET grade = ? WHERE id = ?').run(grade, userId)
    const currentSubjectIds = db.prepare('SELECT subject_id FROM user_subjects WHERE user_id = ?').all(userId)
    const deleteSubject = db.prepare('DELETE FROM user_subjects WHERE user_id = ? AND subject_id = ?')
    for (const { subject_id: subjectId } of currentSubjectIds) {
      if (!subjectIds.includes(subjectId)) deleteSubject.run(userId, subjectId)
    }
    const addSubject = db.prepare('INSERT OR IGNORE INTO user_subjects (user_id, subject_id) VALUES (?, ?)')
    for (const subjectId of subjectIds) addSubject.run(userId, subjectId)
    recordAudit(req.user.id, 'learner.enrollment.updated', 'learner', userId, {
      previousGrade,
      grade,
      previousSubjectIds: previousSubjects,
      subjectIds: [...subjectIds].sort((a, b) => a - b),
    })
  })
  updateEnrollment()
  res.json({ ok: true })
})

app.patch('/api/admin/users/:id/assignments', authRequired, roles('admin'), (req, res) => {
  const userId = Number(req.params.id)
  const { assignments: submittedAssignments } = req.body
  if (!Number.isInteger(userId) || userId < 1) {
    return res.status(400).json({ error: 'Choose a valid teacher' })
  }
  if (!Array.isArray(submittedAssignments) || submittedAssignments.length === 0
    || submittedAssignments.some((assignment) => !Number.isInteger(Number(assignment?.subjectId))
      || Number(assignment.subjectId) < 1 || !grades.includes(assignment.grade))) {
    return res.status(400).json({ error: 'Select at least one valid grade and subject assignment' })
  }
  const teacher = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'teacher'").get(userId)
  if (!teacher) return res.status(404).json({ error: 'Teacher not found' })

  const assignments = normalizeAssignments(submittedAssignments)
  const subjectIds = [...new Set(assignments.map((assignment) => assignment.subjectId))]
  const validSubjects = db.prepare(`SELECT id FROM subjects WHERE id IN (${subjectIds.map(() => '?').join(',')})`).all(...subjectIds)
  if (validSubjects.length !== subjectIds.length) {
    return res.status(400).json({ error: 'One or more selected subjects are invalid' })
  }

  const updateAssignments = db.transaction(() => {
    const previousAssignments = db.prepare(`
      SELECT subject_id AS subjectId, grade
      FROM teacher_assignments WHERE teacher_id = ? ORDER BY grade, subject_id
    `).all(userId)
    db.prepare('DELETE FROM teacher_assignments WHERE teacher_id = ?').run(userId)
    const insertAssignment = db.prepare(`
      INSERT INTO teacher_assignments (teacher_id, subject_id, grade)
      VALUES (?, ?, ?)
    `)
    for (const assignment of assignments) {
      insertAssignment.run(userId, assignment.subjectId, assignment.grade)
    }
    db.prepare('DELETE FROM user_subjects WHERE user_id = ?').run(userId)
    const linkSubject = db.prepare('INSERT OR IGNORE INTO user_subjects (user_id, subject_id) VALUES (?, ?)')
    for (const subjectId of subjectIds) linkSubject.run(userId, subjectId)
    recordAudit(req.user.id, 'teacher.assignments.updated', 'teacher', userId, {
      previousAssignments,
      assignments,
    })
  })
  updateAssignments()
  res.json({ ok: true })
})

app.post('/api/admin/users', authRequired, roles('admin'), async (req, res) => {
  const { name, email, password, role, grade = null, subjects = [], assignments: submittedAssignments = [] } = req.body
  if (!name?.trim() || !email || !password || !['teacher', 'learner'].includes(role)) {
    return res.status(400).json({ error: 'Name, email, password, and a valid role are required' })
  }
  if (password.length < 10) {
    return res.status(400).json({ error: 'Password must contain at least 10 characters' })
  }

  const emailAddress = String(email).trim().toLowerCase()
  try {
    const assignments = normalizeAssignments(submittedAssignments)
    if (role === 'teacher' && assignments.length === 0) {
      return res.status(400).json({ error: 'Select at least one grade and subject assignment' })
    }
    if (role === 'learner' && !grades.includes(grade)) {
      return res.status(400).json({ error: 'Choose a valid grade' })
    }
    const subjectIds = role === 'teacher'
      ? [...new Set(assignments.map((item) => item.subjectId))]
      : [...new Set((Array.isArray(subjects) ? subjects : []).map(Number))]
    const existingSubjects = db.prepare(`
      SELECT id FROM subjects WHERE id IN (${subjectIds.map(() => '?').join(',') || 'NULL'})
    `).all(...subjectIds)
    if (existingSubjects.length !== subjectIds.length) {
      return res.status(400).json({ error: 'One or more selected subjects are invalid' })
    }

    const createAccount = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO users (name, email, password_hash, role, grade)
        VALUES (?, ?, ?, ?, ?)
      `).run(name.trim(), emailAddress, bcrypt.hashSync(password, 12), role, role === 'learner' ? grade : null)
      const userId = result.lastInsertRowid

      if (role === 'teacher') {
        const insertAssignment = db.prepare(`
          INSERT INTO teacher_assignments (teacher_id, subject_id, grade)
          VALUES (?, ?, ?)
        `)
        for (const assignment of assignments) {
          insertAssignment.run(userId, assignment.subjectId, assignment.grade)
        }
      } else {
        const link = db.prepare('INSERT OR IGNORE INTO user_subjects (user_id, subject_id) VALUES (?, ?)')
        for (const subjectId of subjectIds) link.run(userId, subjectId)
      }
      recordAudit(req.user.id, 'user.created', role, userId, {
        grade: role === 'learner' ? grade : null,
        subjectCount: role === 'learner' ? subjectIds.length : undefined,
        assignmentCount: role === 'teacher' ? assignments.length : undefined,
      })
      return userId
    })
    const userId = createAccount()
    res.status(201).json({ id: userId })
  } catch (error) {
    if (String(error).includes('UNIQUE')) {
      return res.status(409).json({ error: 'An account already exists for this email' })
    }
    res.status(500).json({ error: 'Unable to create account' })
  }
})

const frontendIndex = path.join(frontendBuildDirectory, 'index.html')
if (existsSync(frontendIndex)) {
  const serveFrontendAssets = express.static(frontendBuildDirectory)
  app.use((req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) return next()
    serveFrontendAssets(req, res, next)
  })
  app.get('/{*path}', (req, res, next) => {
    if (req.path === '/api' || req.path.startsWith('/api/')) return next()
    res.sendFile(frontendIndex)
  })
}

const server = app.listen(port, host, () => {
  console.log(`Weekend School LMS API listening on http://${host}:${port}`)
})

let shuttingDown = false
function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.info(JSON.stringify({ level: 'info', event: 'server_shutdown', signal }))
  const timeout = setTimeout(() => {
    console.error('Graceful shutdown timed out')
    process.exit(1)
  }, 25_000)
  timeout.unref()
  server.close((error) => {
    clearTimeout(timeout)
    if (error) {
      console.error('HTTP server shutdown failed:', error.message)
      process.exitCode = 1
    }
    try {
      db.close()
    } catch (closeError) {
      console.error('Database shutdown failed:', closeError.message)
      process.exitCode = 1
    }
  })
}

process.once('SIGTERM', () => shutdown('SIGTERM'))
process.once('SIGINT', () => shutdown('SIGINT'))
