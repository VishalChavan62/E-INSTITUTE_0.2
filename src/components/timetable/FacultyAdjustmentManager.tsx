// src/components/timetable/FacultyAdjustmentManager.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, UserCog } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { sanitizeErrorMessage } from '../../lib/security';
import {
  AcademicLevel,
  AdminFacultyBranchRow,
  AdminFacultyRow,
  BranchRow,
  buildFacultyBranchAssignmentsMap,
  fetchAllPages,
  fetchBranchesSafe,
  fetchFacultyBranchesSafe,
  isSameCourseBranch,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  HodBranchScope,
  matchesHodRecordScope,
} from '../../lib/hodHelpers';
import {
  cancelFacultyAdjustmentRpc,
  computeReplacementAvailability,
  createFacultyAdjustmentRpc,
  FacultyAdjustmentRow,
  FacultyAdjustmentStatus,
  fetchFacultyAdjustmentsSafe,
  getLocalIsoToday,
  getSingleRel,
  getWeekdayFromIsoDate,
  isSundayIsoDate,
  OPEN_ADJUSTMENT_STATUSES,
  TimetableLectureRow,
} from '../../lib/adjustmentHelpers';
import {
  BranchSelect,
  CourseTypeSelect,
  LockedHodBranchField,
} from '../common/BranchSubjectSelect';
import PageHeader from '../ui/PageHeader';
import ConfirmDialog from '../ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../ui/FeedbackStates';

interface FacultyAdjustmentManagerProps {
  mode: 'HOD' | 'TTC';
}

const FacultyAdjustmentManager: React.FC<FacultyAdjustmentManagerProps> = ({ mode }) => {
  const { role } = React.useContext(AuthContext);
  const expectedRole = mode === 'HOD' ? 'HOD' : 'TIME_TABLE_COORDINATOR';

  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const [allLectures, setAllLectures] = useState<TimetableLectureRow[]>([]);
  const [allFaculty, setAllFaculty] = useState<AdminFacultyRow[]>([]);
  const [facultyBranchRows, setFacultyBranchRows] = useState<AdminFacultyBranchRow[]>([]);
  const [adjustments, setAdjustments] = useState<FacultyAdjustmentRow[]>([]);
  const [migrationPending, setMigrationPending] = useState(false);

  const [selectedDate, setSelectedDate] = useState<string>(() => getLocalIsoToday());
  const [courseFilter, setCourseFilter] = useState<'ALL' | AcademicLevel>('ALL');
  const [branchFilterId, setBranchFilterId] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | FacultyAdjustmentStatus>('ALL');

  const [selectedLectureId, setSelectedLectureId] = useState('');
  const [replacementFacultyId, setReplacementFacultyId] = useState('');
  const [reason, setReason] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const submitLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [cancelTarget, setCancelTarget] = useState<FacultyAdjustmentRow | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const selectedWeekday = useMemo(() => getWeekdayFromIsoDate(selectedDate), [selectedDate]);
  const isSunday = useMemo(() => isSundayIsoDate(selectedDate), [selectedDate]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);

    const bRes = await fetchBranchesSafe();
    const branchRows = bRes.data;
    setBranches(branchRows);

    let scope: HodBranchScope | null = null;
    if (mode === 'HOD') {
      scope = await getCurrentHodScope(branchRows);
      setHodScope(scope);
      if (scope.invalid || !scope.branchId || !scope.branchName) {
        setError(scope.error || 'Your HOD account does not have a valid Course Type and Branch assignment.');
        setAllLectures([]);
        setAllFaculty([]);
        setAdjustments([]);
        setLoading(false);
        return;
      }
    }

    const [ttRes, facRes, fbRes, adjRes] = await Promise.all([
      fetchAllPages<TimetableLectureRow>((from, to) =>
        supabase
          .from('timetables')
          .select(
            'id,day_of_week,start_time,end_time,subject_name,subject_id,year,branch,branch_id,academic_level,semester,class_name,faculty_id,classroom_id,faculty:faculty_id(id,name),classroom:classroom_id(id,name),adjusted_at,original_faculty_id'
          )
          .order('day_of_week')
          .order('start_time')
          .order('id')
          .range(from, to)
      ),
      fetchAllPages<AdminFacultyRow>((from, to) =>
        supabase
          .from('faculty')
          .select('id,name,email,department,branch_id,academic_level')
          .order('name')
          .order('id')
          .range(from, to)
      ),
      fetchFacultyBranchesSafe(),
      fetchFacultyAdjustmentsSafe({
        branchId: mode === 'HOD' && scope?.branchId ? scope.branchId : null,
        includeCancelled: true,
      }),
    ]);

    const firstErr = bRes.error || fbRes.error || adjRes.error;
    if (firstErr || ttRes.error || facRes.error) {
      setError(
        firstErr ||
          sanitizeErrorMessage(ttRes.error || facRes.error, 'Failed to load timetable adjustment data.')
      );
    } else {
      setMigrationPending(adjRes.migrationPending);
      setAllLectures(ttRes.data ?? []);
      setAllFaculty(facRes.data ?? []);
      setFacultyBranchRows(fbRes.data ?? []);
      const scopedAdj =
        mode === 'HOD' && scope
          ? (adjRes.data ?? []).filter((a) => {
              const tt = getSingleRel(a.timetable);
              if (a.branch_id && scope!.branchId) return a.branch_id === scope!.branchId;
              return tt ? matchesHodRecordScope(tt, scope!, branchRows) : false;
            })
          : adjRes.data ?? [];
      setAdjustments(scopedAdj);
    }

    setLoading(false);
  }, [mode]);

  useEffect(() => {
    if (role === expectedRole) loadData();
  }, [role, expectedRole, loadData]);

  const facultyBranchesMap = useMemo(
    () => buildFacultyBranchAssignmentsMap(allFaculty, facultyBranchRows, branches),
    [allFaculty, facultyBranchRows, branches]
  );

  // Lectures visible to the user (branch-locked for HOD; filterable for TTC)
  const branchScopedLectures = useMemo(() => {
    return allLectures.filter((l) => {
      if (mode === 'HOD') {
        return hodScope && !hodScope.invalid
          ? matchesHodRecordScope(l, hodScope, branches)
          : false;
      }
      if (courseFilter !== 'ALL') {
        const matched = resolveRecordBranch(
          { branch_id: l.branch_id, academic_level: l.academic_level, branchName: l.branch },
          branches
        );
        const lvl = l.academic_level ?? matched?.academic_level ?? null;
        if (lvl !== courseFilter) return false;
      }
      if (branchFilterId) {
        const target = branches.find((b) => b.id === branchFilterId);
        if (!target) return false;
        return isSameCourseBranch(
          { branch_id: l.branch_id, academic_level: l.academic_level, branchName: l.branch },
          { branch_id: target.id, academic_level: target.academic_level, branchName: target.branch_name },
          branches
        );
      }
      return true;
    });
  }, [allLectures, mode, hodScope, branches, courseFilter, branchFilterId]);

  const classOptions = useMemo(() => {
    const classes = branchScopedLectures
      .filter((l) => !selectedWeekday || l.day_of_week === selectedWeekday)
      .map((l) => String(l.class_name ?? '').trim())
      .filter(Boolean);
    return [...new Set(classes)].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );
  }, [branchScopedLectures, selectedWeekday]);

  const dateLectures = useMemo(() => {
    if (!selectedWeekday || isSunday) return [];
    return branchScopedLectures.filter(
      (l) =>
        String(l.day_of_week).trim() === selectedWeekday &&
        (!classFilter || l.class_name === classFilter)
    );
  }, [branchScopedLectures, selectedWeekday, isSunday, classFilter]);

  // Keep selected lecture valid when date/branch/class changes
  useEffect(() => {
    if (dateLectures.length === 0) {
      if (selectedLectureId) setSelectedLectureId('');
      return;
    }
    if (!dateLectures.some((l) => l.id === selectedLectureId)) {
      setSelectedLectureId(dateLectures[0].id);
      setReplacementFacultyId('');
    }
  }, [dateLectures, selectedLectureId]);

  const selectedLecture = useMemo(
    () => dateLectures.find((l) => l.id === selectedLectureId) ?? null,
    [dateLectures, selectedLectureId]
  );

  const openAdjustmentsForDate = useMemo(
    () =>
      adjustments.filter(
        (a) => a.adjustment_date === selectedDate && OPEN_ADJUSTMENT_STATUSES.includes(a.status)
      ),
    [adjustments, selectedDate]
  );

  const openAdjByTimetableId = useMemo(() => {
    const map = new Map<string, FacultyAdjustmentRow>();
    openAdjustmentsForDate.forEach((a) => map.set(a.timetable_id, a));
    return map;
  }, [openAdjustmentsForDate]);

  const selectedLectureOpenAdj = selectedLecture
    ? openAdjByTimetableId.get(selectedLecture.id) ?? null
    : null;

  const replacementOptions = useMemo(() => {
    if (!selectedLecture || !selectedDate || isSunday) return [];
    return computeReplacementAvailability({
      lecture: selectedLecture,
      adjustmentDate: selectedDate,
      allLectures,
      activeAdjustmentsForDate: openAdjustmentsForDate,
      allFaculty,
      facultyBranchesMap,
      branches,
    });
  }, [
    selectedLecture,
    selectedDate,
    isSunday,
    allLectures,
    openAdjustmentsForDate,
    allFaculty,
    facultyBranchesMap,
    branches,
  ]);

  const availableReplacementCount = replacementOptions.filter((o) => o.available).length;

  const filteredAdjustmentsList = useMemo(() => {
    return adjustments.filter((a) => {
      if (statusFilter !== 'ALL' && a.status !== statusFilter) return false;
      if (mode === 'TTC' && (courseFilter !== 'ALL' || branchFilterId)) {
        const tt = getSingleRel(a.timetable);
        if (courseFilter !== 'ALL') {
          const lvl = a.academic_level ?? tt?.academic_level ?? null;
          if (lvl !== courseFilter) return false;
        }
        if (branchFilterId) {
          if (a.branch_id && a.branch_id !== branchFilterId) return false;
          if (!a.branch_id && tt) {
            const target = branches.find((b) => b.id === branchFilterId);
            if (
              target &&
              !isSameCourseBranch(
                { branch_id: tt.branch_id, academic_level: tt.academic_level, branchName: tt.branch },
                { branch_id: target.id, academic_level: target.academic_level, branchName: target.branch_name },
                branches
              )
            ) {
              return false;
            }
          }
        }
      }
      if (classFilter) {
        const tt = getSingleRel(a.timetable);
        if (tt && tt.class_name !== classFilter) return false;
      }
      return true;
    });
  }, [adjustments, statusFilter, mode, courseFilter, branchFilterId, classFilter, branches]);

  const handleSaveAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || saving) return;
    setError(null);
    setSuccess(null);

    if (migrationPending) {
      setError('Date-wise faculty adjustments table is not deployed yet. Apply Migration 042 first.');
      return;
    }

    if (!selectedDate || isSunday || !selectedWeekday) {
      setError('Please select a valid working day (Monday–Saturday).');
      return;
    }

    if (!selectedLecture) {
      setError('Please select a scheduled lecture for the selected date.');
      return;
    }

    if (selectedLectureOpenAdj) {
      setError(
        `An open (${selectedLectureOpenAdj.status}) adjustment already exists for this lecture on ${selectedDate}. Cancel it first before creating a new request.`
      );
      return;
    }

    if (!replacementFacultyId) {
      setError('Please select an eligible replacement faculty member.');
      return;
    }

    const pickedOpt = replacementOptions.find((o) => o.faculty.id === replacementFacultyId);
    if (!pickedOpt) {
      setError('Selected replacement faculty does not belong to this lecture\'s branch.');
      return;
    }
    if (!pickedOpt.available) {
      setError(`Conflict detected: ${pickedOpt.conflictLabel ?? 'Faculty is unavailable during this time slot.'}`);
      return;
    }

    submitLockRef.current = true;
    setSaving(true);
    try {
      const res = await createFacultyAdjustmentRpc({
        timetableId: selectedLecture.id,
        adjustmentDate: selectedDate,
        replacementFacultyId,
        reason,
      });

      if (res.error) {
        setError(res.error);
        return;
      }

      setSuccess(
        `Adjustment request sent (PENDING) for ${selectedLecture.subject_name} on ${selectedDate} (${selectedWeekday}). Transfer occurs only after substitute faculty accepts.`
      );
      setReplacementFacultyId('');
      setReason('');
      await loadData();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('e-institute:notifications-updated'));
      }
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  const confirmCancel = async () => {
    if (cancelling || !cancelTarget) return;
    setCancelling(true);
    setCancelError(null);
    const res = await cancelFacultyAdjustmentRpc(cancelTarget.id);
    setCancelling(false);

    if (!res.ok) {
      setCancelError(res.error || 'Failed to cancel adjustment.');
      return;
    }

    setCancelTarget(null);
    setSuccess('Adjustment cancelled. Original faculty schedule restored for that date.');
    await loadData();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('e-institute:notifications-updated'));
    }
  };

  const legacyCount = useMemo(
    () =>
      branchScopedLectures.filter((l) => Boolean(l.adjusted_at || l.original_faculty_id)).length,
    [branchScopedLectures]
  );

  if (role !== expectedRole) {
    return <p className="alert-error">Access denied.</p>;
  }

  const openCount = adjustments.filter((a) => OPEN_ADJUSTMENT_STATUSES.includes(a.status)).length;
  const legacyActiveStatusCount = adjustments.filter((a) => a.status === 'ACTIVE').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Date-Wise Faculty Adjustments"
        subtitle={
          mode === 'HOD' && hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : 'Send same-branch substitute requests. Responsibility transfers only after substitute acceptance.'
        }
        badge={<span className="badge-amethyst tabular-nums">{openCount} open</span>}
        backTo={mode === 'HOD' ? '/hod' : '/timetable-coordinator'}
        backLabel="Back to Dashboard"
      />

      {migrationPending && (
        <div role="status" className="alert-warn text-xs sm:text-sm">
          <strong>Database Setup Pending:</strong> Migration 042/043 (`public.faculty_adjustments`) is not applied yet. Adjustments cannot be saved until applied in Supabase.
        </div>
      )}

      {legacyActiveStatusCount > 0 && (
        <div role="status" className="alert-warn text-xs sm:text-sm">
          <strong>Legacy ACTIVE Adjustments Detected:</strong> {legacyActiveStatusCount} record(s) carry status `ACTIVE` from Migration 042. They are preserved untouched and NOT auto-converted to `ACCEPTED` for attendance or compliance transfer.
        </div>
      )}

      {legacyCount > 0 && (
        <div role="status" className="alert-warn text-xs sm:text-sm">
          <strong>Legacy Pre-042 Overrides Detected:</strong> {legacyCount} timetable row(s) still carry older in-place adjustment markers (`original_faculty_id` / `adjusted_at`). Existing records were preserved unchanged for manual review.
        </div>
      )}

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {/* Date & Scope Selection + Create Adjustment Form */}
      <form onSubmit={handleSaveAdjustment} className="no-print card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title">Request Substitute Faculty</h2>
          {selectedWeekday && (
            <span className={isSunday ? 'badge-rose' : 'badge-cyan'}>
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              {selectedDate} · {selectedWeekday}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="adj-date" className="form-label">Adjustment Date *</label>
            <input
              id="adj-date"
              type="date"
              required
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                setReplacementFacultyId('');
                setError(null);
              }}
              className="w-full"
            />
          </div>

          {mode === 'HOD' ? (
            <div className="sm:col-span-2 lg:col-span-2">
              {hodScope ? (
                <LockedHodBranchField id="adj-branch" scope={hodScope} label="Assigned Branch (Locked)" />
              ) : null}
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="adj-course" className="form-label">Course Type</label>
                <CourseTypeSelect
                  id="adj-course"
                  mode="filter"
                  value={courseFilter}
                  onChange={(lvl) => {
                    setCourseFilter((lvl || 'ALL') as 'ALL' | AcademicLevel);
                    setBranchFilterId('');
                    setClassFilter('');
                    setReplacementFacultyId('');
                  }}
                />
              </div>

              <div>
                <label htmlFor="adj-branch" className="form-label">Branch Filter</label>
                <BranchSelect
                  id="adj-branch"
                  mode="filter"
                  valueKey="id"
                  value={branchFilterId}
                  onChange={(bId) => {
                    setBranchFilterId(bId);
                    setClassFilter('');
                    setReplacementFacultyId('');
                  }}
                  branches={branches}
                  academicLevel={courseFilter}
                />
              </div>
            </>
          )}

          <div>
            <label htmlFor="adj-class" className="form-label">Class Filter</label>
            <select
              id="adj-class"
              value={classFilter}
              onChange={(e) => {
                setClassFilter(e.target.value);
                setReplacementFacultyId('');
              }}
              className="w-full"
            >
              <option value="">All Classes</option>
              {classOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>

        {isSunday ? (
          <p role="status" className="alert-warn text-xs sm:text-sm">
            Sundays have no scheduled timetable lectures. Choose a date from Monday to Saturday.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sm:col-span-2 lg:col-span-4">
              <label htmlFor="adj-lecture" className="form-label">
                Scheduled Lecture on {selectedWeekday || 'Selected Date'} *
              </label>
              <select
                id="adj-lecture"
                required
                disabled={dateLectures.length === 0}
                value={selectedLectureId}
                onChange={(e) => {
                  setSelectedLectureId(e.target.value);
                  setReplacementFacultyId('');
                }}
                className="w-full disabled:opacity-65"
              >
                <option value="">
                  {dateLectures.length === 0
                    ? `No lectures scheduled for ${selectedWeekday || 'this date'}`
                    : 'Select Lecture'}
                </option>
                {dateLectures.map((l) => {
                  const facName = getSingleRel(l.faculty)?.name ?? 'Unassigned';
                  const roomName = getSingleRel(l.classroom)?.name ?? 'No Room';
                  const openAdj = openAdjByTimetableId.get(l.id);
                  const replName = openAdj
                    ? getSingleRel(openAdj.replacement_faculty)?.name ?? 'Substitute'
                    : null;
                  const resolved = resolveRecordBranch(
                    { branch_id: l.branch_id, academic_level: l.academic_level, branchName: l.branch },
                    branches
                  );
                  const lvl = l.academic_level ?? resolved?.academic_level ?? null;
                  return (
                    <option key={l.id} value={l.id}>
                      {`${l.start_time.slice(0, 5)}–${l.end_time.slice(0, 5)} | ${l.subject_name} (${lvl ? `${lvl} · ` : ''}${l.branch} Sem-${l.semester} ${l.class_name}) | Room: ${roomName} | Original: ${facName}${replName && openAdj ? ` [${openAdj.status} → ${replName}]` : ''}`}
                    </option>
                  );
                })}
              </select>
            </div>

            {selectedLecture && (
              <div className="sm:col-span-2 lg:col-span-4 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3 text-xs text-[#475569] dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80 dark:text-[#B8C7E8] flex flex-wrap items-center gap-x-4 gap-y-1.5">
                <span>
                  <strong className="text-[#0B122C] dark:text-[#F4F7FF]">Original Faculty:</strong>{' '}
                  {getSingleRel(selectedLecture.faculty)?.name ?? 'Unassigned'}
                </span>
                <span>
                  <strong className="text-[#0B122C] dark:text-[#F4F7FF]">Slot:</strong>{' '}
                  {selectedLecture.start_time.slice(0, 5)}–{selectedLecture.end_time.slice(0, 5)}
                </span>
                <span>
                  <strong className="text-[#0B122C] dark:text-[#F4F7FF]">Room:</strong>{' '}
                  {getSingleRel(selectedLecture.classroom)?.name ?? '—'}
                </span>
                {selectedLectureOpenAdj && (
                  <span className={selectedLectureOpenAdj.status === 'ACCEPTED' ? 'badge-green' : 'badge-amber'}>
                    {selectedLectureOpenAdj.status} → {getSingleRel(selectedLectureOpenAdj.replacement_faculty)?.name ?? 'Substitute'}
                  </span>
                )}
              </div>
            )}

            <div className="sm:col-span-2">
              <label htmlFor="adj-replacement" className="form-label">
                Eligible Same-Branch Replacement Faculty *
              </label>
              <select
                id="adj-replacement"
                required
                disabled={
                  !selectedLecture ||
                  Boolean(selectedLectureOpenAdj) ||
                  replacementOptions.length === 0
                }
                value={replacementFacultyId}
                onChange={(e) => setReplacementFacultyId(e.target.value)}
                className="w-full disabled:opacity-65"
              >
                <option value="">
                  {!selectedLecture
                    ? 'Select a lecture first'
                    : selectedLectureOpenAdj
                      ? `Cancel existing ${selectedLectureOpenAdj.status} adjustment first`
                      : replacementOptions.length === 0
                        ? 'No eligible same-branch faculty found'
                        : availableReplacementCount === 0
                          ? 'All same-branch faculty are busy in this slot'
                          : 'Select Available Replacement Faculty'}
                </option>
                {replacementOptions.map((opt) => (
                  <option
                    key={opt.faculty.id}
                    value={opt.faculty.id}
                    disabled={!opt.available}
                  >
                    {opt.faculty.name}
                    {opt.available
                      ? ' — Available'
                      : ` — ${opt.conflictLabel ?? 'Unavailable'}`}
                  </option>
                ))}
              </select>
              {selectedLecture && !selectedLectureOpenAdj && replacementOptions.length === 0 && (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                  No eligible replacement faculty exists in this lecture&apos;s branch. Cross-branch substitution is blocked.
                </p>
              )}
              {selectedLecture && !selectedLectureOpenAdj && replacementOptions.length > 0 && availableReplacementCount === 0 && (
                <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                  Every same-branch faculty member has a conflicting lecture or adjustment during this time slot.
                </p>
              )}
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="adj-reason" className="form-label">Reason (Optional)</label>
              <input
                id="adj-reason"
                type="text"
                maxLength={300}
                placeholder="e.g. Medical leave, official duty"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full"
              />
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-[#64748B] dark:text-[#8294BC]">
            Creates a PENDING request. Substitute faculty must accept before lecture transfer.
          </span>
          <button
            type="submit"
            disabled={
              saving ||
              migrationPending ||
              isSunday ||
              !selectedLecture ||
              Boolean(selectedLectureOpenAdj) ||
              availableReplacementCount === 0
            }
            className="btn-fintech disabled:opacity-50"
          >
            {saving ? 'Sending Request...' : 'Send Adjustment Request'}
          </button>
        </div>
      </form>

      {/* Existing Adjustments List */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title">
            Recorded Adjustments ({filteredAdjustmentsList.length})
          </h2>
          <div className="flex items-center gap-2">
            <label htmlFor="adj-status-filter" className="sr-only">Filter by status</label>
            <select
              id="adj-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | FacultyAdjustmentStatus)}
              className="text-xs"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING">Pending</option>
              <option value="ACCEPTED">Accepted</option>
              <option value="REJECTED">Rejected</option>
              <option value="ACTIVE">Legacy Active</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </div>
        </div>

        {loading ? (
          <LoadingSkeleton rows={4} />
        ) : filteredAdjustmentsList.length === 0 ? (
          <EmptyState
            icon={UserCog}
            title="No adjustments found"
            message="Date-wise faculty substitution records will appear here."
            compact
          />
        ) : (
          <div className="table-shell" role="region" aria-label="Date-wise faculty adjustments" tabIndex={0}>
            <table className="min-w-[860px]">
              <caption className="sr-only">Date-wise faculty substitution records</caption>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Lecture</th>
                  <th scope="col">Original Faculty</th>
                  <th scope="col">Substitute Faculty</th>
                  <th scope="col">Created By / Reason</th>
                  <th scope="col">Status / Decision</th>
                  <th scope="col" className="no-print text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredAdjustmentsList.map((a) => {
                  const tt = getSingleRel(a.timetable);
                  const origName = getSingleRel(a.original_faculty)?.name ?? '—';
                  const replName = getSingleRel(a.replacement_faculty)?.name ?? '—';
                  const roomName = tt ? getSingleRel(tt.classroom)?.name : null;
                  const canCancel = OPEN_ADJUSTMENT_STATUSES.includes(a.status);
                  const badgeCls =
                    a.status === 'ACCEPTED'
                      ? 'badge-green'
                      : a.status === 'PENDING'
                        ? 'badge-amber'
                        : a.status === 'REJECTED'
                          ? 'badge-rose'
                          : a.status === 'ACTIVE'
                            ? 'badge-cyan'
                            : 'badge-neutral';
                  return (
                    <tr key={a.id}>
                      <td className="tabular-nums font-semibold whitespace-nowrap">
                        {a.adjustment_date}
                      </td>
                      <td className="text-[#0B122C] dark:text-[#F4F7FF]">
                        {tt ? (
                          <div>
                            <div className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">
                              {tt.subject_name}
                            </div>
                            <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                              {`${tt.day_of_week} ${tt.start_time.slice(0, 5)}–${tt.end_time.slice(0, 5)} · ${tt.branch} Sem-${tt.semester} ${tt.class_name}${roomName ? ` · Room ${roomName}` : ''}`}
                            </div>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">{origName}</td>
                      <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{replName}</td>
                      <td className="text-[#475569] dark:text-[#B8C7E8] max-w-[210px] break-words text-xs">
                        {a.created_by_role && (
                          <div className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                            {a.created_by_role === 'TIME_TABLE_COORDINATOR' ? 'TTC' : a.created_by_role}
                          </div>
                        )}
                        <div>{a.reason ?? '—'}</div>
                      </td>
                      <td className="text-xs">
                        <span className={badgeCls}>
                          {a.status === 'ACTIVE' ? 'ACTIVE (LEGACY)' : a.status}
                        </span>
                        {a.responded_at && (
                          <div className="mt-0.5 text-[11px] tabular-nums text-[#64748B] dark:text-[#8294BC]">
                            {a.responded_at.slice(0, 16).replace('T', ' ')}
                          </div>
                        )}
                        {a.rejection_reason && (
                          <div className="mt-0.5 max-w-[180px] break-words text-[11px] text-rose-600 dark:text-rose-400">
                            {a.rejection_reason}
                          </div>
                        )}
                      </td>
                      <td className="no-print whitespace-nowrap text-right">
                        {canCancel ? (
                          <button
                            type="button"
                            disabled={migrationPending}
                            onClick={() => {
                              setCancelError(null);
                              setCancelTarget(a);
                            }}
                            className="btn-inline-action text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                          >
                            Cancel
                          </button>
                        ) : (
                          <span className="text-xs text-[#64748B] dark:text-[#8294BC]">Closed</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={!!cancelTarget}
        onClose={() => {
          setCancelTarget(null);
          setCancelError(null);
        }}
        onConfirm={confirmCancel}
        title="Cancel Faculty Adjustment"
        message={`Cancel the adjustment on ${cancelTarget?.adjustment_date ?? ''} and restore "${getSingleRel(cancelTarget?.timetable)?.subject_name ?? ''}" back to ${getSingleRel(cancelTarget?.original_faculty)?.name ?? 'the original faculty'}?`}
        confirmLabel="Cancel Adjustment"
        variant="warning"
        loading={cancelling}
        error={cancelError}
      />
    </div>
  );
};

export default FacultyAdjustmentManager;
