import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  serverTimestamp,
  Timestamp,
  increment,
} from 'firebase/firestore'
import { db } from '../firebase-config'

import { DEFAULT_STAFF } from '../constants/staff'
export { DEFAULT_STAFF }

export const ACCOUNTS_SUMMARY_DOC = doc(db, 'accounts_summary', 'main')

/**
 * Computes net salary breakdown
 */
export function calculateSalaryBreakdown({
  baseSalary = 0,
  incentives = 0,
  overtime = 0,
  advancesDeducted = 0,
  otherDeductions = 0,
}) {
  const grossEarnings = (Number(baseSalary) || 0) + (Number(incentives) || 0) + (Number(overtime) || 0)
  const totalDeductions = (Number(advancesDeducted) || 0) + (Number(otherDeductions) || 0)
  const netPayable = Math.max(0, grossEarnings - totalDeductions)
  return {
    grossEarnings,
    totalDeductions,
    netPayable,
  }
}

/**
 * Formats a YYYY-MM string to readable month label (e.g. '2026-09' -> 'September 2026')
 */
export function formatSalaryMonth(monthStr) {
  if (!monthStr) return ''
  const parts = monthStr.split('-')
  if (parts.length < 2) return monthStr
  const year = parseInt(parts[0], 10)
  const monthIdx = parseInt(parts[1], 10) - 1
  const date = new Date(year, monthIdx, 1)
  return date.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
}

/**
 * Fetch all staff profiles from Firestore, seeding defaults if needed
 */
export async function getStaffList() {
  try {
    const snap = await getDocs(collection(db, 'staff'))
    if (!snap.empty) {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      // Ensure Nilesh always exists
      if (!list.find((s) => s.id === 'nilesh')) {
        list.unshift(DEFAULT_STAFF[0])
      }
      return list
    }
  } catch (err) {
    console.warn('[StaffSalary] Error fetching staff, using defaults:', err)
  }

  // Seed default staff
  try {
    for (const member of DEFAULT_STAFF) {
      await setDoc(doc(db, 'staff', member.id), member, { merge: true })
    }
  } catch (seedErr) {
    console.error('[StaffSalary] Failed to seed staff:', seedErr)
  }
  return DEFAULT_STAFF
}

/**
 * Update staff member base salary and settings
 */
export async function updateStaffProfile(employeeId, data) {
  if (!employeeId) throw new Error('Employee ID is required')
  const cleanData = { ...data }
  if (cleanData.mobile !== undefined) {
    cleanData.mobile = String(cleanData.mobile || '').replace(/\D/g, '').slice(-10)
  }
  if (cleanData.baseSalary !== undefined) {
    cleanData.baseSalary = Number(cleanData.baseSalary) || 0
  }
  if (cleanData.name !== undefined) {
    cleanData.name = String(cleanData.name || '').trim()
  }
  if (cleanData.role !== undefined) {
    cleanData.role = String(cleanData.role || '').trim()
  }
  if (cleanData.loginEmail !== undefined) {
    cleanData.loginEmail = String(cleanData.loginEmail || '').trim().toLowerCase()
  }
  const ref = doc(db, 'staff', employeeId)
  await setDoc(ref, { ...cleanData, updatedAt: serverTimestamp() }, { merge: true })
}

/**
 * Add a new staff member profile
 */
export async function addStaffMember({
  name,
  mobile = '',
  loginEmail = '',
  role = 'Delivery Staff & Driver',
  baseSalary = 15000,
  salaryType = 'monthly',
  active = true,
  color = '#2563eb',
}) {
  const cleanName = String(name || '').trim()
  if (!cleanName) throw new Error('Staff name is required')

  const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10)

  // Generate a slug ID
  let id = cleanName.toLowerCase().replace(/[^a-z0-9]/g, '_')
  if (!id) id = `staff_${Date.now()}`

  try {
    const existing = await getDoc(doc(db, 'staff', id))
    if (existing?.exists?.()) {
      id = `${id}_${Date.now().toString().slice(-4)}`
    }
  } catch (_e) {
    // Proceed if cache check errors
  }

  const newStaff = {
    id,
    name: cleanName,
    mobile: cleanMobile,
    loginEmail: String(loginEmail || '').trim().toLowerCase(),
    role: String(role || 'Delivery Staff & Driver').trim(),
    baseSalary: Number(baseSalary) || 0,
    salaryType: salaryType || 'monthly',
    active: active !== false,
    color: color || '#2563eb',
    advanceBalance: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }

  const staffRef = doc(db, 'staff', id)
  await setDoc(staffRef, newStaff)
  return newStaff
}

/**
 * Delete a staff member profile
 */
export async function deleteStaffMember(employeeId) {
  if (!employeeId) throw new Error('Employee ID is required')
  const ref = doc(db, 'staff', employeeId)
  await deleteDoc(ref)
}

/**
 * Record an advance given to an employee
 * Source account can be:
 * - 'counter': Counter Cash Drawer
 * - 'bank': Bank / Online UPI
 * - 'custody_deduction': Deducted from employee's collected route cash
 */
export async function recordStaffAdvance({
  employeeId,
  employeeName = '',
  amount,
  sourceAccountId = 'counter',
  date = new Date(),
  note = '',
  salaryMonth = '',
  linkedExpenseId = '',
  skipAccountDebit = false,
}) {
  const numAmount = Number(amount)
  if (!employeeId) throw new Error('Employee ID is required')
  if (!numAmount || numAmount <= 0) throw new Error('Valid advance amount is required')

  const effectiveDate = date instanceof Date ? date : new Date(date)
  const effectiveMonth =
    salaryMonth ||
    `${effectiveDate.getFullYear()}-${String(effectiveDate.getMonth() + 1).padStart(2, '0')}`

  const advancePayload = {
    employeeId,
    employeeName: employeeName || employeeId,
    type: 'advance',
    amount: numAmount,
    sourceAccountId,
    date: Timestamp.fromDate(effectiveDate),
    note: note ? note.trim() : '',
    salaryMonth: effectiveMonth,
    status: 'active', // 'active' until deducted in a salary settlement
    settledInSalaryId: null,
    ...(linkedExpenseId ? { linkedExpenseId: String(linkedExpenseId) } : {}),
    createdAt: serverTimestamp(),
  }

  // 1. Add transaction record
  const docRef = await addDoc(collection(db, 'staff_transactions'), advancePayload)

  // 2. Update employee's advanceBalance
  const staffRef = doc(db, 'staff', employeeId)
  await setDoc(
    staffRef,
    {
      advanceBalance: increment(numAmount),
      updatedAt: serverTimestamp(),
    },
    { merge: true },
  )

  // 3. Double-entry balance debit from the source account (skip when already debited by a linked expense)
  const accountToDebit = sourceAccountId === 'custody_deduction' ? employeeId : sourceAccountId
  if (!skipAccountDebit && accountToDebit) {
    await setDoc(
      ACCOUNTS_SUMMARY_DOC,
      {
        balances: {
          [accountToDebit]: increment(-numAmount),
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    )
  }

  return { id: docRef.id, ...advancePayload }
}

/**
 * Delete or void an advance transaction, restoring account balances
 */
export async function deleteStaffTransaction(transactionId) {
  const ref = doc(db, 'staff_transactions', transactionId)
  const snap = await getDoc(ref)
  if (!snap.exists()) return

  const data = snap.data()
  const { employeeId, amount, type, sourceAccountId, status } = data
  const numAmount = Number(amount) || 0

  if (type === 'advance' && status === 'active' && numAmount > 0) {
    // 1. Reduce employee's advance balance
    const staffRef = doc(db, 'staff', employeeId)
    await setDoc(
      staffRef,
      {
        advanceBalance: increment(-numAmount),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    )

    // 2. Refund back to source account
    const accountToRefund = sourceAccountId === 'custody_deduction' ? employeeId : sourceAccountId
    if (accountToRefund) {
      await setDoc(
        ACCOUNTS_SUMMARY_DOC,
        {
          balances: {
            [accountToRefund]: increment(numAmount),
          },
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      )
    }
  }

  await deleteDoc(ref)
}

/**
 * Edit/update an existing staff advance transaction and atomically reconcile
 * employee advanceBalance and payout account balances when amount or account changes.
 */
export async function updateStaffTransaction(transactionId, updates = {}) {
  if (!transactionId) throw new Error('Transaction ID is required')
  const ref = doc(db, 'staff_transactions', transactionId)
  const snap = await getDoc(ref)
  if (!snap.exists()) {
    throw new Error('Staff advance transaction not found')
  }

  const data = snap.data()
  const { employeeId, status, type, skipAccountDebit } = data
  const oldAmount = Number(data.amount) || 0
  const newAmount = updates.amount !== undefined ? Number(updates.amount) : oldAmount
  if (!newAmount || newAmount <= 0) {
    throw new Error('Valid advance amount is required')
  }

  const oldSource = data.sourceAccountId || 'counter'
  const newSource = updates.sourceAccountId ? String(updates.sourceAccountId).trim() : oldSource
  const amountDiff = newAmount - oldAmount

  const patch = {
    updatedAt: serverTimestamp(),
  }
  if (updates.amount !== undefined) patch.amount = newAmount
  if (updates.sourceAccountId !== undefined) patch.sourceAccountId = newSource
  if (updates.note !== undefined) patch.note = String(updates.note || '').trim()
  if (updates.date !== undefined) {
    const effectiveDate = updates.date instanceof Date ? updates.date : new Date(updates.date)
    if (!Number.isNaN(effectiveDate.getTime())) {
      patch.date = Timestamp.fromDate(effectiveDate)
      patch.salaryMonth =
        updates.salaryMonth ||
        `${effectiveDate.getFullYear()}-${String(effectiveDate.getMonth() + 1).padStart(2, '0')}`
    }
  } else if (updates.salaryMonth !== undefined) {
    patch.salaryMonth = String(updates.salaryMonth)
  }

  const isActiveAdvance = (type === 'advance' || !type) && (status === 'active' || !status)
  if (isActiveAdvance) {
    if (amountDiff !== 0 && employeeId) {
      await setDoc(
        doc(db, 'staff', employeeId),
        {
          advanceBalance: increment(amountDiff),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      )
    }

    if (!skipAccountDebit) {
      const oldAcc = oldSource === 'custody_deduction' ? employeeId : oldSource
      const newAcc = newSource === 'custody_deduction' ? employeeId : newSource
      if (oldAcc === newAcc) {
        if (amountDiff !== 0 && newAcc) {
          await setDoc(
            ACCOUNTS_SUMMARY_DOC,
            { balances: { [newAcc]: increment(-amountDiff) }, updatedAt: serverTimestamp() },
            { merge: true },
          )
        }
      } else {
        const balanceUpdates = {}
        if (oldAcc && oldAmount > 0) balanceUpdates[oldAcc] = increment(oldAmount)
        if (newAcc && newAmount > 0) balanceUpdates[newAcc] = increment(-newAmount)
        if (Object.keys(balanceUpdates).length > 0) {
          await setDoc(
            ACCOUNTS_SUMMARY_DOC,
            { balances: balanceUpdates, updatedAt: serverTimestamp() },
            { merge: true },
          )
        }
      }
    }
  }

  await updateDoc(ref, patch)
  return { id: transactionId, ...data, ...patch }
}

/**
 * Settle and Pay Monthly Salary
 * Deducts active advances, posts company expense, and disburses net pay
 */
export async function settleStaffSalary({
  employeeId,
  employeeName = 'Nilesh',
  month, // e.g. '2026-09'
  baseSalary,
  incentives = 0,
  overtime = 0,
  advancesDeducted = 0,
  otherDeductions = 0,
  payoutAccountId = 'counter', // 'counter' or 'bank'
  payoutDate = new Date(),
  note = '',
  activeAdvanceIds = [],
  activeAdvances = [],
}) {
  if (!employeeId) throw new Error('Employee ID is required')
  if (!month) throw new Error('Salary month is required')

  const { grossEarnings, totalDeductions, netPayable } = calculateSalaryBreakdown({
    baseSalary,
    incentives,
    overtime,
    advancesDeducted,
    otherDeductions,
  })

  const effectivePayoutDate = payoutDate instanceof Date ? payoutDate : new Date(payoutDate)

  // 1. Record Company Expense under 'Salary' category for accurate P&L
  const expensePayload = {
    amount: grossEarnings,
    category: 'Salary',
    accountId: payoutAccountId,
    narration: `Salary Payout - ${employeeName} (${formatSalaryMonth(month)})`,
    note: `Base: ₹${baseSalary} + Extra: ₹${incentives + overtime} - Advance: ₹${advancesDeducted}${
      note ? ` (${note.trim()})` : ''
    }`,
    date: Timestamp.fromDate(effectivePayoutDate),
    createdAt: serverTimestamp(),
  }
  const expenseRef = await addDoc(collection(db, 'expenses'), expensePayload)

  // 2. Deduct Net Payable from payout account (Counter or Bank)
  if (netPayable > 0 && payoutAccountId) {
    await setDoc(
      ACCOUNTS_SUMMARY_DOC,
      {
        balances: {
          [payoutAccountId]: increment(-netPayable),
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    )
  }

  // 3. Create Salary Settlement Record
  const settlementPayload = {
    employeeId,
    employeeName,
    month,
    baseSalary: Number(baseSalary) || 0,
    incentives: Number(incentives) || 0,
    overtime: Number(overtime) || 0,
    advancesDeducted: Number(advancesDeducted) || 0,
    otherDeductions: Number(otherDeductions) || 0,
    grossEarnings,
    totalDeductions,
    netPaid: netPayable,
    payoutAccountId,
    payoutDate: Timestamp.fromDate(effectivePayoutDate),
    note: note ? note.trim() : '',
    expenseId: expenseRef.id,
    status: 'paid',
    settledAt: serverTimestamp(),
  }
  const settlementRef = await addDoc(collection(db, 'salary_settlements'), settlementPayload)

  // 4. Mark specific advance transactions as settled / allocate partial carry-forward
  if (Array.isArray(activeAdvances) && activeAdvances.length > 0) {
    let remainingToDeduct = Number(advancesDeducted) || 0

    const getMillis = (obj) => {
      if (!obj) return 0
      if (typeof obj.toDate === 'function') return obj.toDate().getTime()
      if (obj.seconds) return obj.seconds * 1000
      if (obj instanceof Date) return obj.getTime()
      if (typeof obj === 'string' || typeof obj === 'number') return new Date(obj).getTime()
      return 0
    }

    // Sort advances chronologically: oldest first
    const sortedAdvances = [...activeAdvances].sort((a, b) => {
      const tA = getMillis(a.date) || getMillis(a.createdAt)
      const tB = getMillis(b.date) || getMillis(b.createdAt)
      return tA - tB
    })

    for (const adv of sortedAdvances) {
      if (remainingToDeduct <= 0) {
        // Any remaining advances stay active untouched
        break
      }
      const advAmt = Number(adv.amount) || 0
      if (advAmt <= remainingToDeduct) {
        // Full settlement of this advance
        await updateDoc(doc(db, 'staff_transactions', adv.id), {
          status: 'settled',
          settledInSalaryId: settlementRef.id,
          settledAmount: advAmt,
          settledAt: serverTimestamp(),
        })
        remainingToDeduct -= advAmt
      } else {
        // Partial settlement of this advance
        const portionDeducted = remainingToDeduct
        const remainder = advAmt - portionDeducted

        await updateDoc(doc(db, 'staff_transactions', adv.id), {
          status: 'settled',
          settledInSalaryId: settlementRef.id,
          settledAmount: portionDeducted,
          settledAt: serverTimestamp(),
          partialCarryForward: true,
          carryForwardAmount: remainder,
        })

        // Create an active carry-forward record for the remaining advance
        await addDoc(collection(db, 'staff_transactions'), {
          employeeId,
          employeeName,
          amount: remainder,
          sourceAccountId: adv.sourceAccountId || 'counter',
          date: Timestamp.fromDate(effectivePayoutDate),
          note: `Carry-forward balance from advance of ₹${advAmt}${adv.note ? ` (${adv.note})` : ''}`,
          status: 'active',
          isCarryForward: true,
          previousTransactionId: adv.id,
          settledInSalaryId: settlementRef.id,
          createdAt: serverTimestamp(),
        })

        remainingToDeduct = 0
        break
      }
    }
  } else if (Array.isArray(activeAdvanceIds) && activeAdvanceIds.length > 0) {
    // Fallback: If only IDs were passed, mark them as settled
    await Promise.allSettled(
      activeAdvanceIds.map((advId) =>
        updateDoc(doc(db, 'staff_transactions', advId), {
          status: 'settled',
          settledInSalaryId: settlementRef.id,
          settledAt: serverTimestamp(),
        })
      )
    )
  }

  // 5. Update employee's advance balance (deduct advances)
  const staffRef = doc(db, 'staff', employeeId)
  await setDoc(
    staffRef,
    {
      advanceBalance: increment(-Math.abs(Number(advancesDeducted) || 0)),
      lastSettlementMonth: month,
      lastSettlementId: settlementRef.id,
      updatedAt: serverTimestamp(),
    },
    { merge: true },
  )

  return {
    id: settlementRef.id,
    ...settlementPayload,
  }
}

/**
 * Reverts/deletes a salary settlement slip:
 * - Restores settled advances back to 'active'
 * - Deletes any carry-forward advance transactions created by the settlement
 * - Refunds employee's advanceBalance
 * - Removes salary expense from P&L
 * - Refunds net paid amount back to payout account (counter/bank)
 */
export async function deleteSalarySettlement(settlementId, employeeId) {
  if (!settlementId) throw new Error('Settlement ID is required')

  const settlementRef = doc(db, 'salary_settlements', settlementId)
  const settlementSnap = await getDoc(settlementRef)
  if (!settlementSnap.exists()) {
    throw new Error('Salary settlement record not found')
  }
  const settlementData = settlementSnap.data()

  // 1. Delete carry-forward transactions created by this settlement
  try {
    const cfQ = query(
      collection(db, 'staff_transactions'),
      where('settledInSalaryId', '==', settlementId),
      where('isCarryForward', '==', true),
    )
    const cfDocs = await getDocs(cfQ)
    if (!cfDocs.empty) {
      await Promise.allSettled(cfDocs.docs.map((d) => deleteDoc(d.ref)))
    }
  } catch (err) {
    console.warn('[StaffSalary] Error deleting carry-forward docs on settlement undo:', err)
  }

  // 2. Revert settled advance transactions back to active
  try {
    const settledQ = query(
      collection(db, 'staff_transactions'),
      where('settledInSalaryId', '==', settlementId),
    )
    const settledDocs = await getDocs(settledQ)
    if (!settledDocs.empty) {
      await Promise.allSettled(
        settledDocs.docs.map((d) =>
          updateDoc(d.ref, {
            status: 'active',
            settledInSalaryId: null,
            settledAmount: null,
            partialCarryForward: null,
            carryForwardAmount: null,
          }),
        ),
      )
    }
  } catch (err) {
    console.warn('[StaffSalary] Error reverting advances on settlement undo:', err)
  }

  // 3. Restore staff profile advanceBalance
  const advancesDeducted = Number(settlementData.advancesDeducted || 0)
  if (advancesDeducted > 0 && employeeId) {
    const staffRef = doc(db, 'staff', employeeId)
    await setDoc(
      staffRef,
      {
        advanceBalance: increment(advancesDeducted),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    )
  }

  // 4. Delete corresponding expense
  if (settlementData.expenseId) {
    try {
      await deleteDoc(doc(db, 'expenses', settlementData.expenseId))
    } catch (err) {
      console.warn('[StaffSalary] Error deleting salary expense:', err)
    }
  }

  // 5. Refund netPaid to payoutAccountId
  const netPaid = Number(settlementData.netPaid || 0)
  const payoutAccountId = settlementData.payoutAccountId
  if (netPaid > 0 && payoutAccountId) {
    await setDoc(
      ACCOUNTS_SUMMARY_DOC,
      {
        balances: {
          [payoutAccountId]: increment(netPaid),
        },
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    )
  }

  // 6. Delete settlement record
  await deleteDoc(settlementRef)
  return true
}

/**
 * Edit an existing monthly salary settlement record and reconcile payout account,
 * linked expense, and staff advanceBalance atomically.
 */
export async function updateSalarySettlement(settlementId, updates = {}) {
  if (!settlementId) throw new Error('Settlement ID is required')
  const settlementRef = doc(db, 'salary_settlements', settlementId)
  const snap = await getDoc(settlementRef)
  if (!snap.exists()) {
    throw new Error('Salary settlement record not found')
  }

  const data = snap.data()
  const baseSalary = updates.baseSalary !== undefined ? Number(updates.baseSalary) || 0 : (Number(data.baseSalary) || 0)
  const incentives = updates.incentives !== undefined ? Number(updates.incentives) || 0 : (Number(data.incentives) || 0)
  const overtime = updates.overtime !== undefined ? Number(updates.overtime) || 0 : (Number(data.overtime) || 0)
  const advancesDeducted = updates.advancesDeducted !== undefined ? Number(updates.advancesDeducted) || 0 : (Number(data.advancesDeducted) || 0)
  const otherDeductions = updates.otherDeductions !== undefined ? Number(updates.otherDeductions) || 0 : (Number(data.otherDeductions) || 0)
  const month = updates.month !== undefined ? String(updates.month || data.month) : (data.month || '')
  const payoutAccountId = updates.payoutAccountId !== undefined ? String(updates.payoutAccountId || data.payoutAccountId || 'counter') : (data.payoutAccountId || 'counter')
  const note = updates.note !== undefined ? String(updates.note || '').trim() : (data.note || '')

  const { grossEarnings, totalDeductions, netPayable } = calculateSalaryBreakdown({
    baseSalary,
    incentives,
    overtime,
    advancesDeducted,
    otherDeductions,
  })

  const oldNet = Number(data.netPaid) || 0
  const oldAccount = data.payoutAccountId || 'counter'
  const netDiff = netPayable - oldNet

  if (oldAccount === payoutAccountId) {
    if (netDiff !== 0 && payoutAccountId) {
      await setDoc(
        ACCOUNTS_SUMMARY_DOC,
        { balances: { [payoutAccountId]: increment(-netDiff) }, updatedAt: serverTimestamp() },
        { merge: true },
      )
    }
  } else {
    const balanceUpdates = {}
    if (oldAccount && oldNet > 0) balanceUpdates[oldAccount] = increment(oldNet)
    if (payoutAccountId && netPayable > 0) balanceUpdates[payoutAccountId] = increment(-netPayable)
    if (Object.keys(balanceUpdates).length > 0) {
      await setDoc(
        ACCOUNTS_SUMMARY_DOC,
        { balances: balanceUpdates, updatedAt: serverTimestamp() },
        { merge: true },
      )
    }
  }

  const advDiff = advancesDeducted - (Number(data.advancesDeducted) || 0)
  if (advDiff !== 0 && data.employeeId) {
    await setDoc(
      doc(db, 'staff', data.employeeId),
      { advanceBalance: increment(-advDiff), updatedAt: serverTimestamp() },
      { merge: true },
    )
  }

  if (data.expenseId) {
    try {
      await updateDoc(doc(db, 'expenses', data.expenseId), {
        amount: grossEarnings,
        accountId: payoutAccountId,
        narration: `Salary Payout - ${data.employeeName || data.employeeId} (${formatSalaryMonth(month)})`,
        note: `Base: ₹${baseSalary} + Extra: ₹${incentives + overtime} - Advance: ₹${advancesDeducted}${note ? ` (${note})` : ''}`,
        updatedAt: serverTimestamp(),
      })
    } catch (err) {
      console.warn('[StaffSalary] Error updating linked salary expense:', err)
    }
  }

  const patch = {
    month,
    baseSalary,
    incentives,
    overtime,
    advancesDeducted,
    otherDeductions,
    grossEarnings,
    totalDeductions,
    netPaid: netPayable,
    payoutAccountId,
    note,
    updatedAt: serverTimestamp(),
  }
  await updateDoc(settlementRef, patch)
  return { id: settlementId, ...data, ...patch }
}

/**
 * Restores uncarried excess advance to active advance balance
 */
export async function restoreExcessAdvance({
  employeeId,
  employeeName = 'Nilesh',
  amount,
  note = 'Restored advance balance carried forward from salary settlement',
  sourceAccountId = 'counter',
}) {
  const num = Math.abs(Number(amount) || 0)
  if (!num || num <= 0) {
    throw new Error('Valid advance amount required')
  }

  const txPayload = {
    employeeId,
    employeeName,
    amount: num,
    sourceAccountId,
    date: Timestamp.fromDate(new Date()),
    note: note.trim(),
    status: 'active',
    isCarryForward: true,
    createdAt: serverTimestamp(),
  }

  const docRef = await addDoc(collection(db, 'staff_transactions'), txPayload)

  // Update staff advanceBalance
  const staffRef = doc(db, 'staff', employeeId)
  await setDoc(
    staffRef,
    {
      advanceBalance: increment(num),
      updatedAt: serverTimestamp(),
    },
    { merge: true },
  )

  return { id: docRef.id, ...txPayload }
}
