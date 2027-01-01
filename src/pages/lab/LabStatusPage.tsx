// src/pages/lab/LabStatusPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import { AcademicLevel, fetchBranchesSafe, resolveRecordBranch } from '../../lib/adminHelpers';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import PageHeader from '../../components/ui/PageHeader';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  fetchSemestersSafe,
  formatSemesterLabel,
  resolveSemesterAfterCourseChange,
  resolveSemesterAfterYearChange,
  resolveYearAfterCourseChange,
  SemesterRow,
  validateSemesterSelection,
  validateYearSemesterCombination,
} from '../../lib/semesterHelpers';

const getLocalTodayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

interface AssignedLabOption {
  id: string;
  name: string;
  department?: string | null;
  branch_id?: string | null;
  academic_level?: AcademicLevel | null;
  resolvedLevel?: AcademicLevel | null;
}

const LabStatusPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [labs, setLabs] = useState<AssignedLabOption[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);

  const [labId, setLabId] = useState('');
  const [workingSystems, setWorkingSystems] = useState('0');
  const [nonWorkingSystems, setNonWorkingSystems] = useState('0');
  const [internetStatus, setInternetStatus] = useState<'ONLINE' | 'OFFLINE' | 'INTERMITTENT'>('ONLINE');
  const [systemInfo, setSystemInfo] = useState('');
  const [systemFeatures, setSystemFeatures] = useState('');
  const [liveStatus, setLiveStatus] = useState<'OPERATIONAL' | 'MAINTENANCE' | 'CLOSED'>('OPERATIONAL');
  const [academicYear, setAcademicYear] = useState('');
  const [semester, setSemester] = useState('');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const submitLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!user?.id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);

    const [allocRes, semRes, branchRes] = await Promise.all([
      supabase
        .from('lab_assistant_allocations')
        .select('lab:lab_id(id,name,department,branch_id,academic_level)')
        .eq('lab_assistant_id', user.id),
      fetchSemestersSafe(),
      fetchBranchesSafe(),
    ]);

    const assignedLabIds = (allocRes.data ?? [])
      .map((a: any) => a.lab?.id)
      .filter(Boolean);
    const logRes =
      !allocRes.error && assignedLabIds.length > 0
        ? await supabase
          .from('lab_status_logs')
          .select('id,working_systems,non_working_systems,internet_status,system_info,system_features,live_status,semester,status_date,updated_at,lab:lab_id(name)')
          .in('lab_id', assignedLabIds)
          .order('updated_at', { ascending: false })
        : { data: [], error: null };

    if (allocRes.error || logRes.error || semRes.error) {
      setError(semRes.error || sanitizeErrorMessage(allocRes.error || logRes.error, 'Failed to load lab status data.'));
    } else {
      const branchRows = branchRes.data;
      const assigned: AssignedLabOption[] = (allocRes.data ?? [])
        .map((a: any) => a.lab)
        .filter(Boolean)
        .map((lab: any) => {
          const matched = resolveRecordBranch(
            { branch_id: lab.branch_id ?? null, academic_level: lab.academic_level ?? null, branchName: lab.department ?? null },
            branchRows
          );
          const rawLvl = typeof lab.academic_level === 'string' ? lab.academic_level.trim().toUpperCase() : '';
          const resolvedLevel: AcademicLevel | null =
            matched?.academic_level ?? (rawLvl === 'DIPLOMA' || rawLvl === 'DEGREE' ? rawLvl : null);
          return {
            id: lab.id,
            name: lab.name,
            department: lab.department ?? null,
            branch_id: lab.branch_id ?? null,
            academic_level: resolvedLevel,
            resolvedLevel,
          };
        });
      setLabs(assigned);
      if (assigned.length > 0) {
        setLabId((prev) => prev || assigned[0].id);
      }
      setLogs(logRes.data ?? []);
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
    }
    setLoading(false);
  }, [user?.id]);

  const selectedLabLevel = useMemo<AcademicLevel | null>(
    () => labs.find((l) => l.id === labId)?.resolvedLevel ?? null,
    [labs, labId]
  );

  useEffect(() => {
    if (role === 'LAB_ASSISTANT') loadData();
  }, [role, loadData]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || saving) return;
    if (!user?.id || !labId) {
      setError('Please select an assigned lab.');
      return;
    }

    const workingRaw = workingSystems.trim();
    const nonWorkingRaw = nonWorkingSystems.trim();
    const working = workingRaw === '' ? NaN : Number(workingRaw);
    const nonWorking = nonWorkingRaw === '' ? NaN : Number(nonWorkingRaw);
    if (!Number.isInteger(working) || working < 0 || !Number.isInteger(nonWorking) || nonWorking < 0) {
      setError('Computer system counts must be valid non-negative whole numbers.');
      return;
    }

    if (academicYear) {
      if (semester) {
        const comboCheck = validateYearSemesterCombination(academicYear, semester, semesters, {
          academicLevel: selectedLabLevel,
        });
        if (!comboCheck.valid || !comboCheck.semester) {
          setError(comboCheck.error || 'Selected semester does not match the chosen Academic Year and Course Type.');
          return;
        }
      }
    }

    const semCheck = validateSemesterSelection(semester, semesters, {
      required: false,
      academicLevel: selectedLabLevel,
    });
    if (!semCheck.valid) {
      setError(semCheck.error || 'Please select a valid semester for this laboratory.');
      return;
    }

    submitLockRef.current = true;
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      const { error: insErr } = await supabase.from('lab_status_logs').insert({
        lab_id: labId,
        updated_by: user.id,
        working_systems: working,
        non_working_systems: nonWorking,
        internet_status: internetStatus,
        system_info: sanitizeText(systemInfo, 300) || null,
        system_features: sanitizeText(systemFeatures, 300) || null,
        live_status: liveStatus,
        semester: semCheck.value,
        status_date: getLocalTodayIso(), // YYYY-MM-DD for day-wise filtering
      });

      if (insErr) {
        setError(sanitizeErrorMessage(insErr, 'Failed to update live lab status.'));
        return;
      }

      setSuccess('Live lab status updated successfully.');
      await loadData();
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  if (role !== 'LAB_ASSISTANT') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live Lab Status Update"
        subtitle="Update working systems, internet connectivity, and live lab availability."
        badge={<span className="badge-amethyst tabular-nums">{logs.length} logs</span>}
        backTo="/lab-assistant"
        backLabel="Back to Dashboard"
      />

      <SemesterMigrationNotice show={semMigrationPending} />

      {!loading && labs.length === 0 && (
        <p role="status" className="alert-warn">
          No laboratories have been assigned to your account yet. Contact your HOD to assign lab access.
        </p>
      )}

      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      <form onSubmit={handleSubmit} className="no-print card-fintech space-y-4">
        <h2 className="section-title">Submit Lab Status Update</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="lab-select" className="form-label">Assigned Lab *</label>
            <select
              id="lab-select"
              required
              value={labId}
              onChange={(e) => {
                const nextId = e.target.value;
                setLabId(nextId);
                const nextLevel = labs.find((l) => l.id === nextId)?.resolvedLevel ?? null;
                setAcademicYear((prev) => resolveYearAfterCourseChange(prev, nextLevel, 'filter'));
                setSemester((prev) => resolveSemesterAfterCourseChange(prev, nextLevel, semesters, 'filter'));
              }}
              className="w-full"
            >
              <option value="">Select Lab</option>
              {labs.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </select>
          </div>

            <div>
              <label htmlFor="lab-working" className="form-label">Working Systems *</label>
              <input
                id="lab-working"
                type="number"
                min={0}
                step={1}
                required
                value={workingSystems}
                onChange={(e) => setWorkingSystems(e.target.value)}
                className="w-full"
              />
            </div>

            <div>
              <label htmlFor="lab-non-working" className="form-label">Non-Working Systems *</label>
              <input
                id="lab-non-working"
                type="number"
                min={0}
                step={1}
                required
                value={nonWorkingSystems}
                onChange={(e) => setNonWorkingSystems(e.target.value)}
                className="w-full"
              />
            </div>

          <div>
            <label htmlFor="lab-internet" className="form-label">Internet Status *</label>
            <select
              id="lab-internet"
              value={internetStatus}
              onChange={(e) => setInternetStatus(e.target.value as any)}
              className="w-full"
            >
              <option value="ONLINE">ONLINE</option>
              <option value="OFFLINE">OFFLINE</option>
              <option value="INTERMITTENT">INTERMITTENT</option>
            </select>
          </div>

          <div>
            <label htmlFor="lab-live-status" className="form-label">Live Lab Status *</label>
            <select
              id="lab-live-status"
              value={liveStatus}
              onChange={(e) => setLiveStatus(e.target.value as any)}
              className="w-full"
            >
              <option value="OPERATIONAL">OPERATIONAL</option>
              <option value="MAINTENANCE">MAINTENANCE</option>
              <option value="CLOSED">CLOSED</option>
            </select>
          </div>

          <div>
            <label htmlFor="lab-year" className="form-label">Academic Year (Optional)</label>
            <AcademicYearSelect
              id="lab-year"
              mode="filter"
              value={academicYear}
              onChange={(nextYear) => {
                setAcademicYear(nextYear);
                setSemester((prev) =>
                  resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', selectedLabLevel)
                );
              }}
              semesters={semesters}
              academicLevel={selectedLabLevel}
              placeholder="Optional (All Academic Years)"
            />
          </div>

          <div>
            <label htmlFor="lab-semester" className="form-label">Semester (Optional)</label>
            <SemesterSelect
              id="lab-semester"
              value={semester}
              onChange={setSemester}
              semesters={semesters}
              academicYear={academicYear}
              academicLevel={selectedLabLevel}
              placeholder="Optional (No Semester)"
            />
          </div>

          <div>
            <label htmlFor="lab-sys-info" className="form-label">System Information</label>
            <input
              id="lab-sys-info"
              maxLength={300}
              placeholder="e.g. i5 12th Gen, 16GB RAM, Windows 11"
              value={systemInfo}
              onChange={(e) => setSystemInfo(e.target.value)}
              className="w-full"
            />
          </div>

          <div>
            <label htmlFor="lab-sys-features" className="form-label">System Features</label>
            <input
              id="lab-sys-features"
              maxLength={300}
              placeholder="e.g. VS Code, Python, Node.js, Projector"
              value={systemFeatures}
              onChange={(e) => setSystemFeatures(e.target.value)}
              className="w-full"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || labs.length === 0}
            className="btn-fintech disabled:opacity-50"
          >
            {saving ? 'Updating...' : 'Update Live Lab Status'}
          </button>
        </div>
      </form>

      {loading ? (
        <LoadingSkeleton rows={4} />
      ) : logs.length === 0 ? (
        <EmptyState
          icon={FlaskConical}
          title="No lab status updates yet"
          message="Submit a live lab status update above to record system availability."
        />
      ) : (
        <div className="table-shell" role="region" aria-label="Live lab status logs" tabIndex={0}>
          <table className="min-w-[680px]">
            <caption className="sr-only">Live lab status update history</caption>
            <thead>
              <tr>
                <th scope="col">Lab</th>
                <th scope="col">Semester</th>
                <th scope="col">Live Status</th>
                <th scope="col">Working / Non-Working</th>
                <th scope="col">Internet</th>
                <th scope="col">System Info &amp; Features</th>
                <th scope="col">Updated At</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((l) => (
                <tr key={l.id}>
                  <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{l.lab?.name ?? '-'}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{formatSemesterLabel(l.semester, semesters, 'short')}</td>
                  <td>
                    <span className={
                      l.live_status === 'OPERATIONAL'
                        ? 'badge-green'
                        : l.live_status === 'MAINTENANCE'
                          ? 'badge-amber'
                          : 'badge-rose'
                    }>
                      {l.live_status}
                    </span>
                  </td>
                  <td className="font-semibold text-[#0B122C] dark:text-[#F4F7FF] tabular-nums">{`${l.working_systems} / ${l.non_working_systems}`}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{l.internet_status}</td>
                  <td className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                    {[l.system_info, l.system_features].filter(Boolean).join(' | ') || '-'}
                  </td>
                  <td className="text-xs text-[#64748B] dark:text-[#8294BC] tabular-nums">{new Date(l.updated_at).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default LabStatusPage;
