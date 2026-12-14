import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTestApi } from './test-helpers.js'

test('reports API returns authorized class summaries and learner-only details', async (t) => {
  const { request, login } = await createTestApi(t, 'reports')
  const teacherCookie = await login('teacher@weekendschool.edu', 'Teacher123!')
  const learnerCookie = await login('learner@weekendschool.edu', 'Learner123!')
  const adminCookie = await login('admin@weekendschool.edu', 'Admin123!')
  const dashboard = await request('/dashboard', { cookie: teacherCookie })
  const assignment = dashboard.data.teacherAssignments[0]
  const learnerQuery = new URLSearchParams({
    grade: assignment.grade,
    subjectId: assignment.subject_id,
  })
  const dateRange = { fromDate: '2026-12-01', toDate: '2026-12-31' }
  const reportQuery = new URLSearchParams({ ...Object.fromEntries(learnerQuery), ...dateRange })
  const roster = await request(`/reports/learners?${learnerQuery}`, { cookie: teacherCookie })
  assert.equal(roster.status, 200)
  assert.equal(roster.data.learners.length, 1)
  const learnerId = roster.data.learners[0].id

  const attendance = await request('/attendance', {
    cookie: teacherCookie,
    method: 'POST',
    body: {
      grade: assignment.grade,
      subjectId: assignment.subject_id,
      sessionDate: '2026-12-12',
      records: [{ learnerId, status: 'late' }],
    },
  })
  assert.equal(attendance.status, 201)
  const assessment = await request('/assessments', {
    cookie: teacherCookie,
    method: 'POST',
    body: {
      title: 'December test',
      grade: assignment.grade,
      subjectId: assignment.subject_id,
      totalMarks: 20,
      assessmentDate: '2026-12-12',
      results: [{ learnerId, marks: 17 }],
    },
  })
  assert.equal(assessment.status, 201, JSON.stringify(assessment.data))

  await t.test('attendance and assessment summaries honor date filters', async () => {
    const attendanceReport = await request(`/reports/attendance?${reportQuery}`, { cookie: teacherCookie })
    assert.equal(attendanceReport.status, 200)
    assert.deepEqual(attendanceReport.data.totals, {
      sessions: 1,
      learnersMarked: 1,
      present: 0,
      absent: 0,
      late: 1,
    })
    assert.equal(attendanceReport.data.rows[0].session_date, '2026-12-12')

    const assessmentReport = await request(`/reports/assessments?${reportQuery}`, { cookie: teacherCookie })
    assert.equal(assessmentReport.status, 200)
    assert.equal(assessmentReport.data.rows.length, 1)
    assert.equal(assessmentReport.data.rows[0].title, 'December test')
    assert.equal(assessmentReport.data.rows[0].results_count, 1)
    assert.equal(assessmentReport.data.rows[0].average_marks, 17)
    assert.equal(assessmentReport.data.rows[0].highest_marks, 17)
    assert.equal(assessmentReport.data.rows[0].lowest_marks, 17)

    const invalidRange = await request(`/reports/attendance?${new URLSearchParams({
      ...Object.fromEntries(learnerQuery),
      fromDate: '2026-12-31',
      toDate: '2026-12-01',
    })}`, { cookie: teacherCookie })
    assert.equal(invalidRange.status, 400)
  })

  await t.test('individual reports are scoped to class and learner permissions', async () => {
    const staffQuery = new URLSearchParams({
      ...Object.fromEntries(learnerQuery),
      learnerId,
      ...dateRange,
    })
    const staffReport = await request(`/reports/learner?${staffQuery}`, { cookie: teacherCookie })
    assert.equal(staffReport.status, 200)
    assert.equal(staffReport.data.learner.id, learnerId)
    assert.equal(staffReport.data.attendanceTotals.late, 1)
    assert.equal(staffReport.data.assessmentResults[0].marks, 17)

    const unassignedClass = new URLSearchParams({
      grade: 'Grade 8',
      subjectId: assignment.subject_id,
      ...dateRange,
    })
    assert.equal((await request(`/reports/attendance?${unassignedClass}`, { cookie: teacherCookie })).status, 403)
    assert.equal((await request(`/reports/attendance?${reportQuery}`, { cookie: learnerCookie })).status, 403)

    const ownReport = await request(`/reports/learner?${new URLSearchParams(dateRange)}`, { cookie: learnerCookie })
    assert.equal(ownReport.status, 200)
    assert.equal(ownReport.data.learner.id, learnerId)
    assert.equal(ownReport.data.assessmentResults.length, 1)

    const adminReport = await request(`/reports/attendance?${reportQuery}`, { cookie: adminCookie })
    assert.equal(adminReport.status, 200)
    assert.equal(adminReport.data.totals.late, 1)
  })
})
