import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestApi } from './test-helpers.js'

test('admin audit log is private, paginated, and excludes credentials', async (t) => {
  const { request, login } = await createTestApi(t, 'audit-logs')
  const adminCookie = await login('admin@weekendschool.edu', 'Admin123!')
  const teacherCookie = await login('teacher@weekendschool.edu', 'Teacher123!')
  const catalog = (await request('/catalog')).data

  const created = await request('/admin/users', {
    cookie: adminCookie,
    method: 'POST',
    body: {
      name: 'Audit Test Learner',
      email: 'audit-learner@weekendschool.edu',
      password: 'a-private-test-password',
      role: 'learner',
      grade: 'Grade 10',
      subjects: [catalog.subjects[0].id],
    },
  })
  assert.equal(created.status, 201)

  const users = (await request('/admin/users', { cookie: adminCookie })).data.users
  const learner = users.find((user) => user.id === created.data.id)
  const enrollment = await request(`/admin/users/${learner.id}/enrollment`, {
    cookie: adminCookie,
    method: 'PATCH',
    body: { grade: 'Grade 11', subjects: [catalog.subjects[0].id] },
  })
  assert.equal(enrollment.status, 200)

  const latest = await request('/admin/audit-logs?limit=1', { cookie: adminCookie })
  assert.equal(latest.status, 200)
  assert.equal(latest.data.logs.length, 1)
  assert.equal(latest.data.logs[0].action, 'learner.enrollment.updated')
  assert.equal(latest.data.logs[0].actor_id, users.find((user) => user.role === 'admin').id)

  const previous = await request(`/admin/audit-logs?limit=1&beforeId=${latest.data.logs[0].id}`, {
    cookie: adminCookie,
  })
  assert.equal(previous.data.logs[0].action, 'user.created')
  assert.equal(JSON.stringify([latest.data.logs, previous.data.logs]).includes('a-private-test-password'), false)

  assert.equal((await request('/admin/audit-logs', { cookie: teacherCookie })).status, 403)
  assert.equal((await request('/admin/audit-logs?limit=101', { cookie: adminCookie })).status, 400)
})
