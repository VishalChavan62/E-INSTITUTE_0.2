// src/lib/studentHelpers.ts
import { supabase } from './supabaseClient';
import { createUserScopedResource } from './referenceCache';
import { isMissingColumnError } from './adminHelpers';
import { escapeLikePattern, sanitizeErrorMessage } from './security';

export interface StudentProfile {
  id: string;
  roll_no: string;
  name: string;
  email: string | null;
  year: string;
  branch: string;
  branch_id?: string | null;
  academic_level?: string | null;
  semester: string;
  class_name: string;
  attendance_percentage: number;
  is_defaulter: boolean;
  student_code?: string | null;
  user_id?: string | null;
  credential_issued_at?: string | null;
  status?: string | null;
}

const FULL_STUDENT_SELECT =
  'id,roll_no,name,email,year,branch,branch_id,academic_level,semester,class_name,attendance_percentage,is_defaulter,student_code,user_id,credential_issued_at,status';
const LEGACY_STUDENT_SELECT =
  'id,roll_no,name,email,year,branch,branch_id,academic_level,semester,class_name,attendance_percentage,is_defaulter';

const studentProfileCache = createUserScopedResource<{
  student: StudentProfile | null;
  error: string | null;
}>(60_000, 10);

export function invalidateCurrentStudentProfileCache(): void {
  studentProfileCache.invalidate();
}

export const getCurrentStudentProfile = async (
  email?: string | null,
  userId?: string | null,
  forceRefresh = false
) => {
  const cleanEmail = email?.trim() || '';
  const cleanUid = userId?.trim() || '';

  if (!cleanEmail && !cleanUid) {
    return { student: null as StudentProfile | null, error: 'Student account identity not available.' };
  }

  const cacheKey = `${cleanUid}|${cleanEmail.toLowerCase()}`;
  return studentProfileCache.get(
    cacheKey,
    async () => {

      let useLegacyCols = false;

      // 1. Primary lookup via direct user_id link (handles Student ID login with synthetic auth_email)
      if (cleanUid) {
        const res = await supabase
          .from('students')
          .select(FULL_STUDENT_SELECT)
          .eq('user_id', cleanUid)
          .maybeSingle();

        if (!res.error && res.data) {
          return { student: res.data as StudentProfile, error: null };
        }
        if (res.error) {
          if (isMissingColumnError(res.error)) {
            useLegacyCols = true;
          } else {
            return {
              student: null as StudentProfile | null,
              error: sanitizeErrorMessage(res.error, 'Failed to verify student profile.'),
            };
          }
        }
      }

      // 2. Fallback lookup via personal email (preserves existing pre-029 email-linked students)
      if (cleanEmail) {
        const res = await supabase
          .from('students')
          .select(useLegacyCols ? LEGACY_STUDENT_SELECT : FULL_STUDENT_SELECT)
          .ilike('email', escapeLikePattern(cleanEmail))
          .maybeSingle();

        if (res.error) {
          if (!useLegacyCols && isMissingColumnError(res.error)) {
            const fb = await supabase
              .from('students')
              .select(LEGACY_STUDENT_SELECT)
              .ilike('email', escapeLikePattern(cleanEmail))
              .maybeSingle();
            if (fb.error) {
              return {
                student: null as StudentProfile | null,
                error: sanitizeErrorMessage(fb.error, 'Failed to verify student profile.'),
              };
            }
            if (fb.data) return { student: fb.data as StudentProfile, error: null };
          } else {
            return {
              student: null as StudentProfile | null,
              error: sanitizeErrorMessage(res.error, 'Failed to verify student profile.'),
            };
          }
        } else if (res.data) {
          return { student: res.data as unknown as StudentProfile, error: null };
        }
      }

      return {
        student: null as StudentProfile | null,
        error: 'No student record found matching your account.',
      };
    },
    {
      force: forceRefresh,
      shouldCache: (val) => !val.error && Boolean(val.student),
    }
  );
};

export interface LabSessionCheck {
  active: boolean;
  reason?: string;
}

/**
 * Verifies that the practical is scheduled for today and current local time
 * falls within [startTime - 15 min, startTime + 120 min].
 */
export const verifyLabSession = (
  practicalDate: string,
  practicalTime: string
): LabSessionCheck => {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const todayStr = `${yyyy}-${mm}-${dd}`;

  if (practicalDate !== todayStr) {
    return {
      active: false,
      reason: `Lab session is not active today. Scheduled for ${practicalDate} at ${practicalTime}.`,
    };
  }

  const [hhStr, minStr] = practicalTime.split(':');
  const startMinutes = Number(hhStr) * 60 + Number(minStr);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  if (Number.isNaN(startMinutes)) {
    return { active: false, reason: 'Invalid practical session time.' };
  }

  const windowStart = startMinutes - 15;
  const windowEnd = startMinutes + 120;

  if (nowMinutes < windowStart || nowMinutes > windowEnd) {
    return {
      active: false,
      reason: `Lab session is outside the active window (${practicalTime}, 2-hour session).`,
    };
  }

  return { active: true };
};
