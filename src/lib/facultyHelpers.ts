// src/lib/facultyHelpers.ts
import { supabase } from './supabaseClient';
import { createUserScopedResource } from './referenceCache';
import {
  ALLOWED_IMAGE_EXTENSIONS,
  DEFAULT_ALLOWED_UPLOAD_EXTENSIONS,
  escapeLikePattern,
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
import { fetchActiveSubjectAllocationsSafe, SubjectType } from './subjectHelpers';

export interface FacultyAllocation {
  id: string;
  subject_id?: string | null;
  subject_name: string;
  subject_code?: string | null;
  subject_type?: SubjectType | null;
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
  'question-banks',
  'assignment-submissions',
  'practical-submissions',
  'activity-photos',
]);

interface FacultyContextValue {
  facultyId: string | null;
  facultyName: string | null;
  branchId: string | null;
  academicLevel: AcademicLevel | null;
  department: string | null;
  assignedBranches: BranchRow[];
  allocations: FacultyAllocation[];
  error: string | null;
}

const facultyContextCache = createUserScopedResource<FacultyContextValue>(60_000, 10);

export function invalidateCurrentFacultyContextCache(): void {
  facultyContextCache.invalidate();
}

export const getCurrentFacultyContext = async (
  email: string | undefined,
  forceRefresh = false
): Promise<FacultyContextValue> => {
  if (!email) {
    return {
      facultyId: null,
      facultyName: null,
      branchId: null,
      academicLevel: null,
      department: null,
      assignedBranches: [],
      allocations: [],
      error: 'User email not available.',
    };
  }

  const cacheKey = email.trim().toLowerCase();
  return facultyContextCache.get(
    cacheKey,
    async () => {

      const [{ data: facultyRow, error: facErr }, branchRes] = await Promise.all([
        supabase
          .from('faculty')
          .select('id,name,email,department,branch_id,academic_level')
          .ilike('email', escapeLikePattern(email.trim().toLowerCase()))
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

      const sortedFacBranches = [...facBranchesRes.data].sort((a, b) => {
        const aPrim = a.is_primary ? 0 : a.branch_id === facultyRow.branch_id ? 1 : 2;
        const bPrim = b.is_primary ? 0 : b.branch_id === facultyRow.branch_id ? 1 : 2;
        return aPrim - bPrim;
      });

      for (const fb of sortedFacBranches) {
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
        if (sortedFacBranches.some((fb) => fb.is_primary)) {
          assignedBranches.push(matchedBranch);
        } else {
          assignedBranches.unshift(matchedBranch);
        }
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
    },
    {
      force: forceRefresh,
      shouldCache: (val) => !val.error && Boolean(val.facultyId),
    }
  );
};

export interface OpenStorageFileOptions {
  mode?: 'view' | 'download';
  filename?: string;
  expiresInSeconds?: number;
}

export const normalizeStoragePath = (rawPath: string): string => rawPath.trim();

export const deriveStorageFilename = (pathOrUrl: string, fallback = 'document'): string => {
  const trimmed = pathOrUrl.trim();
  if (!trimmed) return fallback;
  let base = trimmed.split('?')[0].split('#')[0].split('/').pop() ?? '';
  try {
    base = decodeURIComponent(base);
  } catch {
    // Keep raw segment if malformed percent-encoding
  }
  base = base.replace(/^\d{10,}_[A-Za-z0-9]{6,24}_/, '');
  const sanitized = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^_+|_+$/g, '');
  return sanitized || fallback;
};

export const classifyStorageAccessError = (
  error: unknown,
  fallback = 'Unable to generate secure file link.'
): string => {
  const rawMsg =
    typeof error === 'string'
      ? error
      : typeof error === 'object' && error !== null && 'message' in error
        ? String((error as { message?: unknown }).message ?? '')
        : '';
  const code = String(
    typeof error === 'object' && error !== null && 'code' in error
      ? (error as { code?: unknown }).code ?? ''
      : ''
  ).toLowerCase();
  const status = Number(
    typeof error === 'object' && error !== null
      ? (error as { statusCode?: unknown; status?: unknown }).statusCode ??
      (error as { status?: unknown }).status ??
      0
      : 0
  );
  const lower = rawMsg.toLowerCase();

  if (
    lower.includes('object not found') ||
    lower.includes('nosuchkey') ||
    code === 'nosuchkey' ||
    code === '404' ||
    status === 404
  ) {
    return 'File could not be accessed or was not found. It may have been removed, or your account lacks Storage access permissions.';
  }
  if (lower.includes('bucket not found') || lower.includes('nosuchbucket') || code === 'nosuchbucket') {
    return 'Document storage bucket is unavailable. Please contact your administrator.';
  }
  if (
    status === 401 ||
    lower.includes('jwt expired') ||
    lower.includes('invalid jwt') ||
    lower.includes('not authenticated')
  ) {
    return 'Your authentication session has expired or is invalid. Please sign in again.';
  }
  if (
    status === 403 ||
    lower.includes('row-level security') ||
    lower.includes('permission denied') ||
    lower.includes('access denied') ||
    lower.includes('not authorized')
  ) {
    return 'Access denied: you do not have permission to access this file.';
  }
  return sanitizeErrorMessage(error, fallback);
};

function triggerExternalLink(url: string, downloadFilename?: string): void {
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.rel = 'noopener noreferrer';
  if (downloadFilename) {
    anchor.download = downloadFilename;
  } else {
    anchor.target = '_blank';
  }
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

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
  const declaredMime = String(file.type ?? '').split(';')[0].trim().toLowerCase();
  const contentType =
    declaredMime && declaredMime !== 'application/octet-stream' ? declaredMime : undefined;
  const { error } = await supabase.storage
    .from('e-institute-files')
    .upload(path, file, { contentType, upsert: false });
  if (error) {
    throw new Error(classifyStorageAccessError(error, 'File upload failed.'));
  }
  return path;
};

export const openStorageFile = async (
  path: string,
  options: OpenStorageFileOptions = {}
): Promise<void> => {
  const trimmed = normalizeStoragePath(String(path ?? ''));
  if (!trimmed) {
    throw new Error('No file is attached to this record.');
  }
  if (!isSafeStorageOrHttpUrl(trimmed)) {
    throw new Error('Blocked unsafe or invalid file URL.');
  }

  const mode = options.mode ?? 'view';
  const downloadName =
    mode === 'download'
      ? options.filename || deriveStorageFilename(trimmed)
      : undefined;
  const expiresIn = options.expiresInSeconds ?? 300;

  if (/^https?:\/\//i.test(trimmed)) {
    if (mode === 'download') {
      triggerExternalLink(trimmed, downloadName);
      return;
    }
    const opened = window.open(trimmed, '_blank', 'noopener,noreferrer');
    if (!opened) {
      triggerExternalLink(trimmed);
    }
    return;
  }

  // Open placeholder tab synchronously inside the click gesture so Safari/mobile browsers do not block the popup after awaiting createSignedUrl.
  let pendingPopup: Window | null = null;
  if (mode === 'view' && typeof window !== 'undefined') {
    pendingPopup = window.open('', '_blank');
    if (pendingPopup) {
      pendingPopup.opener = null;
    }
  }

  try {
    const signOptions = downloadName ? { download: downloadName } : undefined;
    const { data, error } = await supabase.storage
      .from('e-institute-files')
      .createSignedUrl(trimmed, expiresIn, signOptions);
    if (error || !data?.signedUrl || !isSafeStorageOrHttpUrl(data.signedUrl)) {
      if (pendingPopup && !pendingPopup.closed) {
        pendingPopup.close();
      }
      throw new Error(
        classifyStorageAccessError(error, 'Unable to generate secure file download link.')
      );
    }

    if (mode === 'download') {
      triggerExternalLink(data.signedUrl, downloadName);
      return;
    }

    if (pendingPopup && !pendingPopup.closed) {
      pendingPopup.location.replace(data.signedUrl);
      return;
    }

    triggerExternalLink(data.signedUrl);
  } catch (err) {
    if (pendingPopup && !pendingPopup.closed) {
      pendingPopup.close();
    }
    throw err;
  }
};

export const downloadStorageFile = async (
  path: string,
  filename?: string
): Promise<void> => openStorageFile(path, { mode: 'download', filename });
