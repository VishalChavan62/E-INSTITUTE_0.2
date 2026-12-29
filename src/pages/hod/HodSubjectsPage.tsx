// src/pages/hod/HodSubjectsPage.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BookOpen, Edit2, Plus, Search, SlidersHorizontal, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AuthContext } from '../../context/AuthContext';
import { supabase } from '../../lib/supabaseClient';
import {
  formatHodScopeLabel,
  getCurrentHodScope,
  getHodAllowedBranches,
  HodBranchScope,
  matchesHodRecordScope,
  resolveHodTargetBranch,
} from '../../lib/hodHelpers';
import { sanitizeErrorMessage, sanitizeText } from '../../lib/security';
import { BranchRow, fetchBranchesSafe, isMissingColumnError, normKey } from '../../lib/adminHelpers';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import {
  fetchSubjectMasterSafe,
  formatSubjectTypeLabel,
  getSubjectTypeBadgeClass,
  normalizeSubjectType,
  SUBJECT_TYPE_OPTIONS,
  SubjectMasterRow,
  SubjectType,
} from '../../lib/subjectHelpers';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  LockedHodBranchField,
  LockedHodCourseField,
  SubjectMasterMigrationNotice,
} from '../../components/common/BranchSubjectSelect';
import {
  deriveAcademicYearFromSemester,
  fetchSemestersSafe,
  formatAcademicYearLabel,
  formatSemesterLabel,
  matchesSemesterFilter,
  normalizeAcademicYear,
  normalizeSemesterValue,
  SemesterRow,
  validateSemesterSelection,
} from '../../lib/semesterHelpers';

const HodSubjectsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [subjects, setSubjects] = useState<SubjectMasterRow[]>([]);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const hodDept = hodScope && !hodScope.invalid ? hodScope.branchName : null;
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [courseSemMigrationPending, setCourseSemMigrationPending] = useState(false);
  const [masterMigrationPending, setMasterMigrationPending] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checkingDeleteId, setCheckingDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 180);
  const [filterSemester, setFilterSemester] = useState('');
  const [filterBranchId, setFilterBranchId] = useState('');
  const [selectedFormBranchId, setSelectedFormBranchId] = useState('');
  const [filterSubjectType, setFilterSubjectType] = useState<'ALL' | SubjectType>('ALL');
  const [filterStatus, setFilterStatus] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SubjectMasterRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [form, setForm] = useState({
    subject_name: '',
    subject_code: '',
    subject_type: '' as '' | SubjectType,
    semester: '',
    status: 'ACTIVE' as 'ACTIVE' | 'INACTIVE',
  });

  const derivedAcademicYear = useMemo(() => {
    if (!form.semester) return null;
    const normSem = normalizeSemesterValue(form.semester);
    if (!normSem) return null;
    return deriveAcademicYearFromSemester(normSem, semesters);
  }, [form.semester, semesters]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const bRes = await fetchBranchesSafe();
    const branches: BranchRow[] = bRes.data;
    const scope = await getCurrentHodScope(branches);
    setHodScope(scope);

    if (scope.invalid || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'Your HOD account does not have a valid Course Type and Branch assignment.');
      setSubjects([]);
      setLoading(false);
      return;
    }

    const [subRes, semRes] = await Promise.all([
      fetchSubjectMasterSafe(
        scope.isGroupHod
          ? { includeInactive: true }
          : {
            branchId: scope.branchId,
            branchName: scope.branchName,
            academicLevel: scope.academicLevel,
            includeInactive: true,
          }
      ),
      fetchSemestersSafe(),
    ]);

    setSemesters(semRes.data);
    setSemMigrationPending(semRes.migrationPending);
    setCourseSemMigrationPending(semRes.courseMigrationPending);
    setMasterMigrationPending(subRes.migrationPending);

    if (semRes.error) {
      setError(semRes.error);
    } else if (subRes.error) {
      setError(subRes.error);
    } else {
      setSubjects((subRes.data ?? []).filter((s) => matchesHodRecordScope(s, scope, branches)));
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') loadData();
  }, [role, loadData]);

  const resetForm = () => {
    setEditingId(null);
    setSelectedFormBranchId('');
    setForm({
      subject_name: '',
      subject_code: '',
      subject_type: '',
      semester: '',
      status: 'ACTIVE',
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!hodScope || hodScope.invalid || (!hodScope.isGroupHod && (!hodDept || !hodScope.branchId || !hodScope.academicLevel))) {
      setError(
        hodScope?.error ||
        'Your HOD account must have an assigned Course Type (Diploma/Degree) and Branch before managing subjects.'
      );
      return;
    }

    const targetBranchRow = resolveHodTargetBranch(hodScope, selectedFormBranchId || null);
    if (!targetBranchRow) {
      setError('Select an actual branch from your assigned DESH group before saving this subject.');
      return;
    }
    const targetBranchId = targetBranchRow.id;
    const targetBranchName = targetBranchRow.branch_name;
    const targetLevel = targetBranchRow.academic_level;

    if (masterMigrationPending) {
      setError('Subject Master configuration is not enabled yet. Contact your system administrator.');
      return;
    }

    const cleanName = sanitizeText(form.subject_name, 120);
    const cleanCode = sanitizeText(form.subject_code, 30);
    const normType = normalizeSubjectType(form.subject_type);
    const semCheck = validateSemesterSelection(form.semester, semesters, {
      required: true,
      academicLevel: targetLevel,
    });
    const normSem = semCheck.value;
    const normYear = normalizeAcademicYear(semCheck.academicYear ?? derivedAcademicYear);

    if (!cleanName) {
      setError('Subject Name is required.');
      return;
    }
    if (!cleanCode) {
      setError('Subject Code is required.');
      return;
    }
    if (!normType) {
      setError('Subject Type is required. Please select Theory, Practical, or Both.');
      return;
    }
    if (!semCheck.valid || !normSem || !normYear) {
      setError(semCheck.error || 'Please select a valid Semester for your Course Type.');
      return;
    }
    if (hodScope.firstYearOnly) {
      const semNum = Number.parseInt(normSem, 10);
      if (!Number.isFinite(semNum) || semNum < 1 || semNum > (hodScope.maxSemester ?? 2)) {
        setError(`DESH Group HOD can manage First Year (Semester 1–${hodScope.maxSemester ?? 2}) subjects only.`);
        return;
      }
    }

    // Enforce same-scope uniqueness cleanly in UI before hitting PostgreSQL unique indexes
    const dup = subjects.find((s) => {
      if (editingId && s.id === editingId) return false;
      const sameBranch = s.branch_id
        ? s.branch_id === targetBranchId
        : normKey(s.branch) === normKey(targetBranchName) &&
        (!s.academic_level || s.academic_level === targetLevel);
      if (!sameBranch) return false;
      if (!matchesSemesterFilter(s.semester, normSem)) return false;

      const sameCode = Boolean(s.subject_code) && normKey(s.subject_code!) === normKey(cleanCode);
      const sameName = normKey(s.subject_name) === normKey(cleanName);
      return sameCode || sameName;
    });

    if (dup) {
      const conflictType =
        dup.subject_code && normKey(dup.subject_code) === normKey(cleanCode)
          ? `Subject Code "${cleanCode}"`
          : `Subject Name "${cleanName}"`;
      setError(
        `${conflictType} already exists in ${targetLevel} · ${targetBranchName} for Semester ${normSem} (${normYear}). Use another code/name or edit the existing subject.`
      );
      return;
    }

    setSaving(true);
    const payload: Record<string, any> = {
      subject_name: cleanName,
      subject_code: cleanCode,
      subject_type: normType,
      academic_level: targetLevel,
      branch_id: targetBranchId,
      branch: targetBranchName,
      semester: normSem,
      academic_year: normYear,
      status: editingId ? form.status : 'ACTIVE',
    };

    if (!editingId) {
      payload.created_by = user?.id ?? null;
      payload.created_by_hod_id = hodScope.hodId ?? null;
    }

    const res = editingId
      ? await supabase.from('subjects').update(payload).eq('id', editingId)
      : await supabase.from('subjects').insert(payload);

    setSaving(false);

    if (res.error) {
      const msg = String(res.error.message ?? '').toLowerCase();
      if (res.error.code === '23505' || msg.includes('duplicate') || msg.includes('unique')) {
        setError(
          `Duplicate subject or code detected for ${formatHodScopeLabel(hodScope)} Semester ${normSem}. Each Subject Code and Subject Name must be unique within the same Course Type, Branch, and Semester.`
        );
      } else {
        setError(sanitizeErrorMessage(res.error, editingId ? 'Failed to update subject.' : 'Failed to create subject.'));
      }
      return;
    }

    setSuccess(
      editingId
        ? `Updated subject "${cleanName} (${cleanCode})" [${formatSubjectTypeLabel(normType)}] for Semester ${normSem} (${normYear}).`
        : `Added subject "${cleanName} (${cleanCode})" [${formatSubjectTypeLabel(normType)}] to ${formatHodScopeLabel(hodScope)} · Semester ${normSem} (${normYear}).`
    );
    resetForm();
    await loadData();
  };

  const handleEdit = (s: SubjectMasterRow) => {
    setEditingId(s.id);
    setSelectedFormBranchId(s.branch_id ?? '');
    setForm({
      subject_name: s.subject_name,
      subject_code: s.subject_code ?? '',
      subject_type: normalizeSubjectType(s.subject_type) ?? '',
      semester: normalizeSemesterValue(s.semester) ?? s.semester,
      status: s.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
    });
    setError(null);
    setSuccess(null);
  };

  const handleRequestDelete = async (subject: SubjectMasterRow) => {
    setError(null);
    setSuccess(null);
    setCheckingDeleteId(subject.id);

    const allocCheck = await supabase
      .from('subject_allocations')
      .select('id,status')
      .eq('subject_id', subject.id)
      .range(0, 99);

    setCheckingDeleteId(null);

    if (allocCheck.error && !isMissingColumnError(allocCheck.error)) {
      setError(sanitizeErrorMessage(allocCheck.error, 'Unable to verify existing subject allocations.'));
      return;
    }

    const activeLinks = (allocCheck.data ?? []).filter(
      (a) => !a.status || String(a.status).toUpperCase() === 'ACTIVE'
    );
    if (!allocCheck.error && activeLinks.length > 0) {
      setError(
        `Cannot delete "${subject.subject_name}" because it has ${activeLinks.length} active faculty allocation(s). Reassign or deactivate them first.`
      );
      return;
    }

    setDeleteError(null);
    setDeleteTarget(subject);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);

    const { error: delErr } = await supabase.from('subjects').delete().eq('id', deleteTarget.id);
    setDeleting(false);

    if (delErr) {
      setDeleteError(
        sanitizeErrorMessage(
          delErr,
          'Cannot delete subject because it is referenced by existing academic records.'
        )
      );
      return;
    }

    if (editingId === deleteTarget.id) resetForm();
    setSuccess(`Deleted subject "${deleteTarget.subject_name}".`);
    setDeleteTarget(null);
    await loadData();
  };

  const existingSemesterValues = useMemo(() => subjects.map((s) => s.semester), [subjects]);

  const filtered = useMemo(() => {
    const q = normKey(debouncedSearchTerm);
    return subjects.filter((s) => {
      if (filterBranchId && s.branch_id !== filterBranchId) return false;
      if (filterSemester && !matchesSemesterFilter(s.semester, filterSemester)) return false;
      if (filterSubjectType !== 'ALL' && normalizeSubjectType(s.subject_type) !== filterSubjectType) return false;
      if (filterStatus !== 'ALL' && s.status !== filterStatus) return false;
      if (q) {
        const matchName = normKey(s.subject_name).includes(q);
        const matchCode = Boolean(s.subject_code) && normKey(s.subject_code!).includes(q);
        if (!matchName && !matchCode) return false;
      }
      return true;
    });
  }, [subjects, filterBranchId, filterSemester, filterSubjectType, filterStatus, debouncedSearchTerm]);

  const hasFilters = Boolean(
    filterBranchId || searchTerm.trim() || filterSemester || filterSubjectType !== 'ALL' || filterStatus !== 'ALL'
  );

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Subject Management"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : undefined
        }
        badge={<span className="badge-amethyst tabular-nums">{subjects.length} subjects</span>}
        backTo="/hod"
        backLabel="Back to Dashboard"
        actions={
          <Link to="/hod/allocations?tab=subject" className="btn-fintech-secondary text-xs sm:text-sm">
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            <span>Faculty Subject Allocation</span>
          </Link>
        }
      />

      <SubjectMasterMigrationNotice show={masterMigrationPending} />
      <SemesterMigrationNotice
        show={semMigrationPending}
        courseMigrationPending={courseSemMigrationPending && hodScope?.academicLevel === 'DEGREE'}
      />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {/* Add / Edit Subject Master Form */}
      <form onSubmit={handleSubmit} className="no-print card-fintech space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="section-title">
            {editingId ? 'Edit Subject' : 'Add Subject to Branch Master'}
          </h2>
          {hodScope && !hodScope.invalid && (
            <span className="badge-neutral text-xs">
              {formatHodScopeLabel(hodScope)}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label htmlFor="hod-sub-name" className="form-label">Subject Name *</label>
            <input
              id="hod-sub-name"
              type="text"
              required
              maxLength={120}
              placeholder="e.g. Programming in C"
              value={form.subject_name}
              onChange={(e) => setForm({ ...form, subject_name: e.target.value })}
              className="w-full"
            />
          </div>

          <div>
            <label htmlFor="hod-sub-code" className="form-label">Subject Code *</label>
            <input
              id="hod-sub-code"
              type="text"
              required
              maxLength={30}
              placeholder="e.g. DC101"
              value={form.subject_code}
              onChange={(e) => setForm({ ...form, subject_code: e.target.value })}
              className="w-full font-mono"
            />
          </div>

          <div>
            <label htmlFor="hod-sub-type" className="form-label">Subject Type *</label>
            <select
              id="hod-sub-type"
              required
              value={form.subject_type}
              onChange={(e) =>
                setForm({ ...form, subject_type: e.target.value as '' | SubjectType })
              }
              className="w-full"
            >
              <option value="">Select Subject Type</option>
              {SUBJECT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            {hodScope ? (
              <LockedHodCourseField
                id="hod-sub-course"
                scope={hodScope}
                label="Course Type *"
                overrideLevel={
                  hodScope.isGroupHod
                    ? resolveHodTargetBranch(hodScope, selectedFormBranchId)?.academic_level ?? null
                    : null
                }
              />
            ) : (
              <div>
                <label htmlFor="hod-sub-course" className="form-label">Course Type *</label>
                <select id="hod-sub-course" disabled className="w-full opacity-75">
                  <option value="">Loading...</option>
                </select>
              </div>
            )}
          </div>

          <div>
            {hodScope ? (
              <LockedHodBranchField
                id="hod-sub-branch"
                scope={hodScope}
                label="Branch *"
                required={Boolean(hodScope.isGroupHod)}
                selectedBranchId={selectedFormBranchId}
                onBranchChange={(nextId) => setSelectedFormBranchId(nextId)}
              />
            ) : (
              <div>
                <label htmlFor="hod-sub-branch" className="form-label">Branch *</label>
                <select id="hod-sub-branch" disabled className="w-full opacity-75">
                  <option value="">Loading...</option>
                </select>
              </div>
            )}
          </div>

          <div>
            <label htmlFor="hod-sub-sem" className="form-label">Semester *</label>
            <SemesterSelect
              id="hod-sub-sem"
              required
              value={form.semester}
              onChange={(v) => setForm({ ...form, semester: v })}
              semesters={semesters}
              academicLevel={hodScope?.academicLevel}
              maxSemester={hodScope?.firstYearOnly ? (hodScope.maxSemester ?? 2) : undefined}
              placeholder={
                hodScope?.firstYearOnly
                  ? `Select Semester (1 - ${hodScope.maxSemester ?? 2})`
                  : hodScope?.academicLevel === 'DIPLOMA'
                    ? 'Select Semester (1 - 6)'
                    : hodScope?.academicLevel === 'DEGREE'
                      ? 'Select Semester (1 - 8)'
                      : 'Select Semester'
              }
            />
          </div>

          <div>
            <label htmlFor="hod-sub-year" className="form-label">Academic Year</label>
            <input
              id="hod-sub-year"
              type="text"
              readOnly
              aria-readonly="true"
              value={
                derivedAcademicYear
                  ? formatAcademicYearLabel(derivedAcademicYear, 'full')
                  : 'Select semester first'
              }
              className="w-full bg-[#EFF6FF]/60 font-semibold text-[#1D4ED8] dark:bg-[#172554] dark:text-[#00E5FF] cursor-not-allowed opacity-90"
            />
          </div>

          {editingId && (
            <div>
              <label htmlFor="hod-sub-status" className="form-label">Status</label>
              <select
                id="hod-sub-status"
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as 'ACTIVE' | 'INACTIVE' })}
                className="w-full"
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="INACTIVE">INACTIVE</option>
              </select>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="submit"
            disabled={saving || masterMigrationPending || !hodScope || hodScope.invalid}
            className="btn-fintech disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{saving ? 'Saving...' : editingId ? 'Update Subject' : 'Add Subject'}</span>
          </button>
          {editingId && (
            <button type="button" onClick={resetForm} className="btn-fintech-secondary">
              Cancel Edit
            </button>
          )}
        </div>
      </form>

      {/* Search & Filter Bar */}
      <div className="no-print card-fintech space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#64748B] dark:text-[#B8C7E8]">
            Showing <strong className="text-[#0B122C] dark:text-[#F4F7FF]">{filtered.length}</strong> of{' '}
            {subjects.length} subjects
          </span>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setSearchTerm('');
                setFilterBranchId('');
                setFilterSemester('');
                setFilterSubjectType('ALL');
                setFilterStatus('ALL');
              }}
              className="btn-inline-action text-xs"
            >
              Clear Filters
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label htmlFor="hod-sub-search" className="form-label">Search Subject Name or Code</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#64748B] dark:text-[#00E5FF]" />
              <input
                id="hod-sub-search"
                type="search"
                placeholder="Search e.g. DBMS or DC101..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full !pl-9"
              />
            </div>
          </div>

          {hodScope?.isGroupHod && getHodAllowedBranches(hodScope).length > 0 && (
            <LockedHodBranchField
              id="hod-sub-f-branch"
              scope={hodScope}
              label="Branch"
              includeAllOption
              selectedBranchId={filterBranchId}
              onBranchChange={setFilterBranchId}
            />
          )}

          <div>
            <label htmlFor="hod-sub-f-sem" className="form-label">Filter by Semester</label>
            <SemesterSelect
              id="hod-sub-f-sem"
              mode="filter"
              value={filterSemester}
              onChange={setFilterSemester}
              semesters={semesters}
              academicLevel={hodScope?.academicLevel}
              maxSemester={hodScope?.firstYearOnly ? (hodScope.maxSemester ?? 2) : undefined}
              existingValues={existingSemesterValues}
            />
          </div>

          <div>
            <label htmlFor="hod-sub-f-type" className="form-label">Subject Type</label>
            <select
              id="hod-sub-f-type"
              value={filterSubjectType}
              onChange={(e) => setFilterSubjectType(e.target.value as 'ALL' | SubjectType)}
              className="w-full"
            >
              <option value="ALL">All Types</option>
              {SUBJECT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="hod-sub-f-status" className="form-label">Status</label>
            <select
              id="hod-sub-f-status"
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE')}
              className="w-full"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="INACTIVE">INACTIVE</option>
            </select>
          </div>
        </div>
      </div>

      {/* Subject Master Table */}
      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title="No subjects added yet"
          message={
            hasFilters
              ? 'No subjects match your current search or semester filter.'
              : `No subjects are registered yet for ${hodScope && !hodScope.invalid ? formatHodScopeLabel(hodScope) : 'your branch'}. Add your first subject above.`
          }
        />
      ) : (
        <div tabIndex={0} role="region" aria-label="Branch and semester wise subjects" className="table-shell">
          <table className="min-w-[860px]">
            <caption className="sr-only">Subject Master records for department</caption>
            <thead>
              <tr>
                <th scope="col">Subject Name</th>
                <th scope="col">Subject Code</th>
                <th scope="col">Subject Type</th>
                <th scope="col">Course Type</th>
                <th scope="col">Branch</th>
                <th scope="col">Semester</th>
                <th scope="col">Academic Year</th>
                <th scope="col">Status</th>
                <th scope="col" className="no-print text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((s) => (
                <tr key={s.id}>
                  <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{s.subject_name}</td>
                  <td className="font-mono text-xs font-semibold text-[#0B122C] dark:text-[#F4F7FF]">
                    {s.subject_code ?? '—'}
                  </td>
                  <td>
                    <span className={getSubjectTypeBadgeClass(s.subject_type)}>
                      {formatSubjectTypeLabel(s.subject_type)}
                    </span>
                  </td>
                  <td>
                    <span className={s.academic_level === 'DIPLOMA' ? 'badge-amethyst' : 'badge-green'}>
                      {s.academic_level ?? hodScope?.academicLevel ?? '—'}
                    </span>
                  </td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">{s.branch}</td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">
                    {formatSemesterLabel(s.semester, semesters, 'full')}
                  </td>
                  <td className="text-[#475569] dark:text-[#B8C7E8]">
                    {formatAcademicYearLabel(s.academic_year, 'short')}
                  </td>
                  <td>
                    <span className={s.status === 'ACTIVE' ? 'badge-green' : 'badge-neutral'}>
                      {s.status}
                    </span>
                  </td>
                  <td className="no-print whitespace-nowrap text-right">
                    <div className="inline-flex items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => handleEdit(s)}
                        className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                      >
                        <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        disabled={checkingDeleteId === s.id}
                        onClick={() => handleRequestDelete(s)}
                        className="btn-inline-action text-rose-600 hover:bg-rose-50 disabled:opacity-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{checkingDeleteId === s.id ? 'Checking...' : 'Delete'}</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Delete Subject"
        message={`Are you sure you want to permanently delete "${deleteTarget?.subject_name ?? ''} (${deleteTarget?.subject_code ?? ''})" from ${deleteTarget?.branch ?? ''} Semester ${deleteTarget?.semester ?? ''}?`}
        confirmLabel="Delete Subject"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default HodSubjectsPage;
