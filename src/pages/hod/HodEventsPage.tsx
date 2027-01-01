// src/pages/hod/HodEventsPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, Plus, Search, Trash2 } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { useFeedback } from '../../context/FeedbackContext';
import { BranchRow, fetchAllPages, fetchBranchesSafe, isRpcMissingError } from '../../lib/adminHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
  resolveHodTargetBranch,
} from '../../lib/hodHelpers';
import {
  AttendanceVerificationMode,
  CANONICAL_EVENT_YEARS,
  EVENT_CATEGORIES,
  EVENT_MODES,
  EVENT_STATUSES,
  EventCategory,
  EventMode,
  EventRecord,
  EventStatus,
  formatTargetYears,
  hodDeleteEventRpc,
  isTargetYearAllFirstYear,
  parseTargetYears,
  setEventStatusRpc,
} from '../../lib/eventManagementHelpers';
import { openStorageFile, uploadToStorage } from '../../lib/facultyHelpers';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
import { fetchSemestersSafe, formatSemesterLabel, SemesterRow } from '../../lib/semesterHelpers';
import FeedbackFormBuilder from '../../components/hod/FeedbackFormBuilder';
import EventReportPanel from '../../components/hod/EventReportPanel';
import PageHeader from '../../components/ui/PageHeader';
import ModalDialog from '../../components/ui/ModalDialog';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const emptyForm = {
  title: '',
  description: '',
  event_category: 'Expert Lecture' as EventCategory,
  speaker_name: '',
  speaker_designation: '',
  speaker_organization: '',
  activity_date: '',
  event_time: '',
  end_time: '',
  venue: '',
  event_mode: 'Offline' as EventMode,
  academic_year: '',
  target_year: '',
  target_semester: '',
  target_class: '',
  attendance_verification_mode: 'FEEDBACK_ONLY' as AttendanceVerificationMode,
};

const HodEventsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const { confirm } = useFeedback();
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [keptPhotos, setKeptPhotos] = useState<string[]>([]);
  const [removedPhotos, setRemovedPhotos] = useState<string[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | EventStatus>('ALL');
  const saveLockRef = useRef(false);
  const deleteLockRef = useRef(false);

  const [previewEvent, setPreviewEvent] = useState<EventRecord | null>(null);
  const [builderEvent, setBuilderEvent] = useState<EventRecord | null>(null);
  const [reportEvent, setReportEvent] = useState<EventRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EventRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [scope, brRes, semRes] = await Promise.all([
      getCurrentHodScope(),
      fetchBranchesSafe(),
      fetchSemestersSafe(),
    ]);
    setHodScope(scope);
    setBranches(brRes.data);
    setSemesters(semRes.data);

    if (scope.invalid) {
      setError(scope.error || 'HOD branch scope is invalid.');
      setEvents([]);
      setLoading(false);
      return;
    }

    try {
      const allEventsRes = await fetchAllPages<EventRecord>((from, to) =>
        supabase
          .from('activities')
          .select(
            'id,title,description,activity_date,event_time,end_time,venue,event_mode,event_category,event_status,academic_year,speaker_name,speaker_designation,speaker_organization,guest_details,target_branch,branch_id,academic_level,target_year,target_semester,target_class,photo_urls,attendance_verification_mode,created_by,created_at'
          )
          .order('activity_date', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to)
      );
      if (allEventsRes.error) {
        setError(sanitizeErrorMessage(allEventsRes.error, 'Failed to load events.'));
        setEvents([]);
      } else {
        const scoped = allEventsRes.data.filter((ev) => matchesHodRecordScope(ev as any, scope, brRes.data));
        setEvents(scoped);
        setBuilderEvent((prev) => (prev ? scoped.find((e) => e.id === prev.id) ?? prev : null));
        setReportEvent((prev) => (prev ? scoped.find((e) => e.id === prev.id) ?? prev : null));
      }
    } catch (err) {
      setError(sanitizeErrorMessage(err, 'Failed to load events.'));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') loadData();
  }, [role, loadData]);

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyForm);
    setImageFile(null);
    setKeptPhotos([]);
    setRemovedPhotos([]);
    setSelectedBranchId(hodScope?.isGroupHod ? '' : hodScope?.branchId ?? '');
    setBuilderEvent(null);
    setReportEvent(null);
    setShowForm(true);
  };

  const openEdit = (ev: EventRecord) => {
    setEditingId(ev.id);
    setSelectedBranchId(ev.branch_id ?? '');
    setImageFile(null);
    setKeptPhotos(Array.isArray(ev.photo_urls) ? [...ev.photo_urls] : []);
    setRemovedPhotos([]);
    setForm({
      title: ev.title ?? '',
      description: ev.description ?? '',
      event_category: (ev.event_category as EventCategory) || 'Other',
      speaker_name: ev.speaker_name ?? '',
      speaker_designation: ev.speaker_designation ?? '',
      speaker_organization: ev.speaker_organization ?? '',
      activity_date: ev.activity_date ?? '',
      event_time: ev.event_time ? String(ev.event_time).slice(0, 5) : '',
      end_time: ev.end_time ? String(ev.end_time).slice(0, 5) : '',
      venue: ev.venue ?? '',
      event_mode: (ev.event_mode as EventMode) || 'Offline',
      academic_year: ev.academic_year ?? '',
      target_year: formatTargetYears(parseTargetYears(ev.target_year)),
      target_semester: ev.target_semester ?? '',
      target_class: ev.target_class ?? '',
      attendance_verification_mode: (ev.attendance_verification_mode as AttendanceVerificationMode) || 'FEEDBACK_ONLY',
    });
    setBuilderEvent(null);
    setReportEvent(null);
    setShowForm(true);
  };

  const handleSave = async (e: React.FormEvent, initialStatus?: EventStatus) => {
    e.preventDefault();
    if (!hodScope || saveLockRef.current || saving) return;
    setError(null);
    setSuccess(null);

    const targetBranch = resolveHodTargetBranch(hodScope, selectedBranchId);
    if (!targetBranch) {
      setError('Select a valid branch within your authorized HOD scope.');
      return;
    }
    if (!form.title.trim() || !form.activity_date) {
      setError('Event title and event date are required.');
      return;
    }
    if (form.end_time && !form.event_time) {
      setError('Start time is required when an end time is provided.');
      return;
    }
    if (form.event_time && form.end_time && form.end_time <= form.event_time) {
      setError('End time must be later than start time.');
      return;
    }
    if (hodScope.isGroupHod && !form.target_semester.trim()) {
      setError('DESH Group HOD must select Semester 1 or Semester 2.');
      return;
    }
    const normalizedTargetYear = formatTargetYears(parseTargetYears(form.target_year)) || null;
    if (hodScope.isGroupHod && normalizedTargetYear && !isTargetYearAllFirstYear(normalizedTargetYear)) {
      setError('DESH Group HOD events are restricted to First Year (FY) only.');
      return;
    }

    if (!editingId && initialStatus === 'Published') {
      const ok = await confirm({
        title: 'Save & Publish Event',
        message: `Publish "${form.title.trim()}" immediately so eligible students can view it?`,
        confirmLabel: 'Publish Now',
        variant: 'primary',
      });
      if (!ok) return;
    }

    saveLockRef.current = true;
    setSaving(true);
    let uploadedPhoto: string | null = null;
    try {
      if (imageFile) {
        uploadedPhoto = await uploadToStorage('activity-photos', imageFile);
      }

      const nextPhotos = [...keptPhotos, ...(uploadedPhoto ? [uploadedPhoto] : [])];
      const payload: Record<string, any> = {
        title: sanitizeText(form.title, 150),
        description: sanitizeText(form.description, 2000) || null,
        event_category: form.event_category,
        speaker_name: sanitizeText(form.speaker_name, 120) || null,
        speaker_designation: sanitizeText(form.speaker_designation, 120) || null,
        speaker_organization: sanitizeText(form.speaker_organization, 160) || null,
        activity_date: form.activity_date,
        event_time: form.event_time || null,
        end_time: form.end_time || null,
        venue: sanitizeText(form.venue, 200) || null,
        event_mode: form.event_mode,
        academic_year: sanitizeText(form.academic_year, 30) || null,
        target_branch: targetBranch.branch_name,
        branch_id: targetBranch.id,
        academic_level: targetBranch.academic_level,
        target_year: normalizedTargetYear,
        target_semester: sanitizeText(form.target_semester, 40) || null,
        target_class: sanitizeText(form.target_class, 40) || null,
        attendance_verification_mode: form.attendance_verification_mode,
        updated_at: new Date().toISOString(),
      };
      if (editingId || nextPhotos.length > 0) {
        payload.photo_urls = nextPhotos;
      }

      if (editingId) {
        const { error: updErr } = await supabase.from('activities').update(payload).eq('id', editingId);
        if (updErr) throw updErr;
        if (removedPhotos.length > 0) {
          await supabase.storage.from('e-institute-files').remove(removedPhotos).catch(() => {});
        }
        setSuccess('Event updated.');
      } else {
        payload.event_status = initialStatus ?? 'Draft';
        payload.created_by = user?.id ?? null;
        const { error: insErr } = await supabase.from('activities').insert(payload);
        if (insErr) throw insErr;
        setSuccess(`Event created as ${payload.event_status}.`);
      }

      uploadedPhoto = null;
      setShowForm(false);
      setEditingId(null);
      setImageFile(null);
      setKeptPhotos([]);
      setRemovedPhotos([]);
      await loadData();
    } catch (err: any) {
      if (uploadedPhoto) {
        await supabase.storage.from('e-institute-files').remove([uploadedPhoto]).catch(() => {});
      }
      setError(sanitizeErrorMessage(err, 'Failed to save event. If uploading an event image, confirm HOD Storage policy is enabled.'));
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  const handleStatusChange = async (ev: EventRecord, status: EventStatus) => {
    const ok = await confirm({
      title: `${status} Event`,
      message: `Are you sure you want to mark "${ev.title}" as ${status}?`,
      confirmLabel: `Yes, ${status}`,
      cancelLabel: 'Cancel',
      variant: status === 'Cancelled' ? 'warning' : 'primary',
    });
    if (!ok) return;
    setError(null);
    setSuccess(null);
    const { error: stErr } = await setEventStatusRpc(ev.id, status);
    if (stErr) {
      setError(sanitizeErrorMessage(stErr, 'Failed to update event status.'));
      return;
    }
    setSuccess(`Event marked as ${status}.`);
    await loadData();
  };

  const confirmDeleteEvent = async () => {
    if (!deleteTarget || deleteLockRef.current || deleting) return;
    deleteLockRef.current = true;
    setDeleting(true);
    setError(null);
    setSuccess(null);
    const target = deleteTarget;
    try {
      const { error: rpcErr } = await hodDeleteEventRpc(target.id);
      if (rpcErr) {
        if (!isRpcMissingError(rpcErr, 'hod_delete_event')) {
          setError(sanitizeErrorMessage(rpcErr, 'Cannot delete event (it may already have student feedback or attendance). Archive or cancel it instead.'));
          setDeleteTarget(null);
          return;
        }
        const { error: delErr } = await supabase.from('activities').delete().eq('id', target.id);
        if (delErr) {
          setError(sanitizeErrorMessage(delErr, 'Cannot delete event (apply Migration 060 for safe deletion of events with empty forms/logs, or Archive it instead).'));
          setDeleteTarget(null);
          return;
        }
      }
      if (Array.isArray(target.photo_urls) && target.photo_urls.length > 0) {
        await supabase.storage.from('e-institute-files').remove(target.photo_urls).catch(() => {});
      }
      if (editingId === target.id) {
        setShowForm(false);
        setEditingId(null);
      }
      if (builderEvent?.id === target.id) setBuilderEvent(null);
      if (reportEvent?.id === target.id) setReportEvent(null);
      setDeleteTarget(null);
      setSuccess(`Deleted event "${target.title}".`);
      await loadData();
    } finally {
      deleteLockRef.current = false;
      setDeleting(false);
    }
  };

  const filteredEvents = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return events.filter((ev) => {
      if (statusFilter !== 'ALL' && (ev.event_status || 'Published') !== statusFilter) return false;
      if (q) {
        const hay = `${ev.title} ${ev.event_category ?? ''} ${ev.speaker_name ?? ''} ${ev.target_branch ?? ''} ${ev.venue ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [events, searchTerm, statusFilter]);

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  const allowedSemesters = semesters.filter((s) => {
    if (hodScope?.isGroupHod) {
      return s.semester_number >= 1 && s.semester_number <= 2;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Event Management"
        subtitle={hodScope ? formatHodScopeLabel(hodScope) : 'Create events, dynamic feedback forms, and NAAC-oriented reports.'}
        badge={<span className="badge-amethyst tabular-nums">{events.length} events</span>}
        backTo="/hod"
        backLabel="Back to Dashboard"
        actions={
          <button type="button" onClick={openCreate} className="btn-fintech text-xs sm:text-sm">
            <Plus className="h-4 w-4" aria-hidden="true" /> Create Event
          </button>
        }
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {builderEvent && (
        <div className="card-fintech">
          <FeedbackFormBuilder event={builderEvent} onClose={() => setBuilderEvent(null)} onChanged={() => void loadData()} />
        </div>
      )}

      {reportEvent && (
        <div className="card-fintech">
          <EventReportPanel event={reportEvent} branches={branches} onClose={() => setReportEvent(null)} onEventUpdated={() => void loadData()} />
        </div>
      )}

      {showForm && (
        <form onSubmit={(e) => handleSave(e, 'Draft')} className="card-fintech space-y-4">
          <h2 className="section-title">{editingId ? 'Edit Event' : 'Create Event'}</h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="hod-ev-title" className="form-label">Event Title *</label>
              <input id="hod-ev-title" required maxLength={150} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className="w-full" />
            </div>
            <div>
              <label htmlFor="hod-ev-cat" className="form-label">Event Category *</label>
              <select id="hod-ev-cat" value={form.event_category} onChange={(e) => setForm({ ...form, event_category: e.target.value as EventCategory })} className="w-full">
                {EVENT_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="hod-ev-spk" className="form-label">Resource Person / Speaker</label>
              <input id="hod-ev-spk" maxLength={120} value={form.speaker_name} onChange={(e) => setForm({ ...form, speaker_name: e.target.value })} className="w-full" />
            </div>
            <div>
              <label htmlFor="hod-ev-spk-des" className="form-label">Speaker Designation</label>
              <input id="hod-ev-spk-des" maxLength={120} value={form.speaker_designation} onChange={(e) => setForm({ ...form, speaker_designation: e.target.value })} className="w-full" />
            </div>
            <div>
              <label htmlFor="hod-ev-spk-org" className="form-label">Speaker Organization</label>
              <input id="hod-ev-spk-org" maxLength={160} value={form.speaker_organization} onChange={(e) => setForm({ ...form, speaker_organization: e.target.value })} className="w-full" />
            </div>
            <div>
              <label htmlFor="hod-ev-date" className="form-label">Event Date *</label>
              <input id="hod-ev-date" type="date" required value={form.activity_date} onChange={(e) => setForm({ ...form, activity_date: e.target.value })} className="w-full" />
            </div>
            <div>
              <label htmlFor="hod-ev-start" className="form-label">Start Time</label>
              <input id="hod-ev-start" type="time" value={form.event_time} onChange={(e) => setForm({ ...form, event_time: e.target.value })} className="w-full" />
            </div>
            <div>
              <label htmlFor="hod-ev-end" className="form-label">End Time</label>
              <input id="hod-ev-end" type="time" value={form.end_time} onChange={(e) => setForm({ ...form, end_time: e.target.value })} className="w-full" />
            </div>
            <div>
              <label htmlFor="hod-ev-venue" className="form-label">Venue / Platform</label>
              <input id="hod-ev-venue" maxLength={200} value={form.venue} onChange={(e) => setForm({ ...form, venue: e.target.value })} className="w-full" />
            </div>
            <div>
              <label htmlFor="hod-ev-mode" className="form-label">Event Mode</label>
              <select id="hod-ev-mode" value={form.event_mode} onChange={(e) => setForm({ ...form, event_mode: e.target.value as EventMode })} className="w-full">
                {EVENT_MODES.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="hod-ev-ay" className="form-label">Academic Year</label>
              <input id="hod-ev-ay" placeholder="e.g. 2026-27" value={form.academic_year} onChange={(e) => setForm({ ...form, academic_year: e.target.value })} className="w-full" />
            </div>
            <div>
              {hodScope && (
                <LockedHodBranchField
                  id="hod-ev-branch"
                  scope={hodScope}
                  label="Target Branch *"
                  required
                  selectedBranchId={selectedBranchId}
                  onBranchChange={setSelectedBranchId}
                />
              )}
            </div>
            <div>
              <span className="form-label">Target Year (Blank = All Years)</span>
              <div className="flex flex-wrap gap-2 pt-1" role="group" aria-label="Target academic years">
                {(hodScope?.isGroupHod ? (['FY'] as const) : CANONICAL_EVENT_YEARS).map((yr) => {
                  const selected = parseTargetYears(form.target_year);
                  const checked = selected.includes(yr);
                  return (
                    <label
                      key={yr}
                      className={`inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-semibold transition ${
                        checked
                          ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8] dark:border-[#00E5FF] dark:bg-[#172554] dark:text-[#00E5FF]'
                          : 'border-[#CBD5E1] bg-white text-[#475569] hover:bg-[#F8FAFC] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const next = e.target.checked
                            ? [...selected, yr]
                            : selected.filter((item) => item !== yr);
                          setForm({ ...form, target_year: formatTargetYears(next) });
                        }}
                      />
                      <span>{yr}</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div>
              <label htmlFor="hod-ev-sem" className="form-label">Target Semester{hodScope?.isGroupHod ? ' *' : ''}</label>
              <select id="hod-ev-sem" required={Boolean(hodScope?.isGroupHod)} value={form.target_semester} onChange={(e) => setForm({ ...form, target_semester: e.target.value })} className="w-full">
                <option value="">{hodScope?.isGroupHod ? 'Select Semester 1 or 2' : 'All Semesters (Optional)'}</option>
                {allowedSemesters.map((s) => (
                  <option key={s.id} value={s.display_name}>
                    {formatSemesterLabel(s.display_name, semesters, 'short')}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="hod-ev-class" className="form-label">Target Division / Class</label>
              <input id="hod-ev-class" placeholder="e.g. A or A,B (blank = all)" value={form.target_class} onChange={(e) => setForm({ ...form, target_class: e.target.value })} className="w-full" />
            </div>
            <div>
              <label htmlFor="hod-ev-attmode" className="form-label">Attendance Verification Mode</label>
              <select id="hod-ev-attmode" value={form.attendance_verification_mode} onChange={(e) => setForm({ ...form, attendance_verification_mode: e.target.value as AttendanceVerificationMode })} className="w-full">
                <option value="FEEDBACK_ONLY">Feedback Recorded (Unverified)</option>
                <option value="HOD_MANUAL">HOD Manual Verification</option>
                <option value="OTP">Event OTP Verification</option>
              </select>
            </div>
            <div>
              <label htmlFor="hod-ev-img" className="form-label">Event Image (Optional)</label>
              <input id="hod-ev-img" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setImageFile(e.target.files?.[0] ?? null)} className="w-full" />
              {editingId && keptPhotos.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {keptPhotos.map((photoPath, idx) => (
                    <div key={`${photoPath}-${idx}`} className="inline-flex items-center gap-1 rounded-lg border border-[#CBD5E1] px-2 py-1 text-xs dark:border-[#3B82F6]/30">
                      <button
                        type="button"
                        onClick={() => {
                          void openStorageFile(photoPath).catch((err) =>
                            setError(sanitizeErrorMessage(err, 'Unable to open event photo.'))
                          );
                        }}
                        className="text-[#2563EB] hover:underline dark:text-[#00E5FF]"
                      >
                        Photo {idx + 1}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove photo ${idx + 1}`}
                        onClick={() => {
                          setKeptPhotos((prev) => prev.filter((_, i) => i !== idx));
                          setRemovedPhotos((prev) => [...prev, photoPath]);
                        }}
                        className="text-rose-600 hover:text-rose-700 dark:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="sm:col-span-2 lg:col-span-3">
              <label htmlFor="hod-ev-desc" className="form-label">Description</label>
              <textarea id="hod-ev-desc" rows={3} maxLength={2000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="w-full" />
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => setShowForm(false)} className="btn-fintech-secondary text-xs sm:text-sm">Cancel</button>
            <button type="submit" disabled={saving} className="btn-fintech-secondary text-xs sm:text-sm disabled:opacity-50">
              {saving ? 'Saving...' : editingId ? 'Save Changes' : 'Save Draft'}
            </button>
            {!editingId && (
              <button type="button" disabled={saving} onClick={(e) => void handleSave(e, 'Published')} className="btn-fintech text-xs sm:text-sm disabled:opacity-50">
                Save &amp; Publish
              </button>
            )}
          </div>
        </form>
      )}

      {!loading && events.length > 0 && (
        <div className="no-print card-fintech !p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="hod-ev-search" className="form-label">Search Events</label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B] dark:text-[#8294BC]" aria-hidden="true" />
                <input
                  id="hod-ev-search"
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Title, speaker, venue, branch..."
                  className="w-full !pl-9"
                />
              </div>
            </div>
            <div>
              <label htmlFor="hod-ev-status-filter" className="form-label">Status Filter</label>
              <select
                id="hod-ev-status-filter"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'ALL' | EventStatus)}
                className="w-full"
              >
                <option value="ALL">All Statuses</option>
                {EVENT_STATUSES.map((st) => (
                  <option key={st} value={st}>{st}</option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {loading ? <LoadingSkeleton rows={5} /> : filteredEvents.length === 0 ? (
        <EmptyState
          icon={CalendarDays}
          title={events.length === 0 ? 'No events created yet' : 'No matching events'}
          message={events.length === 0 ? 'Create a department event to add feedback forms and track attendance.' : 'Try clearing your search or status filter.'}
          compact
        />
      ) : (
        <div className="space-y-3">
          {filteredEvents.map((ev) => (
            <div key={ev.id} className="card-fintech space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-bold text-[#0B122C] dark:text-[#F4F7FF]">{ev.title}</h3>
                    <span className={ev.event_status === 'Published' ? 'badge-green' : ev.event_status === 'Draft' ? 'badge-amber' : 'badge-amethyst'}>
                      {ev.event_status || 'Published'}
                    </span>
                    <span className="text-xs text-[#64748B] dark:text-[#8294BC]">{ev.event_category || 'Other'} · {ev.event_mode || 'Offline'}</span>
                  </div>
                  <p className="mt-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                    {`${ev.activity_date}${ev.event_time ? ` · ${String(ev.event_time).slice(0, 5)}${ev.end_time ? `–${String(ev.end_time).slice(0, 5)}` : ''}` : ''}${ev.venue ? ` · ${ev.venue}` : ''}${ev.speaker_name ? ` · Speaker: ${ev.speaker_name}` : ''}`}
                  </p>
                  <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#8294BC]">
                    {`Target: ${ev.academic_level ? `${ev.academic_level} · ` : ''}${ev.target_branch || 'Campus-wide'}${ev.target_year ? ` · ${ev.target_year}` : ''}${ev.target_semester ? ` · ${ev.target_semester}` : ''}${ev.target_class ? ` · Div ${ev.target_class}` : ''}`}
                  </p>
                  {ev.event_status === 'Draft' && (
                    <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      Hidden from students until Published.
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => setPreviewEvent(ev)} className="btn-inline-action text-xs">Preview</button>
                  <button type="button" onClick={() => openEdit(ev)} className="btn-inline-action text-xs">Edit</button>
                  <button type="button" onClick={() => { setReportEvent(null); setBuilderEvent(ev); }} className="btn-inline-action text-xs text-[#2563EB] dark:text-[#00E5FF]">Create / Edit Feedback Form</button>
                  <button type="button" onClick={() => { setBuilderEvent(null); setReportEvent(ev); }} className="btn-inline-action text-xs text-emerald-600 dark:text-emerald-400">Reports &amp; Attendance</button>
                  {ev.event_status === 'Draft' && (
                    <button type="button" onClick={() => void handleStatusChange(ev, 'Published')} className="btn-inline-action text-xs text-emerald-600">Publish</button>
                  )}
                  {ev.event_status === 'Published' && (
                    <>
                      <button type="button" onClick={() => void handleStatusChange(ev, 'Completed')} className="btn-inline-action text-xs">Complete</button>
                      <button type="button" onClick={() => void handleStatusChange(ev, 'Cancelled')} className="btn-inline-action text-xs text-amber-600">Cancel</button>
                    </>
                  )}
                  {(ev.event_status === 'Completed' || ev.event_status === 'Cancelled' || ev.event_status === 'Archived') && (
                    <>
                      {(ev.event_status === 'Cancelled' || ev.event_status === 'Archived') && (
                        <button type="button" onClick={() => void handleStatusChange(ev, 'Published')} className="btn-inline-action text-xs text-emerald-600">Re-publish</button>
                      )}
                      {ev.event_status !== 'Archived' && (
                        <button type="button" onClick={() => void handleStatusChange(ev, 'Archived')} className="btn-inline-action text-xs">Archive</button>
                      )}
                    </>
                  )}
                  <button type="button" onClick={() => setDeleteTarget(ev)} className="btn-inline-action text-xs text-rose-600">Delete</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <ModalDialog open={Boolean(previewEvent)} onClose={() => setPreviewEvent(null)} title={previewEvent?.title ?? ''} subtitle={previewEvent ? `${previewEvent.event_category || 'Other'} · ${previewEvent.event_mode || 'Offline'}` : ''} maxWidthClass="max-w-xl">
        {previewEvent && (
          <div className="space-y-2 text-sm text-[#475569] dark:text-[#B8C7E8]">
            <p><strong>Date:</strong> {previewEvent.activity_date} {previewEvent.event_time ? String(previewEvent.event_time).slice(0, 5) : ''}{previewEvent.end_time ? `–${String(previewEvent.end_time).slice(0, 5)}` : ''}</p>
            <p><strong>Venue:</strong> {previewEvent.venue || '-'}</p>
            <p><strong>Resource Person:</strong> {[previewEvent.speaker_name, previewEvent.speaker_designation, previewEvent.speaker_organization].filter(Boolean).join(', ') || '-'}</p>
            <p><strong>Target:</strong> {[previewEvent.academic_level, previewEvent.target_branch, previewEvent.target_year, previewEvent.target_semester, previewEvent.target_class ? `Div ${previewEvent.target_class}` : null].filter(Boolean).join(' · ') || 'Campus-wide'}</p>
            {previewEvent.description && <p className="pt-2">{previewEvent.description}</p>}
            {Array.isArray(previewEvent.photo_urls) && previewEvent.photo_urls.length > 0 && (
              <div className="pt-2 space-y-2">
                <strong>Event Photos:</strong>
                <div className="flex flex-wrap gap-2">
                  {previewEvent.photo_urls.map((photoPath, idx) => (
                    <button
                      key={`${photoPath}-${idx}`}
                      type="button"
                      onClick={() => {
                        void openStorageFile(photoPath).catch((err) =>
                          setError(sanitizeErrorMessage(err, 'Unable to open event photo.'))
                        );
                      }}
                      className="btn-inline-action text-xs"
                    >
                      View Photo {idx + 1}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </ModalDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDeleteEvent}
        title="Delete Event"
        message={`Delete "${deleteTarget?.title ?? ''}" (${deleteTarget?.event_status || 'Published'})? Events with student feedback or attendance are protected and must be Archived instead.`}
        confirmLabel="Delete Event"
        variant="danger"
        loading={deleting}
      />
    </div>
  );
};

export default HodEventsPage;
