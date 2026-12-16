// src/lib/facultyHelpers.ts
import { supabase } from './supabaseClient';
import {
  ALLOWED_IMAGE_EXTENSIONS,
  DEFAULT_ALLOWED_UPLOAD_EXTENSIONS,
  generateSecureToken,
  isSafeStorageOrHttpUrl,
  sanitizeErrorMessage,
  validateUploadFileAsync,
} from './security';

import {
  AcademicLevel,
  BranchRow,
  fetchBranchesSafe,
  fetchFacultyBranchesSafe,
  resolveRecordBranch,
} from './adminHelpers';
import { fetchActiveSubjectAllocationsSafe } from './subjectHelpers';

export interface FacultyAllocation {
  id: string;
  subject_id?: string | null;
  subject_name: string;
  subject_code?: string | null;
  year: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: AcademicLevel | null;
  semester: string;
  class_name: string;
}

const ALLOWED_STORAGE_FOLDERS = new Set([
  'course-files',
  'notes',
  'assignments',
  'assignment-submissions',
  'practical-submissions',
  'activity-photos',
]);

export const getCurrentFacultyContext = async (email: string | undefined) => {
  if (!email) {
    return {
      facultyId: null,
      facultyName: null as string | null,
      branchId: null as string | null,
      academicLevel: null as AcademicLevel | null,
      department: null as string | null,
      assignedBranches: [] as BranchRow[],
      allocations: [] as FacultyAllocation[],
      error: 'User email not available.',
    };
  }

  const [{ data: facultyRow, error: facErr }, branchRes] = await Promise.all([
    supabase
      .from('faculty')
      .select('id,name,email,department,branch_id,academic_level')
      .ilike('email', email)
      .maybeSingle(),
    fetchBranchesSafe(),
  ]);

  if (facErr) {
    return {
      facultyId: null,
      facultyName: null as string | null,
      branchId: null as string | null,
      academicLevel: null as AcademicLevel | null,
      department: null as string | null,
      assignedBranches: [] as BranchRow[],
      allocations: [] as FacultyAllocation[],
      error: sanitizeErrorMessage(facErr, 'Failed to verify faculty profile.'),
    };
  }
  if (!facultyRow) {
    return {
      facultyId: null,
      facultyName: null as string | null,
      branchId: null as string | null,
      academicLevel: null as AcademicLevel | null,
      department: null as string | null,
      assignedBranches: [] as BranchRow[],
      allocations: [] as FacultyAllocation[],
      error: 'No faculty record found matching your account email.',
    };
  }

  const [{ data: allocs, error: allocErr }, facBranchesRes] = await Promise.all([
    fetchActiveSubjectAllocationsSafe({
      facultyId: facultyRow.id,
      includeFaculty: false,
    }),
    fetchFacultyBranchesSafe({ facultyId: facultyRow.id }),
  ]);

  const branchById = new Map<string, BranchRow>(branchRes.data.map((b) => [b.id, b]));
  const assignedBranches: BranchRow[] = [];
  const seenBranchIds = new Set<string>();

  for (const fb of facBranchesRes.data) {
    const resolved =
      branchById.get(fb.branch_id) ??
      ({
        id: fb.branch_id,
        academic_level: fb.academic_level,
        branch_name: fb.department,
        branch_code: '',
        description: null,
        status: 'ACTIVE',
        created_at: fb.created_at ?? '',
      } as BranchRow);
    if (!seenBranchIds.has(resolved.id)) {
      seenBranchIds.add(resolved.id);
      assignedBranches.push(resolved);
    }
  }

  const matchedBranch = resolveRecordBranch(
    {
      branch_id: facultyRow.branch_id ?? null,
      academic_level: facultyRow.academic_level ?? null,
      branchName: facultyRow.department ?? null,
    },
    branchRes.data
  );
  if (matchedBranch && !seenBranchIds.has(matchedBranch.id)) {
    seenBranchIds.add(matchedBranch.id);
    assignedBranches.unshift(matchedBranch);
  }

  const primaryAssigned = assignedBranches[0] ?? matchedBranch;
  const facultyBranchId: string | null =
    primaryAssigned?.id ??
    (typeof facultyRow.branch_id === 'string' && facultyRow.branch_id ? facultyRow.branch_id : null);
  const rawLevel =
    typeof facultyRow.academic_level === 'string' ? facultyRow.academic_level.trim().toUpperCase() : '';
  const facultyLevel: AcademicLevel | null =
    primaryAssigned?.academic_level ??
    (rawLevel === 'DIPLOMA' || rawLevel === 'DEGREE' ? rawLevel : null);
  const facultyDepartment: string | null =
    primaryAssigned?.branch_name ??
    (typeof facultyRow.department === 'string' && facultyRow.department.trim()
      ? facultyRow.department.trim()
      : null);

  if (allocErr) {
    return {
      facultyId: facultyRow.id as string,
      facultyName: typeof facultyRow.name === 'string' ? facultyRow.name : null,
      branchId: facultyBranchId,
      academicLevel: facultyLevel,
      department: facultyDepartment,
      assignedBranches,
      allocations: [] as FacultyAllocation[],
      error: allocErr,
    };
  }

  return {
    facultyId: facultyRow.id as string,
    facultyName: typeof facultyRow.name === 'string' ? facultyRow.name : null,
    branchId: facultyBranchId,
    academicLevel: facultyLevel,
    department: facultyDepartment,
    assignedBranches,
    allocations: (allocs as FacultyAllocation[]) ?? [],
    error: null,
  };
};

export const uploadToStorage = async (folder: string, file: File): Promise<string> => {
  const cleanFolder = folder.trim().toLowerCase();
  if (!ALLOWED_STORAGE_FOLDERS.has(cleanFolder)) {
    throw new Error('Unauthorized storage destination.');
  }

  const allowedExtensions =
    cleanFolder === 'activity-photos'
      ? ALLOWED_IMAGE_EXTENSIONS
      : DEFAULT_ALLOWED_UPLOAD_EXTENSIONS;

  const fileCheck = await validateUploadFileAsync(file, { allowedExtensions });
  if (!fileCheck.valid) {
    throw new Error(fileCheck.error || 'Invalid upload file.');
  }

  const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const randomSuffix = generateSecureToken(6);
  const path = `${cleanFolder}/${Date.now()}_${randomSuffix}_${cleanName}`;
  const { error } = await supabase.storage.from('e-institute-files').upload(path, file);
  if (error) {
    throw new Error(sanitizeErrorMessage(error, 'File upload failed.'));
  }
  return path;
};

export const openStorageFile = async (path: string) => {
  if (!isSafeStorageOrHttpUrl(path)) {
    throw new Error('Blocked unsafe or invalid file URL.');
  }

  const trimmed = path.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
    return;
  }

  const { data, error } = await supabase.storage
    .from('e-institute-files')
    .createSignedUrl(trimmed, 300);
  if (error || !data?.signedUrl || !isSafeStorageOrHttpUrl(data.signedUrl)) {
    throw new Error(
      sanitizeErrorMessage(error, 'Unable to generate secure file download link.')
    );
  }
  window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
};
