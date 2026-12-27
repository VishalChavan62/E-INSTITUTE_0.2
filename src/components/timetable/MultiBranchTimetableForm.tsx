// src/components/timetable/MultiBranchTimetableForm.tsx
import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Layers, Send, XCircle } from 'lucide-react';
import { supabase } from '../../lib/supabaseClient';
import { AcademicLevel, BranchRow, resolveRecordBranch } from '../../lib/adminHelpers';
import { sanitizeErrorMessage } from '../../lib/security';
import {
  formatAcademicYearLabel,
  formatSemesterLabel,
  matchesSemesterFilter,
  matchesYearFilter,
  SemesterRow,
} from '../../lib/semesterHelpers';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export interface BulkBranchRowDraft {
  branch_id: string;
  branch_name: string;
  academic_level: AcademicLevel;
  year: string;
  semester: string;
  class_name: string;
  subject_id: string | null;
  subject_name: string;
  faculty_id: string;
  classroom_id: string;
  day_of_week: string;
  start_time: string;
  end_time: string;
}

export interface BulkBranchResult {
  index: number;
  branch_id: string | null;
  branch: string;
  academic_level: string | null;
  class_name: string | null;
  status: 'CREATED' | 'ERROR';
  id: string | null;
  error: string | null;
}

interface MultiBranchTimetableFormProps {
  branches: BranchRow[];
  entries: any[];
  classroomOpts: { id: string; name: string; department?: string | null; branch_id?: string | null; academic_level?: string | null }[];
  subjectAllocs: any[];
  semesters: SemesterRow[];
  onSaved: () => Promise<void> | void;
}

function normKey(v?: string | null): string {
  return String(v ?? '').trim().toLowerCase();
}

function timesOverlap(s1: string, e1: string, s2: string, e2: string): boolean {
  return Boolean(s1 && e1 && s2 && e2 && s1 < e2 && s2 < e1);
}

/**
 * Matches subject across branches via normalized subject_name / subject_code + academic_level.
 * Never assumes subject UUIDs match across different branches.
 */
export function buildCrossBranchSubjectGroups(
  subjectAllocs: any[],
  branches: BranchRow[],
  academicLevelFilter: '' | AcademicLevel
): { key: string; label: string; academicLevel: AcademicLevel | 'MIXED'; branchIds: string[]; subjectName: string; subjectCode: string | null }[] {
  const map = new Map<
    string,
    {
      key: string;
      subjectName: string;
      subjectCode: string | null;
      levels: Set<AcademicLevel>;
      branchIds: Set<string>;
    }
  >();

  for (const a of subjectAllocs) {
    const resolved = resolveRecordBranch(
      { branch_id: a.branch_id, academic_level: a.academic_level, branchName: a.branch },
      branches
    );
    const lvl = (a.academic_level ?? resolved?.academic_level ?? null) as AcademicLevel | null;
    if (!lvl || (academicLevelFilter && lvl !== academicLevelFilter)) continue;
    const branchId = a.branch_id ?? resolved?.id ?? null;
    if (!branchId) continue;
    const name = String(a.subject_name ?? '').trim();
    if (!name) continue;
    const code = String(a.subject_code ?? '').trim() || null;
    const key = `${lvl}::${normKey(name)}${code ? `::${normKey(code)}` : ''}`;
    const existing = map.get(key) ?? {
      key,
      subjectName: name,
      subjectCode: code,
      levels: new Set<AcademicLevel>(),
      branchIds: new Set<string>(),
    };
    existing.levels.add(lvl);
    existing.branchIds.add(branchId);
    map.set(key, existing);
  }

  return Array.from(map.values())
    .map((g) => ({
      key: g.key,
      label: `${g.subjectName}${g.subjectCode ? ` (${g.subjectCode})` : ''} — ${g.branchIds.size} branch${g.branchIds.size === 1 ? '' : 'es'}`,
      academicLevel: (g.levels.size === 1 ? Array.from(g.levels)[0] : 'MIXED') as AcademicLevel | 'MIXED',
      branchIds: Array.from(g.branchIds),
      subjectName: g.subjectName,
      subjectCode: g.subjectCode,
    }))
    .sort((a, b) => a.subjectName.localeCompare(b.subjectName));
}

export function validateBulkDraftRows(
  rows: BulkBranchRowDraft[],
  existingEntries: any[],
  branches: BranchRow[]
): Map<number, string[]> {
  const issues = new Map<number, string[]>();
  const addIssue = (idx: number, msg: string) => {
    const arr = issues.get(idx) ?? [];
    arr.push(msg);
    issues.set(idx, arr);
  };

  rows.forEach((row, i) => {
    if (!row.year || !row.semester || !row.class_name) addIssue(i, 'Year, semester, and class required.');
    if (!row.faculty_id) addIssue(i, 'Faculty required.');
    if (!row.classroom_id) addIssue(i, 'Room/Lab required.');
    if (!row.start_time || !row.end_time || row.end_time <= row.start_time) {
      addIssue(i, 'End time must be after start time.');
      return;
    }

    // DB conflicts
    const sameDayDb = existingEntries.filter((e) => e.day_of_week === row.day_of_week);
    const dbOverlap = sameDayDb.filter((e) =>
      timesOverlap(row.start_time, row.end_time, String(e.start_time ?? '').slice(0, 5), String(e.end_time ?? '').slice(0, 5))
    );
    if (row.classroom_id && dbOverlap.some((e) => e.classroom_id === row.classroom_id)) {
      addIssue(i, `Room already booked on ${row.day_of_week} (${row.start_time}–${row.end_time}).`);
    }
    if (row.faculty_id && dbOverlap.some((e) => e.faculty_id === row.faculty_id)) {
      addIssue(i, `Faculty already teaching on ${row.day_of_week} (${row.start_time}–${row.end_time}).`);
    }
    if (
      row.class_name &&
      dbOverlap.some((e) => {
        const res = resolveRecordBranch(
          { branch_id: e.branch_id, academic_level: e.academic_level, branchName: e.branch },
          branches
        );
        return (
          res?.id === row.branch_id &&
          matchesSemesterFilter(e.semester, row.semester) &&
          normKey(e.class_name) === normKey(row.class_name)
        );
      })
    ) {
      addIssue(i, `Class ${row.class_name} already has a lecture in this slot.`);
    }

    // Intra-batch cross-branch clashes (never silently double-book across branches!)
    for (let j = 0; j < rows.length; j++) {
      if (j === i) continue;
      const other = rows[j];
      if (other.day_of_week !== row.day_of_week) continue;
      if (!timesOverlap(row.start_time, row.end_time, other.start_time, other.end_time)) continue;
      if (row.faculty_id && row.faculty_id === other.faculty_id) {
        addIssue(i, `Intra-batch faculty clash with ${other.branch_name} (${other.class_name || 'unselected class'}).`);
      }
      if (row.classroom_id && row.classroom_id === other.classroom_id) {
        addIssue(i, `Intra-batch room clash with ${other.branch_name} (${other.class_name || 'unselected class'}).`);
      }
      if (
        row.branch_id === other.branch_id &&
        row.class_name &&
        normKey(row.class_name) === normKey(other.class_name) &&
        matchesSemesterFilter(row.semester, other.semester)
      ) {
        addIssue(i, 'Duplicate branch/class entry inside this batch.');
      }
    }
  });

  return issues;
}

const MultiBranchTimetableForm: React.FC<MultiBranchTimetableFormProps> = ({
  branches,
  entries,
  classroomOpts,
  subjectAllocs,
  semesters,
  onSaved,
}) => {
  const [levelFilter, setLevelFilter] = useState<'DIPLOMA' | 'DEGREE' | ''>('DIPLOMA');
  const [selectedSubjectKey, setSelectedSubjectKey] = useState('');
  const [selectedBranchIds, setSelectedBranchIds] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<BulkBranchRowDraft[]>([]);
  const [reviewMode, setReviewMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<BulkBranchResult[] | null>(null);
  const lockRef = useRef(false);

  const subjectGroups = useMemo(
    () => buildCrossBranchSubjectGroups(subjectAllocs, branches, levelFilter),
    [subjectAllocs, branches, levelFilter]
  );

  const activeGroup = useMemo(
    () => subjectGroups.find((g) => g.key === selectedSubjectKey) ?? null,
    [subjectGroups, selectedSubjectKey]
  );

  const eligibleBranches = useMemo(() => {
    if (!activeGroup) return [];
    const idSet = new Set(activeGroup.branchIds);
    return branches.filter((b) => idSet.has(b.id));
  }, [activeGroup, branches]);

  const getBranchSubjectAllocs = (branchId: string) => {
    if (!activeGroup) return [];
    return subjectAllocs.filter((a) => {
      const resolved = resolveRecordBranch(
        { branch_id: a.branch_id, academic_level: a.academic_level, branchName: a.branch },
        branches
      );
      const bId = a.branch_id ?? resolved?.id;
      if (bId !== branchId) return false;
      const lvl = a.academic_level ?? resolved?.academic_level;
      if (activeGroup.academicLevel !== 'MIXED' && lvl !== activeGroup.academicLevel) return false;
      const nameMatch = normKey(a.subject_name) === normKey(activeGroup.subjectName);
      const codeMatch = !activeGroup.subjectCode || normKey(a.subject_code) === normKey(activeGroup.subjectCode);
      return nameMatch && codeMatch;
    });
  };

  const toggleBranch = (branch: BranchRow) => {
    setResults(null);
    setReviewMode(false);
    setSelectedBranchIds((prev) => {
      if (prev.includes(branch.id)) {
        setDrafts((d) => d.filter((row) => row.branch_id !== branch.id));
        return prev.filter((id) => id !== branch.id);
      }
      // Keep every field explicitly blank/independent (no auto-copied faculty or room!)
      const bAllocs = getBranchSubjectAllocs(branch.id);
      const firstYear = bAllocs[0]?.year ?? '';
      const firstSem = bAllocs[0]?.semester ?? '';
      setDrafts((d) => [
        ...d,
        {
          branch_id: branch.id,
          branch_name: branch.branch_name,
          academic_level: branch.academic_level,
          year: firstYear,
          semester: firstSem,
          class_name: '',
          subject_id: null,
          subject_name: activeGroup?.subjectName ?? '',
          faculty_id: '',
          classroom_id: '',
          day_of_week: 'Monday',
          start_time: '',
          end_time: '',
        },
      ]);
      return [...prev, branch.id];
    });
  };

  const updateDraft = (idx: number, patch: Partial<BulkBranchRowDraft>) => {
    setResults(null);
    setDrafts((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const validationIssues = useMemo(
    () => validateBulkDraftRows(drafts, entries, branches),
    [drafts, entries, branches]
  );

  const handleSubmit = async () => {
    if (lockRef.current || submitting || drafts.length === 0) return;
    lockRef.current = true;
    setSubmitting(true);
    setError(null);
    setResults(null);

    try {
      const payload = drafts.map((d) => ({
        branch_id: d.branch_id,
        branch: d.branch_name,
        academic_level: d.academic_level,
        year: d.year,
        semester: d.semester,
        class_name: d.class_name,
        subject_id: d.subject_id,
        subject_name: d.subject_name,
        faculty_id: d.faculty_id,
        classroom_id: d.classroom_id,
        day_of_week: d.day_of_week,
        start_time: d.start_time,
        end_time: d.end_time,
      }));

      const { data, error: rpcErr } = await supabase.rpc('create_multi_branch_timetables', {
        p_entries: payload,
      });

      if (rpcErr) {
        setError(sanitizeErrorMessage(rpcErr, 'Failed to generate multi-branch timetables. Ensure Migration 045 is applied.'));
        return;
      }

      const out = Array.isArray(data) ? (data as BulkBranchResult[]) : [];
      setResults(out);
      setReviewMode(false);
      await onSaved();
    } finally {
      lockRef.current = false;
      setSubmitting(false);
    }
  };

  const createdCount = results?.filter((r) => r.status === 'CREATED').length ?? 0;
  const failedCount = results?.filter((r) => r.status === 'ERROR').length ?? 0;

  return (
    <div className="no-print card-fintech space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3 dark:border-[#3B82F6]/20">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-[#2563EB] dark:text-[#00E5FF]" aria-hidden="true" />
          <h2 className="section-title">Multi-Branch Timetable Generation</h2>
        </div>
        <span className="badge-cyan">Per-branch savepoint</span>
      </div>

      {error && <p role="alert" className="alert-error text-xs">{error}</p>}

      {results && (
        <div className="space-y-2 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 dark:border-[#3B82F6]/25 dark:bg-[#111B40]/80">
          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
            <span className="badge-green tabular-nums">{createdCount} created</span>
            {failedCount > 0 && <span className="badge-rose tabular-nums">{failedCount} failed</span>}
          </div>
          <div className="space-y-1.5">
            {results.map((r) => (
              <div
                key={`${r.index}-${r.branch_id ?? 'x'}`}
                className={`flex flex-wrap items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs ${
                  r.status === 'CREATED'
                    ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/35 dark:text-emerald-300'
                    : 'bg-rose-50 text-rose-800 dark:bg-rose-950/35 dark:text-rose-300'
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  {r.status === 'CREATED' ? (
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {`${r.academic_level ? `${r.academic_level} · ` : ''}${r.branch}${r.class_name ? ` (${r.class_name})` : ''}`}
                </span>
                <span>{r.status === 'CREATED' ? 'Saved independently' : r.error || 'Validation failed'}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Step 1: Course Type & Common Subject Selection */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="mb-level" className="form-label">Course Type *</label>
          <select
            id="mb-level"
            value={levelFilter}
            onChange={(e) => {
              setLevelFilter(e.target.value as '' | 'DIPLOMA' | 'DEGREE');
              setSelectedSubjectKey('');
              setSelectedBranchIds([]);
              setDrafts([]);
              setReviewMode(false);
              setResults(null);
            }}
            className="w-full text-xs"
          >
            <option value="DIPLOMA">Diploma</option>
            <option value="DEGREE">Degree</option>
          </select>
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="mb-subject" className="form-label">Subject (Matched Across Branches by Name / Code &amp; Level) *</label>
          <select
            id="mb-subject"
            value={selectedSubjectKey}
            onChange={(e) => {
              setSelectedSubjectKey(e.target.value);
              setSelectedBranchIds([]);
              setDrafts([]);
              setReviewMode(false);
              setResults(null);
            }}
            className="w-full text-xs"
          >
            <option value="">Select Subject</option>
            {subjectGroups.map((g) => (
              <option key={g.key} value={g.key}>{g.label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Step 2: Multi-Branch Checkboxes */}
      {activeGroup && (
        <div className="space-y-2">
          <div className="form-label">Select Branches ({selectedBranchIds.length} selected) *</div>
          <div className="flex flex-wrap gap-2">
            {eligibleBranches.map((b) => {
              const checked = selectedBranchIds.includes(b.id);
              return (
                <label
                  key={b.id}
                  className={`inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                    checked
                      ? 'border-[#2563EB] bg-[#EFF6FF] text-[#1D4ED8] dark:border-[#00E5FF] dark:bg-[#172554] dark:text-[#00E5FF]'
                      : 'border-[#CBD5E1] bg-white text-[#475569] dark:border-[#3B82F6]/25 dark:bg-[#111B40] dark:text-[#B8C7E8]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleBranch(b)}
                    className="h-4 w-4 accent-[#2563EB]"
                  />
                  {`${b.academic_level} · ${b.branch_name}`}
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Step 3: Independent Branch Entries */}
      {drafts.length > 0 && !reviewMode && (
        <div className="space-y-3">
          {drafts.map((row, idx) => {
            const bAllocs = getBranchSubjectAllocs(row.branch_id);
            const years = Array.from(new Set(bAllocs.map((a) => String(a.year ?? '').trim()).filter(Boolean)));
            const sems = Array.from(
              new Set(
                bAllocs
                  .filter((a) => !row.year || matchesYearFilter(a.year, row.year))
                  .map((a) => String(a.semester ?? '').trim())
                  .filter(Boolean)
              )
            );
            const classes = Array.from(
              new Set(
                bAllocs
                  .filter(
                    (a) =>
                      (!row.year || matchesYearFilter(a.year, row.year)) &&
                      (!row.semester || matchesSemesterFilter(a.semester, row.semester))
                  )
                  .map((a) => String(a.class_name ?? '').trim())
                  .filter(Boolean)
              )
            );
            const facultyOpts = Array.from(
              new Map(
                bAllocs
                  .filter(
                    (a) =>
                      (!row.year || matchesYearFilter(a.year, row.year)) &&
                      (!row.semester || matchesSemesterFilter(a.semester, row.semester)) &&
                      (!row.class_name || a.class_name === row.class_name)
                  )
                  .map((a) => [a.faculty_id, { id: a.faculty_id, name: a.faculty?.name ?? 'Assigned Faculty', subject_id: a.subject_id ?? null }])
              ).values()
            );
            const rowIssues = validationIssues.get(idx) ?? [];

            return (
              <div
                key={row.branch_id}
                className={`rounded-xl border p-3.5 space-y-3 ${
                  rowIssues.length > 0
                    ? 'border-amber-300 bg-amber-50/40 dark:border-amber-500/40 dark:bg-amber-950/15'
                    : 'border-[#CBD5E1] bg-[#F8FAFC] dark:border-[#3B82F6]/25 dark:bg-[#111B40]/70'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#0B122C] dark:text-[#F4F7FF]">
                    {`${row.academic_level} · ${row.branch_name} — ${row.subject_name}`}
                  </span>
                  {rowIssues.length > 0 && (
                    <span className="badge-amber inline-flex items-center gap-1">
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                      {rowIssues.length} issue{rowIssues.length === 1 ? '' : 's'}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  <select
                    aria-label={`${row.branch_name} academic year`}
                    value={row.year}
                    onChange={(e) => updateDraft(idx, { year: e.target.value, semester: '', class_name: '', faculty_id: '', subject_id: null })}
                    className="w-full min-w-0 text-xs"
                  >
                    <option value="">Academic Year *</option>
                    {years.map((y) => <option key={y} value={y}>{formatAcademicYearLabel(y, 'short')}</option>)}
                  </select>

                  <select
                    aria-label={`${row.branch_name} semester`}
                    value={row.semester}
                    onChange={(e) => updateDraft(idx, { semester: e.target.value, class_name: '', faculty_id: '', subject_id: null })}
                    className="w-full min-w-0 text-xs"
                  >
                    <option value="">Semester *</option>
                    {sems.map((s) => <option key={s} value={s}>{formatSemesterLabel(s, semesters, 'short')}</option>)}
                  </select>

                  <select
                    aria-label={`${row.branch_name} class`}
                    value={row.class_name}
                    onChange={(e) => {
                      const cls = e.target.value;
                      const matched = bAllocs.find(
                        (a) =>
                          (!row.year || matchesYearFilter(a.year, row.year)) &&
                          (!row.semester || matchesSemesterFilter(a.semester, row.semester)) &&
                          a.class_name === cls
                      );
                      updateDraft(idx, {
                        class_name: cls,
                        faculty_id: '',
                        subject_id: matched?.subject_id ?? null,
                      });
                    }}
                    className="w-full min-w-0 text-xs"
                  >
                    <option value="">Class / Division *</option>
                    {classes.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>

                  <select
                    aria-label={`${row.branch_name} faculty`}
                    value={row.faculty_id}
                    onChange={(e) => {
                      const fId = e.target.value;
                      const picked = facultyOpts.find((f) => f.id === fId);
                      updateDraft(idx, { faculty_id: fId, subject_id: picked?.subject_id ?? row.subject_id });
                    }}
                    className="w-full min-w-0 text-xs"
                  >
                    <option value="">Select Faculty *</option>
                    {facultyOpts.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                  </select>

                  <select
                    aria-label={`${row.branch_name} room`}
                    value={row.classroom_id}
                    onChange={(e) => updateDraft(idx, { classroom_id: e.target.value })}
                    className="w-full min-w-0 text-xs"
                  >
                    <option value="">Select Room / Lab *</option>
                    {classroomOpts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}{c.department ? ` (${c.department})` : ''}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label={`${row.branch_name} day`}
                    value={row.day_of_week}
                    onChange={(e) => updateDraft(idx, { day_of_week: e.target.value })}
                    className="w-full min-w-0 text-xs"
                  >
                    {DAYS.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>

                  <input
                    aria-label={`${row.branch_name} start time`}
                    type="time"
                    value={row.start_time}
                    onChange={(e) => updateDraft(idx, { start_time: e.target.value })}
                    className="w-full min-w-0 text-xs"
                  />

                  <input
                    aria-label={`${row.branch_name} end time`}
                    type="time"
                    value={row.end_time}
                    onChange={(e) => updateDraft(idx, { end_time: e.target.value })}
                    className="w-full min-w-0 text-xs"
                  />
                </div>

                {rowIssues.length > 0 && (
                  <ul className="list-disc pl-5 text-[11px] text-amber-800 dark:text-amber-300 space-y-0.5">
                    {rowIssues.map((msg, mIdx) => <li key={mIdx}>{msg}</li>)}
                  </ul>
                )}
              </div>
            );
          })}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-[#64748B] dark:text-[#8294BC]">
              Each branch saves independently inside its own database savepoint.
            </span>
            <button
              type="button"
              onClick={() => setReviewMode(true)}
              className="btn-fintech text-xs"
            >
              Review {drafts.length} Branch {drafts.length === 1 ? 'Entry' : 'Entries'}
            </button>
          </div>
        </div>
      )}

      {/* Step 4: Review Before Final Submit */}
      {reviewMode && (
        <div className="space-y-3">
          <div className="table-shell" role="region" aria-label="Review multi-branch timetable entries" tabIndex={0}>
            <table className="min-w-[820px]">
              <caption className="sr-only">Review selected branch timetable entries</caption>
              <thead>
                <tr>
                  <th scope="col">Branch</th>
                  <th scope="col">Year / Sem / Class</th>
                  <th scope="col">Faculty</th>
                  <th scope="col">Room / Lab</th>
                  <th scope="col">Day &amp; Time</th>
                  <th scope="col">Pre-Check</th>
                </tr>
              </thead>
              <tbody>
                {drafts.map((d, idx) => {
                  const rowIssues = validationIssues.get(idx) ?? [];
                  const facName =
                    getBranchSubjectAllocs(d.branch_id).find((a) => a.faculty_id === d.faculty_id)?.faculty?.name ?? '—';
                  const roomName = classroomOpts.find((c) => c.id === d.classroom_id)?.name ?? '—';
                  return (
                    <tr key={d.branch_id}>
                      <td className="font-semibold">{`${d.academic_level} · ${d.branch_name}`}</td>
                      <td className="text-xs">{`${d.year || '—'} / ${d.semester || '—'} / ${d.class_name || '—'}`}</td>
                      <td className="text-xs">{facName}</td>
                      <td className="text-xs">{roomName}</td>
                      <td className="tabular-nums text-xs">{`${d.day_of_week} ${d.start_time || '—'}–${d.end_time || '—'}`}</td>
                      <td className="text-xs">
                        {rowIssues.length === 0 ? (
                          <span className="badge-green">Ready</span>
                        ) : (
                          <span className="text-amber-700 dark:text-amber-300">{rowIssues[0]}</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setReviewMode(false)}
              className="btn-fintech-secondary text-xs"
            >
              Back to Edit
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className="btn-fintech text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              {submitting ? 'Generating...' : `Generate ${drafts.length} Entries`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default MultiBranchTimetableForm;
