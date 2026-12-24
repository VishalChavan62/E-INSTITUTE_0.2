// src/lib/practicalHelpers.ts
import { AcademicLevel, normKey } from './adminHelpers';
import { FacultyAllocation } from './facultyHelpers';
import { normalizeAcademicYear, normalizeSemesterValue } from './semesterHelpers';

export interface PracticalRecord {
  id: string;
  faculty_id?: string | null;
  title: string;
  description?: string | null;
  subject_id?: string | null;
  subject_name: string;
  year: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: AcademicLevel | null;
  semester: string;
  class_name: string;
  practical_date: string;
  practical_time?: string | null;
  max_marks: number;
}

export interface PracticalFilterState {
  date?: string;
  branchKey?: string;
  className?: string;
  subjectKey?: string;
  year?: string;
  semester?: string;
}

export function getLocalIsoDate(offsetDays = 0): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (offsetDays !== 0) d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatPracticalDateBadge(isoDate: string, todayIso = getLocalIsoDate(0)): string {
  if (!isoDate) return 'Unspecified Date';
  if (isoDate === todayIso) return `${isoDate} · Today`;
  const [y, m, d] = todayIso.split('-').map(Number);
  if (y && m && d) {
    const tom = new Date(y, m - 1, d + 1);
    const tomIso = `${tom.getFullYear()}-${String(tom.getMonth() + 1).padStart(2, '0')}-${String(tom.getDate()).padStart(2, '0')}`;
    if (isoDate === tomIso) return `${isoDate} · Tomorrow`;
    const yest = new Date(y, m - 1, d - 1);
    const yestIso = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, '0')}-${String(yest.getDate()).padStart(2, '0')}`;
    if (isoDate === yestIso) return `${isoDate} · Yesterday`;
  }
  return isoDate;
}

export function getPracticalBranchKey(item: {
  branch_id?: string | null;
  academic_level?: string | null;
  branch?: string | null;
}): string {
  if (item.branch_id) return item.branch_id;
  return `${String(item.academic_level ?? '').trim().toUpperCase()}::${normKey(item.branch)}`;
}

export function getPracticalSubjectKey(item: {
  subject_id?: string | null;
  subject_name?: string | null;
}): string {
  return item.subject_id || normKey(item.subject_name);
}

export function formatAllocationTargetLabel(alloc: FacultyAllocation): string {
  const levelTag = alloc.academic_level
    ? `${alloc.academic_level === 'DIPLOMA' ? 'Diploma' : 'Degree'} · `
    : '';
  return `${levelTag}${alloc.branch} · ${alloc.year} Sem-${normalizeSemesterValue(alloc.semester) ?? alloc.semester} ${alloc.class_name} · ${alloc.subject_name}`;
}

export function isDuplicatePractical(
  existing: Pick<
    PracticalRecord,
    | 'title'
    | 'practical_date'
    | 'branch'
    | 'branch_id'
    | 'academic_level'
    | 'year'
    | 'semester'
    | 'class_name'
    | 'subject_id'
    | 'subject_name'
  >,
  candidate: {
    title: string;
    practical_date: string;
    branch: string;
    branch_id?: string | null;
    academic_level?: AcademicLevel | null;
    year: string;
    semester: string;
    class_name: string;
    subject_id?: string | null;
    subject_name: string;
  }
): boolean {
  if (String(existing.practical_date ?? '').trim() !== String(candidate.practical_date ?? '').trim()) {
    return false;
  }
  if (normKey(existing.title) !== normKey(candidate.title)) {
    return false;
  }
  if (normKey(existing.class_name) !== normKey(candidate.class_name)) {
    return false;
  }

  // Year & Semester normalized comparison
  const exYear = normalizeAcademicYear(existing.year) ?? normKey(existing.year);
  const caYear = normalizeAcademicYear(candidate.year) ?? normKey(candidate.year);
  if (exYear !== caYear) return false;

  const exSem = normalizeSemesterValue(existing.semester) ?? normKey(existing.semester);
  const caSem = normalizeSemesterValue(candidate.semester) ?? normKey(candidate.semester);
  if (exSem !== caSem) return false;

  // Branch + course-level isolation (prevents Diploma CO colliding with Degree CO)
  if (existing.branch_id && candidate.branch_id) {
    if (existing.branch_id !== candidate.branch_id) return false;
  } else {
    if (normKey(existing.branch) !== normKey(candidate.branch)) return false;
    if (existing.academic_level && candidate.academic_level && existing.academic_level !== candidate.academic_level) {
      return false;
    }
  }

  // Subject comparison (prefer UUID when present on both)
  if (existing.subject_id && candidate.subject_id) {
    if (existing.subject_id !== candidate.subject_id) return false;
  } else if (normKey(existing.subject_name) !== normKey(candidate.subject_name)) {
    return false;
  }

  return true;
}

export function partitionBulkPracticalTargets(params: {
  selectedAllocations: FacultyAllocation[];
  existingPracticals: PracticalRecord[];
  title: string;
  practicalDate: string;
}): {
  toCreate: FacultyAllocation[];
  skippedDuplicates: Array<{ alloc: FacultyAllocation; existingTitle: string }>;
} {
  const { selectedAllocations, existingPracticals, title, practicalDate } = params;
  const cleanTitle = title.trim();
  const cleanDate = practicalDate.trim();
  const seenScope = new Set<string>();
  const toCreate: FacultyAllocation[] = [];
  const skippedDuplicates: Array<{ alloc: FacultyAllocation; existingTitle: string }> = [];

  for (const alloc of selectedAllocations) {
    const scopeKey = [
      getPracticalBranchKey(alloc),
      normalizeAcademicYear(alloc.year) ?? normKey(alloc.year),
      normalizeSemesterValue(alloc.semester) ?? normKey(alloc.semester),
      normKey(alloc.class_name),
      getPracticalSubjectKey(alloc),
    ].join('|');

    if (seenScope.has(scopeKey)) {
      continue;
    }
    seenScope.add(scopeKey);

    const dup = existingPracticals.find((ex) =>
      isDuplicatePractical(ex, {
        title: cleanTitle,
        practical_date: cleanDate,
        branch: alloc.branch,
        branch_id: alloc.branch_id ?? null,
        academic_level: alloc.academic_level ?? null,
        year: alloc.year,
        semester: alloc.semester,
        class_name: alloc.class_name,
        subject_id: alloc.subject_id ?? null,
        subject_name: alloc.subject_name,
      })
    );

    if (dup) {
      skippedDuplicates.push({ alloc, existingTitle: dup.title });
    } else {
      toCreate.push(alloc);
    }
  }

  return { toCreate, skippedDuplicates };
}

export function filterPracticalsCombined(
  practicals: PracticalRecord[],
  filters: PracticalFilterState,
  matchers: {
    matchesYear: (value: string | null | undefined, filter: string) => boolean;
    matchesSemester: (value: string | null | undefined, filter: string) => boolean;
  }
): PracticalRecord[] {
  return practicals.filter((p) => {
    if (filters.date && String(p.practical_date ?? '').trim() !== filters.date.trim()) {
      return false;
    }
    if (filters.branchKey && getPracticalBranchKey(p) !== filters.branchKey) {
      return false;
    }
    if (filters.className && normKey(p.class_name) !== normKey(filters.className)) {
      return false;
    }
    if (filters.subjectKey && getPracticalSubjectKey(p) !== filters.subjectKey) {
      return false;
    }
    if (filters.year && !matchers.matchesYear(p.year, filters.year)) {
      return false;
    }
    if (filters.semester && !matchers.matchesSemester(p.semester, filters.semester)) {
      return false;
    }
    return true;
  });
}

export function groupPracticalsByDate(
  practicals: PracticalRecord[]
): Array<{ date: string; items: PracticalRecord[] }> {
  const map = new Map<string, PracticalRecord[]>();
  for (const p of practicals) {
    const key = String(p.practical_date ?? '').trim() || 'Unspecified';
    const arr = map.get(key) ?? [];
    arr.push(p);
    map.set(key, arr);
  }
  return Array.from(map.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, items]) => ({
      date,
      items: items.sort((a, b) => {
        const cmpTime = String(a.practical_time ?? '').localeCompare(String(b.practical_time ?? ''));
        if (cmpTime !== 0) return cmpTime;
        return a.title.localeCompare(b.title);
      }),
    }));
}
