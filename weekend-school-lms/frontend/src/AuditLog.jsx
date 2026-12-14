import React, { useEffect, useState } from 'react'

export default function AuditLog({ request }) {
  const [logs, setLogs] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    request('/admin/audit-logs?limit=50')
      .then((data) => {
        if (cancelled) return
        setLogs(data.logs)
        setHasMore(data.logs.length === 50)
      })
      .catch((requestError) => {
        if (!cancelled) setError(requestError.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [request])

  async function loadOlder() {
    const oldestId = logs.at(-1)?.id
    if (!oldestId) return
    setLoadingOlder(true)
    setError('')
    try {
      const data = await request(`/admin/audit-logs?limit=50&beforeId=${oldestId}`)
      setLogs((current) => [...current, ...data.logs])
      setHasMore(data.logs.length === 50)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setLoadingOlder(false)
    }
  }

  return (
    <section className="panel full-panel audit-log">
      <div className="panel-heading"><h3>Admin audit log</h3><span>Recent administrative changes</span></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {loading ? <p className="empty" role="status">Loading audit log…</p> : (
        <>
          {!logs.length && !error && <p className="empty">No administrative changes have been recorded.</p>}
          {logs.length > 0 && (
            <div className="report-table-wrap">
              <table className="report-table">
                <caption>Administrative changes, newest first</caption>
                <thead>
                  <tr><th scope="col">When</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Target</th><th scope="col">Change details</th></tr>
                </thead>
                <tbody>
                  {logs.map((log) => (
                    <tr key={log.id}>
                      <td><time>{log.created_at}</time></td>
                      <td>{log.actor_name}</td>
                      <td>{log.action.replaceAll('.', ' ')}</td>
                      <td>{log.entity_type}{log.entity_id ? ` #${log.entity_id}` : ''}</td>
                      <td className="audit-details">{JSON.stringify(log.details)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {hasMore && (
            <button className="secondary-button audit-load-more" type="button" onClick={loadOlder} disabled={loadingOlder}>
              {loadingOlder ? 'Loading…' : 'Load older entries'}
            </button>
          )}
        </>
      )}
    </section>
  )
}
