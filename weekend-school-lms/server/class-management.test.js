import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestApi } from './test-helpers.js'

test('admin class management updates enrollments and assignments without losing attendance history', async (t) => {
  const { request, login } = await createTestApi(t, 'class-management')
  const adminCookie = await login('admin@weekendschool.edu', 'Admin123!')
  const teacherCookie = await login('teacher@weekendschool.edu', 'Teacher123!')
  const learnerCookie = await login('learner@weekendschool.edu', 'Learner123!')
  const users = (await request('/admin/users', { cookie: adminCookie })).data.users
  const learner = users.find((user) => user.role === 'learner')
  const teacher = users.find((user) => user.role === 'teacher')
  const mathematics = learner.subjects.find((subject) => subject.name === 'Mathematics')
  const english = (await request('/catalog')).data.subjects.find((subject) => subject.name === 'English')

  await t.test('admins can change learner grade and subjects; class rosters track current enrollment', async () => {
    const oldClass = new URLSearchParams({ grade: 'Grade 10', subjectId: mathematics.id })
    const originalRoster = await request(`/admin/rosters?${oldClass}`, { cookie: adminCookie })
    assert.equal(originalRoster.status, 200)
    assert.equal(originalRoster.data.learners[0].id, learner.id)

    const sessionDate = '2026-12-12'
    const savedAttendance = await request('/attendance', {
      cookie: adminCookie,
      method: 'POST',
      body: {
        grade: 'Grade 10',
        subjectId: mathematics.id,
        sessionDate,
        records: [{ learnerId: learner.id, status: 'present' }],
      },
    })
    assert.equal(savedAttendance.status, 201)

    const updatedEnrollment = await request(`/admin/users/${learner.id}/enrollment`, {
      cookie: adminCookie,
      method: 'PATCH',
      body: { grade: 'Grade 11', subjects: [english.id] },
    })
    assert.equal(updatedEnrollment.status, 200)

    const refreshedUsers = await request('/admin/users', { cookie: adminCookie })
    const updatedLearner = refreshedUsers.data.users.find((user) => user.id === learner.id)
    assert.equal(updatedLearner.grade, 'Grade 11')
    assert.deepEqual(updatedLearner.subjects.map((subject) => subject.id), [english.id])

    const updatedRoster = await request(`/admin/rosters?${oldClass}`, { cookie: adminCookie })
    assert.equal(updatedRoster.data.learners.length, 0)
    const newClass = new URLSearchParams({ grade: 'Grade 11', subjectId: english.id })
    assert.equal((await request(`/admin/rosters?${newClass}`, { cookie: adminCookie })).data.learners[0].id, learner.id)

    const learnerHistory = await request('/attendance', { cookie: learnerCookie })
    assert.equal(learnerHistory.data.records[0].status, 'present')
    assert.equal(learnerHistory.data.records[0].session_date, sessionDate)
    const historicalClassReport = await request(`/reports/attendance?${new URLSearchParams({
      grade: 'Grade 10',
      subjectId: mathematics.id,
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
    })}`, { cookie: adminCookie })
    assert.equal(historicalClassReport.data.totals.present, 1)

    const invalidEnrollment = await request(`/admin/users/${learner.id}/enrollment`, {
      cookie: adminCookie,
      method: 'PATCH',
      body: { grade: 'Grade 11', subjects: [99999] },
    })
    assert.equal(invalidEnrollment.status, 400)
    const deniedEnrollment = await request(`/admin/users/${learner.id}/enrollment`, {
      cookie: teacherCookie,
      method: 'PATCH',
      body: { grade: 'Grade 11', subjects: [english.id] },
    })
    assert.equal(deniedEnrollment.status, 403)
  })

  await t.test('admins can replace teacher assignments and non-admins cannot', async () => {
    const updated = await request(`/admin/users/${teacher.id}/assignments`, {
      cookie: adminCookie,
      method: 'PATCH',
      body: { assignments: [{ grade: 'Grade 11', subjectId: english.id }] },
    })
    assert.equal(updated.status, 200)
    const dashboard = await request('/dashboard', { cookie: teacherCookie })
    assert.deepEqual(dashboard.data.teacherAssignments.map((item) => `${item.grade}:${item.subject_id}`), [`Grade 11:${english.id}`])

    const denied = await request(`/admin/users/${teacher.id}/assignments`, {
      cookie: teacherCookie,
      method: 'PATCH',
      body: { assignments: [{ grade: 'Grade 10', subjectId: mathematics.id }] },
    })
    assert.equal(denied.status, 403)
    const emptyAssignments = await request(`/admin/users/${teacher.id}/assignments`, {
      cookie: adminCookie,
      method: 'PATCH',
      body: { assignments: [] },
    })
    assert.equal(emptyAssignments.status, 400)
  })
})
