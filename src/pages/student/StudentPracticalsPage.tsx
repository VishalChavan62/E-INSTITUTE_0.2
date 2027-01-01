// src/pages/student/StudentPracticalsPage.tsx
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { useFeedback } from '../../context/FeedbackContext';
import { getCurrentStudentProfile, StudentProfile, verifyLabSession } from '../../lib/studentHelpers';
import { verifyCampusLocation } from '../../lib/geofence';
import { openStorageFile, uploadToStorage } from '../../lib/facultyHelpers';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { isRpcMissingError } from '../../lib/adminHelpers';
import PageHeader from '../../components/ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const StudentPracticalsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const { confirm } = useFeedback();
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [practicals, setPracticals] = useState<any[]>([]);
  const [submissionsMap, setSubmissionsMap] = useState<Record<string, any>>({});
  const [attendanceMap, setAttendanceMap] = useState<Record<string, any>>({});

  const [activePracticalId, setActivePracticalId] = useState<string | null>(null);
  const [submissionText, setSubmissionText] = useState('');
  const [file, setFile] = useState<File | null>(null);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyFileKey, setBusyFileKey] = useState<string | null>(null);
  const submitLockRef = useRef(false);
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

    const [pracRes, subRes, attRes] = await Promise.all([
      (() => {
        let q = supabase
          .from('practicals')
          .select('id,title,description,subject_name,practical_date,practical_time,max_marks')
          .eq('year', res.student.year)
          .eq('branch', res.student.branch)
          .eq('semester', res.student.semester)
          .eq('class_name', res.student.class_name)
          .order('practical_date', { ascending: false })
          .range(0, 499);
        if (res.student.branch_id) {
          q = q.eq('branch_id', res.student.branch_id);
        } else if (res.student.academic_level) {
          q = q.eq('academic_level', res.student.academic_level);
        }
        return q;
      })(),
      supabase
        .from('practical_submissions')
        .select('id,practical_id,status,marks_obtained,file_url,submitted_at')
        .eq('student_id', res.student.id)
        .range(0, 999),
      supabase
        .from('practical_attendance')
        .select('id,practical_id,status,recorded_at')
        .eq('student_id', res.student.id)
        .range(0, 999),
    ]);

    if (pracRes.error || subRes.error || attRes.error) {
      setError(
        sanitizeErrorMessage(
          pracRes.error || subRes.error || attRes.error,
          'Failed to load practicals.'
        )
      );
    } else {
      setPracticals(pracRes.data ?? []);
      const sMap: Record<string, any> = {};
      (subRes.data ?? []).forEach((s) => { sMap[s.practical_id] = s; });
      setSubmissionsMap(sMap);

      const aMap: Record<string, any> = {};
      (attRes.data ?? []).forEach((a) => { aMap[a.practical_id] = a; });
      setAttendanceMap(aMap);
    }
    setLoading(false);
  }, [user?.email, user?.id]);

  useEffect(() => {
    if (role === 'STUDENT') loadData();
  }, [role, loadData]);

  const openPracticalForm = (practicalId: string | null) => {
    setActivePracticalId(practicalId);
    setSubmissionText('');
    setFile(null);
    setError(null);
  };

  const handlePerformPractical = async (e: React.FormEvent, practical: any) => {
    e.preventDefault();
    if (!student || submitLockRef.current || submitting) return;
    setError(null);
    setSuccess(null);

    if (attendanceMap[practical.id] || submissionsMap[practical.id]) {
      setError('Practical already submitted and attendance already recorded (duplicate prevented).');
      return;
    }

    const cleanSubmissionText = sanitizeText(submissionText, 4000);
    if (!cleanSubmissionText) {
      setError('Please enter your practical work or output summary.');
      return;
    }

    // 1. Lab Session verification
    const sessionCheck = verifyLabSession(practical.practical_date, practical.practical_time);
    if (!sessionCheck.active) {
      setError(sessionCheck.reason ?? 'Lab session is not active.');
      return;
    }

    const ok = await confirm({
      title: 'Submit Practical',
      message: `Submit "${practical.title}" and record practical attendance?`,
      confirmLabel: 'Submit',
      variant: 'primary',
    });
    if (!ok) return;

    // 2. Geofencing verification
    submitLockRef.current = true;
    setSubmitting(true);
    const geo = await verifyCampusLocation();
    if (!geo.allowed || geo.lat === undefined || geo.lng === undefined) {
      setError(geo.reason ?? 'Geofencing verification failed. You must be inside campus.');
      submitLockRef.current = false;
      setSubmitting(false);
      return;
    }

    let insertedSubId: string | null = null;
    let uploadedFilePath: string | null = null;
    try {
      uploadedFilePath = file ? await uploadToStorage('practical-submissions', file) : null;

      const { error: atomicErr } = await supabase.rpc('submit_practical_with_attendance', {
        p_practical_id: practical.id,
        p_student_id: student.id,
        p_submission_text: cleanSubmissionText,
        p_file_url: uploadedFilePath,
        p_student_lat: geo.lat,
        p_student_lng: geo.lng,
      });

      if (atomicErr) {
        if (!isRpcMissingError(atomicErr, 'submit_practical_with_attendance')) {
          throw atomicErr;
        }

        const { data: subRow, error: subErr } = await supabase
          .from('practical_submissions')
          .insert({
            practical_id: practical.id,
            student_id: student.id,
            submission_text: cleanSubmissionText,
            file_url: uploadedFilePath,
            status: 'SUBMITTED',
          })
          .select('id')
          .single();
        if (subErr) throw subErr;
        insertedSubId = subRow?.id ?? null;

        // Automatic practical attendance
        const { error: attErr } = await supabase.from('practical_attendance').insert({
          practical_id: practical.id,
          student_id: student.id,
          status: 'PRESENT',
          student_lat: geo.lat,
          student_lng: geo.lng,
        });
        if (attErr) throw attErr;
      }

      setSuccess('Practical submitted and practical attendance automatically recorded.');
      setActivePracticalId(null);
      setSubmissionText('');
      setFile(null);
      await loadData();
    } catch (err: any) {
      if (insertedSubId) {
        await supabase.from('practical_submissions').delete().eq('id', insertedSubId);
      }
      if (uploadedFilePath) {
        await supabase.storage.from('e-institute-files').remove([uploadedFilePath]).catch(() => { });
      }
      setError(sanitizeErrorMessage(err, 'Failed to submit practical.'));
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  };

  if (role !== 'STUDENT') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Practical Management"
        subtitle="Perform and submit practicals with automatic attendance verification."
        badge={<span className="badge-amethyst tabular-nums">{practicals.length} practicals</span>}
        backTo="/student"
        backLabel="Back to Dashboard"
        actions={
          <PdfPrintButtons
            title="Student Practicals & Attendance"
            academicLevel={student?.academic_level ?? null}
            department={student?.branch ?? null}
            branchId={student?.branch_id ?? null}
            academicYear={student?.year ?? null}
            semester={student?.semester ?? null}
            reportClassName={student?.class_name ?? null}
            subtitle={student ? `${student.roll_no} - ${student.name}` : ''}
            columns={['Title', 'Subject', 'Date & Time', 'Max Marks', 'Attendance', 'Status']}
            rows={practicals.map((p) => {
              const att = attendanceMap[p.id];
              const sub = submissionsMap[p.id];
              return [
                p.title,
                p.subject_name,
                `${p.practical_date} ${p.practical_time?.slice(0, 5) ?? ''}`,
                p.max_marks,
                att ? att.status : 'PENDING',
                sub ? `${sub.status}${sub.marks_obtained != null ? ` (${sub.marks_obtained}/${p.max_marks})` : ''}` : 'NOT SUBMITTED',
              ];
            })}
            filename="student_practicals"
            showPrintButton={false}
          />
        }
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : practicals.length === 0 ? (
        <EmptyState
          icon={FlaskConical}
          title="No practicals assigned"
          message="Scheduled lab practicals for your class will appear here."
        />
      ) : (
        <div className="space-y-4">
          {practicals.map((p) => {
            const sub = submissionsMap[p.id];
            const att = attendanceMap[p.id];
            const isOpen = activePracticalId === p.id;
            return (
              <div key={p.id} className="card-fintech space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="section-title">{p.title}</h2>
                    <p className="text-xs text-[#475569] dark:text-[#B8C7E8] mt-1">
                      {`${p.subject_name} · ${p.practical_date} ${p.practical_time?.slice(0, 5) ?? ''} · Max Marks: ${p.max_marks}`}
                    </p>
                    {p.description && <p className="mt-1.5 text-sm text-[#475569] dark:text-[#B8C7E8]">{p.description}</p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={att?.status === 'PRESENT' ? 'badge-green' : 'badge-amethyst'}>
                      Attendance: {att ? att.status : 'PENDING'}
                    </span>
                    <span className={sub ? (sub.status === 'EVALUATED' ? 'badge-green' : 'badge-amethyst') : 'badge-amber'}>
                      Status: {sub ? `${sub.status}${sub.marks_obtained != null ? ` (${sub.marks_obtained}/${p.max_marks})` : ''}` : 'NOT SUBMITTED'}
                    </span>
                    {sub?.file_url && (
                      <button
                        type="button"
                        disabled={busyFileKey !== null}
                        onClick={() => {
                          setError(null);
                          setBusyFileKey(`prac-sub:${sub.id}`);
                          void openStorageFile(sub.file_url)
                            .catch((err) => setError(sanitizeErrorMessage(err, 'Unable to open your practical file.')))
                            .finally(() => setBusyFileKey(null));
                        }}
                        className="no-print btn-inline-action text-xs sm:text-sm text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554] disabled:opacity-50"
                      >
                        {busyFileKey === `prac-sub:${sub.id}` ? 'Opening...' : 'View My File'}
                      </button>
                    )}
                  </div>
                </div>

                {!sub && (
                  <div className="no-print">
                    {!isOpen ? (
                      <button
                        type="button"
                        onClick={() => openPracticalForm(p.id)}
                        className="btn-fintech text-xs sm:text-sm"
                      >
                        Perform &amp; Submit Practical
                      </button>
                    ) : (
                      <form onSubmit={(e) => handlePerformPractical(e, p)} className="space-y-3 border-t border-[#CBD5E1] dark:border-[#1E3A8A] pt-3">
                        <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                          Submitting verifies both active lab session timing and campus geofencing, and automatically records your practical attendance.
                        </p>
                        <div>
                          <label htmlFor={`stu-prac-work-${p.id}`} className="form-label">Practical Work / Output Summary *</label>
                          <textarea
                            id={`stu-prac-work-${p.id}`}
                            required
                            maxLength={4000}
                            placeholder="Summarize program steps, observations, or output..."
                            value={submissionText}
                            onChange={(e) => setSubmissionText(e.target.value)}
                            className="w-full"
                            rows={3}
                          />
                        </div>
                        <div>
                          <label htmlFor={`stu-prac-file-${p.id}`} className="form-label">Attachment (Optional)</label>
                          <input
                            id={`stu-prac-file-${p.id}`}
                            type="file"
                            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                            className="block w-full"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="submit"
                            disabled={submitting}
                            className="btn-fintech text-xs sm:text-sm disabled:opacity-50"
                          >
                            {submitting ? 'Verifying & Submitting...' : 'Submit Practical'}
                          </button>
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => openPracticalForm(null)}
                            className="btn-fintech-secondary text-xs sm:text-sm disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default StudentPracticalsPage;
