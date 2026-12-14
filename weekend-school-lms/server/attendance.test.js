import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestApi } from './test-helpers.js'

test('attendance API supports assigned class marking and private learner history', async (t) => {
  const { request, login } = await createTestApi(t, 'attendance')
  const teacherCookie = await login('teacher@weekendschool.edu', 'Teacher123!')
  const learnerCookie = await login('learner@weekendschool.edu', 'Learner123!')
  const adminCookie = await login('admin@weekendschool.edu', 'Admin123!')
  const dashboard = await request('/dashboard', { cookie: teacherCookie })
  const assignment = dashboard.data.teacherAssignments[0]
  const sessionDate = '2026-12-12'
  const classQuery = new URLSearchParams({
    grade: assignment.grade,
    subjectId: assignment.subject_id,
    sessionDate,
  })
  let learnerId

  await t.test('teachers can only read and mark their assigned class roster', async () => {
    const roster = await request(`/attendance?${classQuery}`, { cookie: teacherCookie })
    assert.equal(roster.status, 200)
    assert.equal(roster.data.learners.length, 1)
    assert.equal(roster.data.learners[0].status, null)
    learnerId = roster.data.learners[0].id

    const unassignedClass = new URLSearchParams({
      grade: 'Grade 8',
      subjectId: assignment.subject_id,
      sessionDate,
    })
    assert.equal((await request(`/attendance?${unassignedClass}`, { cookie: teacherCookie })).status, 403)

    const incompleteRoster = await request('/attendance', {
      cookie: teacherCookie,
      method: 'POST',
      body: { grade: assignment.grade, subjectId: assignment.subject_id, sessionDate, records: [] },
    })
    assert.equal(incompleteRoster.status, 400)

    const invalidSubject = await request('/attendance', {
      cookie: teacherCookie,
      method: 'POST',
      body: {
        grade: assignment.grade,
        subjectId: 99999,
        sessionDate,
        records: [{ learnerId, status: 'present' }],
      },
    })
    assert.equal(invalidSubject.status, 400)

    const saved = await request('/attendance', {
      cookie: teacherCookie,
      method: 'POST',
      body: {
        grade: assignment.grade,
        subjectId: assignment.subject_id,
        sessionDate,
        records: [{ learnerId, status: 'late' }],
      },
    })
    assert.equal(saved.status, 201)
    assert.equal(saved.data.recordsCount, 1)
    const updatedRoster = await request(`/attendance?${classQuery}`, { cookie: teacherCookie })
    assert.equal(updatedRoster.data.learners[0].status, 'late')
  })

  await t.test('learners can read their own history but cannot mark attendance', async () => {
    const history = await request('/attendance', { cookie: learnerCookie })
    assert.equal(history.status, 200)
    assert.equal(history.data.records.length, 1)
    assert.equal(history.data.records[0].status, 'late')
    assert.equal(history.data.records[0].subject_name, assignment.subject_name)
    assert.equal(history.data.records[0].session_date, sessionDate)

    const deniedWrite = await request('/attendance', {
      cookie: learnerCookie,
      method: 'POST',
      body: {
        learnerId,
        subjectId: assignment.subject_id,
        sessionDate,
      },
    })
    assert.equal(deniedWrite.status, 403)
  })

  await t.test('admins can mark attendance for an enrolled class', async () => {
    const roster = await request(`/attendance?${classQuery}`, { cookie: adminCookie })
    assert.equal(roster.status, 200)
    assert.equal(roster.data.learners.length, 1)

    const saved = await request('/attendance', {
      cookie: adminCookie,
      method: 'POST',
      body: {
        grade: assignment.grade,
        subjectId: assignment.subject_id,
        sessionDate,
        records: [{ learnerId: roster.data.learners[0].id, status: 'absent' }],
      },
    })
    assert.equal(saved.status, 201)
    const updatedRoster = await request(`/attendance?${classQuery}`, { cookie: adminCookie })
    assert.equal(updatedRoster.data.learners[0].status, 'absent')
  })
})
