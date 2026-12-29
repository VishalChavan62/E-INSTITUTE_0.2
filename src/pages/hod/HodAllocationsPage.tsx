// src/pages/hod/HodAllocationsPage.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Edit2, SlidersHorizontal } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../../lib/supabaseClient';
import { AuthContext } from '../../context/AuthContext';
import {
  fetchHodBranchFaculty,
  formatHodScopeLabel,
  getCurrentHodScope,
  getHodAllowedBranches,
  HodBranchScope,
  matchesHodRecordScope,
  mutateWithOptionalScope,
  resolveHodTargetBranch,
} from '../../lib/hodHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import { invalidateCurrentFacultyContextCache } from '../../lib/facultyHelpers';
import { BranchRow, fetchAllPages, fetchBranchesSafe } from '../../lib/adminHelpers';
import {
  buildAvailableSubjectsForAllocation,
  fetchActiveSubjectAllocationsSafe,
  fetchSubjectMasterSafe,
  formatSubjectOptionLabel,
  formatSubjectTypeLabel,
  getSubjectTypeBadgeClass,
  mutateWithOptionalFields,
  normalizeSubjectType,
  SubjectAllocationRecord,
  SubjectMasterRow,
  SubjectType,
} from '../../lib/subjectHelpers';
import PageHeader from '../../components/ui/PageHeader';
import ConfirmDialog from '../../components/ui/ConfirmDialog';
import { EmptyState, LoadingSkeleton } from '../../components/ui/FeedbackStates';
import { AcademicYearSelect, SemesterMigrationNotice, SemesterSelect } from '../../components/common/SemesterSelect';
import {
  LockedHodBranchField,
  SubjectMasterMigrationNotice,
  SubjectSelect,
} from '../../components/common/BranchSubjectSelect';
import {
  fetchSemestersSafe,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  resolveSemesterAfterYearChange,
  SemesterRow,
  validateYearSemesterCombination,
} from '../../lib/semesterHelpers';

type Tab = 'seating' | 'class' | 'subject' | 'lab_assistant' | 'activities';

interface OptionItem {
  id: string;
  label: string;
}

const VALID_TABS: Tab[] = ['seating', 'class', 'subject', 'lab_assistant', 'activities'];

interface BranchStudentClassRow {
  id: string;
  year: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: string | null;
  semester: string;
  class_name: string;
}

const HodAllocationsPage: React.FC = () => {
  const { role, user } = React.useContext(AuthContext);
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTabParam = searchParams.get('tab') as Tab | null;
  const [tab, setTab] = useState<Tab>(
    initialTabParam && VALID_TABS.includes(initialTabParam) ? initialTabParam : 'seating'
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const submitLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [hodScope, setHodScope] = useState<HodBranchScope | null>(null);
  const hodDept = hodScope && !hodScope.invalid ? hodScope.branchName : null;
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [masterSubjects, setMasterSubjects] = useState<SubjectMasterRow[]>([]);
  const [masterMigrationPending, setMasterMigrationPending] = useState(false);
  const [selectedClassBranchId, setSelectedClassBranchId] = useState('');
  const [filterClassBranchId, setFilterClassBranchId] = useState('');
  const [selectedSubjectBranchId, setSelectedSubjectBranchId] = useState('');
  const [selectedActivityBranchId, setSelectedActivityBranchId] = useState('');
  const [semesters, setSemesters] = useState<SemesterRow[]>([]);
  const [semMigrationPending, setSemMigrationPending] = useState(false);
  const [courseSemMigrationPending, setCourseSemMigrationPending] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<{ table: string; id: string; label: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Reference options
  const [facultyOpts, setFacultyOpts] = useState<OptionItem[]>([]);
  const [classroomOpts, setClassroomOpts] = useState<OptionItem[]>([]);
  const [labOpts, setLabOpts] = useState<OptionItem[]>([]);
  const [labAssistantOpts, setLabAssistantOpts] = useState<OptionItem[]>([]);

  // Data lists
  const [seatingList, setSeatingList] = useState<any[]>([]);
  const [classList, setClassList] = useState<any[]>([]);
  const [subjectList, setSubjectList] = useState<SubjectAllocationRecord[]>([]);
  const [historicalSubjectList, setHistoricalSubjectList] = useState<SubjectAllocationRecord[]>([]);
  const [labAssistList, setLabAssistList] = useState<any[]>([]);
  const [activitiesList, setActivitiesList] = useState<any[]>([]);
  const [branchStudents, setBranchStudents] = useState<BranchStudentClassRow[]>([]);

  // Forms
  const [seatingForm, setSeatingForm] = useState({ faculty_id: '', room_location: '', seat_number: '' });
  const [classForm, setClassForm] = useState({ faculty_id: '', classroom_id: '', year: '', branch: '', semester: '', class_name: '' });
  const [subjectForm, setSubjectForm] = useState({
    faculty_id: '',
    subject_id: '',
    subject_name: '',
    subject_code: '',
    year: '',
    branch: '',
    semester: '',
    class_name: '',
  });
  const [editingSubjectAlloc, setEditingSubjectAlloc] = useState<SubjectAllocationRecord | null>(null);
  const [labAssistForm, setLabAssistForm] = useState({ lab_assistant_id: '', lab_id: '', notes: '' });
  const [activityForm, setActivityForm] = useState({ title: '', description: '', activity_date: '', target_branch: '', target_class: '' });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    const bRes = await fetchBranchesSafe();
    const branchRows: BranchRow[] = bRes.data;
    setBranches(branchRows);

    const scope = await getCurrentHodScope(branchRows);
    setHodScope(scope);

    if (scope.invalid || (!scope.branchName && !scope.isGroupHod)) {
      setError(scope.error || 'Your HOD profile does not have a valid branch assignment.');
      setFacultyOpts([]);
      setClassroomOpts([]);
      setLabOpts([]);
      setLabAssistantOpts([]);
      setSeatingList([]);
      setClassList([]);
      setSubjectList([]);
      setHistoricalSubjectList([]);
      setLabAssistList([]);
      setActivitiesList([]);
      setMasterSubjects([]);
      setBranchStudents([]);
      setLoading(false);
      return;
    }

    const dept = scope.branchName ?? '';
    const allowedIds = getHodAllowedBranches(scope).map((b) => b.id);
    const isGrp = Boolean(scope.isGroupHod && allowedIds.length > 0);
    const [semRes, branchFacRes, roomRes, labRes, laProfRes, seatRes, clsRes, subAllocRes, masterRes, laAllocRes, actRes, stuRes] =
      await Promise.all([
        fetchSemestersSafe(),
        fetchHodBranchFaculty(scope, branchRows),
        isGrp
          ? supabase.from('classrooms').select('id,name,department,branch_id').in('branch_id', allowedIds).order('name')
          : supabase.from('classrooms').select('id,name,department,branch_id').ilike('department', dept).order('name'),
        isGrp
          ? supabase.from('labs').select('id,name,department,branch_id').in('branch_id', allowedIds).order('name')
          : supabase.from('labs').select('id,name,department,branch_id').ilike('department', dept).order('name'),
        fetchAllPages<any>((from, to) =>
          supabase.from('profiles').select('id,email').eq('role', 'LAB_ASSISTANT').order('email').order('id').range(from, to)
        ),
        fetchAllPages<any>((from, to) =>
          supabase.from('seating_allocations').select('id,room_location,seat_number,faculty:faculty_id(id,name,department,branch_id,academic_level)').order('created_at', { ascending: false }).order('id').range(from, to)
        ),
        fetchAllPages<any>((from, to) => {
          let q = supabase.from('class_allocations').select('id,year,branch,branch_id,academic_level,semester,class_name,faculty:faculty_id(name),classroom:classroom_id(name)');
          q = isGrp ? q.in('branch_id', allowedIds) : q.ilike('branch', dept);
          return q.order('created_at', { ascending: false }).order('id').range(from, to);
        }),
        fetchActiveSubjectAllocationsSafe(isGrp ? { includeInactive: true } : { branchName: dept, includeInactive: true }),
        fetchSubjectMasterSafe(isGrp ? undefined : { branchId: scope.branchId, branchName: dept, academicLevel: scope.academicLevel }),
        supabase.from('lab_assistant_allocations').select('id,lab_assistant_id,lab_id,notes,lab_assistant:lab_assistant_id(email),lab:lab_id(id,name,department,branch_id)').order('created_at', { ascending: false }),
        isGrp
          ? supabase.from('activities').select('id,title,description,activity_date,target_branch,branch_id,academic_level,target_class').in('branch_id', allowedIds).order('activity_date', { ascending: false })
          : supabase.from('activities').select('id,title,description,activity_date,target_branch,target_class').ilike('target_branch', dept).order('activity_date', { ascending: false }),
        fetchAllPages<BranchStudentClassRow>((from, to) => {
          let q = supabase
            .from('students')
            .select('id,year,branch,branch_id,academic_level,semester,class_name');
          q = isGrp ? q.in('branch_id', allowedIds) : q.ilike('branch', dept);
          return q.order('id').range(from, to);
        }),
      ]);

    const firstErr =
      roomRes.error || labRes.error || laProfRes.error ||
      seatRes.error || clsRes.error || laAllocRes.error || actRes.error || stuRes.error;

    if (firstErr || branchFacRes.error || semRes.error || subAllocRes.error || masterRes.error) {
      setError(
        branchFacRes.error ||
        semRes.error ||
        subAllocRes.error ||
        masterRes.error ||
        sanitizeErrorMessage(firstErr, 'Failed to load allocations.')
      );
    } else {
      setSemesters(semRes.data);
      setSemMigrationPending(semRes.migrationPending);
      setCourseSemMigrationPending(semRes.courseMigrationPending);
      setMasterSubjects((masterRes.data ?? []).filter((m) => matchesHodRecordScope(m, scope, branchRows)));
      setMasterMigrationPending(masterRes.migrationPending);
      setBranchStudents((stuRes.data ?? []).filter((st) => matchesHodRecordScope(st, scope, branchRows)));
      const defaultBranchName = scope.isGroupHod ? '' : dept;
      setClassForm((prev) => ({ ...prev, branch: defaultBranchName }));
      setSubjectForm((prev) => ({ ...prev, branch: defaultBranchName }));
      setActivityForm((prev) => ({ ...prev, target_branch: defaultBranchName }));

      const deptFac = branchFacRes.faculty;
      const deptFacIds = new Set(deptFac.map((f) => f.id));
      const scopedRooms = (roomRes.data ?? []).filter((r: any) => matchesHodRecordScope(r, scope, branchRows));
      const scopedLabs = (labRes.data ?? []).filter((l: any) => matchesHodRecordScope(l, scope, branchRows));

      setFacultyOpts(deptFac.map((f) => ({ id: f.id, label: f.name })));
      setClassroomOpts(
        scopedRooms.map((c: any) => {
          const br = scope.isGroupHod ? branchRows.find((b) => b.id === c.branch_id) : null;
          return {
            id: c.id,
            label: br ? `${c.name} (${br.academic_level === 'DIPLOMA' ? 'Dip' : 'Deg'} · ${br.branch_name})` : c.name,
          };
        })
      );
      setLabOpts(
        scopedLabs.map((l: any) => {
          const br = scope.isGroupHod ? branchRows.find((b) => b.id === l.branch_id) : null;
          return {
            id: l.id,
            label: br ? `${l.name} (${br.academic_level === 'DIPLOMA' ? 'Dip' : 'Deg'} · ${br.branch_name})` : l.name,
          };
        })
      );

      setLabAssistantOpts(
        (laProfRes.data ?? [])
          .filter((p: any) => {
            const matched = deptFac.find(
              (f) => f.id === p.id || f.email?.toLowerCase() === p.email?.toLowerCase()
            );
            return Boolean(matched && matchesHodRecordScope(matched, scope, branchRows));
          })
          .map((p: any) => {
            const matchedFac = deptFac.find(
              (f) => f.id === p.id || f.email?.toLowerCase() === p.email?.toLowerCase()
            );
            return {
              id: p.id,
              label: matchedFac?.name ? `${matchedFac.name} (${p.email})` : p.email,
            };
          })
      );

      setSeatingList(
        (seatRes.data ?? []).filter(
          (s: any) =>
            Boolean(s.faculty) &&
            (deptFacIds.has(s.faculty.id) || matchesHodRecordScope(s.faculty, scope, branchRows))
        )
      );
      setClassList((clsRes.data ?? []).filter((c: any) => matchesHodRecordScope(c, scope, branchRows)));

      const scopedAllocs = (subAllocRes.data ?? []).filter((s) => matchesHodRecordScope(s, scope, branchRows));
      setSubjectList(scopedAllocs.filter((s) => !s.status || String(s.status).toUpperCase() === 'ACTIVE'));
      setHistoricalSubjectList(scopedAllocs.filter((s) => String(s.status ?? '').toUpperCase() === 'INACTIVE'));

      setLabAssistList(
        (laAllocRes.data ?? []).filter((la: any) => Boolean(la.lab && matchesHodRecordScope(la.lab, scope, branchRows)))
      );
      setActivitiesList(
        (actRes.data ?? []).filter((a: any) => matchesHodRecordScope(a, scope, branchRows))
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (role === 'HOD') loadAll();
  }, [role, loadAll]);

  const getAvailableClassesForScope = useCallback(
    (academicYear: string, semester: string, includeExistingAllocs = false, targetBranchId?: string | null): string[] => {
      const matchBranch = (row: { branch_id?: string | null }) =>
        !targetBranchId || !hodScope?.isGroupHod ? true : row.branch_id === targetBranchId;

      const fromStudents = branchStudents
        .filter(
          (st) =>
            matchBranch(st) &&
            (!academicYear || matchesYearFilter(st.year, academicYear)) &&
            (!semester || matchesSemesterFilter(st.semester, semester))
        )
        .map((st) => String(st.class_name ?? '').trim());

      const fromClassAllocs = classList
        .filter(
          (c) =>
            matchBranch(c) &&
            (!academicYear || matchesYearFilter(c.year, academicYear)) &&
            (!semester || matchesSemesterFilter(c.semester, semester))
        )
        .map((c) => String(c.class_name ?? '').trim());

      const fromSubjectAllocs = includeExistingAllocs
        ? subjectList
          .filter(
            (s) =>
              matchBranch(s) &&
              (!academicYear || matchesYearFilter(s.year, academicYear)) &&
              (!semester || matchesSemesterFilter(s.semester, semester))
          )
          .map((s) => String(s.class_name ?? '').trim())
        : [];

      return [...new Set([...fromStudents, ...fromClassAllocs, ...fromSubjectAllocs].filter(Boolean))].sort(
        (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
      );
    },
    [branchStudents, classList, subjectList, hodScope?.isGroupHod]
  );

  const selectedClassBranch = useMemo(
    () => (hodScope ? resolveHodTargetBranch(hodScope, selectedClassBranchId || null) : null),
    [hodScope, selectedClassBranchId]
  );

  const filteredClassList = useMemo(
    () =>
      hodScope?.isGroupHod && filterClassBranchId
        ? classList.filter((c) => c.branch_id === filterClassBranchId)
        : classList,
    [classList, hodScope?.isGroupHod, filterClassBranchId]
  );

  const classAllocationOptions = useMemo(
    () =>
      classForm.year && classForm.semester && (!hodScope?.isGroupHod || Boolean(selectedClassBranchId))
        ? getAvailableClassesForScope(classForm.year, classForm.semester, false, selectedClassBranchId || null)
        : [],
    [classForm.year, classForm.semester, hodScope?.isGroupHod, selectedClassBranchId, getAvailableClassesForScope]
  );

  const selectedSubjectBranch = useMemo(
    () => (hodScope ? resolveHodTargetBranch(hodScope, selectedSubjectBranchId || null) : null),
    [hodScope, selectedSubjectBranchId]
  );

  const subjectAllocationClassOptions = useMemo(
    () =>
      subjectForm.year && subjectForm.semester && (!hodScope?.isGroupHod || Boolean(selectedSubjectBranchId))
        ? getAvailableClassesForScope(subjectForm.year, subjectForm.semester, true, selectedSubjectBranchId || null)
        : [],
    [subjectForm.year, subjectForm.semester, hodScope?.isGroupHod, selectedSubjectBranchId, getAvailableClassesForScope]
  );

  const masterSubjectTypeById = useMemo(() => {
    const map = new Map<string, SubjectType>();
    masterSubjects.forEach((m) => {
      const norm = normalizeSubjectType(m.subject_type);
      if (norm) map.set(m.id, norm);
    });
    return map;
  }, [masterSubjects]);

  const getAllocSubjectType = useCallback(
    (alloc: Pick<SubjectAllocationRecord, 'subject_id' | 'subject_type'>): SubjectType | null =>
      normalizeSubjectType(alloc.subject_type) ??
      (alloc.subject_id ? masterSubjectTypeById.get(alloc.subject_id) ?? null : null),
    [masterSubjectTypeById]
  );

  const selectedMasterSubjectType = useMemo(() => {
    if (editingSubjectAlloc) return getAllocSubjectType(editingSubjectAlloc);
    if (!subjectForm.subject_id) return null;
    return masterSubjectTypeById.get(subjectForm.subject_id) ?? null;
  }, [editingSubjectAlloc, getAllocSubjectType, subjectForm.subject_id, masterSubjectTypeById]);

  const availableSubjectsInfo = useMemo(
    () =>
      buildAvailableSubjectsForAllocation(
        masterSubjects,
        subjectList,
        {
          academicLevel: selectedSubjectBranch?.academic_level ?? (hodScope?.isGroupHod ? null : hodScope?.academicLevel),
          branchId: selectedSubjectBranch?.id ?? (hodScope?.isGroupHod ? null : hodScope?.branchId),
          branchName: selectedSubjectBranch?.branch_name ?? (hodScope?.isGroupHod ? '' : hodScope?.branchName),
          academicYear: subjectForm.year || null,
          semester: subjectForm.semester || null,
          className: subjectForm.class_name || null,
        },
        editingSubjectAlloc?.id ?? null,
        branches
      ),
    [
      masterSubjects,
      subjectList,
      hodScope,
      selectedSubjectBranch,
      subjectForm.year,
      subjectForm.semester,
      subjectForm.class_name,
      editingSubjectAlloc?.id,
      branches,
    ]
  );

  const resetSubjectAllocationForm = () => {
    setEditingSubjectAlloc(null);
    setSelectedSubjectBranchId('');
    setSubjectForm({
      faculty_id: '',
      subject_id: '',
      subject_name: '',
      subject_code: '',
      year: '',
      branch: hodScope?.isGroupHod ? '' : hodDept || '',
      semester: '',
      class_name: '',
    });
  };

  const handleSaveSubjectAllocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || saving) return;
    setError(null);
    setSuccess(null);

    if (!hodScope || hodScope.invalid || (!hodScope.isGroupHod && (!hodDept || !hodScope.branchId || !hodScope.academicLevel))) {
      setError(hodScope?.error || 'Your HOD account does not have a valid Course Type and Branch assignment.');
      return;
    }

    if (masterMigrationPending) {
      setError('Subject Master configuration is not ready yet. Contact your system administrator before allocating subjects.');
      return;
    }

    if (!subjectForm.faculty_id) {
      setError('Please select a Faculty member from your branch.');
      return;
    }

    // Reassign / Edit workflow (preserves historical record atomically in DB)
    if (editingSubjectAlloc) {
      if (editingSubjectAlloc.faculty_id === subjectForm.faculty_id) {
        setError('Please select a different Faculty member to reassign, or click Cancel.');
        return;
      }

      submitLockRef.current = true;
      setSaving(true);
      try {
        const { error: rpcErr } = await supabase.rpc('hod_reassign_subject_allocation', {
          p_allocation_id: editingSubjectAlloc.id,
          p_new_faculty_id: subjectForm.faculty_id,
        });

        if (rpcErr) {
          setError(sanitizeErrorMessage(rpcErr, 'Failed to reassign subject allocation.'));
          return;
        }
      } finally {
        submitLockRef.current = false;
        setSaving(false);
      }

      invalidateCurrentFacultyContextCache();
      const nextFacName = facultyOpts.find((f) => f.id === subjectForm.faculty_id)?.label ?? 'selected faculty';
      setSuccess(
        `Reassigned "${editingSubjectAlloc.subject_name}" to ${nextFacName}. Previous allocation history has been preserved.`
      );
      resetSubjectAllocationForm();
      await loadAll();
      return;
    }

    const targetSubjectBranch = resolveHodTargetBranch(hodScope, selectedSubjectBranchId || null);
    if (!targetSubjectBranch) {
      setError('Select an actual branch from your assigned DESH group before allocating a subject.');
      return;
    }

    // New Subject Allocation strictly from Subject Master
    const comboCheck = validateYearSemesterCombination(subjectForm.year, subjectForm.semester, semesters, {
      academicLevel: targetSubjectBranch.academic_level,
    });
    if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
      setError(comboCheck.error || 'Please select a valid Academic Year and matching Semester.');
      return;
    }
    if (hodScope.firstYearOnly) {
      const semNum = Number.parseInt(comboCheck.semester, 10);
      if (comboCheck.year !== 'FY' || !Number.isFinite(semNum) || semNum < 1 || semNum > (hodScope.maxSemester ?? 2)) {
        setError(`DESH Group HOD can allocate First Year (FY · Sem 1–${hodScope.maxSemester ?? 2}) subjects only.`);
        return;
      }
    }

    const cleanClass = subjectForm.class_name.trim();
    if (!cleanClass) {
      setError('Class is required.');
      return;
    }
    if (
      !editingSubjectAlloc &&
      !subjectAllocationClassOptions.some((c) => c.toLowerCase() === cleanClass.toLowerCase())
    ) {
      setError('Selected class does not exist in uploaded student records or class allocations for this Year and Semester.');
      return;
    }

    const masterSub = masterSubjects.find((m) => m.id === subjectForm.subject_id);
    if (!masterSub || masterSub.status !== 'ACTIVE') {
      setError('Please select a valid active subject from the Subject Master dropdown.');
      return;
    }

    // Verify client-side uniqueness before DB insert (also enforced at DB level by unique_active_subject_allocation_scope)
    const dup = subjectList.find(
      (s) =>
        (!s.status || String(s.status).toUpperCase() === 'ACTIVE') &&
        (s.branch_id ? s.branch_id === targetSubjectBranch.id : (s.academic_level ?? '').toUpperCase() === targetSubjectBranch.academic_level && s.branch.trim().toLowerCase() === targetSubjectBranch.branch_name.trim().toLowerCase()) &&
        matchesYearFilter(s.year, comboCheck.year!) &&
        matchesSemesterFilter(s.semester, comboCheck.semester!) &&
        String(s.class_name).trim().toLowerCase() === cleanClass.toLowerCase() &&
        (s.subject_id === masterSub.id ||
          String(s.subject_name).trim().toLowerCase() === masterSub.subject_name.trim().toLowerCase())
    );
    if (dup) {
      const facName = Array.isArray(dup.faculty) ? dup.faculty[0]?.name : dup.faculty?.name;
      setError(
        `"${masterSub.subject_name}" is already allocated to ${facName || 'another faculty member'} in ${targetSubjectBranch.academic_level} · ${targetSubjectBranch.branch_name} · ${comboCheck.year} ${formatSemesterLabel(comboCheck.semester, semesters, 'short')} Class ${cleanClass}. Use Reassign instead.`
      );
      return;
    }

    submitLockRef.current = true;
    setSaving(true);
    try {
      const basePayload = {
        faculty_id: subjectForm.faculty_id,
        subject_name: masterSub.subject_name,
        subject_code: masterSub.subject_code,
        year: comboCheck.year,
        branch: targetSubjectBranch.branch_name,
        semester: comboCheck.semester,
        class_name: cleanClass,
      };

      const { error: err } = await mutateWithOptionalFields(
        basePayload,
        {
          subject_id: masterSub.id,
          branch_id: targetSubjectBranch.id,
          academic_level: targetSubjectBranch.academic_level,
          status: 'ACTIVE',
          allocated_by: user?.id ?? null,
        },
        async (finalPayload) => await supabase.from('subject_allocations').insert(finalPayload)
      );

      if (err) {
        const msg = String(err?.message ?? '').toLowerCase();
        if (err.code === '23505' || msg.includes('unique') || msg.includes('duplicate')) {
          setError(
            `Database Constraint: "${masterSub.subject_name}" is already actively allocated in ${comboCheck.year} ${targetSubjectBranch.academic_level} · ${targetSubjectBranch.branch_name} Sem ${comboCheck.semester} Class ${cleanClass}.`
          );
        } else {
          setError(sanitizeErrorMessage(err, 'Failed to allocate subject.'));
        }
        return;
      }

      invalidateCurrentFacultyContextCache();
      setSuccess(`Allocated "${masterSub.subject_name} (${masterSub.subject_code ?? ''})" successfully.`);
      resetSubjectAllocationForm();
      await loadAll();
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  const insertRecord = async (table: string, payload: Record<string, any>, reset: () => void, successMessage: string) => {
    if (submitLockRef.current || saving) return;
    setError(null);
    setSuccess(null);

    if (!hodScope || hodScope.invalid || (!hodDept && !hodScope.isGroupHod)) {
      setError(hodScope?.error || 'Your HOD account does not have a valid branch assignment.');
      return;
    }

    const explicitBranchId =
      table === 'class_allocations'
        ? selectedClassBranchId
        : table === 'activities'
          ? selectedActivityBranchId
          : null;
    const targetBranchRow =
      table === 'class_allocations' || table === 'activities'
        ? resolveHodTargetBranch(hodScope, explicitBranchId || null)
        : null;
    if ((table === 'class_allocations' || table === 'activities') && !targetBranchRow) {
      setError('Select an actual branch from your assigned DESH group before saving.');
      return;
    }

    if (table === 'lab_assistant_allocations') {
      const targetLa = String(payload.lab_assistant_id ?? '').trim();
      const targetLab = String(payload.lab_id ?? '').trim();
      const alreadyAssigned = labAssistList.some(
        (la: any) =>
          String(la.lab_assistant_id ?? '') === targetLa &&
          String(la.lab_id ?? la.lab?.id ?? '') === targetLab
      );
      if (alreadyAssigned) {
        setError('This Lab Assistant is already allocated to the selected Laboratory.');
        return;
      }
    }

    const finalPayload = { ...payload };
    if (table === 'class_allocations') {
      finalPayload.branch = targetBranchRow!.branch_name;
      const comboCheck = validateYearSemesterCombination(finalPayload.year, finalPayload.semester, semesters, {
        academicLevel: targetBranchRow!.academic_level,
      });
      if (!comboCheck.valid || !comboCheck.year || !comboCheck.semester) {
        setError(comboCheck.error || 'Please select a valid Academic Year and matching Semester.');
        return;
      }
      if (hodScope.firstYearOnly) {
        const semNum = Number.parseInt(comboCheck.semester, 10);
        if (comboCheck.year !== 'FY' || !Number.isFinite(semNum) || semNum < 1 || semNum > (hodScope.maxSemester ?? 2)) {
          setError(`DESH Group HOD can allocate First Year (FY · Sem 1–${hodScope.maxSemester ?? 2}) classes only.`);
          return;
        }
      }
      finalPayload.year = comboCheck.year;
      finalPayload.semester = comboCheck.semester;
      const availableClasses = getAvailableClassesForScope(
        comboCheck.year,
        comboCheck.semester,
        false,
        targetBranchRow?.id ?? null
      );
      const cleanCls = String(finalPayload.class_name ?? '').trim();
      const matchedCls = availableClasses.find((c) => c.toLowerCase() === cleanCls.toLowerCase());
      if (!matchedCls) {
        setError('Please select a valid existing Class from student records for the selected Academic Year and Semester.');
        return;
      }
      finalPayload.class_name = matchedCls;
      const dupClassAlloc = classList.find(
        (c: any) =>
          (c.branch_id
            ? c.branch_id === targetBranchRow!.id
            : String(c.academic_level ?? '').toUpperCase() === targetBranchRow!.academic_level &&
              String(c.branch ?? '').trim().toLowerCase() === targetBranchRow!.branch_name.trim().toLowerCase()) &&
          matchesYearFilter(c.year, comboCheck.year!) &&
          matchesSemesterFilter(c.semester, comboCheck.semester!) &&
          String(c.class_name ?? '').trim().toLowerCase() === matchedCls.toLowerCase() &&
          String(c.faculty_id ?? c.faculty?.id ?? '') === String(finalPayload.faculty_id ?? '') &&
          String(c.classroom_id ?? c.classroom?.id ?? '') === String(finalPayload.classroom_id ?? '')
      );
      if (dupClassAlloc) {
        setError(
          `This class allocation already exists for ${targetBranchRow!.academic_level} · ${targetBranchRow!.branch_name} · ${comboCheck.year} ${formatSemesterLabel(comboCheck.semester, semesters, 'short')} Class ${matchedCls}.`
        );
        return;
      }
    }
    if (table === 'activities') {
      finalPayload.target_branch = targetBranchRow!.branch_name;
    }

    submitLockRef.current = true;
    setSaving(true);
    try {
      const supportsScope = table !== 'seating_allocations';
      const scopePayload = targetBranchRow
        ? { branchId: targetBranchRow.id, academicLevel: targetBranchRow.academic_level }
        : { branchId: hodScope.branchId, academicLevel: hodScope.academicLevel };
      const { error: err } = supportsScope
        ? await mutateWithOptionalScope(
          finalPayload,
          scopePayload,
          async (scopedPayload) => await supabase.from(table).insert(scopedPayload)
        )
        : await supabase.from(table).insert(finalPayload);
      if (err) {
        const msg = String(err.message ?? '').toLowerCase();
        if (table === 'lab_assistant_allocations' && (err.code === '23505' || msg.includes('duplicate') || msg.includes('unique'))) {
          setError('This Lab Assistant is already allocated to the selected Laboratory.');
        } else {
          setError(sanitizeErrorMessage(err, 'Failed to save allocation.'));
        }
        return;
      }
      if (table === 'class_allocations' || table === 'subject_allocations') {
        invalidateCurrentFacultyContextCache();
      }
      setSuccess(successMessage);
      reset();
      loadAll();
    } finally {
      submitLockRef.current = false;
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    const { error: err } = await supabase.from(deleteTarget.table).delete().eq('id', deleteTarget.id);
    setDeleting(false);
    if (err) {
      setDeleteError(sanitizeErrorMessage(err, 'Failed to delete record.'));
      return;
    }
    if (deleteTarget.table === 'subject_allocations' || deleteTarget.table === 'class_allocations') {
      invalidateCurrentFacultyContextCache();
    }
    setDeleteTarget(null);
    setSuccess('Allocation removed.');
    loadAll();
  };

  if (role !== 'HOD') return <p className="alert-error">Access denied.</p>;

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: 'seating', label: 'Seating Allocation', count: seatingList.length },
    { key: 'class', label: 'Class Allocation', count: classList.length },
    { key: 'subject', label: 'Subject Allocation', count: subjectList.length },
    { key: 'lab_assistant', label: 'Lab Assistant Allocation', count: labAssistList.length },
    { key: 'activities', label: 'Activities', count: activitiesList.length },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Academic Allocation"
        subtitle={
          hodScope && !hodScope.invalid
            ? formatHodScopeLabel(hodScope)
            : undefined
        }
        backTo="/hod"
        backLabel="Back to Dashboard"
      />

      <div
        role="tablist"
        aria-label="Allocation categories"
        className="no-print flex flex-wrap gap-2 border-b border-[#CBD5E1] dark:border-[#1E3A8A] pb-3.5"
      >
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => {
              setTab(t.key);
              setSearchParams(t.key === 'seating' ? {} : { tab: t.key });
              setError(null);
              setSuccess(null);
            }}
            className={`rounded-lg px-3.5 py-2 text-xs sm:text-sm font-semibold transition ${tab === t.key
              ? 'bg-[#2563EB] text-white'
              : 'border border-[#CBD5E1] bg-white text-[#475569] hover:text-[#1D4ED8] dark:border-[#1E3A8A] dark:bg-[#111B40] dark:text-[#B8C7E8] dark:hover:text-white'
              }`}
          >
            {t.label} ({t.count})
          </button>
        ))}
      </div>

      <SubjectMasterMigrationNotice show={masterMigrationPending} />
      <SemesterMigrationNotice
        show={semMigrationPending}
        courseMigrationPending={courseSemMigrationPending && (Boolean(hodScope?.isGroupHod) || hodScope?.academicLevel === 'DEGREE')}
      />
      {error && <p role="alert" className="alert-error">{error}</p>}
      {success && <p role="status" className="alert-success">{success}</p>}

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : (
        <>
          {tab === 'seating' && (
            <div className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  insertRecord(
                    'seating_allocations',
                    seatingForm,
                    () => setSeatingForm({ faculty_id: '', room_location: '', seat_number: '' }),
                    'Seating allocation saved.'
                  );
                }}
                className="no-print card-fintech space-y-4"
              >
                <h2 className="section-title">Assign Faculty Seating</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 sm:items-end">
                  <div>
                    <label htmlFor="hod-seat-fac" className="form-label">Faculty *</label>
                    <select
                      id="hod-seat-fac"
                      required
                      value={seatingForm.faculty_id}
                      onChange={(e) => setSeatingForm({ ...seatingForm, faculty_id: e.target.value })}
                      className="w-full"
                    >
                      <option value="">Select Faculty</option>
                      {facultyOpts.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="hod-seat-room" className="form-label">Room / Staff Room *</label>
                    <input
                      id="hod-seat-room"
                      type="text"
                      required
                      placeholder="e.g. Staff Room B"
                      value={seatingForm.room_location}
                      onChange={(e) => setSeatingForm({ ...seatingForm, room_location: e.target.value })}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <label htmlFor="hod-seat-num" className="form-label">Seat Number *</label>
                    <input
                      id="hod-seat-num"
                      type="text"
                      required
                      placeholder="e.g. Desk 12"
                      value={seatingForm.seat_number}
                      onChange={(e) => setSeatingForm({ ...seatingForm, seat_number: e.target.value })}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <button type="submit" disabled={saving} className="btn-fintech w-full disabled:opacity-50">
                      {saving ? 'Saving...' : 'Assign Seating'}
                    </button>
                  </div>
                </div>
              </form>

              {seatingList.length === 0 ? (
                <EmptyState
                  icon={SlidersHorizontal}
                  title="No seating allocations"
                  message="Assign faculty staff room and desk seats above."
                  compact
                />
              ) : (
                <div tabIndex={0} role="region" aria-label="Seating allocations" className="table-shell">
                  <table className="min-w-[560px]">
                    <caption className="sr-only">Faculty seating allocations</caption>
                    <thead>
                      <tr>
                        <th scope="col">Faculty</th>
                        <th scope="col">Room</th>
                        <th scope="col">Seat</th>
                        <th scope="col" className="no-print text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {seatingList.map((r) => (
                        <tr key={r.id}>
                          <td className="font-semibold">{r.faculty?.name ?? '-'}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{r.room_location}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{r.seat_number}</td>
                          <td className="no-print whitespace-nowrap text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget({
                                  table: 'seating_allocations',
                                  id: r.id,
                                  label: `seating for ${r.faculty?.name ?? 'faculty'} (${r.room_location})`,
                                });
                              }}
                              className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                            >
                              Delete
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

          {tab === 'class' && (
            <div className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  insertRecord(
                    'class_allocations',
                    { ...classForm, classroom_id: classForm.classroom_id || null },
                    () => {
                      setSelectedClassBranchId('');
                      setClassForm({
                        faculty_id: '',
                        classroom_id: '',
                        year: '',
                        branch: hodScope?.isGroupHod ? '' : hodDept || '',
                        semester: '',
                        class_name: '',
                      });
                    },
                    'Class allocation saved.'
                  );
                }}
                className="no-print card-fintech space-y-4"
              >
                <h2 className="section-title">Allocate Class Advisor / Classroom</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <div>
                    <label htmlFor="hod-cls-fac" className="form-label">Faculty *</label>
                    <select
                      id="hod-cls-fac"
                      required
                      value={classForm.faculty_id}
                      onChange={(e) => setClassForm({ ...classForm, faculty_id: e.target.value })}
                      className="w-full"
                    >
                      <option value="">Select Faculty</option>
                      {facultyOpts.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="hod-cls-room" className="form-label">Classroom</label>
                    <select
                      id="hod-cls-room"
                      value={classForm.classroom_id}
                      onChange={(e) => setClassForm({ ...classForm, classroom_id: e.target.value })}
                      className="w-full"
                    >
                      <option value="">Select Classroom (Optional)</option>
                      {classroomOpts.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="hod-cls-year" className="form-label">Academic Year *</label>
                    <AcademicYearSelect
                      id="hod-cls-year"
                      required
                      value={classForm.year}
                      onChange={(nextYear) =>
                        setClassForm((prev) => {
                          const nextSem = resolveSemesterAfterYearChange(
                            prev.semester,
                            nextYear,
                            semesters,
                            'form',
                            selectedClassBranch?.academic_level ?? hodScope?.academicLevel
                          );
                          const nextClasses =
                            nextYear && nextSem
                              ? getAvailableClassesForScope(nextYear, nextSem, false, selectedClassBranchId || null)
                              : [];
                          const keepClass =
                            prev.class_name && nextClasses.some((c) => c.toLowerCase() === prev.class_name.toLowerCase())
                              ? prev.class_name
                              : '';
                          return {
                            ...prev,
                            year: nextYear,
                            semester: nextSem,
                            class_name: keepClass,
                          };
                        })
                      }
                      semesters={semesters}
                      academicLevel={selectedClassBranch?.academic_level ?? hodScope?.academicLevel}
                      firstYearOnly={Boolean(hodScope?.firstYearOnly)}
                    />
                  </div>
                  <div>
                    {hodScope ? (
                      <LockedHodBranchField
                        id="hod-cls-branch"
                        scope={hodScope}
                        label="Branch *"
                        required={Boolean(hodScope.isGroupHod)}
                        selectedBranchId={selectedClassBranchId}
                        onBranchChange={(nextId) => {
                          setSelectedClassBranchId(nextId);
                          const br = resolveHodTargetBranch(hodScope, nextId);
                          setClassForm((prev) => ({
                            ...prev,
                            branch: br?.branch_name ?? '',
                            class_name: '',
                          }));
                        }}
                      />
                    ) : null}
                  </div>
                  <div>
                    <label htmlFor="hod-cls-sem" className="form-label">Semester *</label>
                    <SemesterSelect
                      id="hod-cls-sem"
                      required
                      disabled={!classForm.year}
                      value={classForm.semester}
                      onChange={(v) =>
                        setClassForm((prev) => {
                          const nextClasses =
                            prev.year && v
                              ? getAvailableClassesForScope(prev.year, v, false, selectedClassBranchId || null)
                              : [];
                          const keepClass =
                            prev.class_name && nextClasses.some((c) => c.toLowerCase() === prev.class_name.toLowerCase())
                              ? prev.class_name
                              : '';
                          return { ...prev, semester: v, class_name: keepClass };
                        })
                      }
                      semesters={semesters}
                      academicYear={classForm.year}
                      academicLevel={selectedClassBranch?.academic_level ?? hodScope?.academicLevel}
                      maxSemester={hodScope?.maxSemester ?? undefined}
                    />
                  </div>
                  <div>
                    <label htmlFor="hod-cls-div" className="form-label">Class *</label>
                    <select
                      id="hod-cls-div"
                      required
                      disabled={!classForm.year || !classForm.semester || classAllocationOptions.length === 0}
                      value={classForm.class_name}
                      onChange={(e) => setClassForm({ ...classForm, class_name: e.target.value })}
                      className="w-full disabled:opacity-65"
                    >
                      <option value="">
                        {!classForm.year || !classForm.semester
                          ? 'Select Year & Semester first'
                          : classAllocationOptions.length === 0
                            ? 'No classes found in students for this Year & Semester'
                            : 'Select Class'}
                      </option>
                      {classAllocationOptions.map((cls) => (
                        <option key={cls} value={cls}>
                          {cls}
                        </option>
                      ))}
                    </select>
                    {classForm.year && classForm.semester && classAllocationOptions.length === 0 && (
                      <p className="mt-1 text-xs text-[#D97706] dark:text-[#FBBF24]">
                        No uploaded students or valid class records found for this Year & Semester.
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex justify-end">
                  <button type="submit" disabled={saving} className="btn-fintech disabled:opacity-50">
                    {saving ? 'Saving...' : 'Allocate Class'}
                  </button>
                </div>
              </form>

              {hodScope?.isGroupHod && getHodAllowedBranches(hodScope).length > 0 && (
                <div className="no-print card-fintech max-w-sm">
                  <LockedHodBranchField
                    id="hod-cls-f-branch"
                    scope={hodScope}
                    label="Filter Class Allocations by Branch"
                    includeAllOption
                    selectedBranchId={filterClassBranchId}
                    onBranchChange={setFilterClassBranchId}
                  />
                </div>
              )}

              {filteredClassList.length === 0 ? (
                <EmptyState
                  icon={SlidersHorizontal}
                  title="No class allocations"
                  message="Allocate faculty and classrooms to classes above."
                  compact
                />
              ) : (
                <div tabIndex={0} role="region" aria-label="Class allocations" className="table-shell">
                  <table className="min-w-[680px]">
                    <caption className="sr-only">Class allocations</caption>
                    <thead>
                      <tr>
                        <th scope="col">Faculty</th>
                        <th scope="col">Classroom</th>
                        <th scope="col">Year</th>
                        <th scope="col">Level / Branch</th>
                        <th scope="col">Semester</th>
                        <th scope="col">Class</th>
                        <th scope="col" className="no-print text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredClassList.map((r) => (
                        <tr key={r.id}>
                          <td className="font-semibold">{r.faculty?.name ?? '-'}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{r.classroom?.name ?? '-'}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{r.year}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">
                            {r.academic_level ? `${r.academic_level} · ` : ''}
                            {r.branch}
                          </td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{formatSemesterLabel(r.semester, semesters, 'full')}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{r.class_name}</td>
                          <td className="no-print whitespace-nowrap text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget({
                                  table: 'class_allocations',
                                  id: r.id,
                                  label: `class allocation for ${r.branch} ${r.class_name}`,
                                });
                              }}
                              className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                            >
                              Delete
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

          {tab === 'subject' && (
            <div className="space-y-4">
              <form
                onSubmit={handleSaveSubjectAllocation}
                className="no-print card-fintech space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="section-title">
                    {editingSubjectAlloc
                      ? `Reassign Subject: ${formatSubjectOptionLabel(editingSubjectAlloc.subject_name, editingSubjectAlloc.subject_code, getAllocSubjectType(editingSubjectAlloc))}`
                      : 'Allocate Subject to Faculty'}
                  </h2>
                  <Link
                    to="/hod/subjects"
                    className="btn-inline-action text-xs text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                  >
                    Manage Subjects Master &rarr;
                  </Link>
                </div>

                {editingSubjectAlloc && (
                  <p role="status" className="rounded-xl border border-[#93C5FD] bg-[#EFF6FF]/60 px-3.5 py-2.5 text-xs text-[#1D4ED8] dark:border-[#00E5FF]/35 dark:bg-[#172554] dark:text-[#EAD8FC]">
                    Reassigning active allocation in <strong>{editingSubjectAlloc.year} · {editingSubjectAlloc.academic_level ? `${editingSubjectAlloc.academic_level} · ` : ''}{editingSubjectAlloc.branch} · {formatSemesterLabel(editingSubjectAlloc.semester, semesters, 'short')} · Class {editingSubjectAlloc.class_name}</strong>. Select the replacement faculty member below — the existing allocation record will be preserved as historical.
                  </p>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {/* Step 1: Academic Year */}
                  <div>
                    <label htmlFor="hod-alloc-sub-year" className="form-label">Academic Year *</label>
                    <AcademicYearSelect
                      id="hod-alloc-sub-year"
                      required
                      disabled={Boolean(editingSubjectAlloc)}
                      value={subjectForm.year}
                      onChange={(nextYear) =>
                        setSubjectForm((prev) => {
                          const nextSem = resolveSemesterAfterYearChange(
                            prev.semester,
                            nextYear,
                            semesters,
                            'form',
                            selectedSubjectBranch?.academic_level ?? hodScope?.academicLevel
                          );
                          const nextClasses =
                            nextYear && nextSem && (!hodScope?.isGroupHod || Boolean(selectedSubjectBranchId))
                              ? getAvailableClassesForScope(nextYear, nextSem, true, selectedSubjectBranchId || null)
                              : [];
                          const keepClass =
                            prev.class_name && nextClasses.some((c) => c.toLowerCase() === prev.class_name.toLowerCase())
                              ? prev.class_name
                              : '';
                          return {
                            ...prev,
                            year: nextYear,
                            semester: nextSem,
                            class_name: keepClass,
                            subject_id: '',
                            subject_name: '',
                            subject_code: '',
                          };
                        })
                      }
                      semesters={semesters}
                      academicLevel={selectedSubjectBranch?.academic_level ?? hodScope?.academicLevel}
                      firstYearOnly={Boolean(hodScope?.firstYearOnly)}
                    />
                  </div>

                  {/* Step 2: Semester (dependent on Academic Year) */}
                  <div>
                    <label htmlFor="hod-alloc-sub-sem" className="form-label">Semester *</label>
                    <SemesterSelect
                      id="hod-alloc-sub-sem"
                      required
                      disabled={Boolean(editingSubjectAlloc) || !subjectForm.year}
                      value={subjectForm.semester}
                      onChange={(v) =>
                        setSubjectForm((prev) => {
                          const nextClasses =
                            prev.year && v && (!hodScope?.isGroupHod || Boolean(selectedSubjectBranchId))
                              ? getAvailableClassesForScope(prev.year, v, true, selectedSubjectBranchId || null)
                              : [];
                          const keepClass =
                            prev.class_name && nextClasses.some((c) => c.toLowerCase() === prev.class_name.toLowerCase())
                              ? prev.class_name
                              : '';
                          return {
                            ...prev,
                            semester: v,
                            class_name: keepClass,
                            subject_id: '',
                            subject_name: '',
                            subject_code: '',
                          };
                        })
                      }
                      semesters={semesters}
                      academicYear={subjectForm.year}
                      academicLevel={selectedSubjectBranch?.academic_level ?? hodScope?.academicLevel}
                      maxSemester={hodScope?.maxSemester ?? undefined}
                    />
                  </div>

                  {/* Step 3: Class (strictly from branch student records & valid allocations) */}
                  <div>
                    <label htmlFor="hod-alloc-sub-cls" className="form-label">Class *</label>
                    <select
                      id="hod-alloc-sub-cls"
                      required
                      disabled={Boolean(editingSubjectAlloc) || !subjectForm.year || !subjectForm.semester || subjectAllocationClassOptions.length === 0}
                      value={subjectForm.class_name}
                      onChange={(e) =>
                        setSubjectForm((prev) => ({
                          ...prev,
                          class_name: e.target.value,
                          subject_id: '',
                          subject_name: '',
                          subject_code: '',
                        }))
                      }
                      className="w-full disabled:opacity-65"
                    >
                      <option value="">
                        {!subjectForm.year || !subjectForm.semester
                          ? 'Select Year & Semester first'
                          : subjectAllocationClassOptions.length === 0
                            ? 'No classes found for this Year & Semester'
                            : 'Select Class'}
                      </option>
                      {subjectAllocationClassOptions.map((cls) => (
                        <option key={cls} value={cls}>
                          {cls}
                        </option>
                      ))}
                    </select>
                    {!editingSubjectAlloc && subjectForm.year && subjectForm.semester && subjectAllocationClassOptions.length === 0 && (
                      <p className="mt-1 text-xs text-[#D97706] dark:text-[#FBBF24]">
                        No classes exist in uploaded students or allocations for this Year & Semester.
                      </p>
                    )}
                  </div>

                  {/* Locked Branch Scope */}
                  <div>
                    {hodScope ? (
                      <LockedHodBranchField
                        id="hod-alloc-sub-branch"
                        scope={hodScope}
                        label={hodScope.isGroupHod ? 'Branch *' : 'Branch (Locked) *'}
                        required={Boolean(hodScope.isGroupHod)}
                        selectedBranchId={selectedSubjectBranchId}
                        onBranchChange={(nextId) => {
                          setSelectedSubjectBranchId(nextId);
                          const br = resolveHodTargetBranch(hodScope, nextId);
                          setSubjectForm((prev) => ({
                            ...prev,
                            branch: br?.branch_name ?? '',
                            class_name: '',
                            subject_id: '',
                            subject_name: '',
                            subject_code: '',
                          }));
                        }}
                      />
                    ) : null}
                  </div>

                  {/* Step 4: Database-Driven Unallocated Subject Selection */}
                  <div className="sm:col-span-2">
                    <label htmlFor="hod-alloc-sub-name" className="form-label">Subject (Available in Branch) *</label>
                    {editingSubjectAlloc ? (
                      <select
                        id="hod-alloc-sub-name"
                        disabled
                        aria-readonly="true"
                        value={editingSubjectAlloc.subject_id || editingSubjectAlloc.subject_name}
                        className="w-full opacity-75 font-semibold"
                      >
                        <option value={editingSubjectAlloc.subject_id || editingSubjectAlloc.subject_name}>
                          {formatSubjectOptionLabel(
                            editingSubjectAlloc.subject_name,
                            editingSubjectAlloc.subject_code,
                            getAllocSubjectType(editingSubjectAlloc)
                          )}
                        </option>
                      </select>
                    ) : (
                      <>
                        <SubjectSelect
                          id="hod-alloc-sub-name"
                          valueKey="id"
                          required
                          disabled={!subjectForm.year || !subjectForm.semester || !subjectForm.class_name.trim() || masterMigrationPending}
                          value={subjectForm.subject_id}
                          onChange={(subId, opt) =>
                            setSubjectForm((prev) => ({
                              ...prev,
                              subject_id: subId,
                              subject_name: opt?.subject_name ?? '',
                              subject_code: opt?.subject_code ?? '',
                            }))
                          }
                          options={availableSubjectsInfo.availableOptions}
                          emptyMessage={
                            !subjectForm.year || !subjectForm.semester || !subjectForm.class_name.trim()
                              ? 'Select Year, Semester, and Class first'
                              : availableSubjectsInfo.totalMatchingMasterCount === 0
                                ? 'No subjects added for this Branch & Semester yet'
                                : 'All subjects for this Branch, Semester & Class are already allocated'
                          }
                          placeholder="Select Available Subject (Name & Code)"
                        />
                        {subjectForm.year &&
                          subjectForm.semester &&
                          subjectForm.class_name.trim() &&
                          !masterMigrationPending &&
                          availableSubjectsInfo.availableOptions.length === 0 && (
                            <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                              {availableSubjectsInfo.totalMatchingMasterCount === 0 ? (
                                <>
                                  No active subjects exist for this Branch &amp; Semester.{' '}
                                  <Link to="/hod/subjects" className="font-semibold underline">
                                    Add subjects in Subject Management
                                  </Link>
                                  .
                                </>
                              ) : (
                                'All eligible subjects are already allocated for this class.'
                              )}
                            </p>
                          )}
                      </>
                    )}
                  </div>

                  {/* Read-only Code & Subject Type Display + Step 5: Eligible Faculty */}
                  <div>
                    <label htmlFor="hod-alloc-sub-code" className="form-label">Subject Code</label>
                    <input
                      id="hod-alloc-sub-code"
                      readOnly
                      aria-readonly="true"
                      value={subjectForm.subject_code || 'Auto-filled from Subject'}
                      className="w-full font-mono bg-[#EFF6FF]/60 text-[#1D4ED8] dark:bg-[#172554] dark:text-[#00E5FF] opacity-85 cursor-not-allowed"
                    />
                  </div>

                  <div>
                    <label htmlFor="hod-alloc-sub-type" className="form-label">Subject Type</label>
                    <input
                      id="hod-alloc-sub-type"
                      readOnly
                      aria-readonly="true"
                      value={
                        selectedMasterSubjectType
                          ? formatSubjectTypeLabel(selectedMasterSubjectType)
                          : 'Auto-filled from Subject'
                      }
                      className="w-full bg-[#EFF6FF]/60 font-semibold text-[#1D4ED8] dark:bg-[#172554] dark:text-[#00E5FF] opacity-85 cursor-not-allowed"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label htmlFor="hod-alloc-sub-fac" className="form-label">Faculty *</label>
                    <select
                      id="hod-alloc-sub-fac"
                      required
                      value={subjectForm.faculty_id}
                      onChange={(e) => setSubjectForm({ ...subjectForm, faculty_id: e.target.value })}
                      className="w-full"
                    >
                      <option value="">Select Branch Faculty</option>
                      {facultyOpts.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
                    </select>
                  </div>
                </div>

                {/* Step 6: Save Allocation / Reassignment */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={saving || !hodDept || masterMigrationPending}
                    className="btn-fintech disabled:opacity-50"
                  >
                    {saving
                      ? 'Saving...'
                      : editingSubjectAlloc
                        ? 'Save Reassignment'
                        : 'Save Allocation'}
                  </button>
                  {editingSubjectAlloc && (
                    <button
                      type="button"
                      onClick={resetSubjectAllocationForm}
                      className="btn-fintech-secondary"
                    >
                      Cancel
                    </button>
                  )}
                </div>
              </form>

              {subjectList.length === 0 ? (
                <EmptyState
                  icon={SlidersHorizontal}
                  title="No active subject allocations"
                  message="Select Year, Semester, Class, an available Subject from Subject Master, and a Faculty member above."
                  compact
                />
              ) : (
                <div tabIndex={0} role="region" aria-label="Active subject allocations" className="table-shell">
                  <table className="min-w-[860px]">
                    <caption className="sr-only">Active faculty subject allocations</caption>
                    <thead>
                      <tr>
                        <th scope="col">Faculty</th>
                        <th scope="col">Subject</th>
                        <th scope="col">Code</th>
                        <th scope="col">Type</th>
                        <th scope="col">Year / Branch / Sem / Class</th>
                        <th scope="col">Status</th>
                        <th scope="col" className="no-print text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {subjectList.map((r) => {
                        const facName = Array.isArray(r.faculty) ? r.faculty[0]?.name : r.faculty?.name;
                        const subType = getAllocSubjectType(r);
                        return (
                          <tr key={r.id}>
                            <td className="font-semibold">{facName ?? '-'}</td>
                            <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{r.subject_name}</td>
                            <td className="font-mono text-xs text-[#475569] dark:text-[#B8C7E8]">{r.subject_code ?? '-'}</td>
                            <td>
                              <span className={getSubjectTypeBadgeClass(subType)}>
                                {formatSubjectTypeLabel(subType)}
                              </span>
                            </td>
                            <td className="text-[#475569] dark:text-[#B8C7E8]">{`${r.year} / ${r.branch} / ${formatSemesterLabel(r.semester, semesters, 'short')} / ${r.class_name}`}</td>
                            <td>
                              <span className="badge-green">ACTIVE</span>
                            </td>
                            <td className="no-print space-x-3 whitespace-nowrap text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  setError(null);
                                  setSuccess(null);
                                  setEditingSubjectAlloc(r);
                                  if (r.branch_id) setSelectedSubjectBranchId(r.branch_id);
                                  setSubjectForm({
                                    faculty_id: r.faculty_id,
                                    subject_id: r.subject_id ?? '',
                                    subject_name: r.subject_name,
                                    subject_code: r.subject_code ?? '',
                                    year: r.year,
                                    branch: r.branch,
                                    semester: r.semester,
                                    class_name: r.class_name,
                                  });
                                }}
                                className="btn-inline-action text-[#2563EB] hover:bg-[#EFF6FF] dark:text-[#00E5FF] dark:hover:bg-[#172554]"
                              >
                                <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Reassign</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteError(null);
                                  setDeleteTarget({
                                    table: 'subject_allocations',
                                    id: r.id,
                                    label: `subject allocation "${r.subject_name}"`,
                                  });
                                }}
                                className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                              >
                                Delete
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {historicalSubjectList.length > 0 && (
                <details className="card-fintech space-y-3">
                  <summary className="cursor-pointer select-none text-sm font-semibold text-[#475569] dark:text-[#B8C7E8]">
                    Allocation History ({historicalSubjectList.length} previously reassigned / inactive record{historicalSubjectList.length === 1 ? '' : 's'})
                  </summary>
                  <div tabIndex={0} role="region" aria-label="Historical subject allocations" className="table-shell mt-3">
                    <table className="min-w-[760px]">
                      <caption className="sr-only">Historical faculty subject allocations</caption>
                      <thead>
                        <tr>
                          <th scope="col">Previous Faculty</th>
                          <th scope="col">Subject</th>
                          <th scope="col">Code</th>
                          <th scope="col">Type</th>
                          <th scope="col">Year / Branch / Sem / Class</th>
                          <th scope="col">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {historicalSubjectList.map((r) => {
                          const facName = Array.isArray(r.faculty) ? r.faculty[0]?.name : r.faculty?.name;
                          const subType = getAllocSubjectType(r);
                          return (
                            <tr key={r.id}>
                              <td className="font-medium">{facName ?? '-'}</td>
                              <td className="text-[#475569] dark:text-[#B8C7E8]">{r.subject_name}</td>
                              <td className="font-mono text-xs text-[#64748B] dark:text-[#8294BC]">{r.subject_code ?? '-'}</td>
                              <td>
                                <span className={getSubjectTypeBadgeClass(subType)}>
                                  {formatSubjectTypeLabel(subType)}
                                </span>
                              </td>
                              <td className="text-[#475569] dark:text-[#B8C7E8]">{`${r.year} / ${r.branch} / ${formatSemesterLabel(r.semester, semesters, 'short')} / ${r.class_name}`}</td>
                              <td>
                                <span className="badge-neutral">HISTORICAL</span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </details>
              )}
            </div>
          )}

          {tab === 'lab_assistant' && (
            <div className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  insertRecord(
                    'lab_assistant_allocations',
                    labAssistForm,
                    () => setLabAssistForm({ lab_assistant_id: '', lab_id: '', notes: '' }),
                    'Lab assistant allocated.'
                  );
                }}
                className="no-print card-fintech space-y-4"
              >
                <h2 className="section-title">Allocate Lab Assistant to Laboratory</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 sm:items-end">
                  <div>
                    <label htmlFor="hod-la-user" className="form-label">Lab Assistant *</label>
                    <select
                      id="hod-la-user"
                      required
                      value={labAssistForm.lab_assistant_id}
                      onChange={(e) => setLabAssistForm({ ...labAssistForm, lab_assistant_id: e.target.value })}
                      className="w-full"
                    >
                      <option value="">Select Lab Assistant</option>
                      {labAssistantOpts.map((la) => <option key={la.id} value={la.id}>{la.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="hod-la-lab" className="form-label">Laboratory *</label>
                    <select
                      id="hod-la-lab"
                      required
                      value={labAssistForm.lab_id}
                      onChange={(e) => setLabAssistForm({ ...labAssistForm, lab_id: e.target.value })}
                      className="w-full"
                    >
                      <option value="">Select Lab</option>
                      {labOpts.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="hod-la-notes" className="form-label">Notes</label>
                    <input
                      id="hod-la-notes"
                      placeholder="Shift or responsibilities"
                      value={labAssistForm.notes}
                      onChange={(e) => setLabAssistForm({ ...labAssistForm, notes: e.target.value })}
                      className="w-full"
                    />
                  </div>
                  <div>
                    <button type="submit" disabled={saving} className="btn-fintech w-full disabled:opacity-50">
                      {saving ? 'Saving...' : 'Allocate Lab Assistant'}
                    </button>
                  </div>
                </div>
              </form>

              {labAssistList.length === 0 ? (
                <EmptyState
                  icon={SlidersHorizontal}
                  title="No lab assistant allocations"
                  message="Assign lab assistants to department laboratories above."
                  compact
                />
              ) : (
                <div tabIndex={0} role="region" aria-label="Lab assistant allocations" className="table-shell">
                  <table className="min-w-[580px]">
                    <caption className="sr-only">Lab assistant allocations</caption>
                    <thead>
                      <tr>
                        <th scope="col">Lab Assistant</th>
                        <th scope="col">Lab</th>
                        <th scope="col">Notes</th>
                        <th scope="col" className="no-print text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {labAssistList.map((r) => (
                        <tr key={r.id}>
                          <td className="font-semibold">{r.lab_assistant?.email ?? '-'}</td>
                          <td className="font-semibold text-[#2563EB] dark:text-[#00E5FF]">{r.lab?.name ?? '-'}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{r.notes ?? '-'}</td>
                          <td className="no-print whitespace-nowrap text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget({
                                  table: 'lab_assistant_allocations',
                                  id: r.id,
                                  label: `allocation for ${r.lab_assistant?.email ?? 'lab assistant'} (${r.lab?.name ?? 'Lab'})`,
                                });
                              }}
                              className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                            >
                              Delete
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

          {tab === 'activities' && (
            <div className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  insertRecord(
                    'activities',
                    { ...activityForm, created_by: user?.id ?? null },
                    () => {
                      setSelectedActivityBranchId('');
                      setActivityForm({
                        title: '',
                        description: '',
                        activity_date: '',
                        target_branch: hodScope?.isGroupHod ? '' : hodDept || '',
                        target_class: '',
                      });
                    },
                    'Activity created.'
                  );
                }}
                className="no-print card-fintech space-y-4"
              >
                <h2 className="section-title">Create Department Activity</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <div>
                    <label htmlFor="hod-act-title" className="form-label">Activity Title *</label>
                    <input id="hod-act-title" required placeholder="e.g. Guest Lecture on Cloud" value={activityForm.title} onChange={(e) => setActivityForm({ ...activityForm, title: e.target.value })} className="w-full" />
                  </div>
                  <div>
                    <label htmlFor="hod-act-date" className="form-label">Activity Date *</label>
                    <input id="hod-act-date" type="date" required value={activityForm.activity_date} onChange={(e) => setActivityForm({ ...activityForm, activity_date: e.target.value })} className="w-full" />
                  </div>
                  <div>
                    {hodScope ? (
                      <LockedHodBranchField
                        id="hod-act-branch"
                        scope={hodScope}
                        label="Target Branch"
                        required={Boolean(hodScope.isGroupHod)}
                        selectedBranchId={selectedActivityBranchId}
                        onBranchChange={(nextId) => {
                          setSelectedActivityBranchId(nextId);
                          const br = resolveHodTargetBranch(hodScope, nextId);
                          setActivityForm((prev) => ({ ...prev, target_branch: br?.branch_name ?? '' }));
                        }}
                      />
                    ) : null}
                  </div>
                  <div>
                    <label htmlFor="hod-act-class" className="form-label">Target Class</label>
                    <select
                      id="hod-act-class"
                      value={activityForm.target_class}
                      onChange={(e) => setActivityForm({ ...activityForm, target_class: e.target.value })}
                      className="w-full"
                    >
                      <option value="">All Branch Classes (Optional)</option>
                      {getAvailableClassesForScope('', '', true, selectedActivityBranchId || null).map((cls) => (
                        <option key={cls} value={cls}>
                          {cls}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="lg:col-span-2">
                    <label htmlFor="hod-act-desc" className="form-label">Description</label>
                    <input id="hod-act-desc" placeholder="Brief summary or venue" value={activityForm.description} onChange={(e) => setActivityForm({ ...activityForm, description: e.target.value })} className="w-full" />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button type="submit" disabled={saving} className="btn-fintech disabled:opacity-50">
                    {saving ? 'Saving...' : 'Create Activity'}
                  </button>
                </div>
              </form>

              {activitiesList.length === 0 ? (
                <EmptyState
                  icon={SlidersHorizontal}
                  title="No activities scheduled"
                  message="Create a department event or activity above."
                  compact
                />
              ) : (
                <div tabIndex={0} role="region" aria-label="Activity allocations" className="table-shell">
                  <table className="min-w-[640px]">
                    <caption className="sr-only">Department activity schedule</caption>
                    <thead>
                      <tr>
                        <th scope="col">Title</th>
                        <th scope="col">Date</th>
                        <th scope="col">Branch / Class</th>
                        <th scope="col">Description</th>
                        <th scope="col" className="no-print text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activitiesList.map((r) => (
                        <tr key={r.id}>
                          <td className="font-semibold">{r.title}</td>
                          <td className="tabular-nums text-[#475569] dark:text-[#B8C7E8]">{r.activity_date}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{`${r.target_branch || '-'} / ${r.target_class || '-'}`}</td>
                          <td className="text-[#475569] dark:text-[#B8C7E8]">{r.description || '-'}</td>
                          <td className="no-print whitespace-nowrap text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget({
                                  table: 'activities',
                                  id: r.id,
                                  label: `activity "${r.title}"`,
                                });
                              }}
                              className="btn-inline-action text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                            >
                              Delete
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
        </>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => {
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={confirmDelete}
        title="Confirm Removal"
        message={`Are you sure you want to delete ${deleteTarget?.label ?? 'this record'}?`}
        confirmLabel="Delete Record"
        variant="danger"
        loading={deleting}
        error={deleteError}
      />
    </div>
  );
};

export default HodAllocationsPage;
