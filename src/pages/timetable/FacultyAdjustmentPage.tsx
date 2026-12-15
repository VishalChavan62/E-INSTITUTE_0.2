// src/pages/timetable/FacultyAdjustmentPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { UserCog } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { sanitizeErrorMessage } from '../../lib/security';
import {
  AdminFacultyBranchRow,
  AdminFacultyRow,
  BranchRow,
  buildFacultyBranchAssignmentsMap,
  facultyMatchesBranch,
  fetchAllPages,
  fetchBranchesSafe,
  fetchFacultyBranchesSafe,
  isSameCourseBranch,
  resolveRecordBranch,
} from '../../lib/adminHelpers';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';

const FacultyAdjustmentPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [lectures, setLectures] = useState<any[]>([]);
  const [facultyOpts, setFacultyOpts] = useState<AdminFacultyRow[]>([]);
  const [facultyBranchRows, setFacultyBranchRows] = useState<AdminFacultyBranchRow[]>([]);
  const [selectedLectureId, setSelectedLectureId] = useState('');
  const [replacementFacultyId, setReplacementFacultyId] = useState('');
  const [reason, setReason] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [revertTarget, setRevertTarget] = useState<any | null>(null);
  const [reverting, setReverting] = useState(false);
  const [revertError, setRevertError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [bRes, ttRes, facRes, fbRes] = await Promise.all([
      fetchBranchesSafe(),
      fetchAllPages<any>((from, to) =>
        supabase
          .from('timetables')
          .select('id,day_of_week,start_time,end_time,subject_name,branch,branch_id,academic_level,semester,class_name,faculty_id,original_faculty_id,adjustment_reason,adjusted_at,faculty:faculty_id(name),original_faculty:original_faculty_id(name)')
          .order('day_of_week')
          .order('start_time')
          .order('id')
          .range(from, to)
      ),
      fetchAllPages<AdminFacultyRow>((from, to) =>
        supabase.from('faculty').select('id,name,email,department,branch_id,academic_level').order('name').order('id').range(from, to)
      ),
      fetchFacultyBranchesSafe(),
    ]);

    if (bRes.error || ttRes.error || facRes.error || fbRes.error) {
      setError(bRes.error || fbRes.error || sanitizeErrorMessage(ttRes.error || facRes.error, 'Failed to load timetable lectures.'));
    } else {
      setBranches(bRes.data);
      const list = ttRes.data ?? [];
      setLectures(list);
      setFacultyOpts(facRes.data ?? []);
      setFacultyBranchRows(fbRes.data ?? []);
      if (list.length > 0) {
        setSelectedLectureId((prev) => prev || list[0].id);
      }
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'TIME_TABLE_COORDINATOR') loadData();
  }, [role, loadData]);

  const selectedLecture = useMemo(
    () => lectures.find((l) => l.id === selectedLectureId) ?? null,
    [lectures, selectedLectureId]
  );

  const facultyBranchesMap = useMemo(
    () => buildFacultyBranchAssignmentsMap(facultyOpts, facultyBranchRows, branches),
    [facultyOpts, facultyBranchRows, branches]
  );

  const scopedFacultyOpts = useMemo(() => {
    const lectureBranch = selectedLecture
      ? branches.find((b) =>
          selectedLecture.branch_id
            ? b.id === selectedLecture.branch_id
            : isSameCourseBranch(
                { branch_id: selectedLecture.branch_id, academic_level: selectedLecture.academic_level, branchName: selectedLecture.branch },
                { branch_id: b.id, academic_level: b.academic_level, branchName: b.branch_name },
                branches
              )
        ) ?? null
      : null;

    const eligible = facultyOpts.filter((f) => {
      if (selectedLecture && f.id === selectedLecture.faculty_id) return false;
      if (!selectedLecture) return true;
      if (lectureBranch) {
        return facultyMatchesBranch(f, lectureBranch, facultyBranchesMap, branches);
      }
      return isSameCourseBranch(
        { branch_id: f.branch_id, academic_level: f.academic_level, branchName: f.department },
        { branch_id: selectedLecture.branch_id, academic_level: selectedLecture.academic_level, branchName: selectedLecture.branch },
        branches
      );
    });
    return eligible.length > 0
      ? eligible
      : facultyOpts.filter((f) => !selectedLecture || f.id !== selectedLecture.faculty_id);
  }, [facultyOpts, facultyBranchesMap, selectedLecture, branches]);

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    setSuccess(null);

    const lecture = lectures.find((l) => l.id === selectedLectureId);
    if (!lecture || !replacementFacultyId) {
      setError('Please select both the affected lecture and replacement faculty.');
      return;
    }

    if (replacementFacultyId === lecture.faculty_id) {
      setError('Replacement faculty must be different from the currently assigned faculty.');
      return;
    }

    setSaving(true);
    const originalId = lecture.original_faculty_id ?? lecture.faculty_id;

    const { error: updErr } = await supabase
      .from('timetables')
      .update({
        original_faculty_id: originalId,
        faculty_id: replacementFacultyId,
        adjustment_reason: reason.trim() || null,
        adjusted_at: new Date().toISOString(),
      })
      .eq('id', lecture.id);

    setSaving(false);
    if (updErr) {
      setError(sanitizeErrorMessage(updErr, 'Failed to save faculty adjustment.'));
      return;
    }

    setSuccess('Faculty adjustment saved for the selected lecture.');
    setReplacementFacultyId('');
    setReason('');
    loadData();
  };

  const confirmRevert = async () => {
    if (reverting || !revertTarget?.original_faculty_id) return;
    setReverting(true);
    setRevertError(null);
    const { error: revErr } = await supabase
      .from('timetables')
      .update({
        faculty_id: revertTarget.original_faculty_id,
        original_faculty_id: null,
        adjustment_reason: null,
        adjusted_at: null,
      })
      .eq('id', revertTarget.id);
    setReverting(false);

    if (revErr) {
      setRevertError(sanitizeErrorMessage(revErr, 'Failed to revert adjustment.'));
      return;
    }
    setRevertTarget(null);
    setSuccess('Reverted lecture back to original faculty.');
    loadData();
  };

  if (role !== 'TIME_TABLE_COORDINATOR') return <p className="alert-error">Access denied.</p>;

  const adjustedLectures = lectures.filter((l) => l.adjusted_at);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Faculty Adjustment Management"
        subtitle="Assign replacement faculty for affected lectures or revert adjustments."
        badge={<span className="badge-amethyst tabular-nums">{adjustedLectures.length} adjusted</span>}
        backTo="/timetable-coordinator"
        backLabel="Back to Dashboard"
      />

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <form onSubmit={handleAdjust} className="no-print card-fintech space-y-4">
        <h2 className="section-title">Assign Replacement Faculty</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label htmlFor="adj-lecture" className="form-label">Affected Timetable Lecture *</label>
            <select
              id="adj-lecture"
              required
              value={selectedLectureId}
              onChange={(e) => setSelectedLectureId(e.target.value)}
              className="w-full"
            >
              <option value="">Select Lecture</option>
              {lectures.map((l) => {
                const matched = resolveRecordBranch(
                  { branch_id: l.branch_id, academic_level: l.academic_level, branchName: l.branch },
                  branches
                );
                const lvl = l.academic_level ?? matched?.academic_level ?? null;
                return (
                  <option key={l.id} value={l.id}>
                    {`${l.day_of_week} ${l.start_time?.slice(0, 5)}-${l.end_time?.slice(0, 5)} | ${l.subject_name} (${lvl ? `${lvl} · ` : ''}${l.branch} Sem-${l.semester} ${l.class_name}) | Current: ${l.faculty?.name ?? 'Unassigned'}`}
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label htmlFor="adj-replacement" className="form-label">Replacement Faculty *</label>
            <select
              id="adj-replacement"
              required
              value={replacementFacultyId}
              onChange={(e) => setReplacementFacultyId(e.target.value)}
              className="w-full"
            >
              <option value="">Select Replacement Faculty</option>
              {scopedFacultyOpts.map((f) => {
                const resolved = resolveRecordBranch(
                  { branch_id: f.branch_id, academic_level: f.academic_level, branchName: f.department },
                  branches
                );
                const scopeTag = resolved
                  ? `${resolved.academic_level} · ${resolved.branch_name}`
                  : f.department
                  ? `${f.academic_level ? `${f.academic_level} · ` : ''}${f.department}`
                  : '';
                return (
                  <option key={f.id} value={f.id}>
                    {f.name}{scopeTag ? ` (${scopeTag})` : ''}
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label htmlFor="adj-reason" className="form-label">Reason (Optional)</label>
            <input
              id="adj-reason"
              placeholder="e.g. Faculty on leave"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || lectures.length === 0}
            className="btn-fintech disabled:opacity-50"
          >
            {saving ? 'Saving Adjustment...' : 'Save Faculty Adjustment'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : (
        <div className="space-y-3">
          <h2 className="section-title">Adjusted Lectures ({adjustedLectures.length})</h2>
          {adjustedLectures.length === 0 ? (
            <EmptyState
              icon={UserCog}
              title="No lecture adjustments"
              message="Faculty substitution assignments will appear here once recorded."
              compact
            />
          ) : (
            <div className="table-shell" role="region" aria-label="Adjusted lectures" tabIndex={0}>
              <table className="min-w-[680px]">
                <caption className="sr-only">Faculty replacement lecture adjustments</caption>
                <thead>
                  <tr>
                    <th scope="col">Lecture</th>
                    <th scope="col">Original Faculty</th>
                    <th scope="col">Assigned Replacement</th>
                    <th scope="col">Reason</th>
                    <th scope="col" className="no-print text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {adjustedLectures.map((l) => (
                    <tr key={l.id}>
                      <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                        {`${l.day_of_week} ${l.start_time?.slice(0, 5)}-${l.end_time?.slice(0, 5)} | ${l.subject_name} (${l.branch} Sem-${l.semester} ${l.class_name})`}
                      </td>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">{l.original_faculty?.name ?? '-'}</td>
                      <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{l.faculty?.name ?? '-'}</td>
                      <td className="text-[#475569] dark:text-[#B8C7E8]">{l.adjustment_reason ?? '-'}</td>
                      <td className="no-print whitespace-nowrap text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setRevertError(null);
                            setRevertTarget(l);
                          }}
                          className="btn-inline-action text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                        >
                          Revert
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={!!revertTarget}
        onClose={() => {
          setRevertTarget(null);
          setRevertError(null);
        }}
        onConfirm={confirmRevert}
        title="Revert Faculty Adjustment"
        message={`Restore "${revertTarget?.subject_name ?? ''}" back to original faculty ${revertTarget?.original_faculty?.name ?? ''}?`}
        confirmLabel="Revert Faculty"
        variant="warning"
        loading={reverting}
        error={revertError}
      />
    </div>
  );
};

export default FacultyAdjustmentPage;
