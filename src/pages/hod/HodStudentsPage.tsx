// src/pages/hod/HodStudentsPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyRound, Users } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  getHodAllowedBranches,
  HodBranchScope,
  matchesHodRecordScope,
  mutateWithOptionalScope,
  resolveHodTargetBranch,
} from '../../lib/hodHelpers';
import { BranchRow, fetchAllPages, fetchBranchesSafe, isMissingColumnError } from '../../lib/adminHelpers';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import { LockedHodBranchField } from '../../components/common/BranchSubjectSelect';
import StudentExcelImportPanel from '../../components/common/StudentExcelImportPanel';
import StudentCredentialModal, { CredentialTargetStudent } from '../../components/common/StudentCredentialModal';
import {
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  normalizeAcademicYear,
  normalizeSemesterValue,
  resolveSemesterAfterYearChange,
  SemesterRow,
  validateYearSemesterCombination,
} from '../../lib/semesterHelpers';
import { fetchStudentCredentialStatuses, StudentCredentialStatus } from '../../lib/studentProvisioning';
import { invalidateCurrentStudentProfileCache } from '../../lib/studentHelpers';
import {
  sanitizeErrorMessage,
  sanitizeText,
  validateEmail,
  validatePersonName,
} from '../../lib/security';

export interface StudentRecord {
  id?: string;
  student_code?: string | null;
  user_id?: string | null;
  roll_no: string;
  name: string;
  email: string | null;
  year: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: string | null;
  semester: string;
  class_name: string;
  attendance_percentage?: number;
  is_defaulter?: boolean;
  credential_issued_at?: string | null;
  recovery_version?: number;
}

const HodStudentsPage: React.FC = () => {
  const { role } = React.useContext(AuthContext);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const hodDept = hodScope && !hodScope.invalid ? hodScope.branchName : null;
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [students, setStudents] = useState<StudentRecord[]>([]);
  const [credentialStatuses, setCredentialStatuses] = useState<Map<string, StudentCredentialStatus>>(new Map());
  const [credTarget, setCredTarget] = useState<CredentialTargetStudent | null>(null);
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [courseSemMigrationPending, setCourseSemMigrationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Filters
  const [yearFilter, setYearFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [selectedFormBranchId, setSelectedFormBranchId] = useState('');

  // Manual Add/Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveLockRef = useRef(false);
  const [deleteTarget, setDeleteTarget] = useState<StudentRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [form, setForm] = useState<StudentRecord>({
    roll_no: '',
    name: '',
    email: '',
    year: '',
    branch: '',
    semester: '',
    class_name: '',
  });

  const fetchStudents = useCallback(async () => {
    setLoading(true);
    setError(null);

    const bRes = await fetchBranchesSafe();
    const branchList = bRes.data;
    setBranches(branchList);
    const [scope, semRes] = await Promise.all([
      getCurrentHodScope(branchList),
      fetchSemestersSafe(),
    ]);
    setHodScope(scope);
    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);
    setCourseSemMigrationPending(semRes.courseMigrationPending);

    if (scope.invalid || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'Your HOD account has no valid branch assignment.');
      setStudents([]);
      setCredentialStatuses(new Map());
      setLoading(false);
      return;
    }

    const dept = scope.branchName ?? '';
    const allowedIds = getHodAllowedBranches(scope).map((b) => b.id);
    if (!scope.isGroupHod) {
      setForm((prev) => ({ ...prev, branch: dept }));
    }

    const runStudentPageQuery = (selectCols: string) =>
      fetchAllPages<StudentRecord>((from, to) => {
        let q = supabase.from('students').select(selectCols);
        if (scope.isGroupHod && allowedIds.length > 0) {
          q = q.in('branch_id', allowedIds);
        } else {
          q = q.ilike('branch', dept);
        }
        return q
          .order('year', { ascending: true })
          .order('branch', { ascending: true })
          .order('semester', { ascending: true })
          .order('class_name', { ascending: true })
          .order('roll_no', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);
      });

    let { data, error: fetchError } = await runStudentPageQuery(
      'id,student_code,user_id,roll_no,name,email,year,branch,branch_id,academic_level,semester,class_name,attendance_percentage,is_defaulter,credential_issued_at,recovery_version'
    );
    if (fetchError && isMissingColumnError(fetchError)) {
      const legacy = await runStudentPageQuery(
        'id,roll_no,name,email,year,branch,branch_id,academic_level,semester,class_name,attendance_percentage,is_defaulter'
      );
      data = legacy.data;
      fetchError = legacy.error;
    }

    if (fetchError || semRes.error) {
      setError(
        semRes.error || sanitizeErrorMessage(fetchError, 'Failed to load student records.')
      );
      setCredentialStatuses(new Map());
    } else {
      const scopedStudents = (data ?? []).filter((s) => matchesHodRecordScope(s, scope, branchList));
      setStudents(scopedStudents);
      const statusMap = await fetchStudentCredentialStatuses(
        scopedStudents.map((s) => s.id).filter((id): id is string => Boolean(id))
      );
      setCredentialStatuses(statusMap);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') fetchStudents();
  }, [role, fetchStudents]);

  const filteredStudents = useMemo(() => {
    return students
      .filter((s) => {
        if (yearFilter && !matchesYearFilter(s.year, yearFilter)) return false;
        if (branchFilter) {
          if (hodScope?.isGroupHod) {
            if (s.branch_id !== branchFilter) return false;
          } else if (s.branch !== branchFilter) {
            return false;
          }
        }
        if (semesterFilter && !matchesSemesterFilter(s.semester, semesterFilter)) return false;
        if (classFilter && s.class_name !== classFilter) return false;
        return true;
      })
      .sort(
        (a, b) =>
          a.class_name.localeCompare(b.class_name) ||
          a.roll_no.localeCompare(b.roll_no, undefined, { numeric: true, sensitivity: 'base' })
      );
  }, [students, yearFilter, branchFilter, semesterFilter, classFilter]);

  const formExistingClasses = useMemo(
    () =>
      [
        ...new Set(
          students
            .filter(
              (s) =>
                (!form.year || matchesYearFilter(s.year, form.year)) &&
                (!form.semester || matchesSemesterFilter(s.semester, form.semester))
            )
            .map((s) => s.class_name)
            .filter(Boolean)
        ),
      ].sort(),
    [students, form.year, form.semester]
  );

  const existingYears = useMemo(() => students.map((s) => s.year), [students]);
  const uniqueBranches = useMemo(() => [...new Set(students.map((s) => s.branch))], [students]);
  const existingSemesterValues = useMemo(
    () =>
      students
        .filter(
          (s) =>
            matchesYearFilter(s.year, yearFilter) &&
            (!branchFilter || (hodScope?.isGroupHod ? s.branch_id === branchFilter : s.branch === branchFilter))
        )
        .map((s) => s.semester),
    [students, yearFilter, branchFilter, hodScope?.isGroupHod]
  );
  const uniqueClasses = useMemo(
    () => [
      ...new Set(
        students
          .filter(
            (s) =>
              matchesYearFilter(s.year, yearFilter) &&
              (!branchFilter || (hodScope?.isGroupHod ? s.branch_id === branchFilter : s.branch === branchFilter)) &&
              (!semesterFilter || matchesSemesterFilter(s.semester, semesterFilter))
          )
          .map((s) => s.class_name)
      ),
    ],
    [students, yearFilter, branchFilter, semesterFilter, hodScope?.isGroupHod]
  );


  const handleSaveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveLockRef.current || saving) return;
    setError(null);
    setSuccess(null);

    if (!hodScope || hodScope.invalid || (!hodDept && !hodScope.isGroupHod)) {
      setError(hodScope?.error || 'Cannot save student: Your HOD profile does not have an assigned branch.');
      return;
    }

    const targetBranchRow = resolveHodTargetBranch(hodScope, selectedFormBranchId || null);
    if (!targetBranchRow) {
      setError('Please select one actual branch from your assigned DESH group before saving.');
      return;
    }

    const targetBranch = sanitizeText(targetBranchRow.branch_name, 80);
    const targetBranchId = targetBranchRow.id;
    const targetLevel = targetBranchRow.academic_level;

    const nameCheck = validatePersonName(form.name, 'Student Name');
    if (!nameCheck.valid) {
      setError(nameCheck.error || 'Valid student name is required.');
      return;
    }

    let cleanEmail: string | null = null;
    if (form.email && form.email.trim()) {
      const emailCheck = validateEmail(form.email);
      if (!emailCheck.valid) {
        setError(emailCheck.error || 'Please provide a valid student email.');
        return;
      }
      cleanEmail = emailCheck.value;
    }

    const comboCheck = validateYearSemesterCombination(form.year, form.semester, semesters, {
      academicLevel: targetLevel,
    });
    if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
      setError(comboCheck.error || 'Please select a valid Academic Year and matching Semester.');
      return;
    }

    if (hodScope.firstYearOnly) {
      const semNum = Number.parseInt(comboCheck.semester, 10);
      if (comboCheck.year !== 'FY' || !Number.isFinite(semNum) || semNum < 1 || semNum > (hodScope.maxSemester ?? 2)) {
        setError(`DESH Group HOD can manage First Year (FY · Semester 1–${hodScope.maxSemester ?? 2}) students only.`);
        return;
      }
    }

    const payload = {
      roll_no: sanitizeText(form.roll_no, 50),
      name: nameCheck.value,
      email: cleanEmail,
      year: comboCheck.year,
      branch: targetBranch,
      semester: comboCheck.semester,
      class_name: sanitizeText(form.class_name, 30),
    };

    if (!payload.roll_no || !payload.name || !payload.year || !payload.branch || !payload.semester || !payload.class_name) {
      setError('All fields except email are required.');
      return;
    }

    saveLockRef.current = true;
    setSaving(true);
    try {
      let insertedStudent: CredentialTargetStudent | null = null;
      const { error: saveError } = await mutateWithOptionalScope(
        payload,
        { branchId: targetBranchId, academicLevel: targetLevel },
        async (finalPayload) => {
          if (editingId) {
            return await supabase.from('students').update(finalPayload).eq('id', editingId);
          }
          const ins = await supabase
            .from('students')
            .insert(finalPayload)
            .select('id,roll_no,name,branch,class_name,year,semester')
            .single();
          if (!ins.error && ins.data) {
            insertedStudent = ins.data as CredentialTargetStudent;
          }
          return ins;
        }
      );

      if (saveError) {
        if (saveError.message.includes('row-level security')) {
          setError(`Your HOD profile is only authorized to save students in ${targetBranch}.`);
        } else {
          setError(sanitizeErrorMessage(saveError, 'Failed to save student record.'));
        }
        return;
      }

      invalidateCurrentStudentProfileCache();
      setSuccess(editingId ? 'Student updated.' : 'Student added. Issue login credentials from the modal or table action.');
      setEditingId(null);
      setSelectedFormBranchId('');
      setForm({ roll_no: '', name: '', email: '', year: '', branch: hodScope.isGroupHod ? '' : hodDept || '', semester: '', class_name: '' });
      if (insertedStudent) {
        setCredTarget(insertedStudent);
      }
      fetchStudents();
    } finally {
      saveLockRef.current = false;
      setSaving(false);
    }
  };

  const handleEdit = (s: StudentRecord) => {
    setEditingId(s.id ?? null);
    setSelectedFormBranchId(s.branch_id ?? '');
    setForm({
      roll_no: s.roll_no,
      name: s.name,
      email: s.email ?? '',
      year: normalizeAcademicYear(s.year) ?? s.year,
      branch: s.branch,
      semester: normalizeSemesterValue(s.semester) ?? s.semester,
      class_name: s.class_name,
    });
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget?.id) return;
    setDeleting(true);
    setDeleteError(null);
    const { error: deleteError } = await supabase.from('students').delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (deleteError) {
      setDeleteError(sanitizeErrorMessage(deleteError, 'Failed to delete student record.'));
      return;
    }
    invalidateCurrentStudentProfileCache();
    setDeleteTarget(null);
    setSuccess('Student record deleted.');
    fetchStudents();
  };

  const hasFilters = Boolean(yearFilter || branchFilter || semesterFilter || classFilter);

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Student Management"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : hodDept || 'Department not assigned'
        }
        badge={
          <span className="badge-amethyst tabular-nums">
            {students.length} total
          </span>
        }
        backTo="/hod"
        backLabel="Back to Dashboard"
      />

      <SemesterMigrationNotice
        show={semMigrationPending}
        courseMigrationPending={courseSemMigrationPending && (hodScope?.academicLevel === 'DEGREE' || Boolean(hodScope?.isGroupHod))}
      />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {!hodDept && (
        <div role="alert" className="alert-error">
          <strong>Department Not Assigned:</strong> Your HOD profile has no assigned department.
          Ask an Admin to assign your department before adding or importing students.
        </div>
      )}

      {/* Multi-Sheet Excel Upload + Credential Issuance */}
      <StudentExcelImportPanel
        mode="HOD"
        branches={branches}
        semesters={semesters}
        existingStudents={students}
        hodScope={hodScope}
        onImportCompleted={fetchStudents}
      />

      {/* Add / Edit Student Form */}
      <form onSubmit={handleSaveStudent} className="no-print card-fintech space-y-4">
        <h2 className="section-title">{editingId ? 'Edit Student' : 'Add Student'}</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="hod-stu-roll" className="form-label">Roll No *</label>
            <input
              id="hod-stu-roll"
              type="text"
              placeholder="e.g. 24CO001"
              required
              value={form.roll_no}
              onChange={(e) => setForm({ ...form, roll_no: e.target.value })}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="hod-stu-name" className="form-label">Full Name *</label>
            <input
              id="hod-stu-name"
              type="text"
              placeholder="e.g. Aarav Sharma"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="hod-stu-email" className="form-label">Email</label>
            <input
              id="hod-stu-email"
              type="email"
              placeholder="student@amrit.edu.in"
              value={form.email ?? ''}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="w-full"
            />
          </div>
          <div>
            <label htmlFor="hod-stu-year" className="form-label">Academic Year *</label>
            <AcademicYearSelect
              id="hod-stu-year"
              required
              value={form.year}
              onChange={(nextYear) =>
                setForm((prev) => ({
                  ...prev,
                  year: nextYear,
                  semester: resolveSemesterAfterYearChange(
                    prev.semester,
                    nextYear,
                    semesters,
                    'form',
                    (hodScope ? resolveHodTargetBranch(hodScope, selectedFormBranchId || null)?.academic_level : null) ??
                      hodScope?.academicLevel
                  ),
                }))
              }
              semesters={semesters}
              academicLevel={
                (hodScope ? resolveHodTargetBranch(hodScope, selectedFormBranchId || null)?.academic_level : null) ??
                hodScope?.academicLevel
              }
              firstYearOnly={Boolean(hodScope?.firstYearOnly)}
            />
          </div>
          <div>
            {hodScope ? (
              <LockedHodBranchField
                id="hod-stu-branch"
                scope={hodScope}
                label="Branch *"
                required={Boolean(hodScope.isGroupHod)}
                selectedBranchId={selectedFormBranchId}
                onBranchChange={(nextId) => {
                  setSelectedFormBranchId(nextId);
                  const br = resolveHodTargetBranch(hodScope, nextId);
                  setForm((prev) => ({ ...prev, branch: br?.branch_name ?? '' }));
                }}
              />
            ) : null}
          </div>
          <div>
            <label htmlFor="hod-stu-sem" className="form-label">Semester *</label>
            <SemesterSelect
              id="hod-stu-sem"
              required
              disabled={!form.year}
              value={form.semester}
              onChange={(v) => setForm({ ...form, semester: v })}
              semesters={semesters}
              academicYear={form.year}
              academicLevel={
                (hodScope ? resolveHodTargetBranch(hodScope, selectedFormBranchId || null)?.academic_level : null) ??
                hodScope?.academicLevel
              }
              maxSemester={hodScope?.maxSemester ?? undefined}
            />
          </div>
          <div>
            <label htmlFor="hod-stu-class" className="form-label">Class *</label>
            <input
              id="hod-stu-class"
              list="hod-stu-existing-classes"
              type="text"
              placeholder={formExistingClasses.length > 0 ? `e.g. ${formExistingClasses[0]}` : 'e.g. A'}
              required
              value={form.class_name}
              onChange={(e) => setForm({ ...form, class_name: e.target.value })}
              className="w-full"
            />
            {formExistingClasses.length > 0 && (
              <datalist id="hod-stu-existing-classes">
                {formExistingClasses.map((cls) => (
                  <option key={cls} value={cls} />
                ))}
              </datalist>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={!hodDept || saving} className="btn-fintech disabled:opacity-50">
            {saving ? 'Saving...' : editingId ? 'Update Student' : 'Add Student'}
          </button>
          {editingId && (
            <button
              type="button"
              onClick={() => {
                setEditingId(null);
                setSelectedFormBranchId('');
                setForm({
                  roll_no: '',
                  name: '',
                  email: '',
                  year: '',
                  branch: hodScope?.isGroupHod ? '' : hodDept || '',
                  semester: '',
                  class_name: '',
                });
              }}
              className="btn-fintech-secondary"
            >
              Cancel
            </button>
          )}
        </div>
      </form>

      {/* Filters */}
      <div className="no-print card-fintech space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#64748B] dark:text-[#B8C7E8]">
            Showing <strong className="text-[#0B122C] dark:text-[#F4F7FF]">{filteredStudents.length}</strong> of {students.length} students
          </span>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setYearFilter('');
                setBranchFilter('');
                setSemesterFilter('');
                setClassFilter('');
              }}
              className="btn-inline-action text-xs"
            >
              Clear Filters
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="hod-stu-f-year" className="form-label">Academic Year</label>
            <AcademicYearSelect
              id="hod-stu-f-year"
              mode="filter"
              value={yearFilter}
              onChange={(nextYear) => {
                setYearFilter(nextYear);
                setSemesterFilter((prev) =>
                  resolveSemesterAfterYearChange(prev, nextYear, semesters, 'filter', hodScope?.academicLevel)
                );
                setClassFilter('');
              }}
              semesters={semesters}
              academicLevel={
                (hodScope && branchFilter ? resolveHodTargetBranch(hodScope, branchFilter)?.academic_level : null) ??
                hodScope?.academicLevel
              }
              firstYearOnly={Boolean(hodScope?.firstYearOnly)}
              existingValues={existingYears}
            />
          </div>
          <div>
            {hodScope ? (
              <LockedHodBranchField
                id="hod-stu-f-branch"
                scope={hodScope}
                label={hodScope.isGroupHod ? 'Branch' : 'Branch (Locked)'}
                includeAllOption={Boolean(hodScope.isGroupHod)}
                selectedBranchId={branchFilter}
                onBranchChange={
                  hodScope.isGroupHod
                    ? (nextId) => {
                        setBranchFilter(nextId);
                        setClassFilter('');
                      }
                    : undefined
                }
              />
            ) : (
              <>
                <label htmlFor="hod-stu-f-branch" className="form-label">Branch</label>
                <select
                  id="hod-stu-f-branch"
                  value={branchFilter}
                  onChange={(e) => setBranchFilter(e.target.value)}
                  className="w-full"
                >
                  <option value="">All Branches</option>
                  {uniqueBranches.map((b) => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                </select>
              </>
            )}
          </div>
          <div>
            <label htmlFor="hod-stu-f-sem" className="form-label">Semester</label>
            <SemesterSelect
              id="hod-stu-f-sem"
              mode="filter"
              value={semesterFilter}
              onChange={(v) => {
                setSemesterFilter(v);
                setClassFilter('');
              }}
              semesters={semesters}
              academicYear={yearFilter}
              academicLevel={
                (hodScope && branchFilter ? resolveHodTargetBranch(hodScope, branchFilter)?.academic_level : null) ??
                hodScope?.academicLevel
              }
              maxSemester={hodScope?.maxSemester ?? undefined}
              existingValues={existingSemesterValues}
            />
          </div>
          <div>
            <label htmlFor="hod-stu-f-class" className="form-label">Class</label>
            <select
              id="hod-stu-f-class"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="w-full"
            >
              <option value="">All Classes</option>
              {uniqueClasses.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Students Table */}
      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filteredStudents.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No student records found"
          message={
            hasFilters
              ? 'No students match the selected filters.'
              : 'Import a spreadsheet or add students manually above.'
          }
        />
      ) : (
        <>
        <div className="md:hidden space-y-3" aria-label="Student records mobile list">
          {filteredStudents.map((s) => {
            const status = s.id ? credentialStatuses.get(s.id) : undefined;
            const studentCode = status?.student_code ?? s.student_code ?? null;
            const hasLogin = Boolean(status?.user_id ?? s.user_id);
            const issuedAt = status?.credential_issued_at ?? s.credential_issued_at ?? null;
            return (
              <div key={s.id} className="card-fintech !p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-[#0B122C] dark:text-[#F4F7FF] truncate">{s.name}</div>
                    <div className="text-xs font-mono text-[#2563EB] dark:text-[#00E5FF]">
                      {studentCode || 'ID Pending'} · Roll {s.roll_no}
                    </div>
                  </div>
                  <span className={hasLogin ? 'badge-green shrink-0' : 'badge-neutral shrink-0'}>
                    {hasLogin ? 'Login Ready' : 'Not Issued'}
                  </span>
                </div>
                <div className="text-xs text-[#475569] dark:text-[#B8C7E8]">
                  {s.academic_level || hodScope?.academicLevel || '—'} · {s.branch} · Class {s.class_name} · {formatAcademicYearLabel(s.year, 'short')} · {formatSemesterLabel(s.semester, semesters, 'full')}
                </div>
                <div className="text-xs text-[#64748B] dark:text-[#8294BC] truncate">
                  Email: {s.email || 'Not set (optional — click Edit to add)'}
                </div>
                <div className="no-print flex flex-wrap gap-2 border-t border-[#E2E8F0] pt-2 dark:border-[#3B82F6]/20">
                  {s.id && (
                    <button
                      type="button"
                      onClick={() =>
                        setCredTarget({
                          id: s.id!,
                          roll_no: s.roll_no,
                          name: s.name,
                          branch: s.branch,
                          class_name: s.class_name,
                          year: s.year,
                          semester: s.semester,
                          student_code: studentCode,
                          credential_issued_at: issuedAt,
                        })
                      }
                      className="btn-inline-action flex-1 text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      {hasLogin ? 'Reissue' : 'Issue Login'}
                    </button>
                  )}
                  <button type="button" onClick={() => handleEdit(s)} className="btn-inline-action flex-1 text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]">
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeleteError(null);
                      setDeleteTarget(s);
                    }}
                    className="btn-inline-action flex-1 text-xs text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                  >
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div tabIndex={0} role="region" aria-label="Student records" className="hidden md:block table-shell">
          <table className="min-w-[1040px]">
            <caption className="sr-only">Department student roster</caption>
            <thead>
              <tr>
                <th scope="col">Student ID</th>
                <th scope="col">Roll No</th>
                <th scope="col">Name</th>
                <th scope="col">Course</th>
                <th scope="col">Branch</th>
                <th scope="col">Class</th>
                <th scope="col">Semester</th>
                <th scope="col">Year</th>
                <th scope="col">Credentials</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredStudents.map((s) => {
                const status = s.id ? credentialStatuses.get(s.id) : undefined;
                const studentCode = status?.student_code ?? s.student_code ?? null;
                const hasLogin = Boolean(status?.user_id ?? s.user_id);
                const issuedAt = status?.credential_issued_at ?? s.credential_issued_at ?? null;
                const recVersion = status?.recovery_version ?? s.recovery_version ?? 1;
                const mustChange = status?.must_change_password ?? false;

                return (
                  <tr key={s.id}>
                    <td className="font-mono text-xs font-semibold text-[#2563EB] dark:text-[#00E5FF] whitespace-nowrap">
                      {studentCode || '—'}
                    </td>
                    <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF] tabular-nums">{s.roll_no}</td>
                    <td className="font-semibold">
                      <div>{s.name}</div>
                      {s.email && <div className="text-[11px] font-normal text-[#64748B] dark:text-[#8294BC]">{s.email}</div>}
                    </td>
                    <td className="text-xs font-medium text-[#475569] dark:text-[#B8C7E8]">
                      {s.academic_level || hodScope?.academicLevel || '—'}
                    </td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{s.branch}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{s.class_name}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{formatSemesterLabel(s.semester, semesters, 'full')}</td>
                    <td className="text-[#475569] dark:text-[#B8C7E8]">{formatAcademicYearLabel(s.year, 'short')}</td>
                    <td className="whitespace-nowrap text-xs">
                      {!hasLogin ? (
                        <span className="inline-flex items-center rounded-full bg-[#F2ECFA] px-2.5 py-0.5 font-semibold text-[#475569] dark:bg-[#2B1F3E] dark:text-[#B8C7E8]">
                          Not Issued
                        </span>
                      ) : mustChange ? (
                        <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                          Temp Issued {recVersion > 1 ? `(v${recVersion})` : ''} · Pending First Login
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                          Changed {recVersion > 1 ? `· Cred v${recVersion}` : ''}
                        </span>
                      )}
                      {issuedAt && (
                        <div className="mt-0.5 text-[11px] text-[#64748B] dark:text-[#8294BC]">
                          Issued {new Date(issuedAt).toLocaleDateString()}
                        </div>
                      )}
                    </td>
                    <td className="no-print whitespace-nowrap text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        {s.id && (
                          <button
                            type="button"
                            onClick={() =>
                              setCredTarget({
                                id: s.id!,
                                roll_no: s.roll_no,
                                name: s.name,
                                branch: s.branch,
                                class_name: s.class_name,
                                year: s.year,
                                semester: s.semester,
                                student_code: studentCode,
                                credential_issued_at: issuedAt,
                              })
                            }
                            className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                          >
                            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                            {hasLogin ? 'Reissue' : 'Issue Login'}
                          </button>
                        )}
                        <button type="button" onClick={() => handleEdit(s)} className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]">
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteError(null);
                            setDeleteTarget(s);
                          }}
                          className="btn-inline-action text-xs text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        </>
      )}

      <StudentCredentialModal
        student={credTarget}
        onClose={() => setCredTarget(null)}
        onIssued={fetchStudents}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Student Record"
        message={`Are you sure you want to delete "${deleteTarget?.name ?? ''}" (Roll ${deleteTarget?.roll_no ?? ''})?`}
        confirmLabel="Delete Student"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default HodStudentsPage;
