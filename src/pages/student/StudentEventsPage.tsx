// src/pages/student/StudentEventsPage.tsx
import React, { useCallback, useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { getCurrentStudentProfile, StudentProfile } from '../../lib/studentHelpers';
import { isMissingColumnError } from '../../lib/adminHelpers';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const StudentEventsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [attendanceMap, setAttendanceMap] = useState<Record<string, any>>({});
  const [feedbackMap, setFeedbackMap] = useState<Record<string, any>>({});

  const [activeFeedbackId, setActiveFeedbackId] = useState<string | null>(null);
  const [rating, setRating] = useState('5');
  const [comments, setComments] = useState('');

  const [loading, setLoading] = useState(true);
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [submittingFbId, setSubmittingFbId] = useState<string | null>(null);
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
        .select('id,title,description,activity_date,event_time,speaker_name,guest_details,target_branch,target_class,branch_id,academic_level')
        .order('activity_date', { ascending: false });
      if (q.error && isMissingColumnError(q.error)) {
        q = await supabase
          .from('activities')
          .select('id,title,description,activity_date,event_time,speaker_name,guest_details,target_branch,target_class')
          .order('activity_date', { ascending: false }) as any;
      }
      return q;
    };

    const [evtRes, attRes, fbRes] = await Promise.all([
      runEventsQuery(),
      supabase
        .from('event_attendance')
        .select('id,activity_id,status,recorded_at')
        .eq('student_id', res.student.id),
      supabase
        .from('event_feedback')
        .select('id,activity_id,rating,comments,submitted_at')
        .eq('student_id', res.student.id),
    ]);

    if (evtRes.error || attRes.error || fbRes.error) {
      setError(sanitizeErrorMessage(evtRes.error || attRes.error || fbRes.error, 'Failed to load events.'));
    } else {
      const stu = res.student;
      const scopedEvents = (evtRes.data ?? []).filter((ev: any) => {
        if (ev.academic_level && stu.academic_level && String(ev.academic_level).toUpperCase() !== String(stu.academic_level).toUpperCase()) return false;
        if (ev.branch_id && stu.branch_id) {
          if (ev.branch_id !== stu.branch_id) return false;
        } else if (ev.target_branch && String(ev.target_branch).trim().toLowerCase() !== stu.branch.trim().toLowerCase()) {
          return false;
        }
        if (ev.target_class && String(ev.target_class).trim().toLowerCase() !== stu.class_name.trim().toLowerCase()) return false;
        return true;
      });
      setEvents(scopedEvents);
      const aMap: Record<string, any> = {};
      (attRes.data ?? []).forEach((a) => { aMap[a.activity_id] = a; });
      setAttendanceMap(aMap);

      const fMap: Record<string, any> = {};
      (fbRes.data ?? []).forEach((f) => { fMap[f.activity_id] = f; });
      setFeedbackMap(fMap);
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
    if (!student || markingId) return;
    setError(null);
    setSuccess(null);

    if (attendanceMap[activityId]) {
      setError('Event attendance already recorded.');
      return;
    }

    setMarkingId(activityId);
    const { error: insErr } = await supabase.from('event_attendance').insert({
      activity_id: activityId,
      student_id: student.id,
      status: 'PRESENT',
    });
    setMarkingId(null);

    if (insErr) {
      setError(sanitizeErrorMessage(insErr, 'Failed to record event attendance.'));
      return;
    }

    setSuccess('Event attendance submitted.');
    loadData();
  };

  const handleSubmitFeedback = async (e: React.FormEvent, activityId: string) => {
    e.preventDefault();
    if (!student || submittingFbId) return;
    setError(null);
    setSuccess(null);

    const cleanComments = sanitizeText(comments, 2000);
    if (!cleanComments) {
      setError('Please enter feedback comments.');
      return;
    }

    setSubmittingFbId(activityId);
    const { error: insErr } = await supabase.from('event_feedback').insert({
      activity_id: activityId,
      student_id: student.id,
      rating: Number(rating),
      comments: cleanComments,
    });
    setSubmittingFbId(null);

    if (insErr) {
      setError(sanitizeErrorMessage(insErr, 'Failed to submit event feedback.'));
      return;
    }

    setSuccess('Event feedback submitted.');
    setActiveFeedbackId(null);
    setRating('5');
    setComments('');
    loadData();
  };

  if (role !== 'STUDENT') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Events & Feedback"
        subtitle="Mark attendance for campus events and submit your feedback."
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
            rows={events.map((ev) => [
              ev.title,
              ev.activity_date,
              ev.speaker_name ?? '-',
              attendanceMap[ev.id]?.status ?? 'NOT MARKED',
              feedbackMap[ev.id] ? `${feedbackMap[ev.id].rating}/5` : 'PENDING',
            ])}
            filename="student_events"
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
            const fb = feedbackMap[ev.id];
            const isFbOpen = activeFeedbackId === ev.id;
            return (
              <div key={ev.id} className="card-fintech space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="section-title">{ev.title}</h2>
                    <p className="text-xs text-[#475569] dark:text-[#B8C7E8] mt-1">
                      {`Date: ${ev.activity_date}${ev.event_time ? ` · Time: ${String(ev.event_time).slice(0, 5)}` : ''}${ev.speaker_name ? ` · Speaker: ${ev.speaker_name}` : ''}${ev.target_branch ? ` · Branch: ${ev.target_branch}` : ''}${ev.target_class ? ` · Class: ${ev.target_class}` : ''}`}
                    </p>
                    {ev.guest_details && <p className="mt-1 text-xs text-[#64748B] dark:text-[#8294BC]">{`Guest: ${ev.guest_details}`}</p>}
                    {ev.description && <p className="mt-1.5 text-sm text-[#475569] dark:text-[#B8C7E8]">{ev.description}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {att ? (
                      <span className="badge-green">
                        Attendance: {att.status}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={markingId === ev.id}
                        onClick={() => handleMarkAttendance(ev.id)}
                        className="no-print btn-fintech text-xs sm:text-sm disabled:opacity-50"
                      >
                        {markingId === ev.id ? 'Recording...' : 'Submit Event Attendance'}
                      </button>
                    )}

                    {fb ? (
                      <span className="badge-amethyst">
                        Feedback Submitted ({fb.rating}/5)
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => toggleFeedbackForm(ev.id)}
                        className="no-print btn-fintech-secondary text-xs sm:text-sm"
                      >
                        {isFbOpen ? 'Close Feedback' : 'Submit Feedback'}
                      </button>
                    )}
                  </div>
                </div>

                {isFbOpen && !fb && (
                  <form onSubmit={(e) => handleSubmitFeedback(e, ev.id)} className="no-print space-y-3 border-t border-[#CBD5E1] dark:border-[#1E3A8A] pt-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <label htmlFor={`evt-rating-${ev.id}`} className="form-label !mb-0">Rating:</label>
                      <select
                        id={`evt-rating-${ev.id}`}
                        value={rating}
                        onChange={(e) => setRating(e.target.value)}
                      >
                        <option value="5">5 - Excellent</option>
                        <option value="4">4 - Good</option>
                        <option value="3">3 - Average</option>
                        <option value="2">2 - Fair</option>
                        <option value="1">1 - Poor</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor={`evt-comments-${ev.id}`} className="form-label">Feedback Comments *</label>
                      <textarea
                        id={`evt-comments-${ev.id}`}
                        required
                        placeholder="Share your feedback about the session..."
                        value={comments}
                        onChange={(e) => setComments(e.target.value)}
                        className="w-full"
                        rows={2}
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="submit"
                        disabled={submittingFbId === ev.id}
                        className="btn-fintech text-xs sm:text-sm disabled:opacity-50"
                      >
                        {submittingFbId === ev.id ? 'Submitting...' : 'Submit Feedback'}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleFeedbackForm(ev.id)}
                        className="btn-fintech-secondary text-xs sm:text-sm"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default StudentEventsPage;
