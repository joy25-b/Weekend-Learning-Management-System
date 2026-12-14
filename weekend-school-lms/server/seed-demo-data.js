if (process.env.NODE_ENV && process.env.NODE_ENV !== 'development') {
  throw new Error('Demo data can only be seeded when NODE_ENV=development')
}

process.env.NODE_ENV = 'development'
process.env.SEED_DEMO_DATA = '1'

const { default: db } = await import('./database.js')
const expectedAccounts = [
  'admin@weekendschool.edu',
  'teacher@weekendschool.edu',
  'learner@weekendschool.edu',
]

try {
  const seededAccounts = db.prepare(`
    SELECT COUNT(*) AS count FROM users WHERE email IN (?, ?, ?)
  `).get(...expectedAccounts).count
  if (seededAccounts !== expectedAccounts.length) {
    throw new Error('Demo accounts were not seeded; only seed a fresh development database')
  }
  console.log('Development demo accounts are ready. See README.md for their local-only credentials.')
} finally {
  db.close()
}
