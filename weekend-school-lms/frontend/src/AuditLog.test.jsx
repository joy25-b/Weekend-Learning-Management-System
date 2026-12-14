import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import axe from 'axe-core'
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import AuditLog from './AuditLog.jsx'

afterEach(cleanup)

describe('AuditLog', () => {
  it('renders entries accessibly and has no axe violations', async () => {
    const request = vi.fn().mockResolvedValue({
      logs: [{
        id: 8,
        actor_name: 'School Administrator',
        action: 'learner.enrollment.updated',
        entity_type: 'learner',
        entity_id: 14,
        created_at: '2026-12-12 08:15:00',
        details: { previousGrade: 'Grade 10', grade: 'Grade 11' },
      }],
    })
    const { container } = render(<AuditLog request={request} />)

    expect(await screen.findByText('learner enrollment updated')).toBeTruthy()
    expect(screen.getByRole('table', { name: 'Administrative changes, newest first' })).toBeTruthy()
    expect(screen.getByText('School Administrator')).toBeTruthy()

    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    })
    expect(results.violations.map(({ id }) => id)).toEqual([])
  })

  it('loads older entries using the oldest displayed id as a cursor', async () => {
    const newestPage = Array.from({ length: 50 }, (_, index) => ({
      id: 51 - index,
      actor_name: 'Admin',
      action: 'user.created',
      entity_type: 'learner',
      entity_id: index + 1,
      created_at: '2026-12-12 08:15:00',
      details: {},
    }))
    const request = vi.fn()
      .mockResolvedValueOnce({ logs: newestPage })
      .mockResolvedValueOnce({ logs: [{
        id: 1,
        actor_name: 'Admin',
        action: 'announcement.created',
        entity_type: 'announcement',
        entity_id: 1,
        created_at: '2026-12-11 08:15:00',
        details: {},
      }] })
    render(<AuditLog request={request} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Load older entries' }))

    expect(await screen.findByText('announcement created')).toBeTruthy()
    expect(request).toHaveBeenLastCalledWith('/admin/audit-logs?limit=50&beforeId=2')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load older entries' })).toBeNull())
  })
})
