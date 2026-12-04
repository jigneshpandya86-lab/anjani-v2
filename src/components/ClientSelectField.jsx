import React, { useEffect, useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { useClientStore } from '../store/clientStore'
import { filterClientsBySearchQuery } from '../utils/clientIndexUtils'

/**
 * Reusable client selector that stays compact for <=200 clients and automatically
 * provides debounced remote directory search when `hasMoreClients` is true (10,000+ scale).
 */
export default function ClientSelectField({
  selectId = 'client-select',
  label = 'Select Client',
  labelClassName = 'text-[10px] font-black text-gray-400 uppercase tracking-widest ml-1',
  selectClassName = 'w-full p-3 bg-gray-50 rounded-xl border border-gray-200 outline-none font-bold text-sm focus:ring-2 focus:ring-amz-orange focus:border-amz-orange',
  placeholderOption = '-- Choose Client --',
  value = '',
  onChange,
  required = true,
}) {
  const clients = useClientStore((state) => state.clients)
  const hasMoreClients = useClientStore((state) => Boolean(state.hasMoreClients))
  const searchClientsRemote = useClientStore((state) => state.searchClientsRemote)
  const searchingClientsRemote = useClientStore((state) => Boolean(state.searchingClientsRemote))
  const [searchTerm, setSearchTerm] = useState('')

  useEffect(() => {
    const trimmed = searchTerm.trim()
    if (!hasMoreClients || trimmed.length < 2 || typeof searchClientsRemote !== 'function') {
      return undefined
    }
    const timer = setTimeout(() => {
      searchClientsRemote(trimmed)
    }, 250)
    return () => clearTimeout(timer)
  }, [searchTerm, hasMoreClients, searchClientsRemote])

  const visibleClients = useMemo(
    () => filterClientsBySearchQuery(clients, searchTerm, value),
    [clients, searchTerm, value],
  )

  return (
    <div className="space-y-1.5">
      <label htmlFor={selectId} className={labelClassName}>
        {label}
      </label>

      {hasMoreClients && (
        <div className="relative">
          <Search className="absolute left-3 top-2.5 w-3.5 h-3.5 text-gray-400" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search all clients by name or mobile..."
            aria-label="Search client directory"
            className="w-full pl-8 pr-3 py-2 bg-white rounded-xl border border-gray-200 outline-none text-xs font-medium focus:ring-2 focus:ring-[#ff9900]"
          />
          {searchingClientsRemote && (
            <span className="absolute right-3 top-2 text-[10px] font-semibold text-amber-600">
              Searching…
            </span>
          )}
        </div>
      )}

      <select
        id={selectId}
        required={required}
        className={selectClassName}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{placeholderOption}</option>
        {visibleClients.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name || c.displayName}
          </option>
        ))}
      </select>
    </div>
  )
}
