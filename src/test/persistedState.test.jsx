import React from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { readPersistedState, usePersistedState } from '../utils/persistedState'

function DemoFilterComponent() {
  const [filter, setFilter] = usePersistedState(
    'demo_filter_key',
    'all',
    (v) => v === 'all' || v === 'active',
  )
  return (
    <div>
      <span data-testid="val">{filter}</span>
      <button type="button" onClick={() => setFilter('active')}>
        Set Active
      </button>
    </div>
  )
}

describe('persistedState (Permanent filter & tab memory)', () => {
  it('validates stored JSON values and falls back cleanly on invalid/corrupt entries', () => {
    expect(readPersistedState('missing_key', 'default')).toBe('default')

    window.localStorage.setItem('bad_json_key', '{not-json')
    expect(readPersistedState('bad_json_key', 'fallback')).toBe('fallback')

    window.localStorage.setItem('invalid_enum_key', JSON.stringify('bogus'))
    expect(
      readPersistedState('invalid_enum_key', 'all', (v) => v === 'all' || v === 'active'),
    ).toBe('all')

    window.localStorage.setItem('valid_key', JSON.stringify('active'))
    expect(
      readPersistedState('valid_key', 'all', (v) => v === 'all' || v === 'active'),
    ).toBe('active')
  })

  it('persists component state permanently across unmounts and remounts', () => {
    const first = render(<DemoFilterComponent />)
    expect(screen.getByTestId('val')).toHaveTextContent('all')

    fireEvent.click(screen.getByRole('button', { name: 'Set Active' }))
    expect(screen.getByTestId('val')).toHaveTextContent('active')
    first.unmount()

    const second = render(<DemoFilterComponent />)
    expect(screen.getByTestId('val')).toHaveTextContent('active')
    second.unmount()
  })
})
