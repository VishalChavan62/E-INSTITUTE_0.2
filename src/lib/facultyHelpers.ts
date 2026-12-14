// src/lib/facultyHelpers.ts
import { supabase } from './supabaseClient';
import {
  ALLOWED_IMAGE_EXTENSIONS,
  DEFAULT_ALLOWED_UPLOAD_EXTENSIONS,
  generateSecureToken,
  isSafeStorageOrHttpUrl,
  sanitizeErrorMessage,
  validateUploadFile,
} from './security';

import { AcademicLevel, fetchBranchesSafe, resolveRecordBranch } from './adminHelpers';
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
      branchId: null as string | null,
      academicLevel: null as AcademicLevel | null,
      department: null as string | null,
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
      branchId: null as string | null,
      academicLevel: null as AcademicLevel | null,
      department: null as string | null,
      allocations: [] as FacultyAllocation[],
      error: sanitizeErrorMessage(facErr, 'Failed to verify faculty profile.'),
    };
  }
  if (!facultyRow) {
    return {
      facultyId: null,
      branchId: null as string | null,
      academicLevel: null as AcademicLevel | null,
      department: null as string | null,
      allocations: [] as FacultyAllocation[],
      error: 'No faculty record found matching your account email.',
    };
  }

  const matchedBranch = resolveRecordBranch(
    {
      branch_id: facultyRow.branch_id ?? null,
      academic_level: facultyRow.academic_level ?? null,
      branchName: facultyRow.department ?? null,
    },
    branchRes.data
  );
  const facultyBranchId: string | null =
    matchedBranch?.id ?? (typeof facultyRow.branch_id === 'string' && facultyRow.branch_id ? facultyRow.branch_id : null);
  const rawLevel = typeof facultyRow.academic_level === 'string'
    ? facultyRow.academic_level.trim().toUpperCase()
    : '';
  const facultyLevel: AcademicLevel | null =
    matchedBranch?.academic_level ??
    (rawLevel === 'DIPLOMA' || rawLevel === 'DEGREE' ? rawLevel : null);
  const facultyDepartment: string | null =
    matchedBranch?.branch_name ??
    ((typeof facultyRow.department === 'string' && facultyRow.department.trim())
      ? facultyRow.department.trim()
      : null);

  const { data: allocs, error: allocErr } = await fetchActiveSubjectAllocationsSafe({
    facultyId: facultyRow.id,
    includeFaculty: false,
  });

  if (allocErr) {
    return {
      facultyId: facultyRow.id as string,
      branchId: facultyBranchId,
      academicLevel: facultyLevel,
      department: facultyDepartment,
      allocations: [] as FacultyAllocation[],
      error: allocErr,
    };
  }

  return {
    facultyId: facultyRow.id as string,
    branchId: facultyBranchId,
    academicLevel: facultyLevel,
    department: facultyDepartment,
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

  const fileCheck = validateUploadFile(file, { allowedExtensions });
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
