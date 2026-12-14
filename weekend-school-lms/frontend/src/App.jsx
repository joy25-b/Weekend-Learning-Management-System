import { useEffect, useState } from 'react'
import AuditLog from './AuditLog.jsx'
import './App.css'

const API = '/api'
const CLASS_TIME_SLOTS = [
  { start: '08:30', end: '10:30' },
  { start: '12:00', end: '14:00' },
  { start: '14:10', end: '16:10' },
  { start: '16:20', end: '18:20' },
]
const ATTENDANCE_STATUSES = ['present', 'absent', 'late']

function todayDate() {
  return new Date().toISOString().slice(0, 10)
}

function dateDaysAgo(days) {
  const date = new Date(`${todayDate()}T12:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

function nextSaturday() {
  const date = new Date(`${todayDate()}T12:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + ((6 - date.getUTCDay() + 7) % 7))
  return date.toISOString().slice(0, 10)
}

function formatTimetableDate(date) {
  return new Date(`${date}T12:00:00.000Z`).toLocaleDateString('en-ZA', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })
}

function formatShortTimetableDate(date) {
  return new Date(`${date}T12:00:00.000Z`).toLocaleDateString('en-ZA', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
}

function api(path, options = {}) {
  const headers = new Headers(options.headers)
  if (options.body instanceof FormData) {
    headers.delete('Content-Type')
  } else if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  return fetch(`${API}${path}`, {
    credentials: 'include',
    headers,
    ...options,
  }).then(async (response) => {
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'Something went wrong')
    return data
  })
}

function Icon({ name }) {
  const icons = {
    grid: '▦',
    book: '▤',
    calendar: '□',
    attendance: '✓',
    quiz: '?',
    message: '◯',
    users: '◎',
    reports: '▥',
    history: '◷',
  }
  return <span className="icon" aria-hidden="true">{icons[name]}</span>
}

function ResourcePreview({ resource }) {
  if (!resource.file_key) return null
  const fileUrl = `/api/files/${resource.file_key}?view=1`
  const extension = resource.file_key.split('.').pop()

  if (['jpg', 'png', 'webp'].includes(extension)) {
    return <img className="resource-preview-image" src={fileUrl} alt={resource.title} loading="lazy" />
  }
  if (extension === 'mp4') {
    return <video className="resource-preview-video" src={fileUrl} controls preload="metadata" />
  }
  if (extension === 'pdf') {
    return <iframe className="resource-preview-pdf" src={fileUrl} title={resource.title} loading="lazy" />
  }
  return null
}

function downloadCsv(filename, headers, rows) {
  const cell = (value) => {
    let text = String(value ?? '')
    if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`
    return `"${text.replaceAll('"', '""')}"`
  }
  const content = [headers, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

function ReportTable({ columns, rows, emptyMessage }) {
  if (!rows.length) return <p className="empty">{emptyMessage}</p>
  return (
    <div className="report-table-wrap">
      <table className="report-table">
        <thead>
          <tr>{columns.map((column) => <th scope="col" key={column.label}>{column.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.id || row.session_date || `${row.assessment_date}:${index}`}>
              {columns.map((column) => <td key={column.label}>{column.render ? column.render(row) : row[column.key]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Reports({ user, dashboard }) {
  const [catalog, setCatalog] = useState({ subjects: [], grades: [] })
  const [catalogLoaded, setCatalogLoaded] = useState(user.role !== 'admin')
  const [reportMode, setReportMode] = useState('attendance')
  const [fromDate, setFromDate] = useState(() => dateDaysAgo(30))
  const [toDate, setToDate] = useState(todayDate)
  const [selectedClassKey, setSelectedClassKey] = useState('')
  const [learners, setLearners] = useState([])
  const [learnersClassKey, setLearnersClassKey] = useState('')
  const [selectedLearnerId, setSelectedLearnerId] = useState('')
  const [reportData, setReportData] = useState(null)
  const [loadedReportKey, setLoadedReportKey] = useState('')
  const [error, setError] = useState('')

  const classOptions = user.role === 'teacher'
    ? dashboard.teacherAssignments
    : user.role === 'admin'
      ? catalog.grades.flatMap((grade) => catalog.subjects.map((subject) => ({
          grade,
          subject_id: subject.id,
          subject_name: subject.name,
        })))
      : []
  const selectedClass = classOptions.find(
    (item) => `${item.grade}:${item.subject_id}` === selectedClassKey,
  ) || classOptions[0]
  const reportClassKey = selectedClass ? `${selectedClass.grade}:${selectedClass.subject_id}` : ''
  const reportLearners = learnersClassKey === reportClassKey ? learners : []
  const dateRangeValid = Boolean(fromDate && toDate && fromDate <= toDate)
  const learnerRosterLoading = user.role !== 'learner' && reportMode === 'learner'
    && Boolean(reportClassKey && learnersClassKey !== reportClassKey && !error)
  const reportReady = user.role === 'learner'
    ? dateRangeValid
    : Boolean(reportClassKey && dateRangeValid && (reportMode !== 'learner'
      || (learnersClassKey === reportClassKey && selectedLearnerId)))
  const reportRequestKey = [
    user.role === 'learner' ? 'learner' : reportMode,
    user.role === 'learner' ? '' : selectedClass?.grade || '',
    user.role === 'learner' ? '' : selectedClass?.subject_id || '',
    fromDate,
    toDate,
    user.role === 'learner' || reportMode !== 'learner' ? '' : selectedLearnerId,
  ].join('|')
  const reportIsCurrent = reportData && loadedReportKey === reportRequestKey
  const reportLoading = reportReady && !error && !reportIsCurrent

  useEffect(() => {
    if (user.role !== 'admin') return
    let cancelled = false
    api('/catalog')
      .then((data) => {
        if (!cancelled) setCatalog(data)
      })
      .catch((requestError) => {
        if (!cancelled) setError(requestError.message)
      })
      .finally(() => {
        if (!cancelled) setCatalogLoaded(true)
      })
    return () => { cancelled = true }
  }, [user.role])

  useEffect(() => {
    if (user.role === 'learner' || reportMode !== 'learner' || !reportClassKey) return
    let cancelled = false
    const [grade, subjectId] = reportClassKey.split(':')
    const query = new URLSearchParams({ grade, subjectId })
    api(`/reports/learners?${query}`)
      .then((data) => {
        if (cancelled) return
        setLearners(data.learners)
        setLearnersClassKey(reportClassKey)
        setSelectedLearnerId((current) => (
          data.learners.some((learner) => String(learner.id) === current)
            ? current
            : String(data.learners[0]?.id || '')
        ))
      })
      .catch((requestError) => {
        if (!cancelled) setError(requestError.message)
      })
    return () => { cancelled = true }
  }, [user.role, reportMode, reportClassKey])

  useEffect(() => {
    if (!reportReady) return
    let cancelled = false
    const [mode, grade, subjectId, from, to, learnerId] = reportRequestKey.split('|')
    const query = new URLSearchParams({ fromDate: from, toDate: to })
    let route = '/reports/learner'
    if (user.role !== 'learner') {
      query.set('grade', grade)
      query.set('subjectId', subjectId)
      if (mode === 'learner') query.set('learnerId', learnerId)
      else route = `/reports/${mode}`
    }
    api(`${route}?${query}`)
      .then((data) => {
        if (cancelled) return
        setReportData(data)
        setLoadedReportKey(reportRequestKey)
      })
      .catch((requestError) => {
        if (!cancelled) setError(requestError.message)
      })
    return () => { cancelled = true }
  }, [reportReady, reportRequestKey, user.role])

  function setFilterState(update) {
    setError('')
    update()
  }

  function exportReport() {
    if (!reportIsCurrent) return
    const prefix = user.role === 'learner' ? 'my-learning' : reportMode
    const filename = `${prefix}-report-${fromDate}-to-${toDate}.csv`
    if (user.role !== 'learner' && reportMode === 'attendance') {
      downloadCsv(filename, ['Session date', 'Learners marked', 'Present', 'Absent', 'Late'], reportData.rows.map((row) => [
        row.session_date, row.learners_marked, row.present, row.absent, row.late,
      ]))
    } else if (user.role !== 'learner' && reportMode === 'assessments') {
      downloadCsv(filename, ['Test', 'Date', 'Subject', 'Total marks', 'Results', 'Average', 'Highest', 'Lowest'], reportData.rows.map((row) => [
        row.title, row.assessment_date, row.subject_name, row.total_marks, row.results_count,
        row.average_marks === null ? '' : Number(row.average_marks).toFixed(1), row.highest_marks ?? '', row.lowest_marks ?? '',
      ]))
    } else {
      const attendanceRows = reportData.attendanceRecords.map((record) => [
        'Attendance', record.session_date, record.subject_name, record.status, '', '', '',
      ])
      const assessmentRows = reportData.assessmentResults.map((result) => [
        'Assessment', result.assessment_date, result.subject_name, result.title, result.marks,
        result.total_marks, result.feedback || '',
      ])
      downloadCsv(filename, ['Record type', 'Date', 'Subject', 'Status or test', 'Marks', 'Total marks', 'Feedback'], [
        ...attendanceRows,
        ...assessmentRows,
      ])
    }
  }

  const reportRows = reportIsCurrent ? reportData.rows || [] : []
  const individualAttendance = reportIsCurrent ? reportData.attendanceRecords || [] : []
  const individualAssessments = reportIsCurrent ? reportData.assessmentResults || [] : []
  const canExport = reportIsCurrent && (user.role === 'learner'
    ? individualAttendance.length + individualAssessments.length > 0
    : reportMode === 'learner'
      ? individualAttendance.length + individualAssessments.length > 0
      : reportRows.length > 0)

  return (
    <section className="panel full-panel report-panel">
      <div className="panel-heading">
        <h3>{user.role === 'learner' ? 'My learning report' : 'Class reports'}</h3>
        <button className="secondary-button" type="button" onClick={exportReport} disabled={!canExport}>Download CSV</button>
      </div>
      {user.role !== 'learner' && (
        <div className="report-tabs" role="tablist" aria-label="Report type">
          {[
            ['attendance', 'Attendance'],
            ['learner', 'Learner summary'],
            ['assessments', 'Assessment results'],
          ].map(([mode, label]) => (
            <button
              type="button"
              role="tab"
              aria-selected={reportMode === mode}
              className={reportMode === mode ? 'active' : ''}
              key={mode}
              onClick={() => setFilterState(() => setReportMode(mode))}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <div className="report-filters">
        {user.role !== 'learner' && (
          <label>
            Grade and subject
            <select
              value={reportClassKey}
              disabled={!classOptions.length}
              onChange={(event) => setFilterState(() => {
                setSelectedClassKey(event.target.value)
                setSelectedLearnerId('')
                setLearnersClassKey('')
              })}
            >
              {!classOptions.length && <option value="">{catalogLoaded ? 'No classes available' : 'Loading classes…'}</option>}
              {classOptions.map((item) => (
                <option key={`${item.grade}:${item.subject_id}`} value={`${item.grade}:${item.subject_id}`}>
                  {item.grade} · {item.subject_name}
                </option>
              ))}
            </select>
          </label>
        )}
        {user.role !== 'learner' && reportMode === 'learner' && (
          <label>
            Learner
            <select
              value={selectedLearnerId}
              disabled={learnerRosterLoading || !reportLearners.length}
              onChange={(event) => setFilterState(() => setSelectedLearnerId(event.target.value))}
            >
              {!reportLearners.length && (
                <option value="">
                  {learnerRosterLoading ? 'Loading learners…' : error ? 'Unable to load learners' : 'No learners enrolled'}
                </option>
              )}
              {reportLearners.map((learner) => <option value={learner.id} key={learner.id}>{learner.name}</option>)}
            </select>
          </label>
        )}
        <label>
          From
          <input type="date" value={fromDate} onChange={(event) => setFilterState(() => setFromDate(event.target.value))} />
        </label>
        <label>
          To
          <input type="date" value={toDate} onChange={(event) => setFilterState(() => setToDate(event.target.value))} />
        </label>
      </div>
      {!dateRangeValid && <p className="form-error report-feedback">Choose a valid date range.</p>}
      {error && <p className="form-error report-feedback">{error}</p>}
      {reportLoading && <p className="empty">Loading report…</p>}
      {!reportLoading && reportIsCurrent && (
        <>
          {(user.role === 'learner' || reportMode === 'learner') ? (
            <>
              <div className="report-summary">
                <article><span>Attendance sessions</span><strong>{reportData.attendanceTotals.total}</strong></article>
                <article><span>Present</span><strong>{reportData.attendanceTotals.present}</strong></article>
                <article><span>Absent</span><strong>{reportData.attendanceTotals.absent}</strong></article>
                <article><span>Late</span><strong>{reportData.attendanceTotals.late}</strong></article>
                <article><span>Test results</span><strong>{individualAssessments.length}</strong></article>
              </div>
              <section className="report-section">
                <h4>{reportData.learner.name} · Attendance</h4>
                <ReportTable
                  columns={[
                    { label: 'Date', key: 'session_date' },
                    { label: 'Subject', key: 'subject_name' },
                    { label: 'Status', render: (record) => <span className={`attendance-badge ${record.status}`}>{record.status}</span> },
                  ]}
                  rows={individualAttendance}
                  emptyMessage="No attendance records in this date range."
                />
              </section>
              <section className="report-section">
                <h4>Assessment results</h4>
                <ReportTable
                  columns={[
                    { label: 'Test', key: 'title' },
                    { label: 'Date', key: 'assessment_date' },
                    { label: 'Subject', key: 'subject_name' },
                    { label: 'Score', render: (result) => `${result.marks} / ${result.total_marks}` },
                  ]}
                  rows={individualAssessments}
                  emptyMessage="No assessment results in this date range."
                />
              </section>
            </>
          ) : reportMode === 'attendance' ? (
            <>
              <div className="report-summary">
                <article><span>Sessions recorded</span><strong>{reportData.totals.sessions}</strong></article>
                <article><span>Learners marked</span><strong>{reportData.totals.learnersMarked}</strong></article>
                <article><span>Present</span><strong>{reportData.totals.present}</strong></article>
                <article><span>Absent</span><strong>{reportData.totals.absent}</strong></article>
                <article><span>Late</span><strong>{reportData.totals.late}</strong></article>
              </div>
              <section className="report-section">
                <h4>Attendance by session</h4>
                <ReportTable
                  columns={[
                    { label: 'Session date', key: 'session_date' },
                    { label: 'Learners marked', key: 'learners_marked' },
                    { label: 'Present', key: 'present' },
                    { label: 'Absent', key: 'absent' },
                    { label: 'Late', key: 'late' },
                  ]}
                  rows={reportRows}
                  emptyMessage="No attendance records for this class and date range."
                />
              </section>
            </>
          ) : (
            <section className="report-section">
              <h4>Results by test</h4>
              <ReportTable
                columns={[
                  { label: 'Test', key: 'title' },
                  { label: 'Date', key: 'assessment_date' },
                  { label: 'Total marks', key: 'total_marks' },
                  { label: 'Results', key: 'results_count' },
                  { label: 'Average', render: (row) => row.average_marks === null ? '—' : Number(row.average_marks).toFixed(1) },
                  { label: 'Highest', key: 'highest_marks' },
                  { label: 'Lowest', key: 'lowest_marks' },
                ]}
                rows={reportRows}
                emptyMessage="No assessment results for this class and date range."
              />
            </section>
          )}
        </>
      )}
      {!reportLoading && !error && user.role !== 'learner' && reportMode === 'learner'
        && reportClassKey && learnersClassKey === reportClassKey && !learners.length
        && <p className="empty">No learners are enrolled in this class.</p>}
      {!reportLoading && !error && user.role !== 'learner' && !reportClassKey && catalogLoaded
        && <p className="empty">No assigned classes are available for reports.</p>}
    </section>
  )
}

function LearnerEnrollmentEditor({ learner, catalog, saving, onSave }) {
  const [grade, setGrade] = useState(learner.grade)
  const [subjectIds, setSubjectIds] = useState(() => learner.subjects.map((subject) => subject.id))

  function toggleSubject(subjectId, checked) {
    setSubjectIds((current) => checked
      ? [...current, subjectId]
      : current.filter((id) => id !== subjectId))
  }

  return (
    <form className="panel form-panel class-management-form" onSubmit={(event) => {
      event.preventDefault()
      onSave(learner, grade, subjectIds)
    }}>
      <label>
        Grade
        <select value={grade} onChange={(event) => setGrade(event.target.value)} required>
          {catalog.grades.map((item) => <option value={item} key={item}>{item}</option>)}
        </select>
      </label>
      <fieldset className="subject-picker">
        <legend>Enrolled subjects</legend>
        {catalog.subjects.map((subject) => (
          <label key={subject.id}>
            <input
              type="checkbox"
              checked={subjectIds.includes(subject.id)}
              onChange={(event) => toggleSubject(subject.id, event.target.checked)}
            />
            {subject.name}
          </label>
        ))}
      </fieldset>
      <button className="primary-button" type="submit" disabled={saving}>
        {saving ? 'Saving enrollment…' : 'Save learner enrollment'}
      </button>
    </form>
  )
}

function TeacherAssignmentEditor({ teacher, catalog, saving, onSave }) {
  const [assignments, setAssignments] = useState(() => teacher.assignments.map((assignment) => ({
    grade: assignment.grade,
    subjectId: assignment.subject_id,
  })))

  function toggleAssignment(grade, subjectId, checked) {
    const key = `${grade}:${subjectId}`
    setAssignments((current) => checked
      ? [...current, { grade, subjectId }]
      : current.filter((item) => `${item.grade}:${item.subjectId}` !== key))
  }

  return (
    <form className="panel form-panel class-management-form" onSubmit={(event) => {
      event.preventDefault()
      onSave(teacher, assignments)
    }}>
      <fieldset className="assignment-picker class-assignment-editor">
        <legend>Assigned grade and subject pairs</legend>
        {catalog.grades.map((grade) => (
          <div className="assignment-grade" key={grade}>
            <strong>{grade}</strong>
            <div>
              {catalog.subjects.map((subject) => (
                <label key={subject.id}>
                  <input
                    type="checkbox"
                    checked={assignments.some((item) => item.grade === grade && item.subjectId === subject.id)}
                    onChange={(event) => toggleAssignment(grade, subject.id, event.target.checked)}
                  />
                  {subject.name}
                </label>
              ))}
            </div>
          </div>
        ))}
      </fieldset>
      <p className="form-hint">Teachers must retain at least one assigned grade and subject.</p>
      <button className="primary-button" type="submit" disabled={saving || !assignments.length}>
        {saving ? 'Saving assignments…' : 'Save teacher assignments'}
      </button>
    </form>
  )
}

function ClassManagement({ users, catalog, onSaved }) {
  const [activeTab, setActiveTab] = useState('learners')
  const [selectedLearnerId, setSelectedLearnerId] = useState('')
  const [selectedTeacherId, setSelectedTeacherId] = useState('')
  const [selectedRosterClassKey, setSelectedRosterClassKey] = useState('')
  const [rosterLearners, setRosterLearners] = useState([])
  const [loadedRosterKey, setLoadedRosterKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const learners = users.filter((item) => item.role === 'learner')
  const teachers = users.filter((item) => item.role === 'teacher')
  const selectedLearner = learners.find((item) => String(item.id) === selectedLearnerId) || learners[0]
  const selectedTeacher = teachers.find((item) => String(item.id) === selectedTeacherId) || teachers[0]
  const rosterClasses = catalog.grades.flatMap((grade) => catalog.subjects.map((subject) => ({
    grade,
    subject_id: subject.id,
    subject_name: subject.name,
  })))
  const selectedRosterClass = rosterClasses.find(
    (item) => `${item.grade}:${item.subject_id}` === selectedRosterClassKey,
  ) || rosterClasses[0]
  const rosterClassKey = selectedRosterClass ? `${selectedRosterClass.grade}:${selectedRosterClass.subject_id}` : ''
  const rosterIsCurrent = Boolean(rosterClassKey && loadedRosterKey === rosterClassKey)
  const rosterLoading = activeTab === 'rosters' && Boolean(rosterClassKey && !rosterIsCurrent && !error)

  useEffect(() => {
    if (activeTab !== 'rosters' || !rosterClassKey) return
    let cancelled = false
    const [grade, subjectId] = rosterClassKey.split(':')
    api(`/admin/rosters?${new URLSearchParams({ grade, subjectId })}`)
      .then((data) => {
        if (cancelled) return
        setRosterLearners(data.learners)
        setLoadedRosterKey(rosterClassKey)
      })
      .catch((requestError) => {
        if (!cancelled) setError(requestError.message)
      })
    return () => { cancelled = true }
  }, [activeTab, rosterClassKey])

  function selectTab(tab) {
    setActiveTab(tab)
    setError('')
    setMessage('')
  }

  async function saveLearnerEnrollment(learner, grade, subjects) {
    setSaving(true)
    setError('')
    setMessage('')
    try {
      await api(`/admin/users/${learner.id}/enrollment`, {
        method: 'PATCH',
        body: JSON.stringify({ grade, subjects }),
      })
      setMessage(`Updated ${learner.name}’s grade and subject enrollment.`)
      await onSaved()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  async function saveTeacherAssignments(teacher, assignments) {
    setSaving(true)
    setError('')
    setMessage('')
    try {
      await api(`/admin/users/${teacher.id}/assignments`, {
        method: 'PATCH',
        body: JSON.stringify({ assignments }),
      })
      setMessage(`Updated ${teacher.name}’s teaching assignments.`)
      await onSaved()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="panel full-panel class-management">
      <div className="panel-heading"><h3>Class management</h3></div>
      <div className="report-tabs class-management-tabs" role="tablist" aria-label="Class management">
        {[
          ['learners', 'Learner enrollment'],
          ['teachers', 'Teacher assignments'],
          ['rosters', 'Class rosters'],
        ].map(([tab, label]) => (
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === tab}
            className={activeTab === tab ? 'active' : ''}
            key={tab}
            onClick={() => selectTab(tab)}
          >
            {label}
          </button>
        ))}
      </div>
      {error && <p className="form-error management-feedback">{error}</p>}
      {message && <p className="form-success management-feedback">{message}</p>}

      {activeTab === 'learners' && (
        <div className="class-management-editor">
          <h4>Edit learner enrollment</h4>
          <label>
            Learner
            <select
              value={selectedLearner ? String(selectedLearner.id) : ''}
              onChange={(event) => {
                setSelectedLearnerId(event.target.value)
                setError('')
                setMessage('')
              }}
              required
            >
              {!learners.length && <option value="">No learners available</option>}
              {learners.map((learner) => <option value={learner.id} key={learner.id}>{learner.name} · {learner.email}</option>)}
            </select>
          </label>
          {selectedLearner && (
            <LearnerEnrollmentEditor
              key={selectedLearner.id}
              learner={selectedLearner}
              catalog={catalog}
              saving={saving}
              onSave={saveLearnerEnrollment}
            />
          )}
        </div>
      )}

      {activeTab === 'teachers' && (
        <div className="class-management-editor">
          <h4>Edit teacher assignments</h4>
          <label>
            Teacher
            <select
              value={selectedTeacher ? String(selectedTeacher.id) : ''}
              onChange={(event) => {
                setSelectedTeacherId(event.target.value)
                setError('')
                setMessage('')
              }}
              required
            >
              {!teachers.length && <option value="">No teachers available</option>}
              {teachers.map((teacher) => <option value={teacher.id} key={teacher.id}>{teacher.name} · {teacher.email}</option>)}
            </select>
          </label>
          {selectedTeacher && (
            <TeacherAssignmentEditor
              key={selectedTeacher.id}
              teacher={selectedTeacher}
              catalog={catalog}
              saving={saving}
              onSave={saveTeacherAssignments}
            />
          )}
        </div>
      )}

      {activeTab === 'rosters' && (
        <div className="roster-manager">
          <label>
            Grade and subject
            <select
              value={rosterClassKey}
              disabled={!rosterClasses.length}
              onChange={(event) => {
                setSelectedRosterClassKey(event.target.value)
                setError('')
              }}
            >
              {!rosterClasses.length && <option value="">No classes available</option>}
              {rosterClasses.map((item) => (
                <option key={`${item.grade}:${item.subject_id}`} value={`${item.grade}:${item.subject_id}`}>
                  {item.grade} · {item.subject_name}
                </option>
              ))}
            </select>
          </label>
          {rosterLoading && <p className="empty">Loading class roster…</p>}
          {rosterIsCurrent && (
            <section className="panel user-table">
              <div className="panel-heading">
                <h4>{selectedRosterClass.grade} · {selectedRosterClass.subject_name}</h4>
                <span>{rosterLearners.length} learners</span>
              </div>
              {rosterLearners.map((learner) => (
                <div className="list-row" key={learner.id}>
                  <time>{learner.grade || selectedRosterClass.grade}</time>
                  <div><strong>{learner.name}</strong><small>{learner.email}</small></div>
                  <span>{selectedRosterClass.subject_name}</span>
                </div>
              ))}
              {!rosterLearners.length && <p className="empty">No learners are enrolled in this class.</p>}
            </section>
          )}
        </div>
      )}
    </section>
  )
}

function Login({ onLogin }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [resetToken, setResetToken] = useState(
    () => new URLSearchParams(window.location.hash.slice(1)).get('reset') || '',
  )
  const [name, setName] = useState('')
  const [grade, setGrade] = useState('Grade 10')
  const [selectedSubjects, setSelectedSubjects] = useState([])
  const [catalog, setCatalog] = useState({ subjects: [], grades: [] })
  const [mode, setMode] = useState(() => (resetToken ? 'reset' : 'login'))
  const [success, setSuccess] = useState('')
  const [error, setError] = useState(() => {
    const authError = new URLSearchParams(window.location.search).get('authError')
    return {
      cancelled: 'Google sign-in was cancelled.',
      state: 'Google sign-in could not be verified. Please try again.',
      email: 'Google did not provide a verified email address.',
      account: 'This Google account is linked to a different user.',
      enrollment: 'Choose a valid grade and subjects before creating your learner account.',
      google: 'Google sign-in could not be completed. Please try again.',
    }[authError] || ''
  })
  const [loading, setLoading] = useState(false)
  const [googleEnabled, setGoogleEnabled] = useState(false)
  const [passwordRecoveryEnabled, setPasswordRecoveryEnabled] = useState(false)
  const [demoAccountsEnabled, setDemoAccountsEnabled] = useState(false)

  useEffect(() => {
    if (window.location.search.includes('authError=')) {
      window.history.replaceState({}, '', window.location.pathname)
    }
    fetch(`${API}/catalog`)
      .then((response) => response.json())
      .then(setCatalog)
      .catch(() => setCatalog({ subjects: [], grades: [] }))
    api('/auth/providers')
      .then((providers) => {
        setGoogleEnabled(providers.googleEnabled)
        setPasswordRecoveryEnabled(providers.passwordRecoveryEnabled)
        setDemoAccountsEnabled(providers.demoAccountsEnabled)
      })
      .catch(() => {
        setGoogleEnabled(false)
        setPasswordRecoveryEnabled(false)
        setDemoAccountsEnabled(false)
      })
  }, [])

  useEffect(() => {
    if (resetToken) {
      window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}`)
    }
  }, [resetToken])

  async function submit(event) {
    event.preventDefault()
    setError('')
    setSuccess('')
    setLoading(true)
    try {
      if (mode === 'request-reset') {
        const data = await api('/auth/password-reset/request', {
          method: 'POST',
          body: JSON.stringify({ email }),
        })
        setSuccess(data.message)
      } else if (mode === 'reset') {
        const data = await api('/auth/password-reset/confirm', {
          method: 'POST',
          body: JSON.stringify({ token: resetToken, password }),
        })
        setMode('login')
        setPassword('')
        setResetToken('')
        setSuccess(data.message)
      } else if (mode === 'register') {
        const data = await api('/auth/register', {
          method: 'POST',
          body: JSON.stringify({
            name,
            email,
            password,
            grade,
            subjects: selectedSubjects,
          }),
        })
        onLogin(data.user)
      } else {
        const data = await api('/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        })
        onLogin(data.user)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  function fill(role) {
    const accounts = {
      learner: ['learner@weekendschool.edu', 'Learner123!'],
      teacher: ['teacher@weekendschool.edu', 'Teacher123!'],
      admin: ['admin@weekendschool.edu', 'Admin123!'],
    }
    setEmail(accounts[role][0])
    setPassword(accounts[role][1])
  }

  function signInWithGoogle() {
    const params = new URLSearchParams({
      grade,
      subjects: selectedSubjects.join(','),
    })
    window.location.assign(`${API}/auth/google?${params}`)
  }

  return (
    <main className="login-page">
      <section className="login-brand">
        <div className="brand-mark">WS</div>
        <p>Weekend School</p>
        <h1>Every lesson has<br />a place to begin.</h1>
        <div className="brand-lines" />
      </section>
      <section className="login-panel">
        <form onSubmit={submit}>
          <p className="overline">Learning management system</p>
          {['login', 'register'].includes(mode) && (
            <div className="auth-tabs">
              <button type="button" className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setError(''); setSuccess('') }}>Sign in</button>
              <button type="button" className={mode === 'register' ? 'active' : ''} onClick={() => { setMode('register'); setError(''); setSuccess('') }}>Create learner account</button>
            </div>
          )}
          <h2>
            {mode === 'login' ? 'Welcome back'
              : mode === 'register' ? 'Create your account'
                : mode === 'request-reset' ? 'Reset your password'
                  : 'Choose a new password'}
          </h2>
          {mode === 'register' && (
            <>
              <label>
                Full name
                <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Your full name" required />
              </label>
              <label>
                Grade
                <select value={grade} onChange={(event) => setGrade(event.target.value)} required>
                  {catalog.grades.map((item) => <option value={item} key={item}>{item}</option>)}
                </select>
              </label>
              <fieldset className="subject-picker">
                <legend>Subjects</legend>
                {catalog.subjects.map((subject) => (
                  <label key={subject.id}>
                    <input
                      type="checkbox"
                      checked={selectedSubjects.includes(subject.id)}
                      onChange={(event) => setSelectedSubjects((current) =>
                        event.target.checked
                          ? [...current, subject.id]
                          : current.filter((id) => id !== subject.id)
                      )}
                    />
                    {subject.name}
                  </label>
                ))}
              </fieldset>
            </>
          )}
          {mode === 'login' && googleEnabled && (
            <fieldset className="google-enrollment">
              <legend>For new Google learner accounts</legend>
              <label>
                Grade
                <select value={grade} onChange={(event) => setGrade(event.target.value)} required>
                  {catalog.grades.map((item) => <option value={item} key={item}>{item}</option>)}
                </select>
              </label>
              <div className="google-subject-picker">
                <span>Subjects</span>
                {catalog.subjects.map((subject) => (
                  <label key={subject.id}>
                    <input
                      type="checkbox"
                      checked={selectedSubjects.includes(subject.id)}
                      onChange={(event) => setSelectedSubjects((current) => event.target.checked
                        ? [...current, subject.id]
                        : current.filter((id) => id !== subject.id))}
                    />
                    {subject.name}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {mode !== 'reset' && (
            <label>
              Email address
              <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@school.edu" required />
            </label>
          )}
          {mode !== 'request-reset' && (
            <label>
              {mode === 'reset' ? 'New password' : 'Password'}
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={mode === 'reset' ? 'At least 10 characters' : 'Your password'}
                minLength={mode === 'reset' || mode === 'register' ? 10 : undefined}
                maxLength={mode === 'reset' || mode === 'register' ? 128 : undefined}
                required
              />
            </label>
          )}
          {mode === 'login' && passwordRecoveryEnabled && (
            <button type="button" className="text-button" onClick={() => { setMode('request-reset'); setError(''); setSuccess('') }}>
              Forgot password?
            </button>
          )}
          {error && <p className="form-error">{error}</p>}
          {success && <p className="form-success" role="status">{success}</p>}
          <button className="primary-button" type="submit" disabled={loading}>
            {loading ? 'Please wait…'
              : mode === 'login' ? 'Sign in'
                : mode === 'register' ? 'Create account'
                  : mode === 'request-reset' ? 'Send reset link'
                    : 'Update password'}
          </button>
          {['request-reset', 'reset'].includes(mode) && (
            <button type="button" className="text-button" onClick={() => { setMode('login'); setError(''); setSuccess('') }}>
              Back to sign in
            </button>
          )}
        </form>

        {mode === 'login' && googleEnabled && (
          <div className="google-signin">
            <p className="google-divider">or</p>
            <button type="button" className="google-button" onClick={signInWithGoogle}>
              <span aria-hidden="true">G</span>
              Continue with Google
            </button>
            <p>Verified Google accounts can sign in or create a learner account.</p>
          </div>
        )}

        {mode === 'login' && demoAccountsEnabled && <div className="demo-access">
          <p>Explore a demo account</p>
          <div>
            <button type="button" onClick={() => fill('learner')}>Learner</button>
            <button type="button" onClick={() => fill('teacher')}>Teacher</button>
            <button type="button" onClick={() => fill('admin')}>Admin</button>
          </div>
        </div>}
      </section>
    </main>
  )
}

function AppShell({ user, onLogout }) {
  const [dashboard, setDashboard] = useState(null)
  const [dashboardError, setDashboardError] = useState('')
  const [dashboardLoading, setDashboardLoading] = useState(true)
  const [active, setActive] = useState('Overview')
  const [messages, setMessages] = useState([])
  const [messageBody, setMessageBody] = useState('')
  const [resourceTitle, setResourceTitle] = useState('')
  const [resourceDescription, setResourceDescription] = useState('')
  const [resourceType, setResourceType] = useState('lesson')
  const [resourceUrl, setResourceUrl] = useState('')
  const [resourceFile, setResourceFile] = useState(null)
  const [announcementTitle, setAnnouncementTitle] = useState('')
  const [announcementBody, setAnnouncementBody] = useState('')
  const [managedUsers, setManagedUsers] = useState([])
  const [newUserName, setNewUserName] = useState('')
  const [newUserEmail, setNewUserEmail] = useState('')
  const [newUserPassword, setNewUserPassword] = useState('')
  const [newUserGrade, setNewUserGrade] = useState('Grade 10')
  const [newTeacherAssignments, setNewTeacherAssignments] = useState([])
  const [adminCatalog, setAdminCatalog] = useState({ subjects: [], grades: [] })
  const [scheduleTeacherId, setScheduleTeacherId] = useState('')
  const [scheduleAssignment, setScheduleAssignment] = useState('')
  const [scheduleDate, setScheduleDate] = useState(nextSaturday)
  const [scheduleStart, setScheduleStart] = useState(CLASS_TIME_SLOTS[0].start)
  const [scheduleRoom, setScheduleRoom] = useState('')
  const [scheduleError, setScheduleError] = useState('')
  const [scheduleMessage, setScheduleMessage] = useState('')
  const [selectedTimetableDate, setSelectedTimetableDate] = useState(todayDate)
  const [timetableEntries, setTimetableEntries] = useState([])
  const [timetableError, setTimetableError] = useState('')
  const [attendanceDate, setAttendanceDate] = useState(todayDate)
  const [attendanceCatalog, setAttendanceCatalog] = useState({ subjects: [], grades: [] })
  const [attendanceLearners, setAttendanceLearners] = useState([])
  const [attendanceStatuses, setAttendanceStatuses] = useState({})
  const [attendanceRosterKey, setAttendanceRosterKey] = useState('')
  const [learnerAttendanceLoaded, setLearnerAttendanceLoaded] = useState(false)
  const [attendanceSaving, setAttendanceSaving] = useState(false)
  const [attendanceError, setAttendanceError] = useState('')
  const [attendanceMessage, setAttendanceMessage] = useState('')
  const [selectedAttendanceClassKey, setSelectedAttendanceClassKey] = useState('')
  const [learnerAttendance, setLearnerAttendance] = useState([])
  const [selectedSubjectKey, setSelectedSubjectKey] = useState('')
  const [subjectTab, setSubjectTab] = useState('content')
  const [assessmentTitle, setAssessmentTitle] = useState('')
  const [assessmentTotal, setAssessmentTotal] = useState('')
  const [assessmentDate, setAssessmentDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [assessmentLearners, setAssessmentLearners] = useState([])
  const [assessmentMarks, setAssessmentMarks] = useState({})
  const [resultsCsv, setResultsCsv] = useState(null)
  const [resultsMode, setResultsMode] = useState('manual')
  const [teacherAssessments, setTeacherAssessments] = useState([])
  const [resultsMessage, setResultsMessage] = useState('')
  const [resultsError, setResultsError] = useState('')
  const [resourceError, setResourceError] = useState('')
  const [resourceMessage, setResourceMessage] = useState('')

  async function loadDashboard() {
    setDashboardLoading(true)
    setDashboardError('')
    try {
      const data = await api('/dashboard')
      setDashboard(data)
      await viewTimetableDate(selectedTimetableDate)
    } catch (error) {
      setDashboardError(error.message)
    } finally {
      setDashboardLoading(false)
    }
  }

  async function viewTimetableDate(date) {
    setTimetableError('')
    try {
      const data = await api(`/timetable?date=${encodeURIComponent(date)}`)
      setTimetableEntries(data.entries)
    } catch (error) {
      setTimetableError(error.message)
      setTimetableEntries([])
    }
  }

  async function loadMessages() {
    const data = await api('/messages')
    setMessages(data.messages)
  }

  async function loadUsers() {
    const [data, catalogData] = await Promise.all([
      api('/admin/users'),
      api('/catalog'),
    ])
    setManagedUsers(data.users)
    setAdminCatalog(catalogData)
  }

  useEffect(() => {
    loadDashboard()
  }, [])

  useEffect(() => {
    if (active === 'Communication') loadMessages()
    if (active === 'Learners' || active === 'Teachers' || active === 'Class management'
      || (active === 'Timetable' && user.role === 'admin')) loadUsers()
  }, [active, user.role])

  const selectedTeacherAssignment = dashboard?.teacherAssignments.find(
    (assignment) => `${assignment.grade}:${assignment.subject_id}` === selectedSubjectKey,
  ) || dashboard?.teacherAssignments[0]
  const attendanceClassOptions = user.role === 'teacher'
    ? dashboard?.teacherAssignments || []
    : attendanceCatalog.grades.flatMap((grade) => attendanceCatalog.subjects.map((subject) => ({
        grade,
        subject_id: subject.id,
        subject_name: subject.name,
      })))
  const selectedAttendanceClass = attendanceClassOptions.find(
    (item) => `${item.grade}:${item.subject_id}` === selectedAttendanceClassKey,
  ) || attendanceClassOptions[0]
  const attendanceRosterRequestKey = selectedAttendanceClass
    ? `${selectedAttendanceClass.grade}:${selectedAttendanceClass.subject_id}:${attendanceDate}`
    : ''
  const attendanceRosterIsCurrent = attendanceRosterKey === attendanceRosterRequestKey
  const attendanceLoading = active === 'Attendance' && !attendanceError && (user.role === 'learner'
    ? !learnerAttendanceLoaded
    : Boolean(attendanceRosterRequestKey && attendanceRosterKey !== attendanceRosterRequestKey))
  const selectedScheduleTeacher = managedUsers.find((item) => String(item.id) === scheduleTeacherId)
  const currentAssessmentAssignment = selectedTeacherAssignment
    ? `${selectedTeacherAssignment.grade}:${selectedTeacherAssignment.subject_id}`
    : ''

  useEffect(() => {
    if (active !== 'Subject workspace' || user.role !== 'teacher' || !currentAssessmentAssignment) return
    const [grade, subjectId] = currentAssessmentAssignment.split(':')
    api(`/teacher/learners?grade=${encodeURIComponent(grade)}&subjectId=${subjectId}`)
      .then((data) => setAssessmentLearners(data.learners))
      .catch((error) => setResultsError(error.message))
    api('/teacher/assessments')
      .then((data) => setTeacherAssessments(data.assessments))
      .catch((error) => setResultsError(error.message))
  }, [active, currentAssessmentAssignment, user.role])

  useEffect(() => {
    if (active !== 'Attendance') return
    let cancelled = false
    if (user.role === 'learner') {
      api('/attendance')
        .then((data) => {
          if (!cancelled) {
            setLearnerAttendance(data.records)
            setLearnerAttendanceLoaded(true)
          }
        })
        .catch((error) => {
          if (!cancelled) {
            setAttendanceError(error.message)
            setLearnerAttendanceLoaded(true)
          }
        })
    } else if (user.role === 'admin' && !attendanceCatalog.grades.length) {
      api('/catalog')
        .then((data) => {
          if (!cancelled) setAttendanceCatalog(data)
        })
        .catch((error) => {
          if (!cancelled) setAttendanceError(error.message)
        })
    }
    return () => { cancelled = true }
  }, [active, user.role, attendanceCatalog.grades.length])

  useEffect(() => {
    if (active !== 'Attendance' || user.role === 'learner') return
    if (!attendanceRosterRequestKey) return
    let cancelled = false
    const [grade, subjectId, sessionDate] = attendanceRosterRequestKey.split(':')
    const query = new URLSearchParams({
      grade,
      subjectId,
      sessionDate,
    })
    api(`/attendance?${query}`)
      .then((data) => {
        if (cancelled) return
        setAttendanceLearners(data.learners)
        setAttendanceStatuses(Object.fromEntries(data.learners.map((learner) => [learner.id, learner.status || ''])))
        setAttendanceRosterKey(attendanceRosterRequestKey)
      })
      .catch((error) => {
        if (cancelled) return
        setAttendanceError(error.message)
      })
    return () => { cancelled = true }
  }, [active, user.role, attendanceRosterRequestKey])

  function navigateTo(label) {
    if (label === 'Attendance') {
      setAttendanceError('')
      setAttendanceMessage('')
    }
    setActive(label)
  }

  async function logout() {
    await api('/auth/logout', { method: 'POST', body: '{}' })
    onLogout()
  }

  async function createUser(event) {
    event.preventDefault()
    const role = active === 'Teachers' ? 'teacher' : 'learner'
    await api('/admin/users', {
      method: 'POST',
      body: JSON.stringify({
        name: newUserName,
        email: newUserEmail,
        password: newUserPassword,
        role,
        grade: newUserGrade,
        subjects: role === 'learner' ? dashboard.subjects.map((subject) => subject.id) : [],
        assignments: role === 'teacher' ? newTeacherAssignments : [],
      }),
    })
    setNewUserName('')
    setNewUserEmail('')
    setNewUserPassword('')
    setNewTeacherAssignments([])
    loadUsers()
  }

  async function createSchedule(event) {
    event.preventDefault()
    setScheduleError('')
    setScheduleMessage('')
    const [grade, subjectId] = scheduleAssignment.split(':')
    try {
      await api('/admin/timetable', {
        method: 'POST',
        body: JSON.stringify({
          teacherId: Number(scheduleTeacherId),
          subjectId: Number(subjectId),
          grade,
          sessionDate: scheduleDate,
          startTime: scheduleStart,
          room: scheduleRoom,
        }),
      })
      setScheduleRoom('')
      setScheduleMessage('Weekly Saturday session added to the teacher and learner timetables.')
      setSelectedTimetableDate(scheduleDate)
      viewTimetableDate(scheduleDate)
      loadDashboard()
    } catch (error) {
      setScheduleError(error.message)
    }
  }

  function toggleTeacherAssignment(grade, subjectId, checked) {
    const key = `${grade}:${subjectId}`
    setNewTeacherAssignments((current) => checked
      ? [...current, { grade, subjectId }]
      : current.filter((assignment) => `${assignment.grade}:${assignment.subjectId}` !== key))
  }

  function selectSubjectTab(tab) {
    setSubjectTab(tab)
    setResourceTitle('')
    setResourceDescription('')
    setResourceUrl('')
    setResourceFile(null)
    setResourceError('')
    setResourceMessage('')
    setAssessmentTitle('')
    setAssessmentMarks({})
    setResultsCsv(null)
    setResultsMode('manual')
    setResultsError('')
    setResultsMessage('')
  }

  async function sendMessage(event) {
    event.preventDefault()
    await api('/messages', { method: 'POST', body: JSON.stringify({ body: messageBody }) })
    setMessageBody('')
    loadMessages()
  }

  async function publishResource(event) {
    event.preventDefault()
    setResourceError('')
    setResourceMessage('')
    if (!selectedTeacherAssignment) return
    const { grade, subject_id: subjectId } = selectedTeacherAssignment
    const formData = new FormData()
    formData.append('title', resourceTitle)
    formData.append('description', resourceDescription)
    formData.append('subjectId', subjectId)
    formData.append('grade', grade)
    formData.append('type', subjectTab === 'past-papers' ? 'past_paper' : resourceType)
    if (resourceUrl.trim()) formData.append('url', resourceUrl.trim())
    if (resourceFile) formData.append('file', resourceFile)
    try {
      await api('/resources', { method: 'POST', body: formData })
      setResourceTitle('')
      setResourceDescription('')
      setResourceUrl('')
      setResourceFile(null)
      const fileInput = document.getElementById('resource-file')
      if (fileInput) fileInput.value = ''
      setResourceMessage('Resource published to the selected class.')
      loadDashboard()
    } catch (error) {
      setResourceError(error.message)
    }
  }

  async function submitAssessment(event) {
    event.preventDefault()
    setResultsError('')
    setResultsMessage('')
    const [grade, subjectId] = currentAssessmentAssignment.split(':')
    try {
      let payload
      if (resultsCsv) {
        payload = new FormData()
        payload.append('title', assessmentTitle)
        payload.append('grade', grade)
        payload.append('subjectId', subjectId)
        payload.append('totalMarks', assessmentTotal)
        payload.append('assessmentDate', assessmentDate)
        payload.append('resultsFile', resultsCsv)
      } else {
        const results = assessmentLearners
          .filter((learner) => assessmentMarks[learner.id] !== undefined && assessmentMarks[learner.id] !== '')
          .map((learner) => ({ learnerId: learner.id, marks: assessmentMarks[learner.id] }))
        payload = JSON.stringify({
          title: assessmentTitle,
          grade,
          subjectId: Number(subjectId),
          totalMarks: Number(assessmentTotal),
          assessmentDate,
          results,
        })
      }
      const saved = await api('/assessments', { method: 'POST', body: payload })
      setResultsMessage(`Saved ${saved.resultsCount} learner result${saved.resultsCount === 1 ? '' : 's'}.`)
      setAssessmentTitle('')
      setAssessmentMarks({})
      setResultsCsv(null)
      setResultsMode('manual')
      const fileInput = document.getElementById('results-csv')
      if (fileInput) fileInput.value = ''
      const data = await api('/teacher/assessments')
      setTeacherAssessments(data.assessments)
    } catch (error) {
      setResultsError(error.message)
    }
  }

  async function submitAttendance(event) {
    event.preventDefault()
    setAttendanceError('')
    setAttendanceMessage('')
    if (!selectedAttendanceClass || !attendanceRosterIsCurrent) return
    setAttendanceSaving(true)
    try {
      const data = await api('/attendance', {
        method: 'POST',
        body: JSON.stringify({
          grade: selectedAttendanceClass.grade,
          subjectId: selectedAttendanceClass.subject_id,
          sessionDate: attendanceDate,
          records: attendanceLearners.map((learner) => ({
            learnerId: learner.id,
            status: attendanceStatuses[learner.id],
          })),
        }),
      })
      setAttendanceMessage(`Saved attendance for ${data.recordsCount} learner${data.recordsCount === 1 ? '' : 's'}.`)
    } catch (error) {
      setAttendanceError(error.message)
    } finally {
      setAttendanceSaving(false)
    }
  }

  async function publishAnnouncement(event) {
    event.preventDefault()
    await api('/announcements', {
      method: 'POST',
      body: JSON.stringify({ title: announcementTitle, body: announcementBody }),
    })
    setAnnouncementTitle('')
    setAnnouncementBody('')
    loadDashboard()
  }

  if (dashboardLoading) {
    return <main className="loading-screen"><div className="brand-mark">WS</div><p>Loading workspace…</p></main>
  }

  if (dashboardError || !dashboard) {
    return (
      <main className="loading-screen">
        <div className="brand-mark">WS</div>
        <h2>We couldn’t load your workspace</h2>
        <p>{dashboardError || 'Please try again.'}</p>
        <div className="workspace-recovery">
          <button type="button" onClick={loadDashboard}>Try again</button>
          <button type="button" onClick={logout}>Sign out</button>
        </div>
      </main>
    )
  }

  const learnerLinks = [
    ['Overview', 'grid'],
    ['My subjects', 'book'],
    ['Timetable', 'calendar'],
    ['Attendance', 'attendance'],
    ['Resources', 'book'],
    ['Reports', 'reports'],
    ['Quizzes', 'quiz'],
    ['Results', 'attendance'],
  ]
  const teacherLinks = [
    ['Overview', 'grid'],
    ['My subjects', 'book'],
    ['Timetable', 'calendar'],
    ['Attendance', 'attendance'],
    ['Reports', 'reports'],
    ['Class management', 'users'],
    ['Communication', 'message'],
  ]
  const adminLinks = [
    ['Overview', 'grid'],
    ['Learners', 'users'],
    ['Teachers', 'users'],
    ['Subjects', 'book'],
    ['Timetable', 'calendar'],
    ['Attendance', 'attendance'],
    ['Reports', 'reports'],
    ['Audit log', 'history'],
    ['Communication', 'message'],
  ]
  const links = user.role === 'admin' ? adminLinks : user.role === 'teacher' ? teacherLinks : learnerLinks

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="school-name">
          <div className="brand-mark small">WS</div>
          <div><strong>Weekend School</strong><span>Learning platform</span></div>
        </div>
        <nav>
          {links.map(([label, icon]) => (
            <button
              type="button"
              className={active === label ? 'active' : ''}
              onClick={() => navigateTo(label)}
              key={label}
            >
              <Icon name={icon} /> {label}
            </button>
          ))}
        </nav>
        <button className="logout" type="button" onClick={logout}>Sign out</button>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <p>{new Date().toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
            <h1>
              {active === 'Subject workspace' && selectedTeacherAssignment
                ? `${selectedTeacherAssignment.subject_name} · ${selectedTeacherAssignment.grade}`
                : active}
            </h1>
          </div>
          <div className="profile">
            <span>{user.name.split(' ').map((word) => word[0]).join('').slice(0, 2)}</span>
            <div><strong>{user.name}</strong><small>{user.role}</small></div>
          </div>
        </header>

        {active === 'Overview' && (
          <div className="dashboard">
            <section className="welcome-card">
              <div>
                <p>Good day, {user.name.split(' ')[0]}</p>
                <h2>{user.role === 'learner' ? 'Ready for your next lesson?' : 'Your learning community is active.'}</h2>
              </div>
              <div className="term-progress"><span>Term progress</span><strong>62%</strong></div>
            </section>

            <div className="stat-grid">
              <article><span>Subjects</span><strong>{dashboard.subjects.length}</strong><small>{user.role === 'learner' ? 'enrolled' : 'assigned'}</small></article>
              <article><span>Attendance</span><strong>{dashboard.attendance.find((item) => item.status === 'present')?.count || 0}</strong><small>present sessions</small></article>
              <article><span>Learning items</span><strong>{dashboard.resources.length}</strong><small>available now</small></article>
            </div>

            <div className="dashboard-grid">
              <section className="panel">
                <div className="panel-heading"><h3>Today & upcoming</h3><span>{dashboard.upcomingTimetable.length} sessions</span></div>
                {dashboard.upcomingTimetable.length ? dashboard.upcomingTimetable.map((item) => (
                  <div className="list-row" key={`${item.id}:${item.session_date}`}>
                    <time>{item.start_time}</time>
                    <div><strong>{item.subject_name}</strong><small>{item.grade} · {item.room || 'Room not set'}</small></div>
                    <span>{item.session_date === todayDate() ? 'Today' : formatShortTimetableDate(item.session_date)}</span>
                  </div>
                )) : <p className="empty">No sessions are scheduled yet. Your administrator’s weekly Saturday schedule will appear here.</p>}
              </section>

              <section className="panel">
                <div className="panel-heading"><h3>Announcements</h3></div>
                {dashboard.announcements.map((item) => (
                  <article className="announcement" key={item.id}>
                    <strong>{item.title}</strong>
                    <p>{item.body}</p>
                    <small>{item.author_name}</small>
                  </article>
                ))}
              </section>
            </div>

            {user.role === 'learner' && (
              <section className="panel resources-panel">
                <div className="panel-heading"><h3>Learning resources</h3><span>{dashboard.resources.length} resources</span></div>
                {dashboard.resources.map((item) => (
                  <div className="shared-resource" key={item.id}>
                    <div className="resource-row">
                      <span className="resource-type">{item.type.replace('_', ' ')}</span>
                      <div><strong>{item.title}</strong><small>{item.subject_name} · {item.author_name}</small></div>
                      <div className="resource-actions">
                        {item.file_key && <a href={`/api/files/${item.file_key}`}>Download</a>}
                        {item.url && <a href={item.url} target="_blank" rel="noreferrer">Open link</a>}
                      </div>
                    </div>
                    <ResourcePreview resource={item} />
                    </div>
                ))}
                {!dashboard.resources.length && <p className="empty">No learning content has been shared with your classes yet.</p>}
              </section>
            )}
          </div>
        )}

        {active === 'My subjects' && (
          <div className="simple-grid">
            {user.role === 'teacher'
              ? dashboard.teacherAssignments.map((assignment) => (
                  <article className="subject-card" key={`${assignment.grade}:${assignment.subject_id}`}>
                    <span>{assignment.subject_name.slice(0, 1)}</span>
                    <h3>{assignment.subject_name}</h3>
                    <p>{assignment.grade}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSubjectKey(`${assignment.grade}:${assignment.subject_id}`)
                        setSubjectTab('content')
                        setResourceTitle('')
                        setResourceDescription('')
                        setResourceUrl('')
                        setResourceFile(null)
                        setAssessmentTitle('')
                        setAssessmentMarks({})
                        setResultsCsv(null)
                        setResultsMode('manual')
                        setResultsError('')
                        setResultsMessage('')
                        setActive('Subject workspace')
                      }}
                    >
                      Open subject
                    </button>
                  </article>
                ))
              : dashboard.subjects.map((subject) => (
                  <article className="subject-card" key={subject.id}>
                    <span>{subject.name.slice(0, 1)}</span>
                    <h3>{subject.name}</h3>
                    <p>{user.grade || 'Assigned subject'}</p>
                    <button type="button">Open subject</button>
                  </article>
                ))}
          </div>
        )}

        {active === 'Timetable' && user.role !== 'admin' && (
          <>
            <section className="panel full-panel">
              <div className="panel-heading"><h3>Today & upcoming</h3><span>{dashboard.upcomingTimetable.length} sessions</span></div>
              {dashboard.upcomingTimetable.map((item) => (
                <div className="list-row" key={`${item.id}:${item.session_date}`}>
                  <time>{item.start_time}–{item.end_time}</time>
                  <div><strong>{item.subject_name}</strong><small>{item.grade} · {item.room || 'Room not set'}</small></div>
                  <span>{item.session_date === todayDate() ? 'Today' : formatShortTimetableDate(item.session_date)}</span>
                </div>
              ))}
              {!dashboard.upcomingTimetable.length && <p className="empty">No sessions are scheduled yet. Your administrator’s weekly Saturday schedule will appear here.</p>}
            </section>
            <section className="panel full-panel">
              <div className="panel-heading">
                <h3>Selected date</h3>
                <label className="date-filter">Select date
                  <input
                    type="date"
                    value={selectedTimetableDate}
                    onChange={(event) => {
                      setSelectedTimetableDate(event.target.value)
                      viewTimetableDate(event.target.value)
                    }}
                  />
                </label>
              </div>
              <p className="form-hint">{formatTimetableDate(selectedTimetableDate)} · Classes repeat weekly on Saturdays.</p>
              {timetableError && <p className="form-error">{timetableError}</p>}
              {timetableEntries.map((item) => (
                <div className="list-row" key={item.id}>
                  <time>{item.start_time}–{item.end_time}</time>
                  <div><strong>{item.subject_name}</strong><small>{item.grade} · {item.room || 'Room not set'}</small></div>
                  <span>{item.teacher_name || 'Class'}</span>
                </div>
              ))}
              {!timetableEntries.length && !timetableError && <p className="empty">No classes are scheduled for this date. Check an upcoming Saturday or ask your administrator to set the timetable.</p>}
            </section>
          </>
        )}

        {active === 'Timetable' && user.role === 'admin' && (
          <div className="schedule-layout">
            <form className="panel form-panel" onSubmit={createSchedule}>
              <h3>Schedule a class</h3>
              <p className="form-hint">Sessions repeat weekly from the selected Saturday and appear on the teacher’s and enrolled learners’ timetables.</p>
              <label>
                Teacher
                <select
                  value={scheduleTeacherId}
                  onChange={(event) => {
                    setScheduleTeacherId(event.target.value)
                    setScheduleAssignment('')
                    setScheduleError('')
                  }}
                  required
                >
                  <option value="">Select a teacher</option>
                  {managedUsers.filter((item) => item.role === 'teacher').map((teacher) => (
                    <option value={teacher.id} key={teacher.id}>{teacher.name}</option>
                  ))}
                </select>
              </label>
              <label>
                Grade and subject
                <select value={scheduleAssignment} onChange={(event) => setScheduleAssignment(event.target.value)} required>
                  <option value="">Select an assigned class</option>
                  {(selectedScheduleTeacher?.assignments || []).map((assignment) => (
                    <option key={`${assignment.grade}:${assignment.subject_id}`} value={`${assignment.grade}:${assignment.subject_id}`}>
                      {assignment.grade} · {assignment.subject_name}
                    </option>
                  ))}
                </select>
              </label>
              <label>First Saturday<input type="date" min={todayDate()} value={scheduleDate} onChange={(event) => setScheduleDate(event.target.value)} required /></label>
              <div className="assessment-meta">
                <label>Class time
                  <select value={scheduleStart} onChange={(event) => setScheduleStart(event.target.value)} required>
                    {CLASS_TIME_SLOTS.map((slot) => (
                      <option key={slot.start} value={slot.start}>{slot.start}–{slot.end}</option>
                    ))}
                  </select>
                </label>
                <span className="form-hint">2 hours · 10-minute breaks · lunch 11:00–12:00</span>
              </div>
              <label>Room (optional)<input value={scheduleRoom} onChange={(event) => setScheduleRoom(event.target.value)} maxLength="80" placeholder="e.g. Room A" /></label>
              {scheduleError && <p className="form-error">{scheduleError}</p>}
              {scheduleMessage && <p className="form-success">{scheduleMessage}</p>}
              <button className="primary-button" type="submit">Add to timetables</button>
            </form>

            <section className="panel schedule-list">
              <div className="panel-heading">
                <h3>Today & upcoming</h3>
                <label className="date-filter">Select date
                  <input
                    type="date"
                    value={selectedTimetableDate}
                    onChange={(event) => {
                      setSelectedTimetableDate(event.target.value)
                      viewTimetableDate(event.target.value)
                    }}
                  />
                </label>
              </div>
              <p className="form-hint">{formatTimetableDate(selectedTimetableDate)}</p>
              {timetableError && <p className="form-error">{timetableError}</p>}
              {timetableEntries.map((item) => (
                <div className="list-row" key={item.id}>
                  <time>{item.start_time}–{item.end_time}</time>
                  <div><strong>{item.grade} · {item.subject_name}</strong><small>{item.teacher_name} · {item.room || 'Room not set'}</small></div>
                  <span>Weekly</span>
                </div>
              ))}
              {!timetableEntries.length && !timetableError && <p className="empty">No sessions are scheduled for this date. Newly scheduled weekly classes will appear here.</p>}
            </section>
          </div>
        )}

        {active === 'Resources' && (
          <section className="panel full-panel">
            <div className="panel-heading"><h3>My learning resources</h3></div>
            {dashboard.resources.map((item) => (
              <div className="shared-resource" key={item.id}>
                <div className="resource-row">
                  <span className="resource-type">{item.type.replace('_', ' ')}</span>
                  <div><strong>{item.title}</strong><small>{item.description || `${item.subject_name} · ${item.author_name}`}</small></div>
                  <div className="resource-actions">
                    {item.file_key && <a href={`/api/files/${item.file_key}`}>Download</a>}
                    {item.url && <a href={item.url} target="_blank" rel="noreferrer">Open link</a>}
                  </div>
                </div>
                <ResourcePreview resource={item} />
              </div>
            ))}
            {!dashboard.resources.length && <p className="empty">No learning resources are available for your enrolled subjects yet.</p>}
          </section>
        )}

        {active === 'Quizzes' && (
          <section className="panel full-panel quiz-empty">
            <span>?</span>
            <h3>No quiz assigned yet</h3>
            <p>Your teacher will make quizzes visible after the lesson topic is covered.</p>
          </section>
        )}

        {active === 'Attendance' && (
          <section className="panel full-panel">
            <div className="panel-heading">
              <h3>{user.role === 'learner' ? 'Attendance history' : 'Mark attendance'}</h3>
              {user.role === 'learner' && <span>{learnerAttendance.length} sessions</span>}
            </div>
            {user.role === 'learner' ? (
              <>
                {attendanceError && <p className="form-error attendance-feedback">{attendanceError}</p>}
                {attendanceLoading ? <p className="empty">Loading your attendance history…</p> : learnerAttendance.length ? learnerAttendance.map((record) => (
                  <div className="list-row" key={record.id}>
                    <time>{formatShortTimetableDate(record.session_date)}</time>
                    <div><strong>{record.subject_name}</strong><small>{record.session_date}</small></div>
                    <span className={`attendance-badge ${record.status}`}>{record.status}</span>
                  </div>
                )) : !attendanceError && <p className="empty">No attendance records yet.</p>}
              </>
            ) : (
              <form className="attendance-form" onSubmit={submitAttendance}>
                <div className="attendance-controls">
                  <label>
                    Grade and subject
                    <select
                      value={selectedAttendanceClass ? `${selectedAttendanceClass.grade}:${selectedAttendanceClass.subject_id}` : ''}
                      onChange={(event) => {
                        setAttendanceError('')
                        setAttendanceMessage('')
                        setSelectedAttendanceClassKey(event.target.value)
                      }}
                      required
                      disabled={!attendanceClassOptions.length}
                    >
                      <option value="">Select a class</option>
                      {attendanceClassOptions.map((item) => (
                        <option key={`${item.grade}:${item.subject_id}`} value={`${item.grade}:${item.subject_id}`}>
                          {item.grade} · {item.subject_name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Session date
                    <input
                      type="date"
                      value={attendanceDate}
                      onChange={(event) => {
                        setAttendanceError('')
                        setAttendanceMessage('')
                        setAttendanceDate(event.target.value)
                      }}
                      required
                    />
                  </label>
                </div>
                <p className="form-hint">
                  {user.role === 'teacher'
                    ? 'Only learners enrolled in your assigned grade and subject are listed.'
                    : 'Only learners enrolled in the selected grade and subject are listed.'}
                </p>
                {attendanceError && <p className="form-error">{attendanceError}</p>}
                {attendanceMessage && <p className="form-success">{attendanceMessage}</p>}
                {attendanceLoading ? <p className="empty">Loading enrolled learners…</p> : (
                  <>
                    <div className="attendance-roster">
                      <div className="attendance-roster-heading">
                        <strong>Enrolled learners</strong>
                        <span>{attendanceRosterIsCurrent ? attendanceLearners.length : 0} learners</span>
                      </div>
                        {selectedAttendanceClass && attendanceRosterIsCurrent && attendanceLearners.map((learner) => (
                        <div className="attendance-entry" key={learner.id}>
                          <div className="attendance-learner">
                            <strong>{learner.name}</strong>
                            <small>{learner.email}</small>
                          </div>
                          <div className="attendance-statuses" role="group" aria-label={`Attendance status for ${learner.name}`}>
                            {ATTENDANCE_STATUSES.map((status) => (
                              <button
                                type="button"
                                className={`attendance-choice ${status}${attendanceStatuses[learner.id] === status ? ' selected' : ''}`}
                                aria-pressed={attendanceStatuses[learner.id] === status}
                                key={status}
                                onClick={() => {
                                  setAttendanceStatuses((current) => ({ ...current, [learner.id]: status }))
                                  setAttendanceMessage('')
                                }}
                              >
                                {status}
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                    {!attendanceLearners.length && selectedAttendanceClass && attendanceRosterIsCurrent && !attendanceError
                      && <p className="empty">No learners are enrolled in this grade and subject yet.</p>}
                    {!attendanceLearners.length && !selectedAttendanceClass
                      && <p className="empty">{user.role === 'teacher' ? 'No teaching assignments are available for attendance.' : 'Select a class to load its learners.'}</p>}
                    <button
                      className="primary-button"
                      type="submit"
                      disabled={attendanceSaving || attendanceLoading || Boolean(attendanceError)
                        || !selectedAttendanceClass || !attendanceRosterIsCurrent || !attendanceLearners.length
                        || attendanceLearners.some((learner) => !attendanceStatuses[learner.id])}
                    >
                      {attendanceSaving ? 'Saving attendance…' : 'Save attendance'}
                    </button>
                  </>
                )}
              </form>
            )}
          </section>
        )}

        {active === 'Reports' && <Reports user={user} dashboard={dashboard} />}

        {active === 'Audit log' && user.role === 'admin' && <AuditLog request={api} />}

        {active === 'Results' && user.role === 'learner' && (
          <section className="panel full-panel">
            <div className="panel-heading"><h3>Written test results</h3><span>{dashboard.assessmentResults.length} results</span></div>
            {dashboard.assessmentResults.length ? dashboard.assessmentResults.map((result) => (
              <article className="result-row" key={result.id}>
                <div>
                  <strong>{result.title}</strong>
                  <small>{result.subject_name} · {result.grade} · {result.assessment_date}</small>
                  {result.feedback && <p>{result.feedback}</p>}
                </div>
                <div className="result-score">
                  <strong>{result.marks}<span> / {result.total_marks}</span></strong>
                  <small>{Math.round((result.marks / result.total_marks) * 100)}%</small>
                </div>
              </article>
            )) : <p className="empty">Your teacher has not published any test results yet.</p>}
          </section>
        )}

        {user.role === 'admin' && (active === 'Learners' || active === 'Teachers' || active === 'Subjects') && (
          <div className="management-grid">
            {(active === 'Learners' || active === 'Teachers') && (
              <>
                <form className="panel form-panel" onSubmit={createUser}>
                  <h3>Create {active === 'Learners' ? 'learner' : 'teacher'} account</h3>
                  <label>Full name<input value={newUserName} onChange={(event) => setNewUserName(event.target.value)} required /></label>
                  <label>Email address<input type="email" value={newUserEmail} onChange={(event) => setNewUserEmail(event.target.value)} required /></label>
                  <label>Temporary password<input type="password" value={newUserPassword} onChange={(event) => setNewUserPassword(event.target.value)} minLength="10" required /></label>
                  {active === 'Learners' ? (
                    <label>
                      Grade
                      <select value={newUserGrade} onChange={(event) => setNewUserGrade(event.target.value)}>
                        {adminCatalog.grades.map((grade) => <option key={grade}>{grade}</option>)}
                      </select>
                    </label>
                  ) : (
                    <fieldset className="assignment-picker">
                      <legend>Teaching assignments — choose grade and subject pairs</legend>
                      {adminCatalog.grades.map((grade) => (
                        <div className="assignment-grade" key={grade}>
                          <strong>{grade}</strong>
                          <div>
                            {adminCatalog.subjects.map((subject) => {
                              const checked = newTeacherAssignments.some((item) => item.grade === grade && item.subjectId === subject.id)
                              return (
                                <label key={subject.id}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(event) => toggleTeacherAssignment(grade, subject.id, event.target.checked)}
                                  />
                                  {subject.name}
                                </label>
                              )
                            })}
                          </div>
                        </div>
                      ))}
                    </fieldset>
                  )}

                  <button className="primary-button" type="submit">Create account</button>
                </form>
                <section className="panel user-table">
                  <div className="panel-heading"><h3>Accounts</h3><span>{managedUsers.filter((item) => item.role === (active === 'Learners' ? 'learner' : 'teacher')).length} accounts</span></div>
                  {managedUsers
                    .filter((item) => item.role === (active === 'Learners' ? 'learner' : 'teacher'))
                    .map((item) => (
                      <div className="list-row" key={item.id}>
                        <time>{item.grade || 'Teacher'}</time>
                        <div><strong>{item.name}</strong><small>{item.email}{item.role === 'teacher' && item.assignments.length ? ` · ${item.assignments.map((assignment) => `${assignment.grade} ${assignment.subject_name}`).join(', ')}` : ''}</small></div>
                        <span>{item.role}</span>
                      </div>
                    ))}
                </section>
              </>
            )}
            {active === 'Subjects' && (
              <form className="panel form-panel" onSubmit={publishAnnouncement}>
                <h3>Post a school announcement</h3>
                <label>Title<input value={announcementTitle} onChange={(event) => setAnnouncementTitle(event.target.value)} required /></label>
                <label>Message<textarea value={announcementBody} onChange={(event) => setAnnouncementBody(event.target.value)} required /></label>
                <button className="primary-button" type="submit">Publish announcement</button>
              </form>
            )}
          </div>
        )}

        {active === 'Class management' && user.role === 'admin' && (
          <ClassManagement users={managedUsers} catalog={adminCatalog} onSaved={loadUsers} />
        )}

        {active === 'Subject workspace' && user.role === 'teacher' && selectedTeacherAssignment && (
          <section className="subject-workspace">
            <button className="back-link" type="button" onClick={() => setActive('My subjects')}>← Back to my subjects</button>
            <div className="subject-workspace-heading">
              <p>{selectedTeacherAssignment.grade}</p>
              <h2>{selectedTeacherAssignment.subject_name}</h2>
            </div>
            <div className="subject-tabs" role="tablist" aria-label="Subject tools">
              <button type="button" className={subjectTab === 'content' ? 'active' : ''} onClick={() => selectSubjectTab('content')}>Learning content</button>
              <button type="button" className={subjectTab === 'past-papers' ? 'active' : ''} onClick={() => selectSubjectTab('past-papers')}>Past papers</button>
              <button type="button" className={subjectTab === 'results' ? 'active' : ''} onClick={() => selectSubjectTab('results')}>Written-test results</button>
            </div>

            {subjectTab === 'content' && (
              <div className="subject-content-layout">
                <form className="panel form-panel" onSubmit={publishResource}>
                  <h3>Share content with {selectedTeacherAssignment.grade}</h3>
                  <p className="form-hint">Only learners enrolled in this subject and grade can access the content.</p>
                  <label>Title<input value={resourceTitle} onChange={(event) => setResourceTitle(event.target.value)} required /></label>
                  <label>Description<textarea value={resourceDescription} onChange={(event) => setResourceDescription(event.target.value)} /></label>
                  <label>
                    Resource type
                    <select value={resourceType} onChange={(event) => setResourceType(event.target.value)}>
                      <option value="lesson">Lesson notes</option>
                      <option value="homework">Homework</option>
                      <option value="classwork">Classwork</option>
                      <option value="video">Video tutorial</option>
                    </select>
                  </label>
                  <label>Attach file (PDF, image, or MP4 video; up to 100 MB)
                    <input id="resource-file" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.mp4,application/pdf,image/jpeg,image/png,image/webp,video/mp4" onChange={(event) => setResourceFile(event.target.files?.[0] || null)} />
                  </label>
                  <label>YouTube or other resource link
                    <input type="url" value={resourceUrl} onChange={(event) => setResourceUrl(event.target.value)} placeholder="https://…" />
                  </label>
                  {resourceError && <p className="form-error">{resourceError}</p>}
                  {resourceMessage && <p className="form-success">{resourceMessage}</p>}
                  <button className="primary-button" type="submit" disabled={!resourceFile && !resourceUrl.trim()}>Publish to this class</button>
                </form>
                <section className="panel subject-resource-list">
                  <div className="panel-heading"><h3>Shared content</h3></div>
                  {dashboard.resources
                    .filter((resource) => resource.grade === selectedTeacherAssignment.grade
                      && resource.subject_id === selectedTeacherAssignment.subject_id
                      && resource.type !== 'past_paper')
                    .map((resource) => (
                      <div className="shared-resource" key={resource.id}>
                        <div className="resource-row">
                          <span className="resource-type">{resource.type.replace('_', ' ')}</span>
                          <div><strong>{resource.title}</strong><small>{resource.description || resource.created_at}</small></div>
                          <div className="resource-actions">
                            {resource.file_key && <a href={`/api/files/${resource.file_key}`}>Download</a>}
                            {resource.url && <a href={resource.url} target="_blank" rel="noreferrer">Open link</a>}
                          </div>
                        </div>
                        <ResourcePreview resource={resource} />
                      </div>
                    ))}
                  {!dashboard.resources.some((resource) => resource.grade === selectedTeacherAssignment.grade
                    && resource.subject_id === selectedTeacherAssignment.subject_id
                    && resource.type !== 'past_paper')
                    && <p className="empty">No content has been shared in this subject yet.</p>}
                </section>
              </div>
            )}

            {subjectTab === 'past-papers' && (
              <div className="subject-content-layout">
                <form className="panel form-panel" onSubmit={publishResource}>
                  <h3>Add a past paper</h3>
                  <p className="form-hint">
                    Share an exam paper for {selectedTeacherAssignment.grade} {selectedTeacherAssignment.subject_name} learners.
                  </p>
                  <label>Paper title<input value={resourceTitle} onChange={(event) => setResourceTitle(event.target.value)} placeholder="e.g. 2025 June examination" required /></label>
                  <label>Notes<textarea value={resourceDescription} onChange={(event) => setResourceDescription(event.target.value)} placeholder="Exam session or revision guidance" /></label>
                  <label>Attach paper (PDF or image; up to 100 MB)
                    <input id="resource-file" type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => setResourceFile(event.target.files?.[0] || null)} />
                  </label>
                  <label>Paper link
                    <input type="url" value={resourceUrl} onChange={(event) => setResourceUrl(event.target.value)} placeholder="https://…" />
                  </label>
                  {resourceError && <p className="form-error">{resourceError}</p>}
                  {resourceMessage && <p className="form-success">{resourceMessage}</p>}
                  <button className="primary-button" type="submit" disabled={!resourceFile && !resourceUrl.trim()}>Publish past paper</button>
                </form>
                <section className="panel subject-resource-list">
                  <div className="panel-heading"><h3>Past papers for this subject</h3></div>
                  {dashboard.resources
                    .filter((resource) => resource.grade === selectedTeacherAssignment.grade
                      && resource.subject_id === selectedTeacherAssignment.subject_id
                      && resource.type === 'past_paper')
                    .map((resource) => (
                      <div className="shared-resource" key={resource.id}>
                        <div className="resource-row">
                          <span className="resource-type">past paper</span>
                          <div><strong>{resource.title}</strong><small>{resource.description || resource.created_at}</small></div>
                          <div className="resource-actions">
                            {resource.file_key && <a href={`/api/files/${resource.file_key}`}>Download</a>}
                            {resource.url && <a href={resource.url} target="_blank" rel="noreferrer">Open link</a>}
                          </div>
                        </div>
                        <ResourcePreview resource={resource} />
                      </div>
                    ))}
                  {!dashboard.resources.some((resource) => resource.grade === selectedTeacherAssignment.grade
                    && resource.subject_id === selectedTeacherAssignment.subject_id
                    && resource.type === 'past_paper')
                    && <p className="empty">No past papers have been shared for this subject yet.</p>}
                </section>
              </div>
            )}

            {subjectTab === 'results' && (
              <div className="results-layout">
                <form className="panel form-panel" onSubmit={submitAssessment}>
                  <h3>Upload written-test results</h3>
                  <p className="form-hint">{selectedTeacherAssignment.grade} · {selectedTeacherAssignment.subject_name}</p>
                  <label>Test name<input value={assessmentTitle} onChange={(event) => setAssessmentTitle(event.target.value)} placeholder="e.g. Algebra class test" required /></label>
                  <div className="assessment-meta">
                    <label>Total marks<input type="number" min="1" step="0.5" value={assessmentTotal} onChange={(event) => setAssessmentTotal(event.target.value)} required /></label>
                    <label>Test date<input type="date" value={assessmentDate} onChange={(event) => setAssessmentDate(event.target.value)} required /></label>
                  </div>
                  <div className="results-mode">
                    <label>
                      Enter marks per learner
                      <input type="radio" name="results-mode" checked={resultsMode === 'manual'} onChange={() => { setResultsMode('manual'); setResultsCsv(null) }} />
                    </label>
                    <label>
                      Import CSV
                      <input type="radio" name="results-mode" checked={resultsMode === 'csv'} onChange={() => setResultsMode('csv')} />
                    </label>
                  </div>
                  {resultsMode === 'csv' ? (
                    <label>
                      Results CSV (columns: email, marks, optional feedback)
                      <input id="results-csv" type="file" accept=".csv,text/csv" onChange={(event) => setResultsCsv(event.target.files?.[0] || null)} required />
                    </label>
                  ) : (
                    <div className="learner-marks">
                      <div className="marks-header"><strong>Enrolled learners</strong><small>{assessmentLearners.length} learners</small></div>
                      {assessmentLearners.map((learner) => (
                        <label className="mark-entry" key={learner.id}>
                          <span>{learner.name}<small>{learner.email}</small></span>
                          <input
                            type="number"
                            min="0"
                            max={assessmentTotal || undefined}
                            step="0.5"
                            placeholder="—"
                            aria-label={`Marks for ${learner.name}`}
                            value={assessmentMarks[learner.id] ?? ''}
                            onChange={(event) => setAssessmentMarks((current) => ({ ...current, [learner.id]: event.target.value }))}
                          />
                        </label>
                      ))}
                      {!assessmentLearners.length && <p className="empty">No learners enrolled in this grade and subject yet.</p>}
                    </div>
                  )}
                  {resultsError && <p className="form-error">{resultsError}</p>}
                  {resultsMessage && <p className="form-success">{resultsMessage}</p>}
                  <button className="primary-button" type="submit" disabled={resultsMode === 'manual' && !assessmentLearners.length}>
                    Save results and publish to learners
                  </button>
                </form>
                <section className="panel assessment-history">
                  <div className="panel-heading"><h3>Previous tests</h3></div>
                  {teacherAssessments
                    .filter((assessment) => assessment.grade === selectedTeacherAssignment.grade && assessment.subject_id === selectedTeacherAssignment.subject_id)
                    .map((assessment) => (
                      <article className="history-row" key={assessment.id}>
                        <strong>{assessment.title}</strong>
                        <small>{assessment.grade} · {assessment.subject_name} · {assessment.assessment_date}</small>
                        <span>{assessment.results_count} results · average {assessment.average_marks === null ? '—' : `${Number(assessment.average_marks).toFixed(1)} / ${assessment.total_marks}`}</span>
                      </article>
                    ))}
                  {!teacherAssessments.some((assessment) => assessment.grade === selectedTeacherAssignment.grade && assessment.subject_id === selectedTeacherAssignment.subject_id)
                    && <p className="empty">Tests for this subject will appear here.</p>}
                </section>
              </div>
            )}
          </section>
        )}

        {active === 'Communication' && (
          <section className="panel full-panel communication">
            <div className="panel-heading"><h3>Staff communication</h3></div>
            <div className="messages">
              {messages.map((message) => (
                <article key={message.id}>
                  <span>{message.sender_name[0]}</span>
                  <div><strong>{message.sender_name}</strong><p>{message.body}</p><small>{message.created_at}</small></div>
                </article>
              ))}
              {!messages.length && <p className="empty">No messages yet.</p>}
            </div>
            <form onSubmit={sendMessage}>
              <input value={messageBody} onChange={(event) => setMessageBody(event.target.value)} placeholder="Write a message…" required />
              <button type="submit">Send</button>
            </form>
          </section>
        )}
      </section>
    </main>
  )
}

function App() {
  const [user, setUser] = useState(null)
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    api('/auth/me')
      .then((data) => setUser(data.user))
      .catch(() => setUser(null))
      .finally(() => setChecking(false))
  }, [])

  if (checking) return <main className="loading-screen"><div className="brand-mark">WS</div><p>Checking your session…</p></main>
  return user ? <AppShell user={user} onLogout={() => setUser(null)} /> : <Login onLogin={setUser} />
}

export default App
