import React, { useState, useEffect, useMemo } from 'react'
import { showConfirmDialog } from './utils/confirmDialog'
import {
  collection,
  query,
  orderBy,
  onSnapshot,
  doc,
  updateDoc,
  Timestamp,
  serverTimestamp,
} from 'firebase/firestore'
import {
  Plus,
  Edit2,
  Clock,
  CheckCircle,
  Archive,
  Send,
  MessageCircle,
  Sparkles,
  Bell,
} from 'lucide-react'
import toast from 'react-hot-toast'
import { db } from './firebase-config'
import { DEFAULT_STAFF } from './constants/staff'
import { useClientStore } from './store/clientStore'
import { isAdminRole } from './utils/roleAccess'
import {
  checkIsDayTime,
  sendTaskFollowUpSms,
  resolveStaffMember,
  createStaffTaskInDb,
  buildHumanLikeFollowUpMessage,
  buildTaskWhatsAppUrl,
  recordTaskFollowUpHistory,
} from './services/taskService'
import './TasksPage.css'

export interface Job {
  id: string
  text: string
  stage: 'new' | 'due' | 'complete' | 'archived'
  dueDate: any
  remindUntilDate?: any
  leadId?: string
  assignedTo?: string
  assignedStaffName?: string
  assignedLoginEmail?: string
  assignedUserId?: string
  staffPhone?: string
  isFollowUp?: boolean
  parentTaskId?: string
  priority?: string
  followUpCount?: number
  lastFollowUpAt?: any
  followUpHistory?: any[]
  createdAt?: any
  updatedAt?: any
}

interface TasksPageProps {
  onOpenAiAssistant?: () => void
  userRole?: string
  currentUser?: { uid?: string; email?: string | null } | null
  highlightTaskId?: string
}

const TasksPage: React.FC<TasksPageProps> = ({
  onOpenAiAssistant,
  userRole = 'admin',
  currentUser = null,
  highlightTaskId = '',
}) => {
  const isAdmin = isAdminRole(userRole)
  const storeStaffList = useClientStore((state) => state.staffList)
  const fetchStaff = useClientStore((state) => state.fetchStaff)

  useEffect(() => {
    const unsub = fetchStaff?.()
    return () => unsub?.()
  }, [fetchStaff])

  const activeStaffList = useMemo(() => {
    const list = Array.isArray(storeStaffList) && storeStaffList.length > 0 ? storeStaffList : DEFAULT_STAFF
    return list.filter((s) => s && s.active !== false)
  }, [storeStaffList])

  const matchedCurrentStaff = useMemo(() => {
    if (isAdmin) return null
    const uid = String(currentUser?.uid || '').trim()
    const email = String(currentUser?.email || '').trim().toLowerCase()
    const pool = Array.isArray(storeStaffList) && storeStaffList.length > 0 ? storeStaffList : DEFAULT_STAFF
    return (
      pool.find(
        (s) =>
          (uid && s.authUid && s.authUid === uid) ||
          (email && (s.loginEmail || '').toLowerCase() === email) ||
          (email && s.id && email.split('@')[0] === s.id.toLowerCase()),
      ) || null
    )
  }, [isAdmin, currentUser?.uid, currentUser?.email, storeStaffList])
  const [jobs, setJobs] = useState<Job[]>([])
  const [loading, setLoading] = useState(true)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState({
    text: '',
    dueDate: '',
    remindUntilDate: '',
    assignedTo: 'nilesh',
    isFollowUp: false,
  })
  const [showNewTaskForm, setShowNewTaskForm] = useState(false)
  const [newTaskForm, setNewTaskForm] = useState({
    text: '',
    dueDate: '',
    remindUntilDate: '',
    assignedTo: 'nilesh',
    isFollowUp: false,
    sendSmsNotification: false,
  })
  const [sendingSmsTaskId, setSendingSmsTaskId] = useState<string | null>(null)

  // Real-time listener for tasks
  useEffect(() => {
    const q = query(collection(db, 'Jobs'), orderBy('dueDate', 'asc'))
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const fetchedJobs = snapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
        })) as Job[]
        // Filter out archived tasks
        const activeJobs = fetchedJobs.filter((job) => job.stage !== 'archived')
        setJobs(activeJobs)
        setLoading(false)
      },
      (err) => {
        console.error('Jobs listener error:', err)
        setLoading(false)
      }
    )

    return () => unsubscribe()
  }, [])

  const visibleJobs = useMemo(() => {
    if (isAdmin) return jobs
    const uid = String(currentUser?.uid || '').trim()
    const email = String(currentUser?.email || '').trim().toLowerCase()
    const staffId = String(matchedCurrentStaff?.id || '').trim().toLowerCase()
    const staffName = String(matchedCurrentStaff?.name || '').trim().toLowerCase()
    return jobs.filter((job) => {
      if (uid && job.assignedUserId && job.assignedUserId === uid) return true
      if (email && job.assignedLoginEmail && String(job.assignedLoginEmail).toLowerCase() === email) return true
      if (staffId && String(job.assignedTo || '').toLowerCase() === staffId) return true
      if (staffName && String(job.assignedStaffName || '').toLowerCase() === staffName) return true
      return false
    })
  }, [isAdmin, jobs, currentUser?.uid, currentUser?.email, matchedCurrentStaff])

  const handleStageChange = async (id: string, newStage: Job['stage']) => {
    try {
      const jobRef = doc(db, 'Jobs', id)
      const updatePayload: Record<string, any> = {
        stage: newStage,
        updatedAt: serverTimestamp(),
      }
      if (newStage === 'complete') {
        updatePayload.completedAt = serverTimestamp()
        updatePayload.completedBy = currentUser?.email || currentUser?.uid || (isAdmin ? 'admin' : 'staff')
      }
      await updateDoc(jobRef, updatePayload)
      toast.success(
        newStage === 'complete' ? 'Task marked completed!' : `Stage updated to ${newStage}`
      )
    } catch (error: any) {
      console.error('Error updating stage:', error)
      toast.error('Error updating stage: ' + error.message)
    }
  }

  const toDateInputValue = (val: any) => {
    if (!val) return ''
    try {
      const d = typeof val?.toDate === 'function' ? val.toDate() : new Date(val)
      return isNaN(d.getTime()) ? '' : d.toISOString().split('T')[0]
    } catch {
      return ''
    }
  }

  const startEditing = (job: Job) => {
    setEditingId(job.id)
    setEditForm({
      text: job.text || '',
      dueDate: toDateInputValue(job.dueDate),
      remindUntilDate: toDateInputValue(job.remindUntilDate),
      assignedTo: job.assignedTo || 'nilesh',
      isFollowUp: Boolean(job.isFollowUp),
    })
  }

  const saveEdit = async (id: string) => {
    try {
      const jobRef = doc(db, 'Jobs', id)
      const newDate = editForm.dueDate ? new Date(editForm.dueDate) : new Date()
      const parsedRemindUntil = editForm.remindUntilDate ? new Date(editForm.remindUntilDate) : null
      const remindUntilTs =
        parsedRemindUntil && !isNaN(parsedRemindUntil.getTime())
          ? Timestamp.fromDate(parsedRemindUntil)
          : null
      const staff = resolveStaffMember(editForm.assignedTo, activeStaffList)

      await updateDoc(jobRef, {
        text: editForm.text,
        dueDate: Timestamp.fromDate(newDate),
        remindUntilDate: remindUntilTs,
        assignedTo: staff?.id || editForm.assignedTo,
        assignedStaffName: staff?.name || 'Nilesh',
        staffPhone: staff?.mobile || '7990943652',
        assignedLoginEmail: staff?.loginEmail || '',
        assignedUserId: staff?.authUid || '',
        isFollowUp: Boolean(editForm.isFollowUp),
        updatedAt: serverTimestamp(),
      })
      setEditingId(null)
      toast.success('Task updated successfully!')
    } catch (error: any) {
      console.error('Error saving task:', error)
      toast.error('Failed to save task: ' + error.message)
    }
  }

  const createNewTask = async () => {
    if (!newTaskForm.text.trim()) {
      toast.error('Please enter a task description')
      return
    }

    try {
      const staff = resolveStaffMember(newTaskForm.assignedTo, activeStaffList)
      const daytime = checkIsDayTime()
      let forceOutsideDaytime = false

      if (newTaskForm.sendSmsNotification && !daytime.isDayTime) {
        const confirmSend = await showConfirmDialog({
          title: `Outside Daytime (${daytime.istTimeStr})`,
          message:
            'Daytime working hours are 9:00 AM – 8:00 PM IST to avoid disturbing staff at night.\n\nDo you want to send assignment SMS anyway?',
          confirmText: 'Send SMS Anyway',
          cancelText: 'Hold SMS',
          variant: 'warning',
        })
        if (!confirmSend) {
          toast('SMS notification held. Task created for daytime.', { icon: '🌙' })
        } else {
          forceOutsideDaytime = true
        }
      }

      await createStaffTaskInDb({
        text: newTaskForm.text,
        assignedTo: staff?.id || newTaskForm.assignedTo,
        assignedStaffName: staff?.name || 'Nilesh',
        staffPhone: staff?.mobile || '7990943652',
        assignedLoginEmail: staff?.loginEmail || '',
        assignedUserId: staff?.authUid || '',
        staffList: activeStaffList,
        dueDate: newTaskForm.dueDate || new Date(),
        remindUntilDate: newTaskForm.remindUntilDate || null,
        isFollowUp: newTaskForm.isFollowUp,
        sendNotificationSms: newTaskForm.sendSmsNotification,
        notifyViaApp: true,
        forceOutsideDaytime,
      })

      toast.success(`Task assigned to ${staff?.name || 'Staff'}!`, { icon: '📋' })
      setNewTaskForm({
        text: '',
        dueDate: '',
        remindUntilDate: '',
        assignedTo: 'nilesh',
        isFollowUp: false,
        sendSmsNotification: false,
      })
      setShowNewTaskForm(false)
    } catch (error: any) {
      console.error('Error creating task:', error)
      toast.error('Failed to create task: ' + error.message)
    }
  }

  const handleSendFollowUpSms = async (job: Job) => {
    const staffName = job.assignedStaffName || (job.assignedTo === 'hiteshbhai' ? 'Hiteshbhai' : 'Nilesh')
    const staffPhone = job.staffPhone || (job.assignedTo === 'hiteshbhai' ? '7778077617' : '7990943652')
    const followCount = Number(job.followUpCount || 0)

    const daytime = checkIsDayTime()
    let force = false
    if (!daytime.isDayTime) {
      const confirmSend = await showConfirmDialog({
        title: `Outside Daytime Hours (${daytime.istTimeStr})`,
        message: `Daytime working hours are 9:00 AM – 8:00 PM IST to avoid disturbing staff at night.\n\nDo you want to send follow-up SMS to ${staffName} anyway?`,
        confirmText: 'Send SMS Anyway',
        cancelText: 'Cancel',
        variant: 'warning',
      })
      if (!confirmSend) return
      force = true
    }

    setSendingSmsTaskId(job.id)
    try {
      const res = await sendTaskFollowUpSms({
        taskId: job.id,
        staffName,
        staffPhone,
        taskText: job.text,
        followUpCount: followCount,
        forceOutsideDaytime: force,
      })
      toast.success(`📲 Follow-up SMS #${res.followUpCount} sent to ${staffName}!`, { icon: '✅' })
    } catch (err: any) {
      console.error('Follow-up SMS error:', err)
      toast.error('Failed to send SMS: ' + err.message)
    } finally {
      setSendingSmsTaskId(null)
    }
  }

  const handleSendFollowUpWhatsApp = async (job: Job) => {
    const staffName = job.assignedStaffName || (job.assignedTo === 'hiteshbhai' ? 'Hiteshbhai' : 'Nilesh')
    const staffPhone = job.staffPhone || (job.assignedTo === 'hiteshbhai' ? '7778077617' : '7990943652')
    const followCount = Number(job.followUpCount || 0)

    try {
      const message = buildHumanLikeFollowUpMessage({
        staffName,
        taskText: job.text,
        followUpCount: followCount,
      })
      const waUrl = buildTaskWhatsAppUrl({
        staffPhone,
        message,
      })
      if (waUrl) {
        window.open(waUrl, '_blank')
      }
      await recordTaskFollowUpHistory({
        taskId: job.id,
        staffName,
        message,
        channel: 'whatsapp',
        followUpCount: followCount,
      })
      toast.success(`💬 WhatsApp opened for ${staffName}!`, { icon: '✅' })
    } catch (err: any) {
      console.error('Follow-up WhatsApp error:', err)
      toast.error('Failed to open WhatsApp: ' + err.message)
    }
  }

  const archiveTask = async (id: string) => {
    try {
      const jobRef = doc(db, 'Jobs', id)
      await updateDoc(jobRef, {
        stage: 'archived',
        updatedAt: serverTimestamp(),
      })
      toast.success('Task archived')
    } catch (error: any) {
      console.error('Error archiving task:', error)
      toast.error('Failed to archive: ' + error.message)
    }
  }

  const isOverdue = (dueDate: any): boolean => {
    if (!dueDate) return false
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    const taskDate = dueDate.toDate ? dueDate.toDate() : new Date(dueDate)
    taskDate.setHours(0, 0, 0, 0)
    return taskDate < today
  }

  if (loading) return <div className="p-6 text-center text-gray-500 font-bold">Loading tasks...</div>

  const renderTaskColumn = (stage: Job['stage'], title: string) => {
    const columnJobs = visibleJobs.filter((job) => job.stage === stage)

    return (
      <div className="task-column">
        <h3>
          {title} ({columnJobs.length})
        </h3>
        {columnJobs.map((job) => {
          const overdue = isOverdue(job.dueDate)
          const staffName = job.assignedStaffName || (job.assignedTo === 'hiteshbhai' ? 'Hiteshbhai' : 'Nilesh')
          const staffPhone = job.staffPhone || (job.assignedTo === 'hiteshbhai' ? '7778077617' : '7990943652')
          const followCount = Number(job.followUpCount || 0)
          const isHighlighted = Boolean(highlightTaskId && job.id === highlightTaskId)

          return (
            <div
              key={job.id}
              className={`task-card ${overdue ? 'overdue' : ''} ${
                isHighlighted ? 'ring-2 ring-[#ff9900] bg-orange-50/40' : ''
              }`}
            >
              {isAdmin && editingId === job.id ? (
                <div className="task-edit-form">
                  <textarea
                    value={editForm.text}
                    onChange={(e) => setEditForm({ ...editForm, text: e.target.value })}
                    placeholder="Task details"
                  />
                  <div className="flex gap-2">
                    <select
                      value={editForm.assignedTo}
                      onChange={(e) => setEditForm({ ...editForm, assignedTo: e.target.value })}
                      className="p-1 border rounded text-xs flex-1"
                    >
                      {activeStaffList.map((s) => (
                        <option key={s.id} value={s.id}>
                          👤 {s.name} ({s.mobile})
                        </option>
                      ))}
                    </select>
                    <input
                      type="date"
                      value={editForm.dueDate}
                      onChange={(e) => setEditForm({ ...editForm, dueDate: e.target.value })}
                      title="Due Date"
                      className="p-1 border rounded text-xs"
                    />
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-[11px] font-semibold text-gray-600">
                      Remind Until (Optional):
                    </span>
                    <input
                      type="date"
                      value={editForm.remindUntilDate}
                      onChange={(e) => setEditForm({ ...editForm, remindUntilDate: e.target.value })}
                      className="p-1 border rounded text-xs"
                    />
                    {editForm.remindUntilDate && (
                      <button
                        type="button"
                        onClick={() => setEditForm({ ...editForm, remindUntilDate: '' })}
                        className="text-[11px] text-gray-500 underline cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <label className="text-xs flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editForm.isFollowUp}
                      onChange={(e) => setEditForm({ ...editForm, isFollowUp: e.target.checked })}
                    />
                    <span>Follow-up task</span>
                  </label>
                  <div className="flex gap-2">
                    <button onClick={() => saveEdit(job.id)}>Save</button>
                    <button onClick={() => setEditingId(null)}>Cancel</button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Staff & Follow-up Badges */}
                  <div className="flex items-center justify-between gap-1 mb-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full ${
                          job.assignedTo === 'hiteshbhai'
                            ? 'bg-purple-100 text-purple-800'
                            : 'bg-blue-100 text-blue-800'
                        }`}
                      >
                        👤 {staffName}
                      </span>
                      {job.isFollowUp && (
                        <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">
                          🔄 Follow-up
                        </span>
                      )}
                      {followCount > 0 && (
                        <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-teal-100 text-teal-800">
                          🔔 Follow-ups: {followCount}
                        </span>
                      )}
                      {job.remindUntilDate && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                          ⏳ Until{' '}
                          {(typeof job.remindUntilDate?.toDate === 'function'
                            ? job.remindUntilDate.toDate()
                            : new Date(job.remindUntilDate)
                          ).toLocaleDateString('en-IN')}
                        </span>
                      )}
                    </div>
                    {overdue && (
                      <span className="text-[10px] font-black uppercase px-1.5 py-0.2 rounded bg-amber-200 text-amber-900">
                        Overdue
                      </span>
                    )}
                  </div>

                  <p className="task-text">
                    <strong>{job.text}</strong>
                  </p>

                  <div className="task-footer">
                    <p className="task-date">
                      {job.dueDate?.toDate
                        ? job.dueDate.toDate().toLocaleDateString('en-IN')
                        : job.dueDate
                        ? new Date(job.dueDate).toLocaleDateString('en-IN')
                        : 'No date'}
                    </p>
                    <div className="task-actions">
                      {isAdmin ? (
                        <>
                          {/* One-click Humanized Daytime SMS & WhatsApp Follow-up */}
                          {stage !== 'complete' && (
                            <>
                              <button
                                onClick={() => handleSendFollowUpSms(job)}
                                disabled={sendingSmsTaskId === job.id}
                                title={`Send Follow-up SMS to ${staffName} (📞 ${staffPhone})`}
                                className="icon-btn text-teal-700 hover:bg-teal-600 hover:text-white"
                                style={{ borderColor: '#2dd4bf' }}
                              >
                                <Send size={15} />
                              </button>
                              <button
                                onClick={() => handleSendFollowUpWhatsApp(job)}
                                title={`WhatsApp Follow-up to ${staffName} (📞 ${staffPhone})`}
                                className="icon-btn text-emerald-600 hover:bg-emerald-600 hover:text-white"
                                style={{ borderColor: '#10b981' }}
                              >
                                <MessageCircle size={15} />
                              </button>
                            </>
                          )}

                          <button
                            onClick={() => startEditing(job)}
                            title="Edit task"
                            className="icon-btn"
                          >
                            <Edit2 size={16} />
                          </button>
                          {stage !== 'due' && (
                            <button
                              onClick={() => handleStageChange(job.id, 'due')}
                              title="Set due / in-progress"
                              className="icon-btn"
                            >
                              <Clock size={16} />
                            </button>
                          )}
                          {stage !== 'complete' && (
                            <button
                              onClick={() => handleStageChange(job.id, 'complete')}
                              title="Mark complete"
                              className="icon-btn"
                            >
                              <CheckCircle size={16} />
                            </button>
                          )}
                          <button
                            onClick={() => archiveTask(job.id)}
                            title="Archive task"
                            className="icon-btn archive-btn"
                          >
                            <Archive size={16} />
                          </button>
                        </>
                      ) : (
                        stage !== 'complete' && (
                          <button
                            type="button"
                            onClick={() => handleStageChange(job.id, 'complete')}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 shadow-2xs cursor-pointer"
                          >
                            <CheckCircle size={14} />
                            <span>Mark Done</span>
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )
        })}
      </div>
    )
  }

  return (
    <div className="tasks-page">
      <div className="tasks-header flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2>{isAdmin ? 'Staff Tasks Assignment' : 'My Assigned Tasks'}</h2>
          <p className="text-xs text-gray-500 font-medium mt-0.5">
            {isAdmin
              ? 'Assign tasks with instant app notifications and automatic reminders configured in Settings'
              : 'View your assigned tasks and mark them done when completed'}
          </p>
        </div>

        {isAdmin && (
          <div className="flex items-center gap-2">
            {onOpenAiAssistant && (
              <button
                onClick={onOpenAiAssistant}
                className="bg-[#131921] hover:bg-black text-[#ff9900] px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
                title="Open AI Chatbot for Staff Tasks"
              >
                <Sparkles className="w-4 h-4 text-[#ff9900]" />
                <span>AI Chatbot</span>
              </button>
            )}

            <button
              onClick={() => setShowNewTaskForm(!showNewTaskForm)}
              className="new-task-btn"
              title="Create new task"
            >
              <Plus size={24} />
            </button>
          </div>
        )}
      </div>

      {isAdmin && showNewTaskForm && (
        <div className="new-task-form">
          <h3>Create New Staff Task</h3>
          <textarea
            placeholder="Task description (e.g. Collect 20 empty jars from Krishna Hotel)"
            value={newTaskForm.text}
            onChange={(e) => setNewTaskForm({ ...newTaskForm, text: e.target.value })}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 my-2">
            <div>
              <label className="text-xs font-bold text-gray-700 block mb-1">
                Assign To Staff Member:
              </label>
              <select
                value={newTaskForm.assignedTo}
                onChange={(e) => setNewTaskForm({ ...newTaskForm, assignedTo: e.target.value })}
                className="w-full p-2 border border-gray-300 rounded-lg text-xs font-semibold outline-none"
              >
                {activeStaffList.map((s) => (
                  <option key={s.id} value={s.id}>
                    👤 {s.name} ({s.role} • 📞 {s.mobile})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-bold text-gray-700 block mb-1">Target Due Date:</label>
              <input
                type="date"
                value={newTaskForm.dueDate}
                onChange={(e) => setNewTaskForm({ ...newTaskForm, dueDate: e.target.value })}
                className="w-full p-2 border border-gray-300 rounded-lg text-xs font-semibold outline-none"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-gray-700 block mb-1">
                Remind Until Date (Optional):
              </label>
              <input
                type="date"
                value={newTaskForm.remindUntilDate}
                onChange={(e) =>
                  setNewTaskForm({ ...newTaskForm, remindUntilDate: e.target.value })
                }
                className="w-full p-2 border border-gray-300 rounded-lg text-xs font-semibold outline-none"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5 my-2 text-xs font-semibold">
            <p className="text-[11px] text-teal-700 flex items-center gap-1.5">
              <Bell size={13} />
              <span>App push notification sends automatically on assignment; reminders follow Settings frequency.</span>
            </p>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={newTaskForm.sendSmsNotification}
                onChange={(e) =>
                  setNewTaskForm({ ...newTaskForm, sendSmsNotification: e.target.checked })
                }
              />
              <span>Also send SMS Notification to Staff (Daytime)</span>
            </label>
          </div>

          <div className="form-actions">
            <button onClick={createNewTask} className="save-btn">
              Create Task
            </button>
            <button
              onClick={() => {
                setShowNewTaskForm(false)
                setNewTaskForm({
                  text: '',
                  dueDate: '',
                  remindUntilDate: '',
                  assignedTo: 'nilesh',
                  isFollowUp: false,
                  sendSmsNotification: false,
                })
              }}
              className="cancel-btn"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="tasks-board">
        {renderTaskColumn('new', 'New Tasks')}
        {renderTaskColumn('due', 'Due / In Progress')}
        {renderTaskColumn('complete', 'Completed')}
      </div>
    </div>
  )
}

export default TasksPage
