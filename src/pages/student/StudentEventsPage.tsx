// src/pages/student/StudentEventsPage.tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, KeyRound, RefreshCw } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { getCurrentStudentProfile, StudentProfile } from '../../lib/studentHelpers';
import { isMissingColumnError, isMissingRelationError } from '../../lib/adminHelpers';
import {
  EventRecord,
  FeedbackFormRow,
  getEventFeedbackDisplayState,
  matchesTargetClass,
  matchesTargetSemester,
  matchesTargetYear,
  retryEventAttendanceSyncRpc,
  verifyEventAttendanceOtpRpc,
} from '../../lib/eventManagementHelpers';
import { openStorageFile } from '../../lib/facultyHelpers';
import DynamicFeedbackFormModal from '../../components/student/DynamicFeedbackFormModal';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import ModalDialog from '../../components/ui/ModalDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const StudentEventsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [formsMap, setFormsMap] = useState<Record<string, FeedbackFormRow>>({});
  const [dynRespMap, setDynRespMap] = useState<Record<string, { id: string; attendance_sync_status: string; submitted_at: string }>>({});
  const [attendanceMap, setAttendanceMap] = useState<Record<string, any>>({});
  const [feedbackMap, setFeedbackMap] = useState<Record<string, any>>({});

  // Legacy single-rating inline form state (for pre-054 events without dynamic form)
  const [activeFeedbackId, setActiveFeedbackId] = useState<string | null>(null);
  const [rating, setRating] = useState('5');
  const [comments, setComments] = useState('');

  // Dynamic feedback & details modals
  const [detailEvent, setDetailEvent] = useState<EventRecord | null>(null);
  const [dynamicFormEvent, setDynamicFormEvent] = useState<EventRecord | null>(null);
  const [otpModalEvent, setOtpModalEvent] = useState<EventRecord | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [verifyingOtp, setVerifyingOtp] = useState(false);

  const [loading, setLoading] = useState(true);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [submittingFbId, setSubmittingFbId] = useState<string | null>(null);
  const [retryingRespId, setRetryingRespId] = useState<string | null>(null);
  const actionLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await getCurrentStudentProfile(user?.email, user?.id);
    if (res.error || !res.student) {
      setError(sanitizeErrorMessage(res.error, 'Student profile not found.'));
      setLoading(false);
      return;
    }

    setStudent(res.student);

    const runEventsQuery = async () => {
      let q = await supabase
        .from('activities')
        .select('id,title,description,activity_date,event_time,end_time,venue,event_mode,event_category,event_status,academic_year,speaker_name,speaker_designation,speaker_organization,guest_details,target_branch,target_year,target_semester,target_class,branch_id,academic_level,photo_urls,attendance_verification_mode')
        .order('activity_date', { ascending: false });
      if (q.error && isMissingColumnError(q.error)) {
        q = await supabase
          .from('activities')
          .select('id,title,description,activity_date,event_time,speaker_name,guest_details,target_branch,target_class,branch_id,academic_level')
          .order('activity_date', { ascending: false }) as any;
      }
      if (q.error && isMissingColumnError(q.error)) {
        q = await supabase
          .from('activities')
          .select('id,title,description,activity_date,event_time,speaker_name,guest_details,target_branch,target_class')
          .order('activity_date', { ascending: false }) as any;
      }
      return q;
    };

    const runAttQuery = async () => {
      let q = await supabase
        .from('event_attendance')
        .select('id,activity_id,status,verification_status,verification_method,recorded_at')
        .eq('student_id', res.student!.id);
      if (q.error && isMissingColumnError(q.error)) {
        q = await supabase
          .from('event_attendance')
          .select('id,activity_id,status,recorded_at')
          .eq('student_id', res.student!.id) as any;
      }
      return q;
    };

    const [evtRes, attRes, fbRes] = await Promise.all([
      runEventsQuery(),
      runAttQuery(),
      supabase
        .from('event_feedback')
        .select('id,activity_id,rating,comments,submitted_at')
        .eq('student_id', res.student.id),
    ]);

    if (evtRes.error || attRes.error || fbRes.error) {
      setError(sanitizeErrorMessage(evtRes.error || attRes.error || fbRes.error, 'Failed to load events.'));
      setLoading(false);
      return;
    }

    const stu = res.student;
    const isStudentActive = String(stu.status ?? 'ACTIVE').trim().toUpperCase() === 'ACTIVE';
    const scopedEvents = !isStudentActive ? [] : (evtRes.data ?? []).filter((ev: any) => {
      if (ev.event_status && ev.event_status !== 'Published' && ev.event_status !== 'Completed') return false;
      if (ev.branch_id) {
        if (!stu.branch_id || ev.branch_id !== stu.branch_id) return false;
        if (ev.academic_level && stu.academic_level && String(ev.academic_level).toUpperCase() !== String(stu.academic_level).toUpperCase()) return false;
      } else if (ev.target_branch) {
        if (!ev.academic_level || !stu.academic_level) return false;
        if (String(ev.academic_level).toUpperCase() !== String(stu.academic_level).toUpperCase()) return false;
        if (String(ev.target_branch).trim().toLowerCase() !== stu.branch.trim().toLowerCase()) return false;
      } else if (ev.academic_level) {
        if (!stu.academic_level || String(ev.academic_level).toUpperCase() !== String(stu.academic_level).toUpperCase()) return false;
      }
      if (!matchesTargetYear(ev.target_year, stu.year)) return false;
      if (!matchesTargetSemester(ev.target_semester, stu.semester)) return false;
      if (!matchesTargetClass(ev.target_class, stu.class_name)) return false;
      return true;
    }) as EventRecord[];
    setEvents(scopedEvents);

    const aMap: Record<string, any> = {};
    (attRes.data ?? []).forEach((a: any) => { aMap[a.activity_id] = a; });
    setAttendanceMap(aMap);

    const fMap: Record<string, any> = {};
    (fbRes.data ?? []).forEach((f: any) => { fMap[f.activity_id] = f; });
    setFeedbackMap(fMap);

    // Optional dynamic form & response lookup (tolerates pre-054 DB cleanly)
    const eventIds = scopedEvents.map((e) => e.id);
    if (eventIds.length > 0) {
      const [dynFormsRes, dynRespRes] = await Promise.all([
        supabase
          .from('event_feedback_forms')
          .select('id,activity_id,title,description,status,submission_deadline,allow_resubmission,auto_record_attendance,template_code,template_version,current_version_no,published_version_id')
          .in('activity_id', eventIds),
        supabase
          .from('event_feedback_responses')
          .select('id,activity_id,attendance_sync_status,submitted_at,submission_seq')
          .eq('student_id', res.student.id)
          .order('submission_seq', { ascending: false }),
      ]);

      const fm: Record<string, FeedbackFormRow> = {};
      if (dynFormsRes.error) {
        if (!isMissingRelationError(dynFormsRes.error)) {
          setError(sanitizeErrorMessage(dynFormsRes.error, 'Failed to load dynamic feedback forms.'));
        }
      } else {
        (dynFormsRes.data ?? []).forEach((row: any) => { fm[row.activity_id] = row; });
      }
      setFormsMap(fm);

      const rm: Record<string, { id: string; attendance_sync_status: string; submitted_at: string }> = {};
      if (dynRespRes.error) {
        if (!isMissingRelationError(dynRespRes.error)) {
          setError(sanitizeErrorMessage(dynRespRes.error, 'Failed to load feedback submission status.'));
        }
      } else {
        (dynRespRes.data ?? []).forEach((row: any) => {
          if (!rm[row.activity_id]) rm[row.activity_id] = row;
        });
      }
      setDynRespMap(rm);
    } else {
      setFormsMap({});
      setDynRespMap({});
    }

    setLoading(false);
  }, [user?.email, user?.id]);

  useEffect(() => {
    if (role === 'STUDENT') loadData();
  }, [role, loadData]);

  const toggleFeedbackForm = (eventId: string) => {
    setActiveFeedbackId((prev) => (prev === eventId ? null : eventId));
    setRating('5');
    setComments('');
    setError(null);
  };

  const handleMarkAttendance = async (activityId: string) => {
    if (!student || actionLockRef.current || markingId) return;
    setError(null);
    setSuccess(null);

    if (attendanceMap[activityId]) {
      setError('Event attendance already recorded.');
      return;
    }

    actionLockRef.current = true;
    setMarkingId(activityId);
    try {
      const { error: insErr } = await supabase.from('event_attendance').insert({
        activity_id: activityId,
        student_id: student.id,
        status: 'PRESENT',
      });

      if (insErr) {
        setError(sanitizeErrorMessage(insErr, 'Failed to record event attendance.'));
        return;
      }

      setSuccess('Event attendance recorded.');
      await loadData();
    } finally {
      actionLockRef.current = false;
      setMarkingId(null);
    }
  };

  const handleSubmitLegacyFeedback = async (e: React.FormEvent, activityId: string) => {
    e.preventDefault();
    if (!student || actionLockRef.current || submittingFbId) return;
    setError(null);
    setSuccess(null);

    const cleanComments = sanitizeText(comments, 2000);
    if (!cleanComments) {
      setError('Please enter feedback comments.');
      return;
    }

    actionLockRef.current = true;
    setSubmittingFbId(activityId);
    try {
      const { error: insErr } = await supabase.from('event_feedback').insert({
        activity_id: activityId,
        student_id: student.id,
        rating: Number(rating),
        comments: cleanComments,
      });

      if (insErr) {
        setError(sanitizeErrorMessage(insErr, 'Failed to submit event feedback.'));
        return;
      }

      setSuccess('Event feedback submitted.');
      setActiveFeedbackId(null);
      setRating('5');
      setComments('');
      await loadData();
    } finally {
      actionLockRef.current = false;
      setSubmittingFbId(null);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!otpModalEvent || actionLockRef.current || verifyingOtp) return;
    const cleanOtp = otpCode.trim();
    if (!cleanOtp) {
      setError('Please enter the event OTP.');
      return;
    }
    actionLockRef.current = true;
    setVerifyingOtp(true);
    setError(null);
    setSuccess(null);
    try {
      const { data, error: vErr } = await verifyEventAttendanceOtpRpc(
        otpModalEvent.id,
        cleanOtp,
        dynRespMap[otpModalEvent.id]?.id ?? null
      );
      if (vErr || !data?.ok) {
        setError(data?.message || sanitizeErrorMessage(vErr, 'OTP verification failed.'));
        return;
      }
      setOtpCode('');
      setOtpModalEvent(null);
      setSuccess('Physical event attendance verified.');
      await loadData();
    } finally {
      actionLockRef.current = false;
      setVerifyingOtp(false);
    }
  };

  const handleRetrySync = async (responseId: string) => {
    if (actionLockRef.current || retryingRespId) return;
    actionLockRef.current = true;
    setRetryingRespId(responseId);
    setError(null);
    try {
      const { error: rErr } = await retryEventAttendanceSyncRpc(responseId);
      if (rErr) {
        setError(sanitizeErrorMessage(rErr, 'Attendance retry failed.'));
        return;
      }
      setSuccess('Event attendance recorded successfully.');
      await loadData();
    } finally {
      actionLockRef.current = false;
      setRetryingRespId(null);
    }
  };

  if (role !== 'STUDENT') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Events & Feedback"
        subtitle="View eligible campus events, submit feedback, and track attendance."
        badge={<span className="badge-amethyst tabular-nums">{events.length} events</span>}
        backTo="/student"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            title="Student Events & Attendance"
            academicLevel={student?.academic_level ?? null}
            department={student?.branch ?? null}
            branchId={student?.branch_id ?? null}
            academicYear={student?.year ?? null}
            semester={student?.semester ?? null}
            reportClassName={student?.class_name ?? null}
            subtitle={student ? `${student.roll_no} - ${student.name}` : ''}
            columns={['Event Title', 'Date', 'Speaker', 'Attendance', 'Feedback']}
            rows={events.map((ev) => {
              const att = attendanceMap[ev.id];
              const attText = att
                ? att.verification_status === 'VERIFIED'
                  ? 'VERIFIED'
                  : 'RECORDED (UNVERIFIED)'
                : 'NOT MARKED';
              const fbText = dynRespMap[ev.id]
                ? 'SUBMITTED'
                : feedbackMap[ev.id]
                  ? `${feedbackMap[ev.id].rating}/5`
                  : 'PENDING';
              return [ev.title, ev.activity_date, ev.speaker_name ?? '-', attText, fbText];
            })}
            filename="student_events"
            showPrintButton={false}
          />
        }
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : events.length === 0 ? (
        <EmptyState
          icon={Activity}
          title="No campus events available"
          message="Upcoming department or institute events will appear here."
        />
      ) : (
        <div className="space-y-4">
          {events.map((ev) => {
            const att = attendanceMap[ev.id];
            const legacyFb = feedbackMap[ev.id];
            const dynForm = formsMap[ev.id] ?? null;
            const dynResp = dynRespMap[ev.id] ?? null;
            const isDynamic = Boolean(dynForm);
            const hasSubmittedAny = Boolean(dynResp || legacyFb);
            const displayState = getEventFeedbackDisplayState(ev, dynForm, hasSubmittedAny);
            const isFbOpen = activeFeedbackId === ev.id;
            const canFillDynamic =
              isDynamic &&
              dynForm!.status === 'Published' &&
              !(dynForm!.submission_deadline && new Date(dynForm!.submission_deadline).getTime() < Date.now()) &&
              (!dynResp || dynForm!.allow_resubmission);

            return (
              <div key={ev.id} className="card-fintech space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="section-title">{ev.title}</h2>
                      <span className={displayState === 'Feedback Submitted' ? 'badge-green' : displayState === 'Feedback Available' ? 'badge-amethyst' : 'badge-amber'}>
                        {displayState}
                      </span>
                      {ev.event_category && (
                        <span className="text-xs text-[#64748B] dark:text-[#8294BC]">{ev.event_category}</span>
                      )}
                    </div>
                    <p className="text-xs text-[#475569] dark:text-[#B8C7E8] mt-1">
                      {`Date: ${ev.activity_date}${ev.event_time ? ` · Time: ${String(ev.event_time).slice(0, 5)}${ev.end_time ? `–${String(ev.end_time).slice(0, 5)}` : ''}` : ''}${ev.venue ? ` · Venue: ${ev.venue}` : ''}${ev.speaker_name ? ` · Speaker: ${ev.speaker_name}` : ''}`}
                    </p>
                    {ev.description && (
                      <p className="mt-1.5 text-sm text-[#475569] dark:text-[#B8C7E8] line-clamp-2">{ev.description}</p>
                    )}
                  </div>

                  <div className="no-print flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => setDetailEvent(ev)} className="btn-inline-action text-xs sm:text-sm">
                      Details
                    </button>

                    {att ? (
                      <span className={att.verification_status === 'VERIFIED' ? 'badge-green' : 'badge-amethyst'}>
                        {att.verification_status === 'VERIFIED' ? 'Attendance Verified' : 'Attendance Recorded'}
                      </span>
                    ) : !isDynamic ? (
                      <button
                        type="button"
                        disabled={markingId === ev.id}
                        onClick={() => handleMarkAttendance(ev.id)}
                        className="btn-fintech text-xs sm:text-sm disabled:opacity-50"
                      >
                        {markingId === ev.id ? 'Recording...' : 'Submit Event Attendance'}
                      </button>
                    ) : null}

                    {ev.attendance_verification_mode === 'OTP' && (!att || att.verification_status !== 'VERIFIED') && (
                      <button
                        type="button"
                        onClick={() => {
                          setOtpCode('');
                          setOtpModalEvent(ev);
                        }}
                        className="btn-fintech-secondary text-xs sm:text-sm"
                      >
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" /> Verify OTP
                      </button>
                    )}

                    {dynResp?.attendance_sync_status === 'FAILED' && (
                      <button
                        type="button"
                        disabled={retryingRespId === dynResp.id}
                        onClick={() => void handleRetrySync(dynResp.id)}
                        className="btn-fintech-secondary text-xs"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Retry Attendance
                      </button>
                    )}

                    {isDynamic ? (
                      canFillDynamic ? (
                        <button
                          type="button"
                          onClick={() => setDynamicFormEvent(ev)}
                          className="btn-fintech text-xs sm:text-sm"
                        >
                          {dynResp ? 'Resubmit Feedback Form' : 'Fill Feedback Form'}
                        </button>
                      ) : dynResp ? (
                        <span className="badge-green">Feedback Submitted</span>
                      ) : (
                        <span className="badge-amber">Feedback Closed</span>
                      )
                    ) : legacyFb ? (
                      <span className="badge-amethyst">Feedback Submitted ({legacyFb.rating}/5)</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => toggleFeedbackForm(ev.id)}
                        className="btn-fintech-secondary text-xs sm:text-sm"
                      >
                        {isFbOpen ? 'Close Feedback' : 'Submit Feedback'}
                      </button>
                    )}
                  </div>
                </div>

                {!isDynamic && isFbOpen && !legacyFb && (
                  <form onSubmit={(e) => handleSubmitLegacyFeedback(e, ev.id)} className="no-print space-y-3 border-t border-[#CBD5E1] dark:border-[#1E3A8A] pt-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <label htmlFor={`evt-rating-${ev.id}`} className="form-label !mb-0">Rating:</label>
                      <select id={`evt-rating-${ev.id}`} value={rating} onChange={(e) => setRating(e.target.value)}>
                        <option value="5">5 - Excellent</option>
                        <option value="4">4 - Good</option>
                        <option value="3">3 - Average</option>
                        <option value="2">2 - Fair</option>
                        <option value="1">1 - Poor</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`evt-comments-${ev.id}`} className="form-label">Feedback Comments *</label>
                      <textarea id={`evt-comments-${ev.id}`} required maxLength={2000} placeholder="Share your feedback about the session..." value={comments} onChange={(e) => setComments(e.target.value)} className="w-full" rows={2} />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="submit" disabled={submittingFbId === ev.id} className="btn-fintech text-xs sm:text-sm disabled:opacity-50">
                        {submittingFbId === ev.id ? 'Submitting...' : 'Submit Feedback'}
                      </button>
                      <button type="button" onClick={() => toggleFeedbackForm(ev.id)} className="btn-fintech-secondary text-xs sm:text-sm">Cancel</button>
                    </div>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ModalDialog
        open={Boolean(detailEvent)}
        onClose={() => setDetailEvent(null)}
        title={detailEvent?.title ?? ''}
        subtitle={detailEvent ? `${detailEvent.event_category || 'Event'} · ${detailEvent.event_mode || 'Offline'}` : ''}
        maxWidthClass="max-w-xl"
      >
        {detailEvent && (
          <div className="space-y-2 text-sm text-[#475569] dark:text-[#B8C7E8]">
            <p><strong>Date:</strong> {detailEvent.activity_date} {detailEvent.event_time ? String(detailEvent.event_time).slice(0, 5) : ''}{detailEvent.end_time ? `–${String(detailEvent.end_time).slice(0, 5)}` : ''}</p>
            <p><strong>Venue / Platform:</strong> {detailEvent.venue || '-'}</p>
            <p><strong>Resource Person:</strong> {[detailEvent.speaker_name, detailEvent.speaker_designation, detailEvent.speaker_organization].filter(Boolean).join(', ') || '-'}</p>
            {detailEvent.guest_details && <p><strong>Guest Details:</strong> {detailEvent.guest_details}</p>}
            {detailEvent.description && <p className="pt-2">{detailEvent.description}</p>}
            {Array.isArray(detailEvent.photo_urls) && detailEvent.photo_urls.length > 0 && (
              <div className="pt-2 space-y-2">
                <strong>Event Photos:</strong>
                <div className="flex flex-wrap gap-2">
                  {detailEvent.photo_urls.map((photoPath, idx) => (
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

      {dynamicFormEvent && (
        <DynamicFeedbackFormModal
          event={dynamicFormEvent}
          open={Boolean(dynamicFormEvent)}
          onClose={() => setDynamicFormEvent(null)}
          onSubmitted={() => void loadData()}
        />
      )}

      <ModalDialog open={Boolean(otpModalEvent)} onClose={() => setOtpModalEvent(null)} preventClose={verifyingOtp} title="Verify Physical Event Attendance" subtitle={otpModalEvent?.title} maxWidthClass="max-w-sm">
        <form onSubmit={handleVerifyOtp} className="space-y-3">
          <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">Enter the event OTP shared by your HOD.</p>
          <input required maxLength={12} placeholder="Event OTP" value={otpCode} onChange={(e) => setOtpCode(e.target.value)} className="w-full" />
          <div className="flex justify-end gap-2">
            <button type="button" disabled={verifyingOtp} onClick={() => setOtpModalEvent(null)} className="btn-fintech-secondary text-xs disabled:opacity-50">Cancel</button>
            <button type="submit" disabled={verifyingOtp} className="btn-fintech text-xs disabled:opacity-50">{verifyingOtp ? 'Verifying...' : 'Verify'}</button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
};

export default StudentEventsPage;
