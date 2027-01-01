// src/pages/student/StudentDashboard.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { Activity, BookOpen, Calendar, FileQuestion, FlaskConical, Megaphone } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { getCurrentStudentProfile, StudentProfile } from '../../lib/studentHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import { fetchCampusSettingsSafe, isMissingColumnError, isMissingRpcError } from '../../lib/adminHelpers';
import {
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  SemesterRow,
} from '../../lib/semesterHelpers';
import PdfPrintButtons from '../../components/common/PdfPrintButtons';
import PageHeader from '../../components/ui/PageHeader';
import { ActionTile, StatCard } from '../../components/ui/DashboardCard';
import { NeonDonutCard, NeonVerticalBarChart, SegmentedNeonRing } from '../../components/ui/NeonCharts';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const DAY_ORDER: Record<string, number> = {
  Monday: 1,
  Tuesday: 2,
  Wednesday: 3,
  Thursday: 4,
  Friday: 5,
  Saturday: 6,
};

const StudentDashboard: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [student, setStudent] = useState<StudentProfile | null>(null);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [announcements, setAnnouncements] = useState<any[]>([]);
  const [defaulterActivities, setDefaulterActivities] = useState<any[]>([]);
  const [timetable, setTimetable] = useState<any[]>([]);
  const [liveAttendanceLabel, setLiveAttendanceLabel] = useState<string>('—');
  const [liveAttendancePct, setLiveAttendancePct] = useState<number | null>(null);
  const [attendanceThreshold, setAttendanceThreshold] = useState<number>(75);
  const [attendanceCounts, setAttendanceCounts] = useState<{ present: number; absent: number; total: number }>({
    present: 0,
    absent: 0,
    total: 0,
  });
  const [liveAttendanceLow, setLiveAttendanceLow] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (role !== 'STUDENT') return;
    let cancelled = false;
    const loadDashboard = async () => {
      setLoading(true);
      setError(null);
      const [res, semRes] = await Promise.all([
        getCurrentStudentProfile(user?.email, user?.id),
        fetchSemestersSafe(),
      ]);
      if (cancelled) return;
      setSemesters(semRes.data);
      if (res.error || !res.student) {
        setError(sanitizeErrorMessage(res.error, 'Student profile not found.'));
        setLoading(false);
        return;
      }

      setStudent(res.student);

      const stu = res.student;
      const runAnnQuery = async () => {
        let q = await supabase
          .from('announcements')
          .select('id,title,content,year,branch,branch_id,academic_level,semester,class_name,created_at')
          .eq('is_published', true)
          .order('created_at', { ascending: false })
          .limit(30);
        if (q.error && isMissingColumnError(q.error)) {
          q = await supabase
            .from('announcements')
            .select('id,title,content,year,branch,semester,class_name,created_at')
            .eq('is_published', true)
            .order('created_at', { ascending: false })
            .limit(30) as any;
        }
        return q;
      };

      const [annRes, defRes, ttRes, summaryRpcRes, settingsRes] = await Promise.all([
        runAnnQuery(),
        supabase
          .from('defaulter_activities')
          .select('id,activity_title,due_date,status')
          .eq('student_id', stu.id)
          .order('created_at', { ascending: false })
          .range(0, 199),
        (() => {
          let q = supabase
            .from('timetables')
            .select('id,day_of_week,start_time,end_time,subject_name,year,branch_id,academic_level,faculty:faculty_id(name),classroom:classroom_id(name)')
            .eq('branch', stu.branch)
            .eq('semester', stu.semester)
            .eq('class_name', stu.class_name)
            .order('start_time')
            .range(0, 199);
          if (stu.branch_id) {
            q = q.eq('branch_id', stu.branch_id);
          } else if (stu.academic_level) {
            q = q.eq('academic_level', stu.academic_level);
          }
          return q;
        })(),
        supabase.rpc('get_student_attendance_summary'),
        fetchCampusSettingsSafe(),
      ]);
      const thresh = settingsRes.attendanceThreshold;
      setAttendanceThreshold(thresh);

      let fallbackPresent: number | null = null;
      let fallbackAbsent: number | null = null;
      let fallbackTotal: number | null = null;
      let fallbackPct: number | null = null;

      let attendanceError: string | null = null;
      if (!summaryRpcRes.error && summaryRpcRes.data && typeof summaryRpcRes.data === 'object') {
        const s = summaryRpcRes.data as {
          total_records?: number;
          present_count?: number;
          absent_count?: number;
          attendance_percentage?: number;
        };
        fallbackTotal = Number(s.total_records ?? 0);
        fallbackPresent = Number(s.present_count ?? 0);
        fallbackAbsent = Number(s.absent_count ?? Math.max(0, fallbackTotal - fallbackPresent));
        fallbackPct =
          fallbackTotal > 0 ? Number(((fallbackPresent / fallbackTotal) * 100).toFixed(1)) : null;
      } else if (isMissingRpcError(summaryRpcRes.error, 'get_student_attendance_summary')) {
        const thRecRes = await supabase
          .from('theory_attendance_records')
          .select('status')
          .eq('student_id', stu.id)
          .range(0, 4999);
        if (thRecRes.error) {
          attendanceError = sanitizeErrorMessage(thRecRes.error, 'Failed to load attendance summary.');
        } else {
          const records = thRecRes.data ?? [];
          if (records.length > 0) {
            fallbackTotal = records.length;
            fallbackPresent = records.filter((r: any) => r.status === 'PRESENT').length;
            fallbackAbsent = Math.max(0, fallbackTotal - fallbackPresent);
            fallbackPct = Number(((fallbackPresent / fallbackTotal) * 100).toFixed(1));
          } else {
            fallbackTotal = 0;
            fallbackPresent = 0;
            fallbackAbsent = 0;
          }
        }
      } else if (summaryRpcRes.error) {
        attendanceError = sanitizeErrorMessage(summaryRpcRes.error, 'Failed to load attendance summary.');
      }
      if (cancelled) return;

      if (annRes.error || defRes.error || ttRes.error || attendanceError) {
        setError(
          attendanceError ||
          sanitizeErrorMessage(
            annRes.error || defRes.error || ttRes.error,
            'Failed to load dashboard data.'
          )
        );
      } else {
        const scopedAnns = (annRes.data ?? [])
          .filter((a: any) => {
            if (a.academic_level && stu.academic_level && String(a.academic_level).toUpperCase() !== String(stu.academic_level).toUpperCase()) return false;
            if (a.branch_id) {
              if (!stu.branch_id || a.branch_id !== stu.branch_id) return false;
            } else if (a.branch) {
              if (!a.academic_level || !stu.academic_level) return false;
              if (String(a.branch).trim().toLowerCase() !== stu.branch.trim().toLowerCase()) return false;
            }
            if (a.year && !matchesYearFilter(a.year, stu.year)) return false;
            if (a.semester && !matchesSemesterFilter(a.semester, stu.semester)) return false;
            if (a.class_name && String(a.class_name).trim().toLowerCase() !== stu.class_name.trim().toLowerCase()) return false;
            return true;
          })
          .slice(0, 5);
        setAnnouncements(scopedAnns);
        setDefaulterActivities(defRes.data ?? []);

        if ((fallbackTotal ?? 0) > 0 && fallbackPct !== null) {
          setLiveAttendancePct(fallbackPct);
          setLiveAttendanceLabel(`${fallbackPct.toFixed(1)}%`);
          setAttendanceCounts({
            present: fallbackPresent ?? 0,
            absent: fallbackAbsent ?? 0,
            total: fallbackTotal ?? 0,
          });
          setLiveAttendanceLow(fallbackPct < thresh);
        } else if (stu.attendance_percentage != null) {
          const pct = Number(stu.attendance_percentage);
          setLiveAttendancePct(Number(pct.toFixed(1)));
          setLiveAttendanceLabel(`${pct.toFixed(1)}%`);
          setAttendanceCounts({ present: 0, absent: 0, total: 0 });
          setLiveAttendanceLow(pct < thresh);
        } else {
          setLiveAttendancePct(null);
          setLiveAttendanceLabel('—');
          setAttendanceCounts({ present: 0, absent: 0, total: 0 });
          setLiveAttendanceLow(Boolean(stu.is_defaulter));
        }

        const filteredTt = (ttRes.data ?? [])
          .filter((t: any) => !t.year || !stu.year || matchesYearFilter(t.year, stu.year))
          .sort(
            (a: any, b: any) =>
              (DAY_ORDER[a.day_of_week] ?? 99) - (DAY_ORDER[b.day_of_week] ?? 99) ||
              String(a.start_time ?? '').localeCompare(String(b.start_time ?? ''))
          );
        setTimetable(filteredTt);
      }
      setLoading(false);
    };
    loadDashboard();
    return () => {
      cancelled = true;
    };
  }, [role, user?.email, user?.id]);

  const weeklyScheduleBars = useMemo(() => {
    const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const map = new Map<string, number>();
    timetable.forEach((t) => {
      const d = String(t.day_of_week ?? '').trim();
      if (d) map.set(d, (map.get(d) ?? 0) + 1);
    });
    return days.map((d) => ({
      label: d,
      shortLabel: d.slice(0, 3),
      value: map.get(d) ?? 0,
      hint: `${d}: ${map.get(d) ?? 0} scheduled lectures`,
    }));
  }, [timetable]);

  if (role !== 'STUDENT') {
    return <p className="alert-error">Access denied. Students only.</p>;
  }

  const quickLinks = [
    { name: 'Practical Management', desc: 'Perform practicals and view attendance', path: '/student/practicals', icon: FlaskConical, accent: 'blue' as const },
    { name: 'Assignment Management & Notes', desc: 'Submit assignments and download notes', path: '/student/assignments', icon: BookOpen, accent: 'cyan' as const },
    { name: 'Question Bank', desc: 'View and download class question banks', path: '/student/question-bank', icon: FileQuestion, accent: 'blue' as const },
    { name: 'Events & Feedback', desc: 'Mark event attendance and submit feedback', path: '/student/events', icon: Activity, accent: 'purple' as const },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Student Dashboard"
        subtitle="Your academic overview, practicals, assignments, and campus events."
      />

      {error && <div role="alert" className="alert-error">{error}</div>}

      {loading ? (
        <LoadingSkeleton rows={4} cardGrid />
      ) : (
        <>
          {student && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="card-fintech min-w-0">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#8294BC]">
                  Student Name
                </div>
                <div className="mt-1.5 break-words text-lg font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                  {student.name}
                </div>
              </div>
              <div className="card-fintech min-w-0">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#8294BC]">
                  Student ID
                </div>
                <div className="mt-1.5 break-all text-lg sm:text-xl font-bold tabular-nums text-[#0891B2] dark:text-[#00E5FF]">
                  {student.student_code || '—'}
                </div>
              </div>
              <StatCard label="Roll Number" value={student.roll_no} accent="blue" />
              <div className="card-fintech min-w-0 sm:col-span-2 lg:col-span-2">
                <div className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#8294BC]">
                  Course &amp; Class
                </div>
                <div className="mt-1.5 break-words text-sm sm:text-base font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                  {`${student.academic_level ? `${student.academic_level} · ` : ''}${formatAcademicYearLabel(student.year, 'short')} ${student.branch} ${formatSemesterLabel(student.semester, semesters, 'short')} (${student.class_name})`}
                </div>
              </div>
              <StatCard
                label="Attendance"
                value={liveAttendanceLabel}
                accent={liveAttendanceLow ? 'magenta' : 'cyan'}
                hint={attendanceCounts.total > 0 ? `${attendanceCounts.present}/${attendanceCounts.total} present` : undefined}
              />
            </div>
          )}

          {student && (
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-12">
              <div className="min-w-0 xl:col-span-4 card-fintech flex flex-col items-center justify-center">
                <SegmentedNeonRing
                  percentage={liveAttendancePct}
                  label="Attendance Standing"
                  sublabel={
                    attendanceCounts.total > 0
                      ? `${attendanceCounts.present} present · ${attendanceCounts.absent} absent`
                      : liveAttendanceLow
                        ? `Action required (<${attendanceThreshold}%)`
                        : 'Awaiting marked theory lectures'
                  }
                  accent={liveAttendanceLow ? 'magenta' : 'cyan'}
                />
              </div>

              {attendanceCounts.total > 0 ? (
                <div className="min-w-0 xl:col-span-4">
                  <NeonDonutCard
                    title="Theory Lecture Split"
                    centerValue={attendanceCounts.total}
                    centerCaption="Marked"
                    badgeText={liveAttendanceLow ? `Below ${attendanceThreshold}%` : 'On Track'}
                    badgeAccent={liveAttendanceLow ? 'magenta' : 'cyan'}
                    segments={[
                      { label: 'Present', value: attendanceCounts.present, accent: 'cyan' },
                      { label: 'Absent', value: attendanceCounts.absent, accent: 'magenta' },
                    ]}
                  />
                </div>
              ) : (
                <div className="min-w-0 xl:col-span-4">
                  <NeonDonutCard
                    title="Defaulter Tasks"
                    centerValue={defaulterActivities.length}
                    centerCaption="Assigned"
                    badgeText={defaulterActivities.length > 0 ? 'Pending Check' : 'Clear'}
                    badgeAccent={defaulterActivities.length > 0 ? 'amber' : 'cyan'}
                    segments={[
                      {
                        label: 'Completed',
                        value: defaulterActivities.filter((d) => d.status === 'COMPLETED').length,
                        accent: 'cyan',
                      },
                      {
                        label: 'Pending',
                        value: defaulterActivities.filter((d) => d.status !== 'COMPLETED').length,
                        accent: 'magenta',
                      },
                    ]}
                  />
                </div>
              )}

              <div className="min-w-0 md:col-span-2 xl:col-span-4 card-fintech space-y-4">
                <div className="border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
                  <h2 className="section-title">Weekly Lecture Schedule</h2>
                  <p className="text-xs text-[#475569] dark:text-[#B8C7E8]">Scheduled lectures across Monday–Saturday</p>
                </div>
                <NeonVerticalBarChart
                  data={weeklyScheduleBars}
                  primaryLabel="Lectures"
                  emptyMessage="No timetable lectures scheduled yet."
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {quickLinks.map((q) => (
              <ActionTile
                key={q.path}
                title={q.name}
                description={q.desc}
                to={q.path}
                icon={q.icon}
                accent={q.accent}
              />
            ))}
          </div>

          <div className="card-fintech space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="section-title">My Class Timetable</h2>
                {student && (
                  <p className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8]">
                    {`${formatAcademicYearLabel(student.year, 'full')} · ${student.branch} · ${formatSemesterLabel(student.semester, semesters, 'full')} · ${student.class_name}`}
                  </p>
                )}
              </div>
              {timetable.length > 0 && (
                <PdfPrintButtons
                  title="Student Class Timetable"
                  academicLevel={student?.academic_level ?? null}
                  department={student?.branch ?? null}
                  branchId={student?.branch_id ?? null}
                  academicYear={student?.year ?? null}
                  semester={student?.semester ?? null}
                  reportClassName={student?.class_name ?? null}
                  subtitle={
                    student
                      ? `${student.name} (${student.roll_no}) · ${student.branch} ${formatSemesterLabel(student.semester, semesters, 'short')} ${student.class_name}`
                      : ''
                  }
                  columns={['Day', 'Time', 'Subject', 'Faculty', 'Classroom']}
                  rows={timetable.map((t) => [
                    t.day_of_week,
                    `${t.start_time?.slice(0, 5) ?? ''} - ${t.end_time?.slice(0, 5) ?? ''}`,
                    t.subject_name,
                    t.faculty?.name ?? '-',
                    t.classroom?.name ?? '-',
                  ])}
                  filename="student_timetable"
                  showPrintButton={false}
                />
              )}
            </div>
            {timetable.length === 0 ? (
              <EmptyState icon={Calendar} message="No timetable lectures scheduled for your semester and class yet." compact />
            ) : (
              <>
                <div className="space-y-2.5 md:hidden">
                  {timetable.map((t) => (
                    <div key={t.id} className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-[#2563EB] dark:text-[#00E5FF]">
                          {t.day_of_week}
                        </span>
                        <span className="text-xs font-semibold tabular-nums text-[#475569] dark:text-[#B8C7E8]">
                          {`${t.start_time?.slice(0, 5) ?? ''} - ${t.end_time?.slice(0, 5) ?? ''}`}
                        </span>
                      </div>
                      <div className="mt-1 text-sm font-bold text-[#0B122C] dark:text-[#F4F7FF]">{t.subject_name}</div>
                      <div className="mt-1 text-xs text-[#475569] dark:text-[#B8C7E8]">
                        {t.faculty?.name ?? '-'} · Room {t.classroom?.name ?? '-'}
                      </div>
                    </div>
                  ))}
                </div>
                <div tabIndex={0} role="region" aria-label="My class timetable" className="hidden md:block table-shell">
                  <table className="min-w-[540px]">
                    <caption className="sr-only">Student weekly class timetable</caption>
                    <thead>
                      <tr>
                        <th scope="col">Day</th>
                        <th scope="col">Time</th>
                        <th scope="col">Subject</th>
                        <th scope="col">Faculty</th>
                        <th scope="col">Classroom</th>
                      </tr>
                    </thead>
                    <tbody>
                      {timetable.map((t) => (
                        <tr key={t.id}>
                          <td className="font-semibold">{t.day_of_week}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8] tabular-nums">
                            {`${t.start_time?.slice(0, 5) ?? ''} - ${t.end_time?.slice(0, 5) ?? ''}`}
                          </td>
                          <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{t.subject_name}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{t.faculty?.name ?? '-'}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{t.classroom?.name ?? '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="card-fintech space-y-3">
              <h2 className="section-title">Recent Announcements</h2>
              {announcements.length === 0 ? (
                <EmptyState icon={Megaphone} message="No announcements yet." compact />
              ) : (
                <ul className="divide-y divide-[#E2E8F0] dark:divide-[#3B82F6]/15">
                  {announcements.map((a) => (
                    <li key={a.id} className="py-2.5 first:pt-0 last:pb-0">
                      <div className="font-semibold text-sm text-[#0B122C] dark:text-[#F4F7FF]">{a.title}</div>
                      <div className="mt-0.5 text-xs text-[#475569] dark:text-[#B8C7E8]">{a.content}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="card-fintech space-y-3">
              <h2 className="section-title">Assigned Activities</h2>
              {defaulterActivities.length === 0 ? (
                <EmptyState icon={Activity} message="No assigned activities." compact />
              ) : (
                <ul className="divide-y divide-[#E2E8F0] dark:divide-[#3B82F6]/15">
                  {defaulterActivities.map((act) => (
                    <li key={act.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0 text-sm">
                      <span className="min-w-0 break-words font-semibold text-[#0B122C] dark:text-[#F4F7FF]">{act.activity_title}</span>
                      <span className={`shrink-0 ${act.status === 'COMPLETED' ? 'badge-green' : 'badge-amber'}`}>
                        {`${act.status}${act.due_date ? ` (Due: ${act.due_date})` : ''}`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default StudentDashboard;
