import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from './App.jsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  window.history.replaceState({}, '', '/')
})

function mockAuthApi({
  passwordRecoveryEnabled = true,
  demoAccountsEnabled = false,
  requestResponse,
  confirmResponse,
} = {}) {
  const fetchMock = vi.fn(async (url, options = {}) => {
    if (url === '/api/auth/me') return { ok: false, json: async () => ({ error: 'Sign in' }) }
    if (url === '/api/catalog') {
      return { ok: true, json: async () => ({ subjects: [], grades: ['Grade 10'] }) }
    }
    if (url === '/api/auth/providers') {
      return {
        ok: true,
        json: async () => ({
          googleEnabled: false,
          passwordRecoveryEnabled,
          demoAccountsEnabled,
        }),
      }
    }
    if (url === '/api/auth/password-reset/request') {
      return { ok: true, json: async () => requestResponse }
    }
    if (url === '/api/auth/password-reset/confirm') {
      return { ok: true, json: async () => confirmResponse }
    }
    throw new Error(`Unexpected request: ${url} ${options.method || 'GET'}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('password recovery UI', () => {
  it('submits a recovery request and displays the server response', async () => {
    const fetchMock = mockAuthApi({
      requestResponse: { message: 'If an account exists for that email, a reset link will be sent.' },
    })
    render(<App />)

    expect(await screen.findByRole('button', { name: 'Forgot password?' })).toBeTruthy()
    expect(screen.queryByText('Explore a demo account')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }))
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'learner@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))

    expect((await screen.findByRole('status')).textContent).toContain('If an account exists')
    const request = fetchMock.mock.calls.find(([url]) => url === '/api/auth/password-reset/request')
    expect(JSON.parse(request[1].body)).toEqual({ email: 'learner@example.com' })
  })

  it('reads the token from the URL fragment and submits a new password', async () => {
    window.history.replaceState({}, '', '/#reset=single-use-token')
    const fetchMock = mockAuthApi({
      confirmResponse: { message: 'Password updated. Sign in with your new password.' },
    })
    render(<React.StrictMode><App /></React.StrictMode>)

    expect(await screen.findByRole('heading', { name: 'Choose a new password' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'new-password-123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }))

    expect((await screen.findByRole('status')).textContent).toContain('Password updated.')
    await waitFor(() => {
      const request = fetchMock.mock.calls.find(([url]) => url === '/api/auth/password-reset/confirm')
      expect(JSON.parse(request[1].body)).toEqual({
        token: 'single-use-token',
        password: 'new-password-123',
      })
    })
    expect(window.location.hash).toBe('')
  })

  it('only shows demo login helpers when the backend enables local demo accounts', async () => {
    mockAuthApi({ demoAccountsEnabled: true })
    render(<App />)
    expect(await screen.findByText('Explore a demo account')).toBeTruthy()
  })
})
