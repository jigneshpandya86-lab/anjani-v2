import React from 'react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
globalThis.React = React

const mockPeekLatestSharedRecord = vi.fn()
const mockClearLatestSharedRecord = vi.fn()
const mockProcessAiBillImage = vi.fn()
const mockToastSuccess = vi.fn()
const mockToastError = vi.fn()

let authStateCallback = null

vi.mock('react-hot-toast', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    Toaster: () => null,
    useToasterStore: () => ({ toasts: [] }),
    default: {
      ...actual.default,
      success: (...args) => mockToastSuccess(...args),
      error: (...args) => mockToastError(...args),
      dismiss: vi.fn(),
    },
  }
})

vi.mock('../firebase-config', () => ({
  db: { __mockDb: true },
  auth: { currentUser: { uid: 'admin-1', email: 'owner@anjani.test' } },
}))

vi.mock('firebase/auth', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    signOut: vi.fn(),
    onAuthStateChanged: (_auth, cb) => {
      authStateCallback = cb
      return () => {}
    },
  }
})

vi.mock('firebase/firestore', () => ({
  collection: (_db, name) => ({ path: name }),
  doc: (_db, ...segments) => ({ path: segments.join('/') }),
  getDocs: vi.fn(() => Promise.resolve({ docs: [] })),
  getDoc: vi.fn(() => Promise.resolve({ exists: () => false, data: () => ({}) })),
  getDocFromCache: vi.fn(() => Promise.resolve({ exists: () => false, data: () => ({}) })),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn(() => ({})),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  startAfter: vi.fn(),
  addDoc: vi.fn(),
  updateDoc: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  serverTimestamp: () => 'SERVER_TS',
  increment: (n) => n,
  deleteField: () => '__DELETE_FIELD__',
  Timestamp: { fromDate: (d) => d },
}))

vi.mock('../utils/pwaUpdate', () => ({
  subscribePwaUpdate: () => () => {},
  applyPendingPwaUpdate: vi.fn(),
}))

vi.mock('../utils/shareTargetUtils', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    peekLatestSharedRecord: (...args) => mockPeekLatestSharedRecord(...args),
    clearLatestSharedRecord: (...args) => mockClearLatestSharedRecord(...args),
  }
})

vi.mock('../utils/aiImageHelper', () => ({
  processAiBillImage: (...args) => mockProcessAiBillImage(...args),
}))

vi.mock('../components/OrdersDashboard', () => ({
  default: () => <div data-testid="orders-dashboard">Orders</div>,
}))

vi.mock('../components/AiAssistantDrawer', async () => {
  const { useClientStore } = await import('../store/clientStore')
  return {
    default: function MockAiAssistantDrawer({ isPage }) {
      const file = useClientStore((s) => s.aiPrefillFile)
      const prompt = useClientStore((s) => s.aiPrefillPrompt)
      return (
        <div data-testid="mock-ai-drawer" data-is-page={String(Boolean(isPage))}>
          <span data-testid="ai-prefill-filename">{file?.fileName || 'none'}</span>
          <span data-testid="ai-prefill-prompt">{prompt || ''}</span>
        </div>
      )
    },
  }
})

import App from '../App'
import { useClientStore } from '../store/clientStore'

describe('GPay / Web Share Target App Handoff', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authStateCallback = null
    localStorage.clear()
    window.scrollTo = vi.fn()
    window.history.replaceState(null, '', '/?shared=media#orders')
    useClientStore.setState({
      userRole: null,
      aiDrawerOpen: false,
      aiPrefillPrompt: '',
      aiPrefillFile: null,
      clients: [],
      orders: [],
    })
    mockClearLatestSharedRecord.mockResolvedValue(true)
    mockProcessAiBillImage.mockResolvedValue({
      dataUrl: 'data:image/jpeg;base64,gpay',
      base64: 'gpay',
      mimeType: 'image/jpeg',
      fileName: '1000236923.jpg',
      sizeKb: 84,
    })
  })

  it('materializes shared file bytes in sw-share-target.js without cross-tab postMessage race', () => {
    const swPath = path.resolve(__dirname, '../../public/sw-share-target.js')
    const swSource = fs.readFileSync(swPath, 'utf8')
    expect(swSource).toContain('sharedFile.arrayBuffer()')
    expect(swSource).toContain("Response.redirect('/?shared=media', 303)")
    expect(swSource).not.toContain('ANJANI_SHARE_TARGET_RECEIVED')
  })

  it('supports setAiPrefill and clearAiPrefill in clientStore cleanly', () => {
    const sample = { fileName: 'gpay.jpg', dataUrl: 'data:image/jpeg;base64,abc' }
    useClientStore.getState().setAiDrawerOpen(false)
    useClientStore.getState().setAiPrefill('Check payment', sample)
    expect(useClientStore.getState().aiPrefillPrompt).toBe('Check payment')
    expect(useClientStore.getState().aiPrefillFile).toEqual(sample)

    useClientStore.getState().clearAiPrefill()
    expect(useClientStore.getState().aiPrefillPrompt).toBe('')
    expect(useClientStore.getState().aiPrefillFile).toBeNull()
  })

  it('waits for userRole resolution before consuming shared GPay receipt and attaches it on #ai', async () => {
    localStorage.setItem(
      'anjani_cached_user_v1',
      JSON.stringify({ uid: 'admin-1', email: 'owner@anjani.test', displayName: 'Owner' }),
    )
    localStorage.setItem('anjani_user_role_admin-1', 'admin')

    const gpayFile = new File(['jpg-bytes'], '1000236923.jpg', { type: 'image/jpeg' })
    mockPeekLatestSharedRecord.mockResolvedValue({
      hasFile: true,
      file: gpayFile,
      fileName: '1000236923.jpg',
      fileType: 'image/jpeg',
      text: '',
    })

    const { unmount } = render(<App />)

    // Before auth resolves userRole, IndexedDB share record must NOT be cleared or toasted
    expect(mockClearLatestSharedRecord).not.toHaveBeenCalled()
    expect(mockToastSuccess).not.toHaveBeenCalled()

    // Resolve auth with admin role
    await act(async () => {
      await authStateCallback({ uid: 'admin-1', email: 'owner@anjani.test', displayName: 'Owner' })
    })

    await waitFor(() => {
      expect(screen.getByTestId('mock-ai-drawer')).toBeInTheDocument()
      expect(screen.getByTestId('ai-prefill-filename')).toHaveTextContent('1000236923.jpg')
    })

    expect(screen.getByTestId('mock-ai-drawer')).toHaveAttribute('data-is-page', 'true')
    expect(mockClearLatestSharedRecord).toHaveBeenCalledTimes(1)
    expect(mockToastSuccess).toHaveBeenCalledWith(
      '📷 Receipt/Image attached to AI Assistant!',
      expect.objectContaining({ id: 'media-share-toast' }),
    )

    unmount()
  })

  it('does not show attached toast or open AI when resolved userRole is non-admin staff', async () => {
    localStorage.setItem(
      'anjani_cached_user_v1',
      JSON.stringify({ uid: 'staff-1', email: 'nilesh@anjani.test', displayName: 'Nilesh' }),
    )
    localStorage.setItem('anjani_user_role_staff-1', 'staff')

    const gpayFile = new File(['jpg-bytes'], '1000236923.jpg', { type: 'image/jpeg' })
    mockPeekLatestSharedRecord.mockResolvedValue({
      hasFile: true,
      file: gpayFile,
      fileName: '1000236923.jpg',
      fileType: 'image/jpeg',
      text: '',
    })

    const { unmount } = render(<App />)

    await act(async () => {
      await authStateCallback({ uid: 'staff-1', email: 'nilesh@anjani.test', displayName: 'Nilesh' })
    })

    await waitFor(() => {
      expect(mockClearLatestSharedRecord).toHaveBeenCalledTimes(1)
    })

    expect(mockToastSuccess).not.toHaveBeenCalled()
    expect(screen.queryByTestId('mock-ai-drawer')).not.toBeInTheDocument()

    unmount()
  })
})
